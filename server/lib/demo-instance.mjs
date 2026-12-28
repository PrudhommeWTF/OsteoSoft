// Marqueur « instance de démonstration ».
//
// Une ligne de la table config (clé demo_instance), posée une seule fois, à la création de
// l'instance : assistant « démonstration » au premier démarrage, provision-office.mjs --demo
// (offre hébergée), ou première génération de seed-demo.mjs sur une base vide. Elle part
// avec les sauvegardes (la table config y est incluse).
//
// Des déclencheurs SQLite la protègent, quel que soit le code qui écrit : elle ne peut être
// ajoutée que sur une base sans aucune donnée (cabinet, patient, séance, rendez-vous,
// facture ou document), et ne peut jamais être modifiée ni retirée. Une instance de vrai
// cabinet ne devient donc jamais une démo, et une démo ne redevient jamais une instance réelle.

/** @typedef {any} Db */

export const DEMO_MARKER_KEY = 'demo_instance';

// Tables qui, non vides, font d'une base une instance en service (mêmes que isInstanceEmpty).
const DATA_TABLES = ['offices', 'patients', 'consultations', 'appointments', 'invoices', 'patient_documents'];

/** @param {Db} db */
export function installDemoMarkerGuards(db) {
  const anyData = DATA_TABLES.map((table) => `EXISTS (SELECT 1 FROM ${table})`).join(' OR ');
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS demo_marker_only_on_empty_instance
    BEFORE INSERT ON config
    WHEN NEW.key = '${DEMO_MARKER_KEY}' AND (${anyData})
    BEGIN
      SELECT RAISE(ABORT, 'Marqueur de démonstration refusé : cette instance contient déjà des données.');
    END;

    CREATE TRIGGER IF NOT EXISTS demo_marker_never_changes
    BEFORE UPDATE ON config
    WHEN OLD.key = '${DEMO_MARKER_KEY}' OR NEW.key = '${DEMO_MARKER_KEY}'
    BEGIN
      SELECT RAISE(ABORT, 'Le marqueur de démonstration ne peut pas être modifié.');
    END;

    CREATE TRIGGER IF NOT EXISTS demo_marker_never_removed
    BEFORE DELETE ON config
    WHEN OLD.key = '${DEMO_MARKER_KEY}'
    BEGIN
      SELECT RAISE(ABORT, 'Le marqueur de démonstration ne peut pas être retiré.');
    END;
  `);
}

/** @param {Db} db */
export function isDemoInstance(db) {
  return Boolean(db.prepare('SELECT 1 FROM config WHERE key = ?').get(DEMO_MARKER_KEY));
}

/**
 * Pose le marqueur sur une base vide. Sans effet s'il est déjà posé ; refusé (exception des
 * déclencheurs) si la base contient des données.
 * @param {Db} db
 */
export function markDemoInstance(db) {
  if (isDemoInstance(db)) return;
  db.prepare('INSERT INTO config (key, value) VALUES (?, ?)').run(DEMO_MARKER_KEY, '1');
}

/**
 * La sauvegarde vient-elle d'une instance de démonstration ? (données d'une sauvegarde : data)
 * @param {any} data
 */
export function isDemoBackupData(data) {
  return Array.isArray(data?.config) && data.config.some((/** @type {any} */ row) => row?.key === DEMO_MARKER_KEY);
}
