// Intégration Microsoft 365 : envoi d'e-mails depuis la boîte du praticien (Microsoft Graph).
//
// Exception assumée à la règle « aucun appel tiers », comme la vérification des mises à jour :
// rien n'est appelé tant qu'un cabinet n'a pas saisi l'identifiant de SA propre inscription
// d'application Entra ID et qu'un praticien n'a pas connecté son compte.
//
// - L'application est un « client public » (aucun secret) : connexion par code d'appareil
//   (marche sur toute installation) ou par redirection avec PKCE (instance servie en HTTPS).
// - Autorisations déléguées demandées : Mail.Send (envoyer au nom du praticien), User.Read
//   (afficher l'adresse connectée), offline_access (rester connecté).
// - Seul le jeton de renouvellement est conservé, chiffré au repos comme les données patient.
import crypto from 'node:crypto';

const SCOPES = 'offline_access User.Read Mail.Send';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TENANT_DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
const PENDING_TTL_MS = 15 * 60 * 1000;
// shortcut: Graph refuse au-delà d'environ 3 Mo de pièces jointes dans sendMail ; passer aux
// sessions d'envoi (createUploadSession) si des documents plus lourds doivent partir.
export const MAX_ATTACHMENTS_BYTES = 3 * 1024 * 1024;

/** Erreur métier portant un code stable, traduit en message par les routes. */
export class Microsoft365Error extends Error {
  /** @param {string} code @param {string} [detail] */
  constructor(code, detail = '') {
    super(detail || code);
    this.code = code;
  }
}

/** @param {unknown} raw */
export function normalizeTenantId(raw) {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return 'organizations';
  if (value === 'organizations' || value === 'common' || GUID.test(value) || TENANT_DOMAIN.test(value)) return value;
  throw new Microsoft365Error('invalid_tenant');
}

/** @param {unknown} raw */
export function normalizeClientId(raw) {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!GUID.test(value)) throw new Microsoft365Error('invalid_client_id');
  return value;
}

/** La redirection n'est acceptée par Microsoft qu'en HTTPS (ou sur localhost). @param {unknown} raw */
export function normalizeRedirectOrigin(raw) {
  let url;
  try { url = new URL(String(raw ?? '')); } catch { throw new Microsoft365Error('invalid_origin'); }
  const isLocalhost = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalhost)) throw new Microsoft365Error('https_required');
  return url.origin;
}

/**
 * @param {any} db
 * @param {{
 *   encrypt: (value: string) => string,
 *   decrypt: (value: string) => string,
 *   loginBase?: string,
 *   graphBase?: string,
 *   fetchImpl?: typeof fetch,
 *   now?: () => number
 * }} deps
 */
export function createMicrosoft365Integration(db, deps) {
  const { encrypt, decrypt } = deps;
  const loginBase = (deps.loginBase || 'https://login.microsoftonline.com').replace(/\/+$/, '');
  const graphBase = (deps.graphBase || 'https://graph.microsoft.com/v1.0').replace(/\/+$/, '');
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;

  db.exec(`
    CREATE TABLE IF NOT EXISTS microsoft365_settings (
      office_id INTEGER PRIMARY KEY,
      client_id TEXT NOT NULL,
      tenant_id TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS microsoft365_accounts (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      client_id TEXT NOT NULL,
      tenant_id TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '',
      display_name TEXT NOT NULL DEFAULT '',
      refresh_token_cipher TEXT NOT NULL,
      connected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);

  /** Connexions en cours, en mémoire : perdues au redémarrage, il suffit de recommencer. */
  /** @type {Map<number, { deviceCode: string, clientId: string, tenantId: string, expiresAt: number }>} */
  const pendingDevice = new Map();
  /** @type {Map<string, { userId: number, verifier: string, redirectUri: string, clientId: string, tenantId: string, expiresAt: number }>} */
  const pendingRedirect = new Map();

  /** @param {string} url @param {Record<string, string>} form */
  async function postForm(url, form) {
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(form).toString()
      });
    } catch (error) {
      throw new Microsoft365Error('network', error instanceof Error ? error.message : '');
    }
    /** @type {any} */
    const body = await response.json().catch(() => ({}));
    return { ok: response.ok, body };
  }

  /** @param {number} officeId */
  function getSettings(officeId) {
    const row = db.prepare('SELECT client_id, tenant_id FROM microsoft365_settings WHERE office_id = ?').get(officeId);
    return row ? { clientId: String(row.client_id), tenantId: String(row.tenant_id) } : null;
  }

  /** @param {number} officeId @param {{ clientId: unknown, tenantId: unknown }} input */
  function saveSettings(officeId, input) {
    if (!String(input.clientId ?? '').trim()) {
      db.prepare('DELETE FROM microsoft365_settings WHERE office_id = ?').run(officeId);
      return null;
    }
    const clientId = normalizeClientId(input.clientId);
    const tenantId = normalizeTenantId(input.tenantId);
    db.prepare(
      `INSERT INTO microsoft365_settings (office_id, client_id, tenant_id, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(office_id) DO UPDATE SET client_id = excluded.client_id, tenant_id = excluded.tenant_id, updated_at = CURRENT_TIMESTAMP`
    ).run(officeId, clientId, tenantId);
    return { clientId, tenantId };
  }

  /** @param {number} officeId */
  function requireSettings(officeId) {
    const settings = getSettings(officeId);
    if (!settings) throw new Microsoft365Error('not_configured');
    return settings;
  }

  /** @param {number} userId */
  function getAccount(userId) {
    const row = db.prepare('SELECT email, display_name, connected_at FROM microsoft365_accounts WHERE user_id = ?').get(userId);
    return row ? { email: String(row.email), displayName: String(row.display_name), connectedAt: String(row.connected_at) } : null;
  }

  /** @param {number} userId */
  function disconnect(userId) {
    pendingDevice.delete(userId);
    return db.prepare('DELETE FROM microsoft365_accounts WHERE user_id = ?').run(userId).changes > 0;
  }

  /** @param {string} accessToken */
  async function fetchProfile(accessToken) {
    try {
      const response = await fetchImpl(`${graphBase}/me?$select=mail,userPrincipalName,displayName`, {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      /** @type {any} */
      const body = response.ok ? await response.json() : {};
      return { email: String(body.mail || body.userPrincipalName || ''), displayName: String(body.displayName || '') };
    } catch {
      return { email: '', displayName: '' };
    }
  }

  /** @param {number} userId @param {{ clientId: string, tenantId: string }} app @param {any} tokens */
  async function storeAccount(userId, app, tokens) {
    if (!tokens.refresh_token || !tokens.access_token) throw new Microsoft365Error('no_refresh_token');
    const profile = await fetchProfile(String(tokens.access_token));
    db.prepare(
      `INSERT INTO microsoft365_accounts (user_id, client_id, tenant_id, email, display_name, refresh_token_cipher, connected_at)
       VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(user_id) DO UPDATE SET client_id = excluded.client_id, tenant_id = excluded.tenant_id, email = excluded.email,
         display_name = excluded.display_name, refresh_token_cipher = excluded.refresh_token_cipher, connected_at = CURRENT_TIMESTAMP`
    ).run(userId, app.clientId, app.tenantId, profile.email, profile.displayName, encrypt(String(tokens.refresh_token)));
    return getAccount(userId);
  }

  /** Connexion par code : renvoie le code à saisir sur la page Microsoft. @param {number} userId @param {number} officeId */
  async function startDeviceFlow(userId, officeId) {
    const app = requireSettings(officeId);
    const { ok, body } = await postForm(`${loginBase}/${app.tenantId}/oauth2/v2.0/devicecode`, { client_id: app.clientId, scope: SCOPES });
    if (!ok || !body.device_code) throw new Microsoft365Error('microsoft_refused', String(body.error_description || body.error || ''));
    const expiresIn = Number(body.expires_in) || 900;
    pendingDevice.set(userId, { deviceCode: String(body.device_code), ...app, expiresAt: now() + expiresIn * 1000 });
    return {
      userCode: String(body.user_code),
      verificationUri: String(body.verification_uri || 'https://microsoft.com/devicelogin'),
      expiresIn,
      interval: Number(body.interval) || 5
    };
  }

  /** Un seul appel à Microsoft par interrogation : c'est le navigateur qui cadence. @param {number} userId */
  async function pollDeviceFlow(userId) {
    const pending = pendingDevice.get(userId);
    if (!pending || pending.expiresAt < now()) {
      pendingDevice.delete(userId);
      return { status: 'expired' };
    }
    const { ok, body } = await postForm(`${loginBase}/${pending.tenantId}/oauth2/v2.0/token`, {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      client_id: pending.clientId,
      device_code: pending.deviceCode
    });
    if (!ok) {
      if (body.error === 'authorization_pending' || body.error === 'slow_down') return { status: 'pending' };
      pendingDevice.delete(userId);
      if (body.error === 'expired_token') return { status: 'expired' };
      if (body.error === 'authorization_declined') return { status: 'declined' };
      throw new Microsoft365Error('microsoft_refused', String(body.error_description || body.error || ''));
    }
    pendingDevice.delete(userId);
    return { status: 'connected', account: await storeAccount(userId, pending, body) };
  }

  /** Connexion par redirection (PKCE). @param {number} userId @param {number} officeId @param {unknown} origin */
  function buildAuthorizeUrl(userId, officeId, origin) {
    const app = requireSettings(officeId);
    const redirectUri = `${normalizeRedirectOrigin(origin)}/api/integrations/microsoft365/callback`;
    for (const [key, value] of pendingRedirect) if (value.expiresAt < now()) pendingRedirect.delete(key);
    const state = crypto.randomBytes(24).toString('base64url');
    const verifier = crypto.randomBytes(48).toString('base64url');
    pendingRedirect.set(state, { userId, verifier, redirectUri, ...app, expiresAt: now() + PENDING_TTL_MS });
    const query = new URLSearchParams({
      client_id: app.clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      response_mode: 'query',
      scope: SCOPES,
      state,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      prompt: 'select_account'
    });
    return { url: `${loginBase}/${app.tenantId}/oauth2/v2.0/authorize?${query}`, redirectUri };
  }

  /** Le « state » est à usage unique et lié à l'utilisateur qui a lancé la connexion. @param {number} userId @param {unknown} state @param {unknown} code */
  async function completeAuthorization(userId, state, code) {
    const key = String(state ?? '');
    const pending = pendingRedirect.get(key);
    pendingRedirect.delete(key);
    if (!pending || pending.userId !== userId || pending.expiresAt < now() || !String(code ?? '')) {
      throw new Microsoft365Error('invalid_state');
    }
    const { ok, body } = await postForm(`${loginBase}/${pending.tenantId}/oauth2/v2.0/token`, {
      grant_type: 'authorization_code',
      client_id: pending.clientId,
      code: String(code),
      redirect_uri: pending.redirectUri,
      code_verifier: pending.verifier
    });
    if (!ok) throw new Microsoft365Error('microsoft_refused', String(body.error_description || body.error || ''));
    return storeAccount(userId, pending, body);
  }

  /** @param {number} userId */
  async function getAccessToken(userId) {
    const row = db.prepare('SELECT client_id, tenant_id, refresh_token_cipher FROM microsoft365_accounts WHERE user_id = ?').get(userId);
    if (!row) throw new Microsoft365Error('not_connected');
    const { ok, body } = await postForm(`${loginBase}/${row.tenant_id}/oauth2/v2.0/token`, {
      grant_type: 'refresh_token',
      client_id: String(row.client_id),
      refresh_token: decrypt(String(row.refresh_token_cipher)),
      scope: SCOPES
    });
    if (!ok || !body.access_token) {
      // Jeton révoqué ou expiré : la connexion est à refaire, inutile de la garder.
      if (body.error === 'invalid_grant' || body.error === 'interaction_required') {
        disconnect(userId);
        throw new Microsoft365Error('reconnect');
      }
      throw new Microsoft365Error('microsoft_refused', String(body.error_description || body.error || ''));
    }
    // Microsoft fait tourner les jetons de renouvellement : garder le dernier reçu.
    if (body.refresh_token) {
      db.prepare('UPDATE microsoft365_accounts SET refresh_token_cipher = ? WHERE user_id = ?').run(encrypt(String(body.refresh_token)), userId);
    }
    return String(body.access_token);
  }

  /**
   * @param {number} userId
   * @param {{ to: string, subject: string, body: string, html?: string, attachments: { fileName: string, mimeType: string, contentBase64: string }[] }} mail
   * @param {{ noCopy?: boolean }} [options] noCopy : rien dans « Éléments envoyés » (e-mails de l'application).
   */
  async function sendMail(userId, mail, options = {}) {
    const bytes = mail.attachments.reduce((sum, a) => sum + Math.floor((a.contentBase64.length * 3) / 4), 0);
    if (bytes > MAX_ATTACHMENTS_BYTES) throw new Microsoft365Error('too_large');
    const accessToken = await getAccessToken(userId);
    let response;
    try {
      response = await fetchImpl(`${graphBase}/me/sendMail`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: {
            subject: mail.subject,
            body: mail.html ? { contentType: 'HTML', content: mail.html } : { contentType: 'Text', content: mail.body },
            toRecipients: [{ emailAddress: { address: mail.to } }],
            attachments: mail.attachments.map((a) => ({
              '@odata.type': '#microsoft.graph.fileAttachment',
              name: a.fileName,
              contentType: a.mimeType,
              contentBytes: a.contentBase64
            }))
          },
          saveToSentItems: !options.noCopy
        })
      });
    } catch (error) {
      throw new Microsoft365Error('network', error instanceof Error ? error.message : '');
    }
    if (!response.ok) {
      /** @type {any} */
      const body = await response.json().catch(() => ({}));
      throw new Microsoft365Error('send_failed', String(body?.error?.message || `HTTP ${response.status}`));
    }
    return { from: getAccount(userId)?.email ?? '' };
  }

  return {
    getSettings, saveSettings, getAccount, disconnect,
    startDeviceFlow, pollDeviceFlow, buildAuthorizeUrl, completeAuthorization, sendMail
  };
}
