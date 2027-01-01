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

/** Comptes de la démonstration créée par l'assistant de premier démarrage, montrés sur la page de connexion. */
export const DEMO_ACCOUNTS = {
  admin: { username: 'admin', password: 'admin', label: 'Super-administrateur' },
  claire: { username: 'claire.martin', password: 'demo-claire', label: 'Claire Martin, ostéopathe à Nantes' },
  antoine: { username: 'antoine.rousseau', password: 'demo-antoine', label: 'Antoine Rousseau, ostéopathe à Rezé' }
};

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
 * Comptes à montrer sur la page de connexion : vide hors démo, et jamais un compte désactivé ou dont le
 * mot de passe a été changé. Une vérification argon2 coûte cher et la route est publique : une seule par
 * empreinte, gardée en mémoire.
 * @param {Db} db
 * @param {(hash: string, password: string) => Promise<boolean>} verify
 */
export function createDemoAccountList(db, verify) {
  /** @type {Map<string, { hash: string, valid: Promise<boolean> }>} */
  const checks = new Map();
  return async () => {
    if (!isDemoInstance(db)) return [];
    const shown = await Promise.all(Object.values(DEMO_ACCOUNTS).map(async (account) => {
      const hash = db.prepare('SELECT password_hash FROM users WHERE lower(username) = ? AND is_active = 1').get(account.username)?.password_hash;
      if (!hash) return null;
      let check = checks.get(account.username);
      if (!check || check.hash !== hash) {
        check = { hash, valid: verify(hash, account.password).catch(() => false) };
        checks.set(account.username, check);
      }
      return await check.valid ? account : null;
    }));
    return shown.filter((account) => account !== null);
  };
}

/**
 * La sauvegarde vient-elle d'une instance de démonstration ? (données d'une sauvegarde : data)
 * @param {any} data
 */
export function isDemoBackupData(data) {
  return Array.isArray(data?.config) && data.config.some((/** @type {any} */ row) => row?.key === DEMO_MARKER_KEY);
}
