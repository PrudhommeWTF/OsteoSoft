// Intégration Google Business Profile : publication des horaires d'ouverture du cabinet sur sa
// fiche Google.
//
// Exception assumée à la règle « aucun appel tiers », comme Microsoft 365 : rien n'est appelé tant
// qu'un cabinet n'a pas saisi les identifiants de SON projet Google Cloud (dont Google a approuvé
// l'accès à l'API Business Profile) et connecté le compte qui gère la fiche.
//
// - Sens unique, à la demande : OsteoSoft écrit les horaires habituels (regularHours) de la fiche
//   choisie ; il ne lit la fiche que pour montrer ce qui va changer.
// - Google impose un client « application Web » avec secret et un retour en HTTPS (ou localhost).
// - Secret client et jeton de renouvellement sont chiffrés au repos comme les données patient.
import crypto from 'node:crypto';

import { OFFICE_OPENING_DAY_KEYS } from './agenda.mjs';
import { normalizeRedirectOrigin } from './microsoft365.mjs';

const SCOPE = 'https://www.googleapis.com/auth/business.manage';
const CLIENT_ID = /^[0-9a-z._-]{10,200}\.apps\.googleusercontent\.com$/i;
const LOCATION_NAME = /^locations\/\d{1,30}$/;
const PENDING_TTL_MS = 15 * 60 * 1000;

/** Erreur métier portant un code stable, traduit en message par les routes. */
export class GoogleBusinessError extends Error {
  /** @param {string} code @param {string} [detail] */
  constructor(code, detail = '') {
    super(detail || code);
    this.code = code;
  }
}

/** Horaires OsteoSoft ({ monday: [{ start: '09:00', end: '12:30' }], … }) vers les périodes Google. @param {any} openingHours */
export function openingHoursToGooglePeriods(openingHours) {
  const periods = [];
  for (const day of OFFICE_OPENING_DAY_KEYS) {
    for (const range of openingHours?.[day] ?? []) {
      const [openHours, openMinutes] = String(range.start).split(':').map(Number);
      const [closeHours, closeMinutes] = String(range.end).split(':').map(Number);
      periods.push({
        openDay: day.toUpperCase(),
        openTime: { hours: openHours, minutes: openMinutes },
        closeDay: day.toUpperCase(),
        closeTime: { hours: closeHours, minutes: closeMinutes }
      });
    }
  }
  return periods;
}

/**
 * Périodes Google vers la forme OsteoSoft, pour l'aperçu. Google omet les zéros (00:00 = {}) ; une
 * période qui finit un autre jour est montrée jusqu'à 24:00 le jour d'ouverture.
 * @param {any} periods
 */
export function googlePeriodsToOpeningHours(periods) {
  /** @type {Record<string, { start: string, end: string }[]>} */
  const hours = Object.fromEntries(OFFICE_OPENING_DAY_KEYS.map((day) => [day, []]));
  const format = (/** @type {any} */ time) => `${String(Number(time?.hours) || 0).padStart(2, '0')}:${String(Number(time?.minutes) || 0).padStart(2, '0')}`;
  for (const period of Array.isArray(periods) ? periods : []) {
    const day = String(period?.openDay ?? '').toLowerCase();
    if (!hours[day]) continue;
    const sameDay = String(period?.closeDay ?? period?.openDay).toLowerCase() === day;
    hours[day].push({ start: format(period.openTime), end: sameDay ? format(period.closeTime) : '24:00' });
  }
  for (const day of OFFICE_OPENING_DAY_KEYS) hours[day].sort((a, b) => a.start.localeCompare(b.start));
  return hours;
}

/**
 * @param {any} db
 * @param {{
 *   encrypt: (value: string) => string,
 *   decrypt: (value: string) => string,
 *   authUrl?: string,
 *   tokenUrl?: string,
 *   accountsBase?: string,
 *   businessBase?: string,
 *   fetchImpl?: typeof fetch,
 *   now?: () => number
 * }} deps
 */
export function createGoogleBusinessIntegration(db, deps) {
  const { encrypt, decrypt } = deps;
  const authUrl = deps.authUrl || 'https://accounts.google.com/o/oauth2/v2/auth';
  const tokenUrl = deps.tokenUrl || 'https://oauth2.googleapis.com/token';
  const accountsBase = (deps.accountsBase || 'https://mybusinessaccountmanagement.googleapis.com/v1').replace(/\/+$/, '');
  const businessBase = (deps.businessBase || 'https://mybusinessbusinessinformation.googleapis.com/v1').replace(/\/+$/, '');
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;

  // Une ligne par cabinet : la fiche Google est celle du cabinet, pas d'un praticien.
  db.exec(`
    CREATE TABLE IF NOT EXISTS google_business_connections (
      office_id INTEGER PRIMARY KEY,
      client_id TEXT NOT NULL,
      client_secret_cipher TEXT NOT NULL,
      refresh_token_cipher TEXT,
      location_name TEXT,
      location_title TEXT,
      last_published_at TEXT,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);

  /** Connexions en cours, en mémoire : perdues au redémarrage, il suffit de recommencer. */
  /** @type {Map<string, { userId: number, officeId: number, redirectUri: string, expiresAt: number }>} */
  const pending = new Map();

  /** @param {number} officeId */
  function getRow(officeId) {
    return db.prepare('SELECT * FROM google_business_connections WHERE office_id = ?').get(officeId);
  }

  /** État montré à l'interface : jamais le secret ni le jeton. @param {number} officeId */
  function getState(officeId) {
    const row = getRow(officeId);
    if (!row) return { clientId: '', connected: false, location: null, lastPublishedAt: null };
    return {
      clientId: String(row.client_id),
      connected: Boolean(row.refresh_token_cipher),
      location: row.location_name ? { name: String(row.location_name), title: String(row.location_title ?? '') } : null,
      lastPublishedAt: row.last_published_at ? String(row.last_published_at) : null
    };
  }

  /** Un secret vide conserve celui déjà enregistré ; changer d'identifiant client déconnecte. @param {number} officeId @param {{ clientId: unknown, clientSecret: unknown }} input */
  function saveSettings(officeId, input) {
    const clientId = String(input.clientId ?? '').trim();
    if (!clientId) {
      db.prepare('DELETE FROM google_business_connections WHERE office_id = ?').run(officeId);
      return getState(officeId);
    }
    if (!CLIENT_ID.test(clientId)) throw new GoogleBusinessError('invalid_client_id');
    const row = getRow(officeId);
    const clientSecret = String(input.clientSecret ?? '').trim();
    if (!clientSecret && !row) throw new GoogleBusinessError('secret_required');
    if (clientSecret.length > 500) throw new GoogleBusinessError('secret_required');
    if (!row) {
      db.prepare('INSERT INTO google_business_connections (office_id, client_id, client_secret_cipher) VALUES (?, ?, ?)')
        .run(officeId, clientId, encrypt(clientSecret));
    } else if (row.client_id !== clientId) {
      if (!clientSecret) throw new GoogleBusinessError('secret_required');
      db.prepare(
        `UPDATE google_business_connections SET client_id = ?, client_secret_cipher = ?, refresh_token_cipher = NULL,
           location_name = NULL, location_title = NULL, updated_at = CURRENT_TIMESTAMP WHERE office_id = ?`
      ).run(clientId, encrypt(clientSecret), officeId);
    } else if (clientSecret) {
      db.prepare('UPDATE google_business_connections SET client_secret_cipher = ?, updated_at = CURRENT_TIMESTAMP WHERE office_id = ?')
        .run(encrypt(clientSecret), officeId);
    }
    return getState(officeId);
  }

  /** @param {number} officeId */
  function disconnect(officeId) {
    return db.prepare(
      `UPDATE google_business_connections SET refresh_token_cipher = NULL, location_name = NULL, location_title = NULL,
         updated_at = CURRENT_TIMESTAMP WHERE office_id = ? AND refresh_token_cipher IS NOT NULL`
    ).run(officeId).changes > 0;
  }

  /** @param {Record<string, string>} form */
  async function postToken(form) {
    let response;
    try {
      response = await fetchImpl(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(form).toString()
      });
    } catch (error) {
      throw new GoogleBusinessError('network', error instanceof Error ? error.message : '');
    }
    /** @type {any} */
    const body = await response.json().catch(() => ({}));
    return { ok: response.ok, body };
  }

  /** @param {number} userId @param {number} officeId @param {unknown} origin */
  function buildAuthorizeUrl(userId, officeId, origin) {
    const row = getRow(officeId);
    if (!row) throw new GoogleBusinessError('not_configured');
    const redirectUri = `${normalizeRedirectOrigin(origin)}/api/integrations/google-business/callback`;
    for (const [key, value] of pending) if (value.expiresAt < now()) pending.delete(key);
    const state = crypto.randomBytes(24).toString('base64url');
    pending.set(state, { userId, officeId, redirectUri, expiresAt: now() + PENDING_TTL_MS });
    const query = new URLSearchParams({
      client_id: String(row.client_id),
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: SCOPE,
      state,
      // Hors ligne + consentement : Google ne renvoie un jeton de renouvellement qu'à ces conditions.
      access_type: 'offline',
      prompt: 'consent'
    });
    return { url: `${authUrl}?${query}`, redirectUri };
  }

  /** Le « state » est à usage unique et lié à l'utilisateur qui a lancé la connexion. @param {number} userId @param {unknown} state @param {unknown} code */
  async function completeAuthorization(userId, state, code) {
    const key = String(state ?? '');
    const entry = pending.get(key);
    pending.delete(key);
    if (!entry || entry.userId !== userId || entry.expiresAt < now() || !String(code ?? '')) {
      throw new GoogleBusinessError('invalid_state');
    }
    const row = getRow(entry.officeId);
    if (!row) throw new GoogleBusinessError('not_configured');
    const { ok, body } = await postToken({
      grant_type: 'authorization_code',
      client_id: String(row.client_id),
      client_secret: decrypt(String(row.client_secret_cipher)),
      code: String(code),
      redirect_uri: entry.redirectUri
    });
    if (!ok) throw new GoogleBusinessError('google_refused', String(body.error_description || body.error || ''));
    if (!body.refresh_token) throw new GoogleBusinessError('no_refresh_token');
    db.prepare(
      `UPDATE google_business_connections SET refresh_token_cipher = ?, location_name = NULL, location_title = NULL,
         updated_at = CURRENT_TIMESTAMP WHERE office_id = ?`
    ).run(encrypt(String(body.refresh_token)), entry.officeId);
    return entry.officeId;
  }

  /** @param {number} officeId */
  async function getAccessToken(officeId) {
    const row = getRow(officeId);
    if (!row) throw new GoogleBusinessError('not_configured');
    if (!row.refresh_token_cipher) throw new GoogleBusinessError('not_connected');
    const { ok, body } = await postToken({
      grant_type: 'refresh_token',
      client_id: String(row.client_id),
      client_secret: decrypt(String(row.client_secret_cipher)),
      refresh_token: decrypt(String(row.refresh_token_cipher))
    });
    if (!ok || !body.access_token) {
      // Accès révoqué chez Google : la connexion est à refaire, inutile de la garder.
      if (body.error === 'invalid_grant') {
        disconnect(officeId);
        throw new GoogleBusinessError('reconnect');
      }
      throw new GoogleBusinessError('google_refused', String(body.error_description || body.error || ''));
    }
    return String(body.access_token);
  }

  /** @param {string} accessToken @param {string} url @param {{ method?: string, body?: unknown }} [options] */
  async function callGoogle(accessToken, url, options = {}) {
    let response;
    try {
      response = await fetchImpl(url, {
        method: options.method ?? 'GET',
        headers: { Authorization: `Bearer ${accessToken}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
        body: options.body ? JSON.stringify(options.body) : undefined
      });
    } catch (error) {
      throw new GoogleBusinessError('network', error instanceof Error ? error.message : '');
    }
    /** @type {any} */
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      // 429 : Google laisse le quota à zéro tant qu'il n'a pas approuvé l'accès du projet à l'API.
      const code = response.status === 429 ? 'quota' : response.status === 403 ? 'forbidden' : 'google_refused';
      throw new GoogleBusinessError(code, String(body?.error?.message || `HTTP ${response.status}`));
    }
    return body;
  }

  /** Fiches gérées par le compte connecté. @param {number} officeId */
  async function listLocations(officeId) {
    const accessToken = await getAccessToken(officeId);
    // shortcut: première page seulement (20 comptes, 100 fiches par compte), suivre nextPageToken si un cabinet en gère davantage.
    const accounts = (await callGoogle(accessToken, `${accountsBase}/accounts`)).accounts ?? [];
    const locations = [];
    for (const account of accounts) {
      if (!/^accounts\/\d{1,30}$/.test(String(account?.name))) continue;
      const page = await callGoogle(accessToken, `${businessBase}/${account.name}/locations?readMask=name,title,storefrontAddress&pageSize=100`);
      for (const location of page.locations ?? []) {
        if (!LOCATION_NAME.test(String(location?.name))) continue;
        const address = location.storefrontAddress;
        locations.push({
          name: String(location.name),
          title: String(location.title ?? ''),
          address: [...(address?.addressLines ?? []), [address?.postalCode, address?.locality].filter(Boolean).join(' ')].filter(Boolean).join(', ')
        });
      }
    }
    return locations;
  }

  /** La fiche doit faire partie de celles que le compte gère. @param {number} officeId @param {unknown} locationName */
  async function selectLocation(officeId, locationName) {
    const location = (await listLocations(officeId)).find((item) => item.name === String(locationName));
    if (!location) throw new GoogleBusinessError('unknown_location');
    db.prepare('UPDATE google_business_connections SET location_name = ?, location_title = ?, updated_at = CURRENT_TIMESTAMP WHERE office_id = ?')
      .run(location.name, location.title, officeId);
    return getState(officeId);
  }

  /** @param {number} officeId */
  function requireLocation(officeId) {
    const row = getRow(officeId);
    if (!row) throw new GoogleBusinessError('not_configured');
    if (!row.refresh_token_cipher) throw new GoogleBusinessError('not_connected');
    if (!row.location_name || !LOCATION_NAME.test(String(row.location_name))) throw new GoogleBusinessError('no_location');
    return String(row.location_name);
  }

  /** Horaires actuellement affichés par Google, dans la forme OsteoSoft. @param {number} officeId */
  async function readPublishedHours(officeId) {
    const locationName = requireLocation(officeId);
    const location = await callGoogle(await getAccessToken(officeId), `${businessBase}/${locationName}?readMask=title,regularHours`);
    return googlePeriodsToOpeningHours(location?.regularHours?.periods);
  }

  /** @param {number} officeId @param {any} openingHours horaires OsteoSoft déjà normalisés */
  async function publishHours(officeId, openingHours) {
    const locationName = requireLocation(officeId);
    const periods = openingHoursToGooglePeriods(openingHours);
    // Une semaine vide effacerait les horaires de la fiche publique : presque toujours un oubli de saisie.
    if (periods.length === 0) throw new GoogleBusinessError('no_hours');
    await callGoogle(await getAccessToken(officeId), `${businessBase}/${locationName}?updateMask=regularHours`, {
      method: 'PATCH',
      body: { regularHours: { periods } }
    });
    db.prepare('UPDATE google_business_connections SET last_published_at = ? WHERE office_id = ?').run(new Date(now()).toISOString(), officeId);
    return getState(officeId);
  }

  return { getState, saveSettings, disconnect, buildAuthorizeUrl, completeAuthorization, listLocations, selectLocation, readPublishedHours, publishHours };
}
