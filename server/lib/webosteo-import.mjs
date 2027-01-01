// Import WebOsteo : conversion d'une base WebOsteo (.bck ou .data/.sqlite) vers
// le schéma OsteoSoft, pour un cabinet cible. Remplacement atomique des données
// du cabinet dans une transaction unique.
//
// Extraction pure depuis server/index.mjs, comportement inchangé. La route HTTP
// (validation, décodage, extraction de l'archive, réponse et nettoyage) reste
// dans index.mjs et appelle importWebOsteoDatabase avec la base
// WebOsteo déjà ouverte. Les fonctions partagées (chiffrement, rétention,
// rattachement des cabinets, etc.) sont injectées.
//
// weoDb et db sont typés de façon lâche (any) : better-sqlite3 n'expose pas de types.

import crypto from 'node:crypto';
import argon2 from 'argon2';
import { DEFAULT_GROUP_CONSULTATIONS_BY_YEAR_FROM } from './agenda.mjs';
import { parseOfficeConsultationProfiles, normalizeOfficeConsultationProfiles, UNDECIPHERED_NAME, DELETED_PATIENTS_HOLDER_NAME, splitPatientName, antecedentSortKeyOrZero } from './patients.mjs';

/** @typedef {any} Db */

// Champ WebOsteo normalisé en chaîne (jamais null/undefined).
/** @param {any} val */
function str(val) { return String(val ?? '').trim(); }

// Champ WebOsteo normalisé en nombre fini (0 par défaut).
/** @param {any} val */
function num(val) { const n = Number(val); return Number.isFinite(n) ? n : 0; }

// Heure par défaut appliquée à une date sans heure (YYYYMMDD).
const DEFAULT_TIME_FOR_DATE_ONLY = '08:00:00';

/**
 * Convertit une date WebOsteo YYYYMMDD en YYYY-MM-DD. Renvoie null si invalide.
 * @param {any} raw
 * @returns {string|null}
 */
export function parseWeoDate(raw) {
  const s = str(raw);
  if (s.length === 8 && /^\d{8}$/.test(s)) {
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  }
  return null;
}

/**
 * Date d'un antécédent WebOsteo au format d'OsteoSoft, même partielle : AAAAMMJJ, AAAAMM ou AAAA,
 * avec ou sans séparateur, un mois ou un jour à 00 valant « inconnu ».
 * @param {any} raw
 * @returns {{ precision: 'date'|'month'|'year', display: string, unread: string }} unread : texte non vide qu'on n'a pas su lire
 */
export function parseWeoAntecedentDate(raw) {
  const s = str(raw);
  const none = { precision: /** @type {const} */ ('date'), display: '', unread: '' };
  if (!s || /^[0\s:/.T-]+$/.test(s)) return none;
  const french = /^(?:(\d{1,2})[/.-])?(\d{1,2})[/.-](\d{4})$/.exec(s);
  const iso = /^(\d{4})(?:[/.-]?(\d{2})(?:[/.-]?(\d{2})(?:[T ]?\d{2}:?\d{2}.*)?)?)?$/.exec(s);
  const [year, month, day] = (french ? [french[3], french[2], french[1]] : iso ? iso.slice(1, 4) : []).map((v) => Number(v ?? 0));
  if (!year || year < 1800 || year > 2999 || month > 12 || day > 31) return { ...none, unread: s };
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  if (!month) return { ...none, precision: 'year', display: String(year) };
  if (!day) return { ...none, precision: 'month', display: `${pad(month)}/${year}` };
  return { ...none, display: `${pad(day)}/${pad(month)}/${year}` };
}

export const WEO_DEFAULT_TIME_ZONE = 'Europe/Paris';

/**
 * Fuseau horaire réglé dans WebOsteo (config « agenda_timezone », ex. « Europe/Paris »).
 * Absent ou inconnu : Paris, le réglage par défaut de WebOsteo.
 * @param {any} weoDb
 * @returns {string}
 */
export function readWeoTimeZone(weoDb) {
  try {
    const zone = str(/** @type {any} */ (weoDb.prepare("SELECT valeur FROM config WHERE nom = 'agenda_timezone'").get())?.valeur);
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return zone || WEO_DEFAULT_TIME_ZONE;
  } catch {
    return WEO_DEFAULT_TIME_ZONE;
  }
}

/**
 * WebOsteo enregistre l'heure locale du cabinet : « 10:00 » noté en Z par parseWeoDateTime devient
 * la vraie heure UTC (à Paris 08:00Z en été, 09:00Z en hiver), comme le reste d'OsteoSoft l'enregistre.
 * @param {string} localIso heure locale notée en Z
 * @param {string} [timeZone] fuseau réglé dans WebOsteo (readWeoTimeZone)
 * @returns {string}
 */
export function weoLocalTimeToUtc(localIso, timeZone = WEO_DEFAULT_TIME_ZONE) {
  const local = Date.parse(localIso);
  const clock = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  });
  /** Écart fuseau − UTC, en ms, à l'instant `ms`. @param {number} ms */
  const offsetAt = (ms) => {
    const p = Object.fromEntries(clock.formatToParts(ms).map(({ type, value }) => [type, Number(value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(ms / 60000) * 60000;
  };
  // Deux passes : l'écart se lit à l'instant UTC visé, qui peut tomber de l'autre côté d'un changement d'heure.
  return new Date(local - offsetAt(local - offsetAt(local))).toISOString();
}

/**
 * Convertit un horodatage WebOsteo YYYYMMDDHHmm (ou YYYYMMDD) en ISO 8601, heure locale du cabinet notée en Z
 * (passer par weoLocalTimeToUtc avant d'enregistrer). Renvoie null si invalide.
 * @param {any} raw
 * @returns {string|null}
 */
export function parseWeoDateTime(raw) {
  const s = str(raw);
  if (s.length >= 12 && /^\d{12}/.test(s)) {
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:00.000Z`;
  }
  if (s.length === 8 && /^\d{8}$/.test(s)) {
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${DEFAULT_TIME_FOR_DATE_ONLY}.000Z`;
  }
  return null;
}

/**
 * Déroule une récurrence WebOsteo (RRULE iCalendar : FREQ, INTERVAL, BYDAY, UNTIL, COUNT)
 * en dates de début, la première comprise. Sans fin déclarée, la série s'arrête après deux ans.
 * @param {string} startIso début de la première occurrence (ISO, heure locale notée en Z)
 * @param {any} rrule
 * @returns {string[]}
 */
export function expandWeoRecurrence(startIso, rrule) {
  const rule = Object.fromEntries(str(rrule).toUpperCase().split(';').map((part) => part.split('=')).filter((kv) => kv.length === 2));
  const step = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' }[/** @type {string} */ (rule.FREQ)];
  const start = new Date(startIso);
  if (!step || Number.isNaN(start.getTime())) return [startIso];
  const interval = Math.max(1, Number.parseInt(rule.INTERVAL, 10) || 1);
  const until = /^\d{8}/.test(rule.UNTIL ?? '')
    ? new Date(`${rule.UNTIL.slice(0, 4)}-${rule.UNTIL.slice(4, 6)}-${rule.UNTIL.slice(6, 8)}T${rule.UNTIL.length >= 15 ? `${rule.UNTIL.slice(9, 11)}:${rule.UNTIL.slice(11, 13)}` : '23:59'}:59.000Z`)
    : new Date(Date.UTC(start.getUTCFullYear() + 2, start.getUTCMonth(), start.getUTCDate()));
  const count = Number.parseInt(rule.COUNT, 10) || 1000; // garde-fou : jamais plus de 1000 occurrences
  const weekdays = step === 'week' && rule.BYDAY ? rule.BYDAY.split(',').map((/** @type {string} */ d) => ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'].indexOf(d)) : null;
  const out = [];
  for (let n = 0; out.length < Math.min(count, 1000); n += 1) {
    const d = new Date(start);
    if (step === 'day' || weekdays) d.setUTCDate(d.getUTCDate() + n * (weekdays ? 1 : interval));
    else if (step === 'week') d.setUTCDate(d.getUTCDate() + 7 * n * interval);
    else if (step === 'month') d.setUTCMonth(d.getUTCMonth() + n * interval);
    else d.setUTCFullYear(d.getUTCFullYear() + n * interval);
    if (d > until) break;
    // BYDAY : jour par jour, en ne gardant que les jours cochés des semaines retenues par INTERVAL.
    if (weekdays && (!weekdays.includes(d.getUTCDay()) || Math.floor((n + start.getUTCDay()) / 7) % interval !== 0)) continue;
    out.push(d.toISOString());
  }
  return out.length ? out : [startIso];
}

/**
 * Traduit le statut marital WebOsteo vers le vocabulaire OsteoSoft.
 * @param {any} raw
 * @returns {string}
 */
export function mapMaritalStatus(raw) {
  const v = str(raw).toLowerCase();
  // WebOsteo range « celibat », « mariage », « pacs », « divorce », « veuvage » (et « couple », sans équivalent).
  if (v === 'c' || v === 'cel' || v === 'celibataire' || v === 'celibat') return 'Celibataire';
  if (v === 'm' || v === 'marie' || v === 'married' || v === 'mariage') return 'Marie(e)';
  if (v === 'p' || v === 'pacs' || v === 'pacse') return 'Pacse(e)';
  if (v === 'd' || v === 'div' || v === 'divorce') return 'Divorce(e)';
  if (v === 'v' || v === 'veuf' || v === 'veuve' || v === 'veuvage') return 'Veuf(ve)';
  return 'Non renseigne';
}

const HTML_ENTITIES = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", eacute: 'é', egrave: 'è', ecirc: 'ê', euml: 'ë',
  agrave: 'à', acirc: 'â', ccedil: 'ç', icirc: 'î', iuml: 'ï', ocirc: 'ô', ugrave: 'ù', ucirc: 'û', uuml: 'ü',
  Eacute: 'É', Egrave: 'È', Agrave: 'À', Ccedil: 'Ç', oelig: 'œ', rsquo: '’', lsquo: '‘', laquo: '«', raquo: '»',
  hellip: '…', deg: '°', euro: '€', ndash: '–', mdash: '—'
};

/**
 * Texte d'un champ WebOsteo saisi dans un éditeur HTML, pour un champ OsteoSoft en texte simple :
 * <br>, fins de paragraphe et de bloc deviennent des retours à la ligne, les balises disparaissent,
 * les entités (&nbsp;, &eacute;, &#39;…) sont décodées.
 * @param {any} raw
 * @returns {string}
 */
export function weoHtmlToText(raw) {
  return str(raw)
    .replace(/<br\s*\/?>|<\/(?:p|div|li)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name) => {
      if (name[0] === '#') return String.fromCodePoint(name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1)));
      return HTML_ENTITIES[/** @type {keyof typeof HTML_ENTITIES} */ (name)] ?? entity;
    })
    .split('\n').map((line) => line.replace(/[ \t ]+/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Range les remarques sur les antécédents dans leur champ, sur une fiche déjà importée. Avant la
 * rc.59, l'import les mettait en tête des remarques générales : le bloc y est retiré s'il est resté
 * tel quel. S'il a été retouché à la main, les remarques générales ne bougent pas (mieux vaut un
 * texte en double qu'un texte perdu).
 * @param {any} notes fiche déchiffrée, modifiée sur place
 * @param {string} imported texte de WebOsteo (weoHtmlToText)
 * @returns {boolean} vrai si la fiche a changé
 */
export function placeAntecedentRemarks(notes, imported) {
  const linesOf = (/** @type {any} */ text) => str(text).split('\n').map((line) => line.trim());
  const wanted = linesOf(imported).filter(Boolean);
  const current = str(notes.antecedentRemarks);
  const known = new Set(linesOf(current));
  const missing = wanted.filter((line) => !known.has(line));
  if (!missing.length) return false;
  notes.antecedentRemarks = current ? [current, ...missing].join('\n') : imported;

  // Comparaison sans les lignes vides : un ancien « compléter » les avait retirées.
  const general = str(notes.generalRemarks).split('\n');
  const filled = general.map((line, index) => ({ line: line.trim(), index })).filter(({ line }) => line);
  const start = filled.findIndex((_, i) => wanted.every((line, k) => filled[i + k]?.line === line));
  if (start >= 0) {
    general.splice(filled[start].index, filled[start + wanted.length - 1].index - filled[start].index + 1);
    notes.generalRemarks = general.join('\n').trim();
  }
  return true;
}

/**
 * Traduit le sexe WebOsteo vers le vocabulaire OsteoSoft.
 * @param {any} raw
 * @returns {string}
 */
export function mapSex(raw) {
  const v = str(raw).toLowerCase();
  if (v === 'f') return 'F';
  if (v === 'm') return 'M';
  return 'Non renseigne';
}

/**
 * Sépare un libellé « NOM [NOM2…] Prénom » (agenda ou nom de payeur) en nom et
 * prénom. Le nom est la suite de mots EN MAJUSCULES de tête ; le reste est le
 * prénom. Renvoie null si le format ne permet pas de distinguer les deux.
 * @param {any} raw
 * @returns {{ nom: string, prenom: string } | null}
 */
export function splitWeoDisplayName(raw) {
  const mainPart = str(raw).split(' - ')[0].trim();
  const tokens = mainPart.split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return null;
  const nomTokens = [];
  let i = 0;
  while (i < tokens.length && /^[A-ZÀÂÄÉÈÊËÎÏÔÖÙÛÜÆŒÇ\-']+$/.test(tokens[i])) {
    nomTokens.push(tokens[i]);
    i++;
  }
  if (nomTokens.length === 0 || i >= tokens.length) return null;
  const nom = nomTokens.join(' ');
  const prenom = tokens.slice(i).join(' ');
  if (!nom || !prenom) return null;
  return { nom, prenom };
}

/**
 * Décompose une adresse postale française libre (instantané paiement WebOsteo)
 * en rue / code postal / ville. Cherche un code postal à 5 chiffres : ce qui
 * précède est la rue, ce qui suit est la ville. Sans code postal, tout va dans
 * la rue. Les retours à la ligne sont aplatis.
 * @param {any} raw
 * @returns {{ address1: string, postalCode: string, city: string }}
 */
export function parseWeoAddress(raw) {
  const flat = str(raw).replace(/\s*\n\s*/g, ' ').replace(/\s+/g, ' ').trim();
  if (!flat) return { address1: '', postalCode: '', city: '' };
  const m = flat.match(/\b(\d{5})\b/);
  if (!m) return { address1: flat, postalCode: '', city: '' };
  const postalCode = m[1];
  const before = flat.slice(0, m.index).replace(/[,\s]+$/, '').trim();
  const after = flat.slice((m.index ?? 0) + postalCode.length).replace(/^[,\s]+/, '').trim();
  return { address1: before, postalCode, city: after };
}

// Fiches qu'un remplacement efface (leurs documents partent en cascade) : celles du cabinet, sauf
// si un autre cabinet les utilise aussi.
const REPLACED_PATIENTS_SQL = `office_id = @officeId AND id NOT IN (
  SELECT patient_id FROM consultations WHERE office_id IS NOT @officeId
  UNION SELECT patient_id FROM appointments WHERE office_id IS NOT @officeId
  UNION SELECT patient_id FROM invoices WHERE office_id IS NOT @officeId
  UNION SELECT patient_id FROM patient_documents WHERE office_id <> @officeId
  UNION SELECT patient_id FROM patient_payment_credits WHERE office_id <> @officeId)`;

/**
 * Crée l'opération d'import WebOsteo liée à la base OsteoSoft.
 * @param {Db} db
 * @param {{
 *   encryptSensitiveField: (value: any) => any,
 *   decryptSensitiveField: (value: any) => any,
 *   resolveUserIdFromPractitionerText: (text: any) => any,
 *   parseImportedNullableNumber: (value: any) => any,
 *   linkPatients: (a: number, b: number, relation?: unknown) => boolean,
 *   updatePatientRetentionFields: (patientId: any, consultationDateIso: any) => any,
 *   computePatientRetentionDateIso: (birthDateIso: any) => any,
 *   syncUserOffices: (userId: any, officeIds: any) => any,
 *   storeAntecedentTypes: (labels: any) => any,
 *   replaceConsultationSections: (consultationId: any, sections: any) => any,
 *   findOrCreatePrivatePlaceholderPatient?: (officeId: any) => any,
 *   addPrimaryDoctorToDirectory?: (name: any, officeId: any, userId?: any) => any,
 *   CURRENT_CONSENT_FORM_VERSION: string
 * }} deps
 */
export function createWebOsteoImport(db, {
  encryptSensitiveField,
  decryptSensitiveField,
  resolveUserIdFromPractitionerText,
  parseImportedNullableNumber,
  linkPatients,
  updatePatientRetentionFields,
  computePatientRetentionDateIso,
  syncUserOffices,
  storeAntecedentTypes,
  replaceConsultationSections,
  findOrCreatePrivatePlaceholderPatient,
  addPrimaryDoctorToDirectory = () => null,
  CURRENT_CONSENT_FORM_VERSION
}) {
  /**
   * Importe une base WebOsteo déjà ouverte dans le cabinet cible. Renvoie le
   * décompte des entités importées, les erreurs non bloquantes et les mots de
   * passe temporaires générés pour les utilisateurs importés.
   * `patientListing` (optionnel) : rapprocheur issu de l'export « liste patients »
   * WebOsteo (server/lib/webosteo-listing.mjs) ou de la base déchiffrée
   * (server/lib/webosteo-clear-database.mjs). Quand il est fourni, l'identite
   * en clair (nom, telephones, email, adresse, code postal, ville, n. securite
   * sociale) provient de l'export, car ces champs sont CHIFFRES dans la base.
   * `mode` : « replace » (défaut) efface les données du cabinet puis importe ; « complete »
   * n'efface rien, ajoute ce qui manque (retrouvé par nom + naissance, date, numéro, montant)
   * et remplit seulement les champs vides des fiches existantes.
   * @param {{ weoDb: Db, officeId: number, userId: number, weoDocumentFiles: Map<string, { base64: string, mimeType: string, sizeBytes: number }>, patientListing?: { match: (p: any) => any, candidates?: (p: any) => any[], stats: any } | null, mode?: 'replace' | 'complete' }} params
   */
  async function importWebOsteoDatabase({ weoDb, officeId, userId, weoDocumentFiles, patientListing = null, mode = 'replace' }) {
    const completing = mode === 'complete';
    // Les heures WebOsteo sont celles du cabinet, dans le fuseau réglé dans WebOsteo.
    const weoTimeZone = readWeoTimeZone(weoDb);
    // Longueur du texte clair d'origine d'un champ chiffre WebOsteo : le
    // chiffrement produit 2 octets par octet UTF-8 du clair.
    /** @param {any} v */
    const encLen = (v) => { try { return Math.round(Buffer.from(str(v), 'base64').length / 2); } catch { return 0; } };
    // Helpers de conversion (str, num, parseWeoDate, parseWeoDateTime,
    // mapMaritalStatus, mapSex) : fonctions pures définies au niveau module.

    // Build name recovery map from agenda.libelle for each patient
    function buildNameRecoveryMap() {
      const map = new Map(); // patientId -> { nom, prenom }
      try {
        const agendaRows = weoDb.prepare('SELECT patient, libelle FROM agenda WHERE patient IS NOT NULL AND libelle IS NOT NULL AND libelle != \'\'').all();
        for (const row of agendaRows) {
          const pid = str(row.patient);
          if (!pid || map.has(pid)) continue;
          // Pattern: "NOM [NOM2...] Prenom [- comment]" where NOM is all-uppercase
          // Première ligne seulement : « NOM Prénom<br>06… », le téléphone n'est pas un prénom.
          const parsed = splitWeoDisplayName(weoHtmlToText(row.libelle).split('\n')[0].split('PATIENT SUPPRIME')[0]);
          if (parsed) map.set(pid, parsed);
        }
      } catch { /* ignore */ }
      return map;
    }

    const nameRecovery = buildNameRecoveryMap();

    // Build a recovery map from the payment snapshots stored IN CLEAR on each
    // consultation (paiement_nom / paiement_adresse / paiement_secu). WebOsteo
    // ciphers the patient table's identity columns, but copies the name, address
    // and social-security number in clear onto the consultation at billing time.
    // These snapshots are a fallback source when the « liste patients » export is
    // missing or does not match, so fewer patients import as « [Non dechiffre] »
    // or with an empty address. The most recent non-empty value wins.
    function buildPaymentRecoveryMap() {
      const map = new Map(); // patientId -> { nom?, prenom?, adresse?, secu? }
      try {
        const rows = weoDb.prepare(
          "SELECT patient, paiement_nom, paiement_adresse, paiement_secu, COALESCE(NULLIF(date_consult,''), NULLIF(created,''), '') AS ordre "
          + "FROM consultation WHERE patient IS NOT NULL AND patient != '' "
          + "AND (paiement_nom != '' OR paiement_adresse != '' OR paiement_secu != '') "
          + 'ORDER BY ordre ASC'
        ).all();
        for (const row of rows) {
          const pid = str(row.patient);
          if (!pid) continue;
          const entry = map.get(pid) || {};
          const nom = splitWeoDisplayName(str(row.paiement_nom));
          if (nom) { entry.nom = nom.nom; entry.prenom = nom.prenom; }
          const adresse = str(row.paiement_adresse);
          if (adresse) entry.adresse = adresse;
          const secu = str(row.paiement_secu);
          if (secu) entry.secu = secu;
          map.set(pid, entry);
        }
      } catch { /* ignore */ }
      return map;
    }

    const paymentRecovery = buildPaymentRecoveryMap();

    // Fiches de facturation (table personne) : numéros de sécurité sociale et de mutuelle
    // en clair, une fiche par facture. La valeur non vide la plus récente l'emporte.
    const billingCards = new Map(); // WebOsteo patient.id -> { secu?, mutuelle? }
    try {
      const rows = weoDb.prepare(
        "SELECT id_entite, numero_secu, numero_mutuelle FROM personne WHERE type_entite = 'patient' "
        + "AND (COALESCE(numero_secu, '') != '' OR COALESCE(numero_mutuelle, '') != '') "
        + "ORDER BY COALESCE(NULLIF(updated, ''), NULLIF(created, ''), '') ASC"
      ).all();
      for (const /** @type {any} */ row of rows) {
        const entry = billingCards.get(str(row.id_entite)) || {};
        if (str(row.numero_secu)) entry.secu = str(row.numero_secu);
        if (str(row.numero_mutuelle)) entry.mutuelle = str(row.numero_mutuelle);
        billingCards.set(str(row.id_entite), entry);
      }
    } catch { /* table ou colonnes absentes : ignoré */ }

    /** @type {Array<{ entity: string, message: string }>} */
    const errors = [];
    /** @type {Record<string, string>} */
    const tempPasswords = {};
    const userLoginToUsername = new Map(); // WebOsteo login -> OsteoSoft username
    const weoPatientIdToOsteoId = new Map(); // WebOsteo patient.id -> OsteoSoft patients.id
    const weoConsultationIdToOsteoId = new Map(); // WebOsteo consultation.id -> OsteoSoft consultations.id
    const weoPaymentIdToOsteoInvoicePaymentId = new Map(); // WebOsteo paiement.id -> OsteoSoft invoice_payments.id

    let importedUsers = 0;
    let importedPatients = 0;
    // Patients créés sans nom de famille lisible, à compléter à la main après l'import.
    let undecipheredPatients = 0;
    // Patients supprimés dans WebOsteo dont des éléments sont rangés sur la fiche des patients supprimés.
    let orphanGroupCount = 0;
    let importedConsultations = 0;
    let importedAppointments = 0;
    let importedInvoices = 0;
    let importedContacts = 0;
    let importedDeposits = 0;
    let importedExpenses = 0;
    let importedSettings = 0;
    let importedDocuments = 0;
    let updatedRelatedPeople = 0;
    let updatedPatients = 0;

    // ---- Pré-calcul des mots de passe utilisateurs (async, avant la transaction) ----
    // argon2.hash is async and cannot run inside a synchronous better-sqlite3 transaction,
    // so we compute all password hashes up-front before entering the transaction.
    let weoUsers = [];
    try { weoUsers = weoDb.prepare('SELECT * FROM utilisateur').all(); } catch { /* table may not exist */ }

    let weoCourriers = [];
    try { weoCourriers = weoDb.prepare('SELECT * FROM courrier_entrant').all(); } catch { /* table may not exist */ }

    // WebOsteo range un code pays (« FR ») : OsteoSoft affiche un nom, pris dans la liste des pays de WebOsteo.
    const countryLabels = new Map();
    try {
      for (const /** @type {any} */ row of weoDb.prepare('SELECT id, label FROM pays').all()) countryLabels.set(str(row.id).toUpperCase(), str(row.label));
    } catch { /* table absente : le code est gardé tel quel */ }
    const countryName = (/** @type {any} */ code) => countryLabels.get(str(code).toUpperCase()) || str(code) || 'France';
    // Préférences du praticien : un champ déjà rempli dans OsteoSoft est conservé.
    const fillUserPreferences = db.prepare(
      `UPDATE users SET
         bank_name_cipher = CASE WHEN bank_name_cipher = '' THEN ? ELSE bank_name_cipher END,
         iban_cipher = CASE WHEN iban_cipher = '' THEN ? ELSE iban_cipher END,
         letter_footer = CASE WHEN letter_footer = '' THEN ? ELSE letter_footer END,
         name_suffix_text = CASE WHEN name_suffix_text = '' THEN ? ELSE name_suffix_text END,
         signature_text = CASE WHEN signature_text = '' THEN ? ELSE signature_text END,
         default_service = CASE WHEN default_service IN ('', 'Aucune prestation') AND ? <> '' THEN ? ELSE default_service END,
         country = CASE WHEN upper(country) = upper(?) THEN ? ELSE country END
       WHERE id = ?`
    );
    // Compte d'un identifiant WebOsteo, seulement s'il est rattaché au cabinet cible (ou créé par cet
    // import, qui l'y rattache) : un fichier fabriqué ne doit rien écrire dans le compte, ni attribuer
    // de remise ou de dépense, à une personne d'un autre cabinet.
    const officeUserByLogin = db.prepare(
      `SELECT id FROM users
       WHERE username = ?
         AND (id IN (SELECT user_id FROM user_offices WHERE office_id = ?)
           OR id IN (SELECT user_id FROM office_user_delegations WHERE office_id = ?))`
    );
    const findOfficeUser = (/** @type {string} */ login) => (login ? officeUserByLogin.get(login, officeId, officeId) : null) ?? null;
    // Bénéficiaire d'une rétrocession : WebOsteo écrit un identifiant de connexion, ou un nom. Mêmes règles que
    // la saisie dans OsteoSoft : un compte du cabinet cible. Deux homonymes : personne, plutôt qu'au hasard.
    const officeUserNames = db.prepare(
      `SELECT id, first_name, last_name FROM users
       WHERE id IN (SELECT user_id FROM user_offices WHERE office_id = ?)
          OR id IN (SELECT user_id FROM office_user_delegations WHERE office_id = ?)`
    );
    const nameKey = (/** @type {any} */ value) => str(value).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
    /** @returns {number | null} */
    const findRetroRecipient = (/** @type {any} */ value) => {
      const key = nameKey(value);
      if (!key) return null;
      const byLogin = findOfficeUser(str(value));
      if (byLogin) return Number(byLogin.id);
      const named = officeUserNames.all(officeId, officeId).filter((/** @type {any} */ u) =>
        [`${u.first_name} ${u.last_name}`, `${u.last_name} ${u.first_name}`].some((name) => nameKey(name) === key));
      return named.length === 1 ? Number(named[0].id) : null;
    };
    // Signature : image du dossier signature/ de l'archive, rangée comme OsteoSoft le fait (data URL).
    const signatureDataUrl = (/** @type {any} */ wu) => {
      const file = weoDocumentFiles?.get(`signature/${str(wu.signature_url).split('/').pop()}`);
      return file && file.mimeType.startsWith('image/') ? `data:${file.mimeType};base64,${file.base64}` : '';
    };
    // Prestation par défaut : WebOsteo range l'identifiant d'une prestation, OsteoSoft son libellé.
    const defaultServiceLabel = (/** @type {any} */ wu) => {
      try {
        const row = /** @type {any} */ (weoDb.prepare('SELECT libelle FROM prestation WHERE id = ?').get(str(wu.prestations_defaut).split(',')[0].trim()));
        return str(row?.libelle).slice(0, 200);
      } catch { return ''; }
    };
    const applyUserPreferences = (/** @type {any} */ wu, /** @type {number} */ userId) => fillUserPreferences.run(
      str(wu.rib_banque) ? encryptSensitiveField(str(wu.rib_banque)) : '',
      str(wu.rib_compte) ? encryptSensitiveField(str(wu.rib_compte)) : '',
      str(wu.footer),
      str(wu.texte_after_nom),
      signatureDataUrl(wu),
      defaultServiceLabel(wu), defaultServiceLabel(wu),
      str(wu.pays), countryName(wu.pays),
      userId
    );
    const agendaViews = { mois: 'Mois', semaine: 'Semaine', '3jours': '3 jours', jour: 'Jour' };
    /** @type {number[]} comptes créés par cet import : eux seuls reçoivent les réglages d'affichage de WebOsteo */
    const createdUserIds = [];

    // userPreparedData: Map<login, { hash, tempPassword, isActive, retro }>
    const userPreparedData = new Map();
    for (const wu of weoUsers) {
      const username = str(wu.login);
      if (!username) continue;
      try {
        const tempPassword = crypto.randomBytes(8).toString('hex');
        const hash = await argon2.hash(tempPassword, {
          type: argon2.argon2id,
          memoryCost: 2 ** 16,
          timeCost: 3,
          parallelism: 1
        });
        // Support multiple WebOsteo field names for active status:
        // - 'enabled': 'oui'/'non' or '1'/'0'
        // - 'actif': '1'/'0' or 'true'/'false'
        const rawActive = wu.actif ?? wu.enabled ?? wu.is_active ?? wu.statut ?? null;
        const rawActiveStr = str(rawActive).toLowerCase();
        const isActive = (rawActiveStr === '0' || rawActiveStr === 'non' || rawActiveStr === 'false' || rawActiveStr === 'inactif') ? 0 : 1;
        const retro = num(wu.retro_defaut);
        userPreparedData.set(username, { hash, tempPassword, isActive, retro });
      } catch (err) {
        errors.push({ entity: 'utilisateur', message: `Login ${username}: ${err instanceof Error ? err.message : 'Erreur'}` });
      }
    }

    // ---- Import principal dans une transaction atomique ----
    // All deletions and ALL insertions are wrapped in a single transaction so that
    // a crash or error mid-import never leaves the office in a partially-empty state.
    // Deletion order respects FK constraints (foreign_keys = ON):
    //   appointments and consultations reference patient_id without ON DELETE CASCADE,
    //   so they must be deleted before patients.
    //   invoice_line_items, invoice_payments and patient_payment_credit_allocations
    //   cascade from invoices/credits respectively.
    //   patient_antecedents, patient_documents and patient_payment_credits cascade from patients.
    db.transaction(() => {
      // ---- Remplacement des données du cabinet cible (pas en mode « compléter ») ----
      if (!completing) {
      db.prepare('DELETE FROM appointments WHERE office_id = ?').run(officeId);
      // Tout l'agenda du cabinet est remplacé : ses rendez-vous Doctolib pourront être repris à nouveau.
      db.prepare('DELETE FROM doctolib_appointment_links WHERE office_id = ?').run(officeId);
      db.prepare('DELETE FROM doctolib_absence_slots WHERE office_id = ?').run(officeId);
      db.prepare(
        "DELETE FROM accounting_operation_meta WHERE source_type = 'invoice' AND source_id IN (SELECT id FROM invoices WHERE office_id = ?)"
      ).run(officeId);
      db.prepare('DELETE FROM invoices WHERE office_id = ?').run(officeId);
      db.prepare('DELETE FROM patient_payment_credits WHERE office_id = ?').run(officeId);
      db.prepare('DELETE FROM consultations WHERE office_id = ?').run(officeId);
      // Une fiche qui porte aussi une séance, un rendez-vous, une facture, un document ou un avoir d'un autre
      // cabinet est gardée : l'effacer échouait (clé étrangère) ou emportait en cascade les documents et avoirs
      // de cet autre cabinet. Elle est retrouvée plus bas par son numéro WebOsteo et reçoit à nouveau les
      // séances de ce cabinet ; ses documents WebOsteo ne sont pas doublés (document_ref unique).
      db.prepare(`DELETE FROM patients WHERE ${REPLACED_PATIENTS_SQL}`).run({ officeId });
      db.prepare('DELETE FROM directory_contacts WHERE office_id = ?').run(officeId);
      // Les remises bancaires du cabinet sont aussi remplacées, sinon un second
      // import créerait des doublons (elles n'ont ni identifiant source ni upsert).
      // Les accounting_deposit_items disparaissent par cascade (ON DELETE CASCADE).
      db.prepare('DELETE FROM accounting_deposits WHERE office_id = ?').run(officeId);
      // Même raison pour les dépenses : pas d'identifiant source, donc remplacement.
      db.prepare('DELETE FROM accounting_expenses WHERE office_id = ?').run(officeId);
      }

    // ---- Utilisateurs ----
    for (const wu of weoUsers) {
      try {
        const username = str(wu.login);
        if (!username) continue;
        const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
        if (existing) {
          if (findOfficeUser(username)) {
            applyUserPreferences(wu, Number(existing.id));
          } else {
            errors.push({ entity: 'utilisateur', message: `Login ${username}: compte d'un autre cabinet, ses réglages (IBAN, signature, pied de lettre) ne sont pas repris.` });
          }
          userLoginToUsername.set(username, username);
          continue;
        }

        const prepared = userPreparedData.get(username);
        if (!prepared) continue; // hash failed earlier, already recorded in errors

        // Webosteo users always receive a practitioner role at the application level.
        // Their access rights are scoped to the target office through office_user_delegations,
        // not through the application-level 'admin' role.
        const role = 'practitioner';

        const inserted = db.prepare(
          `INSERT INTO users (username, password_hash, role, is_active, profile_id, office_id, last_name, first_name, email, mobile_phone, country, siret, adeli_code, rpps_code, ape_naf_code, color_hex, retrocession_percent, must_change_password)
           VALUES (?, ?, ?, ?, 'cabinet-member', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
        ).run(
          username,
          prepared.hash,
          role,
          prepared.isActive,
          officeId,
          str(wu.nom).slice(0, 100),
          str(wu.prenom).slice(0, 100),
          str(wu.email).slice(0, 150),
          str(wu.telephone1).slice(0, 50),
          str(wu.pays) || 'France',
          str(wu.siret).slice(0, 30),
          str(wu.adeli).slice(0, 40),
          str(wu.rpps).slice(0, 40),
          str(wu.ape).slice(0, 40),
          str(wu.couleur) || '#4d92d1',
          prepared.retro
        );

        const newUserId = Number(inserted.lastInsertRowid);

        // Grant the user access to the target office at cabinet level only.
        syncUserOffices(newUserId, [officeId]);
        db.prepare(
          `INSERT OR REPLACE INTO office_user_delegations (office_id, user_id, profile_id) VALUES (?, ?, 'cabinet-member')`
        ).run(officeId, newUserId);

        createdUserIds.push(newUserId);
        applyUserPreferences(wu, newUserId);
        // La vue de l'agenda n'est reprise qu'à la création du compte : ensuite, c'est le choix de l'utilisateur.
        const agendaView = agendaViews[/** @type {keyof typeof agendaViews} */ (str(wu.agenda_vue).toLowerCase())];
        if (agendaView) db.prepare('UPDATE users SET default_agenda_view = ? WHERE id = ?').run(agendaView, newUserId);

        tempPasswords[username] = prepared.tempPassword;
        userLoginToUsername.set(username, username);
        importedUsers += 1;
      } catch (err) {
        errors.push({ entity: 'utilisateur', message: `Login ${str(wu.login)}: ${err instanceof Error ? err.message : 'Erreur'}` });
      }
    }

    // Bénéficiaire habituel, une fois tous les comptes créés (il peut suivre le praticien dans la liste).
    // Un bénéficiaire déjà choisi dans OsteoSoft, ou un taux remis à zéro, est conservé.
    const retroWithoutRecipient = db.prepare(
      `SELECT id FROM users WHERE id = ? AND retrocession_percent > 0 AND retrocession_user_id IS NULL AND retrocession_recipient = ''`
    );
    const setRetroRecipient = db.prepare(
      `UPDATE users SET retrocession_user_id = @recipientId,
         retrocession_recipient = COALESCE((SELECT trim(r.first_name || ' ' || r.last_name) FROM users r WHERE r.id = @recipientId), '')
       WHERE id = @userId`
    );
    for (const wu of weoUsers) {
      const owner = num(wu.retro_defaut) > 0 ? findOfficeUser(str(wu.login)) : null;
      if (!owner || !retroWithoutRecipient.get(owner.id)) continue;
      const recipientId = findRetroRecipient(wu.retro_destinataire);
      if (recipientId != null && recipientId !== Number(owner.id)) {
        setRetroRecipient.run({ recipientId, userId: owner.id });
      } else {
        errors.push({ entity: 'utilisateur', message: `Login ${str(wu.login)}: bénéficiaire de la rétrocession introuvable, à choisir sur sa fiche.` });
      }
    }

    // ---- Patients ----
    /** @type {Set<string>} */
    const primaryDoctors = new Set(); // ajoutés au répertoire après les contacts WebOsteo
    let weoPatients = [];
    try { weoPatients = weoDb.prepare('SELECT * FROM patient').all(); } catch { /* ignore */ }

    const now = new Date().toISOString();
    const completedPatientIds = new Set();
    /** @param {any} cipher */
    const readNotes = (cipher) => { try { return JSON.parse(decryptSensitiveField(cipher)) ?? {}; } catch { return {}; } };
    // Mode « compléter » : fiches déjà reprises, retrouvées par leur numéro WebOsteo même
    // après correction du nom ou de la date de naissance dans OsteoSoft.
    /** @type {Map<string, number>} */
    const patientIdByWebosteoId = new Map();
    // Fiche OsteoSoft -> patient WebOsteo dont elle vient. Une fiche liée à un patient WebOsteo
    // n'en reçoit jamais un autre : deux patients distincts peuvent avoir même prénom, nom
    // illisible et même date de naissance (l'import Excel de WebOsteo a mis 16/07/1999 à des centaines).
    /** @type {Map<number, string>} */
    const webosteoIdByPatientId = new Map();
    // En mode « remplacer », seules restent les fiches gardées parce qu'un autre cabinet les utilise.
    for (const row of /** @type {any[]} */ (db.prepare('SELECT id, cipher_medical_notes FROM patients WHERE office_id = ? AND is_deleted = 0').all(officeId))) {
      const notes = readNotes(row.cipher_medical_notes);
      if (str(notes.webosteoId)) webosteoIdByPatientId.set(Number(row.id), str(notes.webosteoId));
      // webosteoAliases : patients supprimés dans WebOsteo, rattachés à cette fiche par l'assistant.
      for (const weoId of [str(notes.webosteoId), ...(Array.isArray(notes.webosteoAliases) ? notes.webosteoAliases.map(str) : [])]) {
        if (weoId && !patientIdByWebosteoId.has(weoId)) patientIdByWebosteoId.set(weoId, Number(row.id));
      }
    }
    // Fiche reprise avant que le numéro WebOsteo ne soit noté (avant la 0.4.1-rc.24), puis renommée :
    // ni le numéro ni le nom ne la retrouvent, et un homonyme empêche de la reconnaître au prénom.
    // Elle porte en revanche les séances de ce patient WebOsteo, aux mêmes heures.
    /** @type {Map<string, string[]>} */
    const weoConsultationTimes = new Map();
    if (completing) {
      try {
        for (const row of /** @type {any[]} */ (weoDb.prepare('SELECT patient, date_consult FROM consultation').all())) {
          const localStart = parseWeoDateTime(row.date_consult);
          if (!localStart) continue;
          const times = weoConsultationTimes.get(str(row.patient)) ?? [];
          // Deuxième heure : celle des imports d'avant la correction du fuseau (heure locale notée en Z).
          times.push(weoLocalTimeToUtc(localStart, weoTimeZone), localStart);
          weoConsultationTimes.set(str(row.patient), times);
        }
      } catch { /* pas de séances : rien à recouper */ }
    }
    const findPatientsByConsultationTimes = db.prepare(
      `SELECT c.patient_id AS id, COUNT(*) AS shared FROM consultations c JOIN patients p ON p.id = c.patient_id
       WHERE c.office_id = ? AND p.is_deleted = 0 AND p.consent_signed = 1 AND c.started_at IN (SELECT value FROM json_each(?))
       GROUP BY c.patient_id ORDER BY shared DESC`
    );

    for (const wp of weoPatients) {
      try {
        const pid = str(wp.id);
        if (!pid) continue;

        // Identite : priorite a l'export « liste patients » (clair), puis a la
        // recuperation via l'agenda, puis aux champs bruts de la base (chiffres).
        const descriptor = {
          id: pid,
          prenom: str(wp.prenom),
          sexe: str(wp.sexe),
          dob: str(wp.date_naissance),
          cree: str(wp.created),
          encLen: {
            nom: encLen(wp.nom),
            tel: encLen(wp.telephone1) || encLen(wp.telephone2),
            cp: encLen(wp.code_postal),
            ville: encLen(wp.ville),
            email: encLen(wp.email)
          }
        };
        const listed = patientListing ? patientListing.match(descriptor) : null;
        const recovered = nameRecovery.get(pid);
        const paid = paymentRecovery.get(pid);
        // Nom : export « liste patients » (clair), puis agenda, puis instantané de
        // paiement (clair). Le champ brut wp.nom est CHIFFRE : jamais stocké tel
        // quel, on tombe sur la sentinelle à la place.
        const lastName = (listed && listed.nom)
          || (recovered && recovered.nom)
          || (paid && paid.nom)
          || UNDECIPHERED_NAME;
        // Le prenom est en clair dans la base WebOsteo ; les autres sources servent de secours.
        const firstName = str(wp.prenom)
          || (listed && listed.prenom)
          || (recovered && recovered.prenom)
          || (paid && paid.prenom)
          || UNDECIPHERED_NAME;
        const fullName = `${lastName} ${firstName}`.trim();
        const birthDate = parseWeoDate(wp.date_naissance);
        const retentionUntil = computePatientRetentionDateIso(birthDate || null);

        // Idempotency: skip if same name+birthdate already exists in this office
        const existingRows = /** @type {any[]} */ (db.prepare(
          // IS : un patient sans date de naissance se retrouve aussi.
          'SELECT id, cipher_full_name, cipher_medical_notes FROM patients WHERE birth_date IS ? AND office_id = ? AND is_deleted = 0'
        ).all(birthDate, officeId)).filter((er) => !webosteoIdByPatientId.has(Number(er.id)));
        let existingId = patientIdByWebosteoId.get(pid) ?? 0;
        if (!existingId && weoConsultationTimes.has(pid)) {
          // La fiche de même naissance et même prénom, sans numéro WebOsteo, qui partage le plus de ces
          // séances ; à égalité (séances sans heure, naissances par défaut), on ne devine pas.
          const sameBirth = new Set(existingRows.filter((er) => {
            try {
              return splitPatientName(decryptSensitiveField(er.cipher_full_name), readNotes(er.cipher_medical_notes)).firstName.toLowerCase() === firstName.toLowerCase();
            } catch { return false; }
          }).map((er) => Number(er.id)));
          const owners = /** @type {any[]} */ (findPatientsByConsultationTimes.all(officeId, JSON.stringify(weoConsultationTimes.get(pid))))
            .filter((r) => sameBirth.has(Number(r.id)));
          if (owners.length && (owners.length === 1 || owners[0].shared > owners[1].shared)) existingId = Number(owners[0].id);
        }
        if (existingId) {
          weoPatientIdToOsteoId.set(pid, existingId);
          // Plus jamais attribuée à un autre patient WebOsteo de cette reprise.
          if (!webosteoIdByPatientId.has(existingId)) webosteoIdByPatientId.set(existingId, pid);
        }
        // Nom illisible dans cette sauvegarde, mais saisi depuis à la main : même prénom et même
        // naissance, et une seule fiche possible (sinon on ne devine pas).
        if (!existingId && lastName === UNDECIPHERED_NAME && firstName !== UNDECIPHERED_NAME) {
          const sameFirstName = existingRows.filter((er) => {
            try {
              return splitPatientName(decryptSensitiveField(er.cipher_full_name), readNotes(er.cipher_medical_notes)).firstName.toLowerCase() === firstName.toLowerCase();
            } catch { return false; }
          });
          if (sameFirstName.length === 1) {
            existingId = Number(sameFirstName[0].id);
            weoPatientIdToOsteoId.set(pid, existingId);
          }
        }
        for (const er of existingId ? [] : existingRows) {
          try {
            const existingName = decryptSensitiveField(er.cipher_full_name);
            if (existingName.trim().toLowerCase() === fullName.toLowerCase()) {
              weoPatientIdToOsteoId.set(pid, Number(er.id));
              existingId = Number(er.id);
              break;
            }
          } catch { /* ignore decrypt error */ }
        }
        // En mode « compléter », la fiche existante reçoit plus bas les champs qui lui manquent.
        if (existingId && !completing) {
          primaryDoctors.add(str(wp.medecin));
          continue;
        }

        const sex = mapSex(wp.sexe);
        const maritalStatus = mapMaritalStatus(wp.statut_marital);
        const childrenCount = Math.max(0, num(wp.nombre_enfant));

        // Coordonnees : l'export « liste patients » (clair) est la seule source de
        // téléphone/email. Les champs bruts wp.telephone*/email/adresse sont
        // CHIFFRES : les stocker tels quels donnerait du charabia, donc on ne les
        // utilise pas. L'adresse et le n. de securite sociale ont un secours en
        // clair : l'instantané de paiement de la consultation.
        const mobilePhone = listed ? str(listed.telephone1) : '';
        const landlinePhone = listed ? str(listed.telephone2) : '';
        // Adresse : export, sinon instantané de paiement (texte libre à découper).
        const paidAddress = paid && paid.adresse ? parseWeoAddress(paid.adresse) : null;
        const listedAddress = listed && (listed.adresse1 || listed.adresse2 || listed.code_postal || listed.ville) ? listed : null;
        const address1 = listedAddress ? str(listedAddress.adresse1) : (paidAddress ? paidAddress.address1 : '');
        const address2 = listedAddress ? str(listedAddress.adresse2) : '';
        const postalCode = listedAddress ? str(listedAddress.code_postal) : (paidAddress ? paidAddress.postalCode : '');
        const city = listedAddress ? str(listedAddress.ville) : (paidAddress ? paidAddress.city : '');
        const billingCard = billingCards.get(pid) || {};
        const socialSecurityNumber = (
          (listed ? str(listed.secu) : '') || (paid && paid.secu ? str(paid.secu) : '') || str(billingCard.secu)
        ).slice(0, 32);
        // Assurance, mutuelle, mémo et date de décès n'ont pas de champ propre dans OsteoSoft.
        const insurance = str(wp.assurance);
        const mutuelle = str(billingCard.mutuelle);
        const deathDate = parseWeoDate(str(wp.decede_date).slice(0, 8));

        // Homonymes dans l'export (même prénom, naissance et sexe) : leurs lignes, en clair, sont
        // gardées dans la fiche (chiffrée) pour que l'assistant de réconciliation les propose.
        const listingCandidates = !listed && lastName === UNDECIPHERED_NAME && patientListing
          ? (patientListing.candidates?.(descriptor) ?? []).map((/** @type {any} */ r) => ({
            nom: str(r.nom), telephone1: str(r.telephone1), telephone2: str(r.telephone2), adresse1: str(r.adresse1), adresse2: str(r.adresse2),
            code_postal: str(r.code_postal), ville: str(r.ville), email: str(r.email), secu: str(r.secu), nameLengthMatch: Boolean(r.nameLengthMatch)
          })).filter((/** @type {any} */ r) => r.nom)
          : [];

        const medicalRecord = {
          // Numéro du patient dans WebOsteo : une reprise ultérieure le retrouve même renommé.
          webosteoId: pid,
          ...(listingCandidates.length ? { webosteoListingCandidates: listingCandidates } : {}),
          // Nom et prénom gardés séparément : un nom composé ne se recoupe pas au premier espace.
          lastName,
          firstName,
          antecedentRemarks: weoHtmlToText(wp.remarques_antecedents),
          // Les commentaires de WebOsteo sur la situation familiale et les enfants n'ont pas de
          // champ propre : ils rejoignent les remarques, précédés de leur intitulé.
          generalRemarks: [
            weoHtmlToText(wp.remarques),
            str(wp.statut_marital).toLowerCase() === 'couple' && 'Situation familiale : en couple',
            str(wp.statut_marital_comment) && `Situation familiale : ${str(wp.statut_marital_comment)}`,
            str(wp.nombre_enfant_comment) && `Enfants : ${str(wp.nombre_enfant_comment)}`,
            // La mutuelle (à défaut l'assurance) va dans le champ « Mutuelle » de la fiche, imprimé
            // sur les factures ; une assurance différente de la mutuelle reste notée ici.
            insurance && mutuelle && mutuelle !== insurance && `Assurance : ${insurance}`,
            deathDate && `Décès : ${deathDate.split('-').reverse().join('/')}`,
            str(wp.memo) && `Mémo : ${str(wp.memo)}`
          ].filter(Boolean).join('\n').trim(),
          medicalHistory: '',
          consultationNote: '',
          relatedPeople: '',
          mobilePhone,
          landlinePhone,
          email: listed ? str(listed.email) : '',
          address1,
          address2,
          postalCode,
          city,
          country: countryName(wp.pays),
          maritalStatus,
          childrenCount,
          occupationOrSchool: str(wp.profession),
          hobbies: str(wp.activites),
          primaryDoctor: str(wp.medecin),
          socialSecurityNumber,
          insuranceNumber: (mutuelle || insurance).slice(0, 120),
          referredBy: str(wp.envoye_par),
          // WebOsteo : « d » droitier, « g » gaucher ; « dg » (ambidextre) n'a pas d'équivalent.
          manualPreference: { d: 'Droitier', g: 'Gaucher' }[str(wp.preference_manuelle).toLowerCase()] ?? 'Non renseigne',
          isDeceased: Number(wp.decede) === 1 || Boolean(deathDate)
        };

        if (existingId) {
          // Homonymes (même nom et naissance) : une seule fiche WebOsteo complète la fiche OsteoSoft.
          if (completedPatientIds.has(existingId)) continue;
          completedPatientIds.add(existingId);
          const row = /** @type {any} */ (db.prepare('SELECT cipher_full_name, cipher_medical_notes, cipher_phone, marital_status, children_count FROM patients WHERE id = ?').get(existingId));
          // Fiche déjà nommée (réconciliation ou saisie) : plus de suggestions de nom à lui remettre.
          const named = !decryptSensitiveField(row.cipher_full_name).startsWith(UNDECIPHERED_NAME);
          // Notes illisibles : rien n'est réécrit, pour ne rien perdre.
          const notes = JSON.parse(decryptSensitiveField(row.cipher_medical_notes));
          const isEmpty = (/** @type {any} */ v) => v === undefined || v === null || v === '' || v === 'Non renseigne' || v === 0 || v === false;
          let changed = false;
          // Nom resté illisible, lu dans la base déchiffrée sous le même numéro de patient.
          const newName = !named && listed?._confidence === 'exact' && lastName !== UNDECIPHERED_NAME;
          if (newName) {
            notes.firstName = splitPatientName(decryptSensitiveField(row.cipher_full_name), notes).firstName;
            notes.lastName = lastName;
            delete notes.webosteoListingCandidates;
            db.prepare('UPDATE patients SET cipher_full_name = ? WHERE id = ?').run(encryptSensitiveField(`${lastName} ${notes.firstName}`.trim()), existingId);
            changed = true;
          }
          for (const [key, value] of Object.entries(medicalRecord)) {
            // Un nom lisible n'est jamais touché : la fiche OsteoSoft fait foi (il a pu être corrigé).
            if (key === 'generalRemarks' || key === 'antecedentRemarks' || key === 'lastName' || key === 'firstName' || (named && key === 'webosteoListingCandidates') || isEmpty(value) || !isEmpty(notes[key])) continue;
            notes[key] = value;
            changed = true;
          }
          if (placeAntecedentRemarks(notes, medicalRecord.antecedentRemarks)) changed = true;
          // Remarques : les lignes WebOsteo absentes sont ajoutées à la suite.
          const remarks = str(notes.generalRemarks);
          const missingLines = medicalRecord.generalRemarks.split('\n').map((line) => line.trim()).filter((line) => line && !remarks.includes(line));
          if (missingLines.length) {
            notes.generalRemarks = [remarks, ...missingLines].filter(Boolean).join('\n');
            changed = true;
          }
          const phone = mobilePhone || landlinePhone;
          const fillPhone = Boolean(phone) && decryptSensitiveField(row.cipher_phone) === 'Non renseigne';
          if (changed || fillPhone || (row.marital_status === 'Non renseigne' && maritalStatus !== 'Non renseigne') || (!row.children_count && childrenCount)) {
            db.prepare(
              `UPDATE patients SET cipher_medical_notes = ?, cipher_phone = ?,
                 marital_status = CASE WHEN marital_status = 'Non renseigne' THEN ? ELSE marital_status END,
                 children_count = CASE WHEN children_count = 0 THEN ? ELSE children_count END
               WHERE id = ?`
            ).run(encryptSensitiveField(JSON.stringify(notes)), fillPhone ? encryptSensitiveField(phone) : row.cipher_phone, maritalStatus, childrenCount, existingId);
            updatedPatients += 1;
          }
          primaryDoctors.add(str(notes.primaryDoctor));
          continue;
        }

        const inserted = db.prepare(
          `INSERT INTO patients
           (cipher_full_name, cipher_phone, cipher_medical_notes, sex, birth_date, marital_status, children_count, last_visit, consent_signed, consent_signed_at, consent_form_version, retention_until, office_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          encryptSensitiveField(fullName),
          encryptSensitiveField(mobilePhone || landlinePhone || 'Non renseigne'),
          encryptSensitiveField(JSON.stringify(medicalRecord)),
          sex,
          birthDate,
          maritalStatus,
          childrenCount,
          null,
          1,
          now,
          CURRENT_CONSENT_FORM_VERSION,
          retentionUntil,
          officeId
        );

        const newOsteoId = Number(inserted.lastInsertRowid);
        primaryDoctors.add(medicalRecord.primaryDoctor);
        weoPatientIdToOsteoId.set(pid, newOsteoId);
        webosteoIdByPatientId.set(newOsteoId, pid);
        importedPatients += 1;
        if (lastName === UNDECIPHERED_NAME) undecipheredPatients += 1;
      } catch (err) {
        errors.push({ entity: 'patient', message: `ID ${str(wp.id)}: ${err instanceof Error ? err.message : 'Erreur'}` });
      }
    }

    // ---- Antecedents ----
    let weoAntecedents = [];
    let weoAntecedentPatients = [];
    try {
      weoAntecedents = weoDb.prepare('SELECT * FROM antecedent').all();
      weoAntecedentPatients = weoDb.prepare('SELECT * FROM antecedent_patient').all();
    } catch { /* ignore */ }

    const antecedentById = new Map();
    for (const a of weoAntecedents) {
      antecedentById.set(str(a.id), a);
    }

    // Séances, rendez-vous, factures et documents d'un patient supprimé dans WebOsteo : son
    // identité n'est plus lisible, mais rien n'est perdu. Ils sont rangés sur une fiche unique,
    // créée au besoin, et regroupés par numéro WebOsteo pour l'assistant de réconciliation.
    const holderName = DELETED_PATIENTS_HOLDER_NAME;
    let deletedPatientsHolderId = 0;
    if (completing) {
      for (const /** @type {any} */ row of db.prepare('SELECT id, cipher_full_name FROM patients WHERE office_id = ? AND consent_signed = 0').all(officeId)) {
        try { if (decryptSensitiveField(row.cipher_full_name) === holderName) deletedPatientsHolderId = Number(row.id); } catch { /* illisible : ignoré */ }
      }
    }
    const getDeletedPatientsHolderId = () => {
      if (!deletedPatientsHolderId) {
        deletedPatientsHolderId = Number(db.prepare(
          `INSERT INTO patients (cipher_full_name, cipher_phone, cipher_medical_notes, consent_signed, office_id)
           VALUES (?, ?, ?, 0, ?)`
        ).run(
          encryptSensitiveField(holderName),
          encryptSensitiveField('Non renseigne'),
          encryptSensitiveField(JSON.stringify({
            generalRemarks: 'Fiche créée par l\'import WebOsteo pour conserver les séances, factures et documents de patients supprimés dans WebOsteo.'
          })),
          officeId
        ).lastInsertRowid);
      }
      return deletedPatientsHolderId;
    };
    /** @type {Map<string, { consultations: number[], appointments: number[], invoices: number[], documents: number[], clues: string[], firstName: string, birthDate: string }>} */
    const orphanGroups = new Map();
    /** @param {string} weoPid */
    const orphanGroup = (weoPid) => {
      let group = orphanGroups.get(weoPid);
      if (!group) {
        group = { consultations: [], appointments: [], invoices: [], documents: [], clues: [], firstName: '', birthDate: '' };
        orphanGroups.set(weoPid, group);
      }
      return group;
    };
    // Indice en clair (nom du payeur, libellé de rendez-vous) ; un champ chiffré ressemble à du base64.
    /** @param {{ clues: string[] }} group @param {any} value */
    const addClue = (group, value) => {
      const text = str(value).replace(/\s+/g, ' ').trim();
      if (text && text.length <= 80 && !/^[A-Za-z0-9+/=]{16,}$/.test(text) && !group.clues.includes(text)) group.clues.push(text);
    };
    /** Fiche OsteoSoft d'un patient WebOsteo : la sienne, celle où l'assistant l'a rattaché, sinon la fiche des patients supprimés. */
    const patientForWeo = (/** @type {string} */ weoPid) => weoPatientIdToOsteoId.get(weoPid)
      ?? patientIdByWebosteoId.get(weoPid)
      ?? (weoPid ? getDeletedPatientsHolderId() : 0);
    /** Range l'élément dans son groupe s'il est sur la fiche des patients supprimés. */
    const trackOrphan = (/** @type {string} */ weoPid, /** @type {number} */ patientId) => (
      patientId && patientId === deletedPatientsHolderId ? orphanGroup(weoPid) : null
    );

    const knownAntecedents = new Map(); // mode « compléter » : patient -> antécédents déjà présents
    for (const ap of weoAntecedentPatients) {
      try {
        const patientId = weoPatientIdToOsteoId.get(str(ap.patient));
        if (!patientId) continue;
        const antecedent = antecedentById.get(str(ap.antecedent));
        if (!antecedent) continue;

        const category = str(antecedent.nom) || str(antecedent.type) || 'Antecedent';
        const { precision, display: dateDisplay, unread } = parseWeoAntecedentDate(ap.date_debut ?? ap.date);
        // Une date illisible est gardée dans la description plutôt que perdue.
        const description = [str(ap.comment) || str(antecedent.nom), unread && `(date WebOsteo : ${unread})`].filter(Boolean).join(' ');
        // Même lecture que les motifs cochés : la fiche rappelle les antécédents importants, une marque « oui » ne doit pas se perdre.
        const important = ['', '0', 'non'].includes(str(ap.important).toLowerCase()) ? 0 : 1;
        // Date au format d'OsteoSoft (JJ/MM/AAAA) et tri par date, comme un antécédent saisi à l'écran :
        // l'écran peut ensuite modifier la liste sans l'écarter.
        // Sans date (le cas de WebOsteo) : l'ordre des types d'antécédents de WebOsteo.
        const sortKey = dateDisplay ? antecedentSortKeyOrZero(precision, dateDisplay) : Number(antecedent.ordre) || 99;

        if (completing) {
          if (!knownAntecedents.has(patientId)) {
            knownAntecedents.set(patientId, new Map(db.prepare('SELECT id, date_display, category, description FROM patient_antecedents WHERE patient_id = ?').all(patientId)
              .map((/** @type {any} */ r) => [[r.date_display, r.category, r.description].map((v) => decryptSensitiveField(v)).join('|'), r.id])));
          }
          const key = [dateDisplay, category, description].join('|');
          const known = knownAntecedents.get(patientId);
          if (known.has(key)) continue;
          // Repris sans sa date partielle par une version précédente : la date est complétée, sans doublon.
          const undatedKey = ['', category, str(ap.comment) || str(antecedent.nom)].join('|');
          const undatedId = dateDisplay || unread ? known.get(undatedKey) : undefined;
          known.set(key, undatedId ?? 0);
          if (undatedId) {
            known.delete(undatedKey);
            db.prepare('UPDATE patient_antecedents SET date_precision = ?, date_display = ?, description = ?, sort_key = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
              .run(precision, encryptSensitiveField(dateDisplay), encryptSensitiveField(description), sortKey, undatedId);
            continue;
          }
        }

        storeAntecedentTypes([category]);

        db.prepare(
          `INSERT INTO patient_antecedents (patient_id, date_precision, date_display, category, description, important, sort_key)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          patientId,
          precision,
          encryptSensitiveField(dateDisplay),
          encryptSensitiveField(category),
          encryptSensitiveField(description),
          important,
          sortKey
        );
      } catch (err) {
        errors.push({ entity: 'antecedent', message: err instanceof Error ? err.message : 'Erreur' });
      }
    }

    // ---- Consultations ----
    let weoConsultations = [];
    try { weoConsultations = weoDb.prepare('SELECT * FROM consultation').all(); } catch { /* ignore */ }

    // Profils de consultation (WebOsteo : type_motif) et leurs motifs à cocher (motif),
    // puis les motifs cochés sur chaque consultation (motif_consultation).
    let weoProfiles = [];
    let weoReasons = [];
    let weoCheckedReasons = [];
    try { weoProfiles = weoDb.prepare('SELECT * FROM type_motif ORDER BY ordre, id').all(); } catch { /* ignore */ }
    try { weoReasons = weoDb.prepare('SELECT * FROM motif ORDER BY ordre, id').all(); } catch { /* ignore */ }
    try { weoCheckedReasons = weoDb.prepare('SELECT * FROM motif_consultation').all(); } catch { /* ignore */ }
    const weoProfileNameById = new Map(weoProfiles.map((/** @type {any} */ t) => [str(t.id), str(t.nom)]));
    const weoReasonLabelById = new Map(weoReasons.map((/** @type {any} */ m) => [str(m.id), str(m.nom)]));
    const checkedReasonsByConsultation = new Map();
    for (const /** @type {any} */ row of weoCheckedReasons) {
      const label = weoReasonLabelById.get(str(row.motif));
      if (!label) continue;
      const key = str(row.consultation);
      const list = checkedReasonsByConsultation.get(key) ?? [];
      // Un libellé ne figure qu'une fois par consultation, comme dans l'interface.
      if (!list.some((/** @type {any} */ item) => item.label === label)) {
        list.push({ label, value: str(row.comment), important: !['', '0', 'non'].includes(str(row.important).toLowerCase()) });
      }
      checkedReasonsByConsultation.set(key, list);
    }
    const insertReasonItem = db.prepare(
      `INSERT INTO consultation_reason_items (consultation_id, label, value, important, display_order)
       VALUES (?, ?, ?, ?, ?)`
    );

    // Réglages du cabinet : un profil WebOsteo absent est ajouté avec ses motifs ; un profil
    // de même nom est complété des motifs qui lui manquent, sans rien retirer ni réordonner.
    if (weoProfiles.length > 0) {
      const officeProfiles = /** @type {any[]} */ (parseOfficeConsultationProfiles(
        /** @type {any} */ (db.prepare('SELECT consultation_profiles_json AS json FROM offices WHERE id = ?').get(officeId))?.json
      ));
      for (const /** @type {any} */ t of weoProfiles) {
        const name = str(t.nom);
        if (!name) continue;
        const reasons = weoReasons.filter((/** @type {any} */ m) => str(m.type) === str(t.id)).map((/** @type {any} */ m) => str(m.nom)).filter(Boolean);
        let profile = officeProfiles.find((candidate) => candidate.name.toLowerCase() === name.toLowerCase());
        if (!profile) {
          profile = { id: `webosteo-${str(t.id)}`, name, reasons: [], serviceLabel: '' };
          officeProfiles.push(profile);
        }
        for (const reason of reasons) {
          if (!profile.reasons.includes(reason)) profile.reasons.push(reason);
        }
      }
      db.prepare('UPDATE offices SET consultation_profiles_json = ? WHERE id = ?')
        .run(JSON.stringify(normalizeOfficeConsultationProfiles(officeProfiles)), officeId);
    }

    const findExistingConsultation = db.prepare(
      // Deuxième heure : celle des imports d'avant la correction du fuseau (heure locale notée en Z).
      'SELECT id FROM consultations WHERE patient_id = ? AND office_id = ? AND started_at IN (?, ?)'
    );
    for (const wc of weoConsultations) {
      try {
        const patientId = patientForWeo(str(wc.patient));
        if (!patientId) continue;

        const localStart = parseWeoDateTime(wc.date_consult);
        if (!localStart) continue;
        const startedAt = weoLocalTimeToUtc(localStart, weoTimeZone);
        const orphan = trackOrphan(str(wc.patient), patientId);
        if (orphan) addClue(orphan, wc.paiement_nom);

        // Idempotency: skip if this consultation was already imported
        const existingConsult = findExistingConsultation.get(patientId, officeId, startedAt, localStart);
        if (existingConsult) {
          weoConsultationIdToOsteoId.set(str(wc.id), Number(existingConsult.id));
          orphan?.consultations.push(Number(existingConsult.id));
          continue;
        }

        const practitioner = str(wc.createdby);
        const heightCm = parseImportedNullableNumber(wc.taille);
        const weightKg = parseImportedNullableNumber(wc.poids);
        const evaBefore = Math.min(10, Math.max(0, num(wc.douleur)));
        const evaAfter = Math.min(10, Math.max(0, num(wc.douleur2 ?? wc.douleur_apres)));
        const important = str(wc.important) === '1' ? 1 : 0;
        const profile = weoProfileNameById.get(str(wc.type_motifs)) || 'Adulte';
        // Use titre if present, otherwise derive a plain-text title from remarques_motifs (WebOsteo ≥ v7)
        // or motif (older schema fallback)
        const rawTitle = weoHtmlToText(str(wc.titre) || str(wc.remarques_motifs ?? wc.motif)).replace(/\s+/g, ' ');
        const title = rawTitle.slice(0, 200);

        const inserted = db.prepare(
          `INSERT INTO consultations (patient_id, started_at, office_id, practitioner, user_id, title, important, height_cm, weight_kg, eva_before, eva_after, profile)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          patientId,
          startedAt,
          officeId,
          practitioner.slice(0, 100),
          resolveUserIdFromPractitionerText(practitioner),
          encryptSensitiveField(title),
          important,
          heightCm,
          weightKg,
          evaBefore,
          evaAfter,
          profile
        );

        const consultationId = Number(inserted.lastInsertRowid);
        weoConsultationIdToOsteoId.set(str(wc.id), consultationId);
        orphan?.consultations.push(consultationId);

        replaceConsultationSections(consultationId, {
          motifMainHtml: str(wc.remarques_motifs ?? wc.motif),
          testsHtml: str(wc.tests),
          // Rangé dans dysfunctionHtml à l'écriture ; seul un dessin reste avec le schéma corporel (placeDysfunctionText).
          schemaHtml: str(wc.schemadysfonctionnel),
          treatmentsHtml: str(wc.traitement),
          remarksHtml: str(wc.remarques)
        });

        // « non_facturable » dans WebOsteo : la consultation ne doit pas rester « à facturer ».
        // Séance d'un patient supprimé dans WebOsteo : historique, rien à facturer non plus.
        if (str(wc.etat_facturation).toLowerCase() === 'non_facturable' || orphan) {
          db.prepare('UPDATE consultations SET not_billable = 1 WHERE id = ?').run(consultationId);
        }

        for (const [index, item] of (checkedReasonsByConsultation.get(str(wc.id)) ?? []).entries()) {
          insertReasonItem.run(consultationId, item.label, encryptSensitiveField(item.value), item.important ? 1 : 0, index + 1);
        }

        updatePatientRetentionFields(patientId, startedAt);
        importedConsultations += 1;
      } catch (err) {
        errors.push({ entity: 'consultation', message: `ID ${str(wc.id)}: ${err instanceof Error ? err.message : 'Erreur'}` });
      }
    }

    // ---- Agenda ----
    let weoAgenda = [];
    try { weoAgenda = weoDb.prepare('SELECT * FROM agenda').all(); } catch { /* ignore */ }

    const findExistingAppointment = db.prepare(
      'SELECT id, status FROM appointments WHERE patient_id = ? AND office_id = ? AND starts_at IN (?, ?)'
    );
    for (const wa of weoAgenda) {
      try {
        // Sans patient, c'est un créneau personnel (congés, réunion…) : rendez-vous privé d'OsteoSoft.
        const isPrivate = !str(wa.patient) && Boolean(findOrCreatePrivatePlaceholderPatient);
        const patientId = isPrivate ? findOrCreatePrivatePlaceholderPatient?.(officeId) : patientForWeo(str(wa.patient));
        if (!patientId) continue;
        const orphan = isPrivate ? null : trackOrphan(str(wa.patient), patientId);
        if (orphan) addClue(orphan, weoHtmlToText(wa.libelle));

        // Journée entière : OsteoSoft n'a pas ce type de créneau, il est posé en début de journée et signalé.
        const isAllDay = ['1', 'true', 'oui'].includes(str(wa.allday).toLowerCase());
        const firstStart = parseWeoDateTime(isAllDay ? str(wa.start_rdv).slice(0, 8) : wa.start_rdv);
        if (!firstStart) continue;

        const libelle = [weoHtmlToText(wa.libelle), isAllDay && '(journée entière)'].filter(Boolean).join(' ');
        const statut = str(wa.statut).toLowerCase();
        let status = 'Confirme';
        if (statut === 'deleted') status = 'Annule'; // rendez-vous supprimé dans WebOsteo
        else if (statut === 'absent' || str(wa.absent).toLowerCase() === 'oui') {
          status = 'Absent';
        }

        // Un rendez-vous récurrent devient un rendez-vous par occurrence ; une série supprimée
        // n'est gardée qu'une fois, comme trace.
        // Récurrence déroulée en heure locale du cabinet, puis chaque occurrence convertie : 10:00 reste 10:00 après le changement d'heure.
        for (const localStart of str(wa.rrule) && status !== 'Annule' ? expandWeoRecurrence(firstStart, wa.rrule) : [firstStart]) {
          const startsAt = weoLocalTimeToUtc(localStart, weoTimeZone);
          // Idempotency: skip if this appointment was already imported
          const existingAppointment = /** @type {any} */ (findExistingAppointment.get(patientId, officeId, startsAt, localStart));
          if (existingAppointment) {
            // Annulé ou absent dans WebOsteo depuis le premier import : le statut suit.
            if (completing && status !== 'Confirme' && existingAppointment.status === 'Confirme') {
              db.prepare('UPDATE appointments SET status = ? WHERE id = ?').run(status, existingAppointment.id);
            }
            orphan?.appointments.push(Number(existingAppointment.id));
            continue;
          }
          const insertedAppointment = db.prepare(
            `INSERT INTO appointments (patient_id, starts_at, reason_cipher, status, office_id, local_calendar_id, consultation_id, practitioner, user_id, is_private, private_label_cipher)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            patientId,
            startsAt,
            encryptSensitiveField(isPrivate ? str(wa.comment) : libelle),
            status,
            officeId,
            null,
            null,
            str(wa.createdby).slice(0, 100),
            resolveUserIdFromPractitionerText(str(wa.createdby)),
            isPrivate ? 1 : 0,
            encryptSensitiveField(isPrivate ? libelle || 'Indisponible' : '')
          );
          orphan?.appointments.push(Number(insertedAppointment.lastInsertRowid));
          importedAppointments += 1;
        }
      } catch (err) {
        errors.push({ entity: 'agenda', message: `ID ${str(wa.id)}: ${err instanceof Error ? err.message : 'Erreur'}` });
      }
    }

    // ---- Rapprochement consultations / agenda ----
    // WebOsteo ne relie pas ses rendez-vous à ses consultations : on rattache chaque
    // consultation au rendez-vous du même patient, le même jour, le plus proche en heure.
    // Une consultation sans rendez-vous en reçoit un, pour apparaître dans l'agenda.
    const findAppointmentForConsultation = db.prepare(
      `SELECT id FROM appointments
       WHERE patient_id = ? AND office_id = ? AND consultation_id IS NULL AND is_private = 0 AND status NOT IN ('Absent', 'Annule')
         AND date(starts_at) = date(?)
       ORDER BY abs(julianday(starts_at) - julianday(?)) LIMIT 1`
    );
    const linkAppointment = db.prepare("UPDATE appointments SET consultation_id = ?, status = 'Termine' WHERE id = ?");
    const createLinkedAppointment = db.prepare(
      `INSERT INTO appointments (patient_id, starts_at, reason_cipher, status, office_id, consultation_id, practitioner, user_id)
       VALUES (?, ?, ?, 'Termine', ?, ?, ?, ?)`
    );
    const unlinkedConsultations = db.prepare(
      `SELECT c.id, c.patient_id, c.started_at, c.title, c.practitioner, c.user_id FROM consultations c
       WHERE c.office_id = ? AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.consultation_id = c.id)
       ORDER BY c.started_at, c.id`
    ).all(officeId);
    for (const /** @type {any} */ c of unlinkedConsultations) {
      const match = /** @type {any} */ (findAppointmentForConsultation.get(c.patient_id, officeId, c.started_at, c.started_at));
      if (match) {
        linkAppointment.run(c.id, match.id);
      } else {
        createLinkedAppointment.run(
          // c.title est déjà chiffré en base : le déchiffrer avant de le rechiffrer comme motif.
          c.patient_id, c.started_at, encryptSensitiveField(decryptSensitiveField(c.title) || 'Consultation'), officeId, c.id, c.practitioner, c.user_id
        );
        importedAppointments += 1;
      }
    }

    // ---- Factures ----
    let weoFactures = [];
    let weoPersonnes = [];
    let weoFactureLines = [];
    let weoPaiements = [];
    let weoPaiementFactures = [];
    try {
      weoFactures = weoDb.prepare('SELECT * FROM facture').all();
      weoPersonnes = weoDb.prepare('SELECT * FROM personne').all();
      weoFactureLines = weoDb.prepare('SELECT * FROM facture_ligne').all();
      weoPaiements = weoDb.prepare('SELECT * FROM paiement').all();
      weoPaiementFactures = weoDb.prepare('SELECT * FROM paiement_facture').all();
    } catch { /* ignore */ }

    const personneById = new Map();
    for (const p of weoPersonnes) {
      personneById.set(str(p.id), p);
    }

    const factureLinesByFacture = new Map();
    for (const fl of weoFactureLines) {
      const key = str(fl.id_facture);
      if (!factureLinesByFacture.has(key)) factureLinesByFacture.set(key, []);
      factureLinesByFacture.get(key).push(fl);
    }

    const paiementById = new Map();
    for (const p of weoPaiements) {
      paiementById.set(str(p.id), p);
    }

    const paiementsByFacture = new Map();
    for (const pf of weoPaiementFactures) {
      const key = str(pf.id_facture);
      if (!paiementsByFacture.has(key)) paiementsByFacture.set(key, []);
      paiementsByFacture.get(key).push(pf);
    }

    // Numéros déjà pris dans ce cabinet (le numéro est unique par cabinet) : WebOsteo contient de vrais doublons de numéro.
    const usedInvoiceNumbers = new Set(db.prepare('SELECT invoice_number FROM invoices WHERE ifnull(office_id, 0) = ?').all(officeId).map((/** @type {any} */ r) => String(r.invoice_number)));

    const userDisplayName = db.prepare("SELECT trim(first_name || ' ' || last_name) AS name FROM users WHERE username = ?");
    /** @type {Map<string, { id: number, number: string, base: string, notes: string[], isNew: boolean }>} */
    const invoiceByWeoId = new Map();
    // Mode « compléter » : factures déjà présentes, par jour et montant. Le numéro WebOsteo
    // a pu recevoir un suffixe (-2, -3…) au premier import, d'où la comparaison plus bas.
    /** @type {Map<string, Array<{ id: number, invoice_number: string, status: string }>>} */
    const existingInvoices = new Map();
    if (completing) {
      for (const /** @type {any} */ row of db.prepare('SELECT id, invoice_number, status, issued_at, amount_cents FROM invoices WHERE office_id = ?').all(officeId)) {
        const key = `${String(row.issued_at).slice(0, 10)}|${row.amount_cents}`;
        existingInvoices.set(key, [...(existingInvoices.get(key) ?? []), row]);
      }
    }
    const insertOperationMeta = db.prepare(
      `INSERT OR REPLACE INTO accounting_operation_meta (source_type, source_id, retrocession_percent, retrocession_recipient, retrocession_user_id)
       VALUES ('invoice', ?, ?, ?, ?)`
    );
    // Facture reprise par une version qui n'écrivait que le nom : reliée au compte, sauf choix fait depuis.
    const linkOperationRecipient = db.prepare(
      `UPDATE accounting_operation_meta SET retrocession_user_id = ?
       WHERE source_type = 'invoice' AND source_id = ? AND retrocession_user_id IS NULL AND retrocession_recipient = ?`
    );

    // Annuler une facture réglée la laisse « payee » dans WebOsteo : son état l'emporte sur son règlement.
    const isCancelledInWeo = (/** @type {any} */ wf) => str(wf?.etat).toLowerCase() === 'annulee';
    const factureById = new Map(weoFactures.map((/** @type {any} */ f) => [str(f.id), f]));
    const dropDepositLinks = db.prepare(
      "DELETE FROM accounting_deposit_items WHERE source_type = 'payment' AND source_id IN (SELECT id FROM invoice_payments WHERE invoice_id = ?)"
    );
    const dropPayments = db.prepare('DELETE FROM invoice_payments WHERE invoice_id = ?');

    for (const wf of weoFactures) {
      try {
        // Find patient via personne
        const personne = personneById.get(str(wf.personne_client));
        let patientId = null;
        if (personne && str(personne.type_entite) === 'patient') {
          patientId = patientForWeo(str(personne.id_entite));
        }
        if (!patientId) continue;
        const orphan = personne ? trackOrphan(str(personne.id_entite), patientId) : null;
        if (orphan) {
          // Prénom et naissance du client de la facture, en clair dans WebOsteo comme ceux du patient.
          if (!orphan.firstName && /^[\p{L}' -]{1,40}$/u.test(str(personne.prenom))) orphan.firstName = str(personne.prenom);
          if (!orphan.birthDate) orphan.birthDate = parseWeoDate(str(personne.date_naissance).slice(0, 8)) ?? '';
        }

        // date_facture vaut YYYYMMDD ou YYYYMMDDHHMMSS selon la version de WebOsteo ;
        // à défaut, la date de la consultation puis celle de création.
        const issuedAt = parseWeoDate(str(wf.date_facture).slice(0, 8))
          ?? parseWeoDate(str(wf.date_consultation).slice(0, 8))
          ?? parseWeoDate(str(wf.created).slice(0, 8));
        if (!issuedAt) continue;

        const amountCents = Math.round(num(wf.montant_ttc) * 100);
        const etatPaiement = str(wf.etat_paiement).toLowerCase();
        const isCreditNote = str(wf.famille).toLowerCase() === 'avoirs';
        let invoiceStatus = 'impayee';
        // Une facture annulée n'est pas une recette, réglée ou non, ni l'avoir qui l'annule.
        if (isCancelledInWeo(wf) || (isCreditNote && isCancelledInWeo(factureById.get(str(wf.id_facture_origine))))) invoiceStatus = 'annulee';
        // « payee » (ou « paye » dans d'anciens schémas) ; un trop-perçu est une facture réglée.
        else if (etatPaiement.startsWith('paye') || etatPaiement === 'troppercu') invoiceStatus = 'payee';
        // Un avoir (montant négatif) solde la facture qu'il annule : ce n'est pas un impayé.
        else if (isCreditNote) invoiceStatus = 'annulee';

        const consultationId = weoConsultationIdToOsteoId.get(str(wf.id_consultation)) ?? null;
        // Use formatted number if available, otherwise raw number, otherwise generate unique fallback
        const baseInvoiceNumber = str(wf.numero_formatte) || str(wf.numero) || `WEO-${str(wf.id)}`;
        const sameDayAndAmount = existingInvoices.get(`${issuedAt.slice(0, 10)}|${amountCents}`) ?? [];
        const matchIndex = sameDayAndAmount.findIndex((row) => row.invoice_number === baseInvoiceNumber
          || (row.invoice_number.startsWith(`${baseInvoiceNumber}-`) && /^\d+$/.test(row.invoice_number.slice(baseInvoiceNumber.length + 1))));
        const existingInvoice = matchIndex >= 0 ? sameDayAndAmount.splice(matchIndex, 1)[0] : null;
        if (existingInvoice) {
          // Déjà importée : seuls son état (réglée ou annulée depuis) et ses nouveaux règlements sont repris.
          // Annulée dans WebOsteo : corrige aussi celles qu'une version antérieure a reprises « payées ».
          if (existingInvoice.status !== invoiceStatus && (existingInvoice.status === 'impayee' || invoiceStatus === 'annulee')) {
            db.prepare('UPDATE invoices SET status = ? WHERE id = ?').run(invoiceStatus, existingInvoice.id);
          }
          invoiceByWeoId.set(str(wf.id), { id: existingInvoice.id, number: existingInvoice.invoice_number, base: '', notes: [], isNew: false });
        }
        let invoiceId = existingInvoice?.id ?? 0;
        if (existingInvoice) orphan?.invoices.push(Number(existingInvoice.id));
        // Rétrocession : même emplacement que la comptabilité d'OsteoSoft (taux et bénéficiaire par opération).
        const retroRecipient = str(wf.retro_destinataire);
        const retroNamed = /** @type {any} */ (retroRecipient ? userDisplayName.get(retroRecipient) : null);
        const retroRecipientName = (str(retroNamed?.name) || retroRecipient).slice(0, 120);
        const retroRecipientId = num(wf.retro_taux) > 0 ? findRetroRecipient(retroRecipient) : null;
        if (existingInvoice && retroRecipientId != null) {
          linkOperationRecipient.run(retroRecipientId, existingInvoice.id, retroRecipientName);
        }
        if (!existingInvoice) {
          // Le numéro est unique dans OsteoSoft : un doublon WebOsteo garde son numéro, suffixé (-2, -3…).
          let invoiceNumber = baseInvoiceNumber;
          for (let n = 2; usedInvoiceNumbers.has(invoiceNumber); n += 1) invoiceNumber = `${baseInvoiceNumber}-${n}`;
          usedInvoiceNumbers.add(invoiceNumber);
          // mode_paiement does not exist on the facture table in WebOsteo — derive from the first payment record
          const firstPfEntry = paiementsByFacture.get(str(wf.id))?.[0];
          const firstPaiementData = firstPfEntry ? paiementById.get(str(firstPfEntry.id_paiement)) : null;
          const invoicePaymentMethod = firstPaiementData ? str(firstPaiementData.moyen_paiement) : '';

          const inserted = db.prepare(
            `INSERT INTO invoices (patient_id, invoice_number, amount_cents, status, issued_at, due_at, notes_cipher, office_id, consultation_id, payment_method)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            patientId,
            invoiceNumber,
            amountCents,
            invoiceStatus,
            issuedAt,
            issuedAt,
            encryptSensitiveField(str(wf.commentaire)),
            officeId,
            consultationId,
            invoicePaymentMethod
          );

          invoiceId = Number(inserted.lastInsertRowid);
          orphan?.invoices.push(invoiceId);
          invoiceByWeoId.set(str(wf.id), {
            id: invoiceId, number: invoiceNumber, base: str(wf.commentaire), notes: [str(wf.commentaire), str(wf.commentaire_interne)].filter(Boolean), isNew: true
          });

          if (num(wf.retro_taux) > 0) {
            insertOperationMeta.run(invoiceId, num(wf.retro_taux), retroRecipientName, retroRecipientId);
          }

          // Invoice lines
          const lines = factureLinesByFacture.get(str(wf.id)) ?? [];
          for (let idx = 0; idx < lines.length; idx++) {
            const fl = lines[idx];
            try {
              db.prepare(
                `INSERT INTO invoice_line_items (invoice_id, label, quantity, unit_amount_ht_cents, vat_rate, display_order)
                 VALUES (?, ?, ?, ?, ?, ?)`
              ).run(
                invoiceId,
                str(fl.libelle).slice(0, 200),
                num(fl.quantite) || 1,
                Math.round(num(fl.montant_ht_unitaire) * 100),
                num(fl.taux_tva),
                num(fl.ordre) || idx
              );
            } catch { /* ignore line errors */ }
          }
        }

        // Une facture annulée, dans WebOsteo ou depuis dans OsteoSoft, n'a aucun règlement (même règle que
        // l'annulation dans OsteoSoft) : sinon il compterait dans le livre des recettes.
        const isCancelled = invoiceStatus === 'annulee' || existingInvoice?.status === 'annulee';
        if (isCancelled && existingInvoice) {
          dropDepositLinks.run(invoiceId);
          dropPayments.run(invoiceId);
        }

        // Payments
        const paiementFactures = isCancelled ? [] : paiementsByFacture.get(str(wf.id)) ?? [];
        // Facture déjà importée : ses règlements présents sont retrouvés par jour et montant.
        const knownPayments = /** @type {any[]} */ (existingInvoice ? db.prepare('SELECT id, paid_at, amount_cents FROM invoice_payments WHERE invoice_id = ?').all(invoiceId) : []);
        const hadPayments = knownPayments.length > 0;
        for (const pf of paiementFactures) {
          const paiement = paiementById.get(str(pf.id_paiement));
          if (!paiement) continue;
          try {
            const paidAt = parseWeoDate(paiement.date_paiement) ?? issuedAt;
            const known = knownPayments.findIndex((p) => String(p.paid_at).slice(0, 10) === paidAt.slice(0, 10) && p.amount_cents === Math.round(num(paiement.montant) * 100));
            if (known >= 0) {
              if (!weoPaymentIdToOsteoInvoicePaymentId.has(str(paiement.id))) weoPaymentIdToOsteoInvoicePaymentId.set(str(paiement.id), Number(knownPayments[known].id));
              knownPayments.splice(known, 1);
              continue;
            }
            const ipInserted = db.prepare(
              `INSERT INTO invoice_payments (invoice_id, paid_at, amount_cents, currency, payment_method, bank_name_cipher, cheque_number, reference, notes)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
              invoiceId,
              paidAt,
              Math.round(num(paiement.montant) * 100),
              str(wf.devise) || 'EUR',
              str(paiement.moyen_paiement),
              str(paiement.paiement_banque) ? encryptSensitiveField(str(paiement.paiement_banque)) : '',
              // Le numéro du chèque est dans « reference » ; « cheque_emetteur » est le nom de l'émetteur.
              str(paiement.moyen_paiement).toLowerCase().startsWith('ch') ? str(paiement.reference) : '',
              str(paiement.reference),
              [str(paiement.commentaire) || str(paiement.libelle), str(paiement.cheque_emetteur) && `Émetteur : ${str(paiement.cheque_emetteur)}`]
                .filter(Boolean).join(' — ')
            );
            const weoPaiementId = str(paiement.id);
            if (weoPaiementId && !weoPaymentIdToOsteoInvoicePaymentId.has(weoPaiementId)) {
              weoPaymentIdToOsteoInvoicePaymentId.set(weoPaiementId, Number(ipInserted.lastInsertRowid));
            }
          } catch { /* ignore payment errors */ }
        }

        // Fallback: if no paiement_facture rows exist for this paid invoice, synthesize
        // a payment using the invoice amount and date (date_paiement / mode_paiement do not
        // exist as columns in the WebOsteo facture table, so we use issuedAt and empty method)
        if (!isCancelled && paiementFactures.length === 0 && invoiceStatus === 'payee' && !hadPayments) {
          try {
            db.prepare(
              `INSERT INTO invoice_payments (invoice_id, paid_at, amount_cents, currency, payment_method, bank_name_cipher, cheque_number, reference, notes)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
              invoiceId,
              issuedAt,
              amountCents,
              str(wf.devise) || 'EUR',
              '',
              '',
              '',
              '',
              ''
            );
          } catch { /* ignore */ }
        }

        if (!existingInvoice) importedInvoices += 1;
      } catch (err) {
        errors.push({ entity: 'facture', message: `ID ${str(wf.id)}: ${err instanceof Error ? err.message : 'Erreur'}` });
      }
    }

    // Avoirs : OsteoSoft n'a pas de lien entre factures, il est écrit dans le commentaire
    // interne des deux factures. Le commentaire interne de WebOsteo y est repris aussi.
    for (const wf of weoFactures) {
      const origin = invoiceByWeoId.get(str(wf.id_facture_origine));
      const creditNote = invoiceByWeoId.get(str(wf.id));
      if (origin && creditNote) {
        creditNote.notes.push(`Avoir annulant la facture ${origin.number}`);
        origin.notes.push(`Annulée par l'avoir ${creditNote.number}`);
      }
    }
    const setInvoiceNotes = db.prepare('UPDATE invoices SET notes_cipher = ? WHERE id = ?');
    for (const invoice of invoiceByWeoId.values()) {
      if (invoice.isNew) {
        if (invoice.notes.join('\n') !== invoice.base) setInvoiceNotes.run(encryptSensitiveField(invoice.notes.join('\n')), invoice.id);
        continue;
      }
      // Facture déjà présente : les mentions d'avoir manquantes s'ajoutent à son commentaire.
      if (!invoice.notes.length) continue;
      const current = decryptSensitiveField(/** @type {any} */ (db.prepare('SELECT notes_cipher FROM invoices WHERE id = ?').get(invoice.id)).notes_cipher);
      const missing = invoice.notes.filter((line) => !current.includes(line));
      if (missing.length) setInvoiceNotes.run(encryptSensitiveField([current, ...missing].filter(Boolean).join('\n')), invoice.id);
    }

    // ---- Contacts ----
    let weoContacts = [];
    try { weoContacts = weoDb.prepare('SELECT * FROM contact').all(); } catch { /* ignore */ }

    // Mode « compléter » : un contact du même prénom et nom est déjà dans le carnet.
    const contactKey = (/** @type {any} */ first, /** @type {any} */ last) => `${str(first).toLowerCase()}|${str(last).toLowerCase()}`;
    const knownContacts = new Set(completing
      ? db.prepare('SELECT first_name, last_name FROM directory_contacts WHERE office_id = ?').all(officeId).map((/** @type {any} */ c) => contactKey(c.first_name, c.last_name))
      : []);
    for (const wc of weoContacts) {
      try {
        const key = contactKey(str(wc.prenom).slice(0, 120), str(wc.nom).slice(0, 120));
        if (completing && knownContacts.has(key)) continue;
        knownContacts.add(key);
        db.prepare(
          `INSERT INTO directory_contacts (office_id, kind, first_name, last_name, email, mobile_phone, landline_phone, address_line1, address_line2, postal_code, city, country, notes, role, organization, created_by, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          officeId,
          'person',
          str(wc.prenom).slice(0, 120),
          str(wc.nom).slice(0, 120),
          str(wc.email).slice(0, 160),
          str(wc.telephone1).slice(0, 50),
          str(wc.telephone2).slice(0, 50),
          str(wc.adresse1).slice(0, 200),
          str(wc.adresse2).slice(0, 200),
          str(wc.code_postal).slice(0, 20),
          str(wc.ville).slice(0, 120),
          'France',
          str(wc.profession).slice(0, 4000),
          str(wc.profession).slice(0, 120),
          '',
          userId,
          userId
        );
        importedContacts += 1;
      } catch (err) {
        errors.push({ entity: 'contact', message: `ID ${str(wc.id)}: ${err instanceof Error ? err.message : 'Erreur'}` });
      }
    }

    // Médecins traitants des patients, après les contacts : celui qui y figure déjà, avec ses
    // coordonnées, n'est pas ajouté une seconde fois.
    for (const name of primaryDoctors) addPrimaryDoctorToDirectory(name, officeId, userId);

    // ---- Documents patients (courriers entrants) ----
    // courrier_entrant stores metadata; the actual file bytes were extracted from the zip's
    // patients/ folder into weoDocumentFiles before the transaction.
    // patient_documents cascade-delete from patients, so no explicit DELETE is needed here.
    for (const wc of weoCourriers) {
      try {
        const patientId = patientForWeo(str(wc.patient));
        if (!patientId) continue;
        const fileName = str(wc.titre);
        if (!fileName) continue;
        const fileData = weoDocumentFiles.get(fileName);
        if (!fileData) continue; // file not present in zip (e.g. .data import without folder)

        const consultationId = weoConsultationIdToOsteoId.get(str(wc.consultation)) ?? null;
        const createdAt = parseWeoDate(wc.date_courrier)
          ? `${parseWeoDate(wc.date_courrier)}T00:00:00.000Z`
          : new Date().toISOString();

        const added = db.prepare(
          `INSERT OR IGNORE INTO patient_documents
            (document_ref, patient_id, consultation_id, office_id, created_by, file_name, mime_type, size_bytes, title_cipher, comment_cipher, content_cipher, document_type, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          `doc-weo-${str(wc.id)}`,
          patientId,
          consultationId,
          officeId,
          null,
          fileName,
          fileData.mimeType,
          fileData.sizeBytes,
          null,
          wc.comment ? encryptSensitiveField(str(wc.comment)) : null,
          encryptSensitiveField(fileData.base64),
          'document',
          createdAt
        );
        importedDocuments += Number(added.changes); // déjà présent : ignoré
        const orphan = trackOrphan(str(wc.patient), patientId);
        if (orphan) {
          const doc = /** @type {any} */ (db.prepare('SELECT id FROM patient_documents WHERE document_ref = ?').get(`doc-weo-${str(wc.id)}`));
          if (doc) orphan.documents.push(Number(doc.id));
        }
      } catch (err) {
        errors.push({ entity: 'document', message: `ID ${str(wc.id)}: ${err instanceof Error ? err.message : 'Erreur'}` });
      }
    }

    // ---- Liens de parenté ----
    // Liens de parenté WebOsteo (table lien_parente : deux numéros de fiche et un commentaire),
    // repris par numéro de fiche. Le commentaire (« fille », « conjoint »…) ne dit pas dans quel
    // sens il se lit : il est posé sur les deux fiches. Un lien déjà saisi n'est pas écrasé.
    let weoLiensParente = [];
    try { weoLiensParente = weoDb.prepare('SELECT * FROM lien_parente').all(); } catch { /* table may not exist */ }

    const linkedPatientIds = new Set();
    for (const lp of weoLiensParente) {
      try {
        // Support multiple possible column name conventions
        const pid1 = str(lp.patient ?? lp.patient1 ?? lp.id_patient ?? lp.patient_id ?? '');
        const pid2 = str(lp.patient_lie ?? lp.patient2 ?? lp.id_patient_lie ?? lp.patient_lie_id ?? '');
        const osteoId1 = weoPatientIdToOsteoId.get(pid1);
        const osteoId2 = weoPatientIdToOsteoId.get(pid2);
        if (!osteoId1 || !osteoId2) continue; // lien vers un patient absent de la sauvegarde
        const relation = weoHtmlToText(lp.comment);
        if (linkPatients(osteoId1, osteoId2, relation)) {
          linkPatients(osteoId2, osteoId1, relation);
          linkedPatientIds.add(osteoId1).add(osteoId2);
        }
      } catch (err) {
        errors.push({ entity: 'lien_parente', message: err instanceof Error ? err.message : 'Erreur' });
      }
    }
    updatedRelatedPeople = linkedPatientIds.size;

    // ---- Remises bancaires (comptabilité) ----
    // WebOsteo stores remittances either as two separate typed tables (remise_cheque /
    // remise_especes — current schema) or as a single generic table (older schemas).
    // We try the two-table approach first, then fall back to the generic candidates.

    const insertDeposit = (/** @type {any} */ wr, /** @type {any} */ type, /** @type {any} */ amountCents, /** @type {any} */ paiementIdsByRemise) => {
      const weoRemiseId = str(wr.id ?? '');
      const occurredRaw = wr.date_remise ?? wr.date_encaissement ?? wr.date_depot ?? wr.date ?? null;
      const occurredAt = parseWeoDate(occurredRaw);
      if (!occurredAt) return;

      const rawBanque = str(wr.banque ?? wr.etablissement ?? wr.bank ?? '');
      const reference = str(wr.reference ?? wr.code ?? wr.ref ?? '');
      const notes = str(wr.commentaire ?? wr.comment ?? wr.libelle ?? wr.notes ?? '');
      const title = type === 'especes' ? 'Remise d\'especes' : 'Remise de cheques';
      const createdByLogin = str(wr.createdby ?? wr.utilisateur ?? wr.login ?? '');
      const ownerUser = findOfficeUser(createdByLogin);
      const ownerUserId = ownerUser ? ownerUser.id : null;

      // Mode « compléter » : la remise du même type, code et jour est déjà là.
      if (completing && db.prepare('SELECT 1 FROM accounting_deposits WHERE office_id = ? AND type = ? AND deposit_code = ? AND occurred_at = ?')
        .get(officeId, type, reference || `WEO-${weoRemiseId}`, `${occurredAt}T10:00:00.000Z`)) return;

      const depositResult = db.prepare(
        `INSERT INTO accounting_deposits (occurred_at, office_id, owner_user_id, type, deposit_code, bank_name_cipher, account_label, title, amount_cents, currency, notes, retrocession_percent, retrocession_recipient, is_deleted, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        `${occurredAt}T10:00:00.000Z`,
        officeId,
        ownerUserId,
        type,
        reference || `WEO-${weoRemiseId}`,
        rawBanque ? encryptSensitiveField(rawBanque) : '',
        '',
        title,
        amountCents,
        'EUR',
        notes,
        0,
        '',
        0,
        ownerUserId
      );
      const depositId = Number(depositResult.lastInsertRowid);
      importedDeposits += 1;
      // Bordereau d'origine : le fichier de l'archive porte l'identifiant de la remise.
      const slip = weoDocumentFiles?.get(`remises-cheques/bordereau-remise-${weoRemiseId}.pdf`);
      if (slip && slip.mimeType === 'application/pdf') {
        db.prepare('UPDATE accounting_deposits SET source_document_cipher = ? WHERE id = ?').run(encryptSensitiveField(slip.base64), depositId);
      }

      const linkedPaiementIds = paiementIdsByRemise.get(weoRemiseId) ?? [];
      for (const weoPaiementId of linkedPaiementIds) {
        const osteoIpId = weoPaymentIdToOsteoInvoicePaymentId.get(weoPaiementId);
        if (!osteoIpId) continue;
        try {
          db.prepare(
            `INSERT OR IGNORE INTO accounting_deposit_items (deposit_id, source_type, source_id, created_at) VALUES (?, ?, ?, ?)`
          ).run(depositId, 'payment', osteoIpId, new Date().toISOString());
        } catch { /* ignore duplicate / FK errors */ }
      }
    };

    // Approach 1: two dedicated tables (remise_cheque / remise_especes) — WebOsteo current schema
    let usedTwoTableApproach = false;
    try {
      const remiseCheques = weoDb.prepare('SELECT * FROM remise_cheque').all();
      const remiseEspeces = weoDb.prepare('SELECT * FROM remise_especes').all();
      usedTwoTableApproach = true;

      // In the two-table schema, each paiement references its remittance directly (no junction
      // table). Column names vary across versions, so resolve them defensively: prefer a typed
      // foreign key (id_remise_cheque / id_remise_especes), then fall back to a generic
      // id_remise/remise column disambiguated by the payment method.
      const chequeRemiseToPaiementIds = new Map();
      const especesRemiseToPaiementIds = new Map();
      const pushPaiement = (/** @type {any} */ map, /** @type {any} */ remiseKey, /** @type {any} */ paiementId) => {
        if (!remiseKey || !paiementId) return;
        if (!map.has(remiseKey)) map.set(remiseKey, []);
        map.get(remiseKey).push(paiementId);
      };
      for (const p of weoPaiements) {
        const pid = str(p.id);
        if (!pid) continue;
        const chequeRef = str(p.id_remise_cheque ?? p.remise_cheque ?? '');
        if (chequeRef) { pushPaiement(chequeRemiseToPaiementIds, chequeRef, pid); continue; }
        const especesRef = str(p.id_remise_especes ?? p.remise_especes ?? '');
        if (especesRef) { pushPaiement(especesRemiseToPaiementIds, especesRef, pid); continue; }
        const genericRef = str(p.id_remise ?? p.remise ?? '');
        if (!genericRef) continue;
        const method = str(p.moyen_paiement ?? p.mode_paiement ?? '').toLowerCase();
        if (method.includes('espece') || method.includes('cash')) {
          pushPaiement(especesRemiseToPaiementIds, genericRef, pid);
        } else if (method.includes('cheque') || method.includes('chèque')) {
          pushPaiement(chequeRemiseToPaiementIds, genericRef, pid);
        }
      }

      for (const wr of remiseCheques) {
        try {
          const amountCents = Math.round(num(wr.montant_cheques ?? wr.montant ?? 0) * 100);
          insertDeposit(wr, 'cheque', amountCents, chequeRemiseToPaiementIds);
        } catch (err) {
          errors.push({ entity: 'remise_cheque', message: `ID ${str(wr.id ?? '')}: ${err instanceof Error ? err.message : 'Erreur'}` });
        }
      }
      for (const wr of remiseEspeces) {
        try {
          const amountCents = Math.round(num(wr.montant ?? 0) * 100);
          insertDeposit(wr, 'especes', amountCents, especesRemiseToPaiementIds);
        } catch (err) {
          errors.push({ entity: 'remise_especes', message: `ID ${str(wr.id ?? '')}: ${err instanceof Error ? err.message : 'Erreur'}` });
        }
      }
    } catch { /* tables don't exist, fall through to generic approach */ }

    // Approach 2: generic single table (older WebOsteo schemas)
    if (!usedTwoTableApproach) {
      let weoRemises = [];
      let weoRemisePaiements = [];
      const remiseCandidates = ['encaissement', 'remise_bancaire', 'remise', 'depot_banque'];
      const remisePaiementCandidates = ['encaissement_paiement', 'remise_bancaire_paiement', 'remise_paiement', 'depot_banque_paiement'];

      for (let i = 0; i < remiseCandidates.length; i++) {
        try {
          weoRemises = weoDb.prepare(`SELECT * FROM ${remiseCandidates[i]}`).all();
          try { weoRemisePaiements = weoDb.prepare(`SELECT * FROM ${remisePaiementCandidates[i]}`).all(); } catch { /* no junction table */ }
          break;
        } catch { /* table not found, try next */ }
      }

      const paiementIdsByRemise = new Map();
      for (const rp of weoRemisePaiements) {
        const remiseId = str(rp.id_encaissement ?? rp.id_remise ?? rp.id_depot ?? rp.encaissement_id ?? rp.remise_id ?? '');
        const paiementId = str(rp.id_paiement ?? rp.paiement_id ?? '');
        if (!remiseId || !paiementId) continue;
        if (!paiementIdsByRemise.has(remiseId)) paiementIdsByRemise.set(remiseId, []);
        paiementIdsByRemise.get(remiseId).push(paiementId);
      }

      const mapRemiseType = (/** @type {any} */ raw) => {
        const v = str(raw).toLowerCase();
        if (v.includes('cheque') || v.includes('chèque') || v === 'ch') return 'cheque';
        if (v.includes('espece') || v.includes('espèce') || v.includes('cash') || v === 'es') return 'especes';
        return v || 'cheque';
      };

      for (const wr of weoRemises) {
        try {
          const type = mapRemiseType(wr.type_remise ?? wr.type_encaissement ?? wr.type ?? wr.mode ?? '');
          const amountCents = Math.round(num(wr.montant ?? wr.montant_total ?? wr.montant_cheques ?? wr.amount ?? 0) * 100);
          insertDeposit(wr, type, amountCents, paiementIdsByRemise);
        } catch (err) {
          errors.push({ entity: 'remise', message: `ID ${str(wr.id ?? '')}: ${err instanceof Error ? err.message : 'Erreur'}` });
        }
      }
    }

    // ---- Dépenses (comptabilité) ----
    // WebOsteo : table operation (type_operation = 'depense') + ses lignes operation_prestation.
    // Les deux tables sont absentes des anciens schémas : dans ce cas, rien à importer.
    let weoOperations = [];
    let weoOperationLines = [];
    try {
      weoOperations = weoDb.prepare('SELECT * FROM operation').all();
      weoOperationLines = weoDb.prepare('SELECT * FROM operation_prestation').all();
    } catch { /* tables absentes */ }

    const linesByOperation = new Map();
    for (const line of weoOperationLines) {
      const key = str(line.operation);
      if (!linesByOperation.has(key)) linesByOperation.set(key, []);
      linesByOperation.get(key).push(line);
    }

    const knownExpenses = new Map(); // jour|titre|montant -> nombre déjà présent
    if (completing) {
      for (const /** @type {any} */ e of db.prepare('SELECT occurred_at, title, amount_cents FROM accounting_expenses WHERE office_id = ?').all(officeId)) {
        const key = `${String(e.occurred_at).slice(0, 10)}|${e.title}|${e.amount_cents}`;
        knownExpenses.set(key, (knownExpenses.get(key) ?? 0) + 1);
      }
    }
    for (const op of weoOperations) {
      try {
        if (str(op.type_operation).toLowerCase() !== 'depense') continue;
        const occurredAt = parseWeoDate(op.date_operation);
        if (!occurredAt) continue;

        const lines = linesByOperation.get(str(op.id)) ?? [];
        const amountCents = Math.round(
          lines.reduce((/** @type {number} */ sum, /** @type {any} */ line) => sum + num(line.quantite || 1) * num(line.montant_ht) * (1 + num(line.tva) / 100), 0) * 100
        );
        if (amountCents <= 0) continue;

        // Le libellé de la ligne est le nom donné par le praticien ; WebOsteo y laisse son
        // texte d'exemple quand il n'a pas été rempli. « nom » est l'intitulé du relevé bancaire.
        const bankLabel = str(op.nom);
        const lineLabel = lines.map((/** @type {any} */ line) => str(line.libelle)).filter((/** @type {string} */ label) => label && label !== 'Libellé de l\'opération').join(', ');
        const title = (lineLabel || bankLabel || 'Dépense').slice(0, 200);
        const notes = [lineLabel ? bankLabel : '', str(op.paiement_comment)].filter(Boolean).join(' — ');

        // Mode « compléter » : une dépense du même jour, titre et montant est déjà là.
        const expenseKey = `${occurredAt}|${title}|${amountCents}`;
        if ((knownExpenses.get(expenseKey) ?? 0) > 0) {
          knownExpenses.set(expenseKey, knownExpenses.get(expenseKey) - 1);
          continue;
        }

        const createdByLogin = str(op.createdby);
        const ownerUser = findOfficeUser(createdByLogin);
        const ownerUserId = ownerUser ? ownerUser.id : null;

        db.prepare(
          `INSERT INTO accounting_expenses
            (occurred_at, office_id, owner_user_id, title, amount_cents, currency, payment_method, notes, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(`${occurredAt}T10:00:00.000Z`, officeId, ownerUserId, title, amountCents, 'EUR', str(op.paiement_moyen), notes, ownerUserId);
        importedExpenses += 1;
      } catch (err) {
        errors.push({ entity: 'depense', message: `ID ${str(op.id ?? '')}: ${err instanceof Error ? err.message : 'Erreur'}` });
      }
    }

    // ---- Paramètres du cabinet ----
    // Seuls les champs encore vides du cabinet sont remplis : rien de ce qui a déjà été
    // réglé dans OsteoSoft n'est écrasé, et un second import ne change plus rien.
    try {
      const weoConfig = new Map();
      try {
        for (const row of weoDb.prepare('SELECT nom, valeur FROM config').all()) weoConfig.set(str(row.nom), str(row.valeur).replace(/\r/g, ''));
      } catch { /* table absente */ }
      const config = (/** @type {string} */ key) => weoConfig.get(key) ?? '';

      // En-tête : WebOsteo suffixe les clés par le numéro du cabinet (entete_ville_1). Les clés
      // sans suffixe gardent les valeurs d'exemple d'usine (« Votre ville », « 00000 »), à ignorer.
      const cabinetId = str(weoUsers.map((/** @type {any} */ u) => u.cabinet).find((/** @type {any} */ c) => str(c)));
      const hasCabinetHeader = cabinetId !== '' && [...weoConfig.keys()].some((k) => k.startsWith('entete_') && k.endsWith(`_${cabinetId}`));
      const header = (/** @type {string} */ key) => {
        if (hasCabinetHeader) return config(`entete_${key}_${cabinetId}`);
        const raw = config(`entete_${key}`);
        return /^Votre |^[0 .]+$/.test(raw) ? '' : raw;
      };

      const office = db.prepare('SELECT * FROM offices WHERE id = ?').get(officeId);
      const candidates = {
        address_line1: header('adresse1'),
        address_line2: header('adresse2'),
        postal_code: header('cp'),
        city: header('ville'),
        phone_mobile: header('telephone_port'),
        phone_landline: header('telephone_fixe'),
        phone_fax: header('fax'),
        email: header('email'),
        website: header('site'),
        siret: header('siret'),
        adeli_code: header('adeli'),
        ape_naf_code: header('ape'),
        payment_reminder_letter_title: config('objet_lettre_relance_1'),
        payment_reminder_letter_content: config('contenu_lettre_relance_1')
      };
      for (const [column, value] of Object.entries(candidates)) {
        if (!value || str(office?.[column])) continue;
        db.prepare(`UPDATE offices SET ${column} = ? WHERE id = ?`).run(value, officeId);
        importedSettings += 1;
      }

      // Réglages à valeur par défaut : repris seulement si le cabinet est encore sur le défaut d'OsteoSoft.
      const flag = (/** @type {string} */ key) => config(key) === '1';
      const duration = Number.parseInt(config('agenda_duree_defaut'), 10);
      const defaults = [
        ['default_session_duration_minutes', 60, duration >= 5 && duration <= 480 ? duration : 60],
        ['invoice_show_insurance_fields', 0, flag('facture_force_secu') ? 1 : 0],
        ['invoice_hide_vat_mention', 0, flag('facture_skip_tva') ? 1 : 0],
        ['devise', 'EUR', /^[A-Z]{3}$/.test(config('devise')) ? config('devise') : 'EUR'],
        // Seul format WebOsteo connu : année + mois puis compteur remis à zéro chaque mois.
        ['invoice_number_format', 'AAAA-XXXXXX', config('format_num_facture') === 'AAAAMM' ? 'AAAAMM-XXXX : RAZ mensuelle (déconseillé)' : 'AAAA-XXXXXX']
      ];
      for (const [column, defaultValue, value] of defaults) {
        if (value === defaultValue || office?.[column] !== defaultValue) continue;
        db.prepare(`UPDATE offices SET ${column} = ? WHERE id = ?`).run(value, officeId);
        importedSettings += 1;
      }

      // Réglages d'affichage : communs au cabinet dans WebOsteo, propres à chaque utilisateur dans
      // OsteoSoft. Ils sont donnés aux comptes créés par cet import, jamais à un compte existant.
      if (weoConfig.size > 0) {
        const bounded = (/** @type {string} */ key, /** @type {number} */ min, /** @type {number} */ max, /** @type {number} */ fallback) => {
          const n = Number.parseInt(config(key), 10);
          return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
        };
        const shown = (/** @type {string} */ key, /** @type {number} */ fallback) => (weoConfig.has(key) ? (flag(key) ? 1 : 0) : fallback);
        const setPreferences = db.prepare(
          `INSERT INTO user_preference (user_id, slot_duration_minutes, display_height, consultation_order, group_consultations_by_year_from,
             show_weekend, show_patient_sex, show_patient_mobile_phone, show_patient_landline_phone, show_appointment_comment, patient_remarks_display)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO NOTHING`
        );
        for (const id of createdUserIds) {
          setPreferences.run(
            id,
            bounded('agenda_duree_creneau', 5, 50, 15),
            bounded('agenda_hauteur_creneau', 14, 35, 14),
            // Le tri de WebOsteo (consult_tri_decroissant) n'est volontairement pas repris : récentes d'abord.
            'Antichronologique',
            // group_consult compte des consultations, ce réglage-ci des années : pas repris non plus.
            DEFAULT_GROUP_CONSULTATIONS_BY_YEAR_FROM,
            shown('agenda_weekend', 0),
            shown('agenda_display_sexe', 1),
            shown('agenda_display_telephone', 1),
            shown('agenda_display_telephone2', 0),
            shown('agenda_display_comment', 1),
            new Map([['write', 'edit'], ['read', 'readonly']]).get(config('agenda_remarques_patient')) ?? 'hidden'
          );
        }
      }

      // Lettres types : les relances 2 et 3 et les lettres patients, si le cabinet n'en a aucune.
      // « Exemple de lettre type » est le modèle de démonstration livré avec WebOsteo.
      let existingLetters = [];
      try { existingLetters = JSON.parse(str(office?.patient_letters_json) || '[]'); } catch { /* JSON invalide : traité comme vide */ }
      if (!Array.isArray(existingLetters) || existingLetters.length === 0) {
        const letters = ['relance_2', 'relance_3', 'patient_1', 'patient_2', 'patient_3', 'patient_4', 'patient_5']
          .map((key) => ({ title: config(`objet_lettre_${key}`).slice(0, 200), content: config(`contenu_lettre_${key}`).slice(0, 20000) }))
          .filter((letter) => letter.title && letter.content && letter.title !== 'Exemple de lettre type');
        if (letters.length) {
          db.prepare('UPDATE offices SET patient_letters_json = ? WHERE id = ?').run(JSON.stringify(letters), officeId);
          importedSettings += letters.length;
        }
      }

      // Tarifs : les prestations WebOsteo dont le libellé n'existe pas encore dans le cabinet.
      let weoPrestations = [];
      try { weoPrestations = weoDb.prepare('SELECT * FROM prestation ORDER BY ordre').all(); } catch { /* table absente */ }
      const existingServices = db.prepare('SELECT label, is_child FROM service_types WHERE office_id = ?').all(officeId);
      const knownLabels = new Set(existingServices.map((/** @type {any} */ s) => str(s.label).toLowerCase()));
      let hasChildService = existingServices.some((/** @type {any} */ s) => Number(s.is_child) === 1);
      for (const prestation of weoPrestations) {
        const label = str(prestation.libelle).slice(0, 200);
        if (!label || num(prestation.deleted) === 1 || knownLabels.has(label.toLowerCase())) continue;
        // Un seul tarif enfant par cabinet : le premier libellé « enfant », si aucun n'est déjà désigné.
        const isChild = !hasChildService && /enfant/i.test(label);
        db.prepare(
          `INSERT INTO service_types (office_id, label, amount_ht_cents, vat_rate, display_order, is_child) VALUES (?, ?, ?, ?, ?, ?)`
        ).run(officeId, label, Math.round(num(prestation.montant_ht) * 100), num(prestation.tva), knownLabels.size, isChild ? 1 : 0);
        knownLabels.add(label.toLowerCase());
        hasChildService = hasChildService || isChild;
        importedSettings += 1;
      }
    } catch (err) {
      errors.push({ entity: 'parametres', message: err instanceof Error ? err.message : 'Erreur' });
    }

    // ---- Listes de référence ----
    // Moyens de paiement : ceux d'OsteoSoft sont gardés, les autres sont ajoutés avec leur état
    // (actif ou non). « Acte gratuit », « En attente » et « Avoir » ne sont pas des moyens de
    // paiement dans OsteoSoft. Types d'antécédent : ajoutés à la liste proposée.
    try {
      const fold = (/** @type {any} */ v) => str(v).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      const known = db.prepare('SELECT label FROM payment_methods WHERE office_id = ?').all(officeId).map((/** @type {any} */ r) => fold(r.label));
      const isKnown = (/** @type {string} */ label) => ['acte gratuit', 'en attente', 'avoir'].includes(label)
        || known.some((/** @type {string} */ k) => k === label || k.includes(`(${label})`) || (label === 'cb' && k.startsWith('carte')));
      for (const /** @type {any} */ method of weoDb.prepare('SELECT libelle, enabled, ordre FROM moyen_paiement ORDER BY ordre').all()) {
        const label = str(method.libelle);
        if (!label || isKnown(fold(label))) continue;
        db.prepare('INSERT INTO payment_methods (office_id, system_key, label, is_active, display_order) VALUES (?, ?, ?, ?, ?)')
          .run(officeId, '', label, str(method.enabled) === '1' ? 1 : 0, known.length);
        known.push(fold(label));
        importedSettings += 1;
      }
    } catch { /* table absente */ }
    try {
      storeAntecedentTypes(weoDb.prepare('SELECT nom FROM type_antecedent ORDER BY ordre').all().map((/** @type {any} */ r) => str(r.nom)).filter(Boolean));
    } catch { /* table absente */ }

    // ---- Courriers sortants ----
    // Rangés dans les documents du patient de la consultation, en texte brut.
    try {
      for (const /** @type {any} */ letter of weoDb.prepare('SELECT * FROM courrier_sortant').all()) {
        const consultationId = weoConsultationIdToOsteoId.get(str(letter.consultation));
        const owner = /** @type {any} */ (consultationId ? db.prepare('SELECT patient_id FROM consultations WHERE id = ?').get(consultationId) : null);
        const content = Buffer.from(str(letter.contenu), 'utf8');
        if (!owner || content.length === 0) continue;
        const title = str(letter.titre) || 'Courrier';
        const day = parseWeoDate(str(letter.date_courrier).slice(0, 8));
        const added = db.prepare(
          `INSERT OR IGNORE INTO patient_documents
            (document_ref, patient_id, consultation_id, office_id, file_name, mime_type, size_bytes, title_cipher, content_cipher, document_type, created_at)
           VALUES (?, ?, ?, ?, ?, 'text/plain', ?, ?, ?, 'document', ?)`
        ).run(
          `doc-weo-sortant-${str(letter.id)}`, owner.patient_id, consultationId, officeId, `${title}.txt`, content.length,
          encryptSensitiveField(title), encryptSensitiveField(content.toString('base64')), day ? `${day}T00:00:00.000Z` : new Date().toISOString()
        );
        importedDocuments += Number(added.changes);
      }
    } catch { /* table absente */ }
    // Groupes d'éléments orphelins, ajoutés à ceux déjà notés sur la fiche des patients supprimés.
    if (orphanGroups.size && deletedPatientsHolderId) {
      const holderRow = /** @type {any} */ (db.prepare('SELECT cipher_medical_notes FROM patients WHERE id = ?').get(deletedPatientsHolderId));
      const holderNotes = readNotes(holderRow?.cipher_medical_notes);
      const known = holderNotes.webosteoOrphans && typeof holderNotes.webosteoOrphans === 'object' ? holderNotes.webosteoOrphans : {};
      for (const [weoPid, group] of orphanGroups) {
        const before = known[weoPid] ?? {};
        /** @param {'consultations'|'appointments'|'invoices'|'documents'|'clues'} key */
        const union = (key) => [...new Set([...(Array.isArray(before[key]) ? before[key] : []), ...group[key]])];
        known[weoPid] = {
          consultations: union('consultations'), appointments: union('appointments'), invoices: union('invoices'),
          documents: union('documents'), clues: union('clues'),
          firstName: str(before.firstName) || group.firstName, birthDate: str(before.birthDate) || group.birthDate
        };
      }
      holderNotes.webosteoOrphans = known;
      orphanGroupCount = orphanGroups.size;
      db.prepare('UPDATE patients SET cipher_medical_notes = ? WHERE id = ?').run(encryptSensitiveField(JSON.stringify(holderNotes)), deletedPatientsHolderId);
    }
    })(); // end of atomic import transaction

    return {
      importedUsers,
      importedPatients,
      undecipheredPatients,
      orphanGroups: orphanGroupCount,
      importedConsultations,
      importedAppointments,
      importedInvoices,
      importedContacts,
      importedDeposits,
      importedExpenses,
      importedSettings,
      importedDocuments,
      updatedRelatedPeople,
      updatedPatients,
      errors,
      tempPasswords,
      listing: patientListing ? patientListing.stats : null
    };
  }

  /**
   * Documents du cabinet qu'un remplacement effacerait sans que la reprise en apporte (base seule,
   * sans les fichiers de la sauvegarde .bck). 0 si elle en apporte. Les courriers écrits dans WebOsteo
   * sont dans la base elle-même : ceux que cette reprise remet en place ne comptent pas.
   * @param {{ weoDb: Db, officeId: number, weoDocumentFiles: Map<string, any> }} params
   */
  function countDocumentsLostByReplace({ weoDb, officeId, weoDocumentFiles }) {
    /** @param {string} sql @returns {any[]} */
    const read = (sql) => { try { return weoDb.prepare(sql).all(); } catch { return []; /* table absente */ } };
    if (read('SELECT titre FROM courrier_entrant').some((row) => weoDocumentFiles.has(str(row.titre)))) return 0;
    const restored = read("SELECT id FROM courrier_sortant WHERE TRIM(COALESCE(contenu, '')) != '' AND consultation IN (SELECT id FROM consultation)")
     .map((row) => `doc-weo-sortant-${str(row.id)}`);
    return Number(/** @type {any} */ (db.prepare(
      `SELECT COUNT(*) AS n FROM patient_documents
       WHERE patient_id IN (SELECT id FROM patients WHERE ${REPLACED_PATIENTS_SQL})
         AND document_ref NOT IN (SELECT value FROM json_each(@restored))`
    ).get({ officeId, restored: JSON.stringify(restored) })).n);
  }

  return { importWebOsteoDatabase, countDocumentsLostByReplace };
}
