// Import WebOsteo : export « base déchiffrée » (WebOsteo 3.9.0 et suivants).
//
// Copie de la base WebOsteo dont l'identité des patients est EN CLAIR, avec les mêmes
// patient.id que la sauvegarde : l'identité se lit par numéro, sans rapprochement.
// Les documents joints n'y sont pas, ils restent dans la sauvegarde .bck.

// @ts-ignore better-sqlite3 n'expose pas de types
import Database from 'better-sqlite3';

const IDENTITY_COLUMNS = /** @type {const} */ (['nom', 'prenom', 'telephone1', 'telephone2', 'email', 'adresse1', 'adresse2', 'code_postal', 'ville', 'secu']);

const str = (/** @type {any} */ v) => String(v ?? '').trim();

/**
 * Ouvre une base WebOsteo en mémoire : rien n'est écrit sur le disque, l'identité peut y être en clair.
 * Lève une erreur si ce n'est pas une base WebOsteo, avant que l'import n'efface quoi que ce soit.
 * @param {Buffer} buffer
 * @returns {any}
 */
export function openWebosteoDatabase(buffer) {
  // Une base enregistrée en mode WAL ne s'ouvre pas en mémoire : l'en-tête repasse en mode ordinaire.
  if (buffer.length > 20 && buffer[18] === 2) buffer.fill(1, 18, 20);
  const weoDb = new Database(buffer, { readonly: true });
  try {
    weoDb.prepare('SELECT id FROM patient LIMIT 1').get();
  } catch (error) {
    weoDb.close();
    throw error;
  }
  return weoDb;
}

/**
 * Identité en clair ? WebOsteo marque une base chiffrée dans sa table config ; l'export déchiffré
 * n'a plus ce marqueur. Second contrôle sur les noms : un nom chiffré ne doit jamais être repris.
 * @param {any} weoDb
 */
export function isClearDatabase(weoDb) {
  let config = [];
  try { config = weoDb.prepare("SELECT nom, valeur FROM config WHERE nom IN ('version', 'crypted', 'cryptedv2')").all(); } catch { /* table absente */ }
  if (!config.some((/** @type {any} */ c) => c.nom === 'version')) return false;
  if (config.some((/** @type {any} */ c) => c.nom !== 'version' && !['', '0'].includes(str(c.valeur)))) return false;
  const names = weoDb.prepare("SELECT nom FROM patient WHERE COALESCE(nom, '') != ''").all();
  return names.filter((/** @type {any} */ p) => /^[A-Za-z0-9+/]{16,}={0,2}$/.test(str(p.nom))).length * 2 <= names.length;
}

/**
 * Même usage que createListingMatcher, mais chaque patient est retrouvé par son numéro WebOsteo.
 * @param {any} clearDb Base déchiffrée
 */
export function createClearDatabaseMatcher(clearDb) {
  /** @type {Map<string, any>} */
  const byId = new Map(clearDb.prepare('SELECT * FROM patient').all().map((/** @type {any} */ p) => [str(p.id), p]));
  const stats = { total: byId.size, matched: 0, unique: 0, byFingerprint: 0, byCreated: 0, ambiguous: 0, none: 0, lengthMismatch: 0 };
  const samePatient = (/** @type {any} */ a, /** @type {any} */ b) => str(a.prenom).toLowerCase() === str(b.prenom).toLowerCase() && str(a.date_naissance) === str(b.date_naissance);

  return {
    stats,
    /** @param {{ id: any }} p */
    match(p) {
      const row = byId.get(str(p.id));
      if (!row) { stats.none++; return null; }
      stats.matched++;
      stats.unique++;
      return { ...Object.fromEntries(IDENTITY_COLUMNS.map((c) => [c, str(row[c])])), _confidence: 'exact' };
    },
    /** La base déchiffrée et la sauvegarde viennent-elles du même WebOsteo ? */
    belongsTo(/** @type {any} */ weoDb) {
      const patients = weoDb.prepare('SELECT id, prenom, date_naissance FROM patient').all();
      const same = patients.filter((/** @type {any} */ p) => byId.has(str(p.id)) && samePatient(p, byId.get(str(p.id)))).length;
      return same * 2 >= patients.length;
    }
  };
}
