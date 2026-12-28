// Sessions révocables côté serveur.
//
// Le cookie de session reste un jeton signé (JWT), mais il porte désormais un identifiant
// de session (sid) qui doit exister dans la table user_sessions à chaque requête. Révoquer
// une session revient à supprimer sa ligne : le jeton devient inutilisable aussitôt, même
// s'il n'a pas encore expiré. Seule l'empreinte SHA-256 du sid est stockée.
//
// La session n'est valable que si son utilisateur existe encore et reste actif : supprimer
// ou désactiver un compte coupe donc ses sessions, d'où que vienne la modification.

import crypto from 'node:crypto';

/** @param {string} sid */
const fingerprint = (sid) => crypto.createHash('sha256').update(sid).digest('hex');

/** @param {any} db */
export function createSessionStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_sessions (
      sid_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
  `);

  /**
   * Ouvre une session et renvoie son identifiant (à placer dans le jeton, jamais stocké en clair).
   * @param {number} userId @param {number} maxAgeMs
   */
  function create(userId, maxAgeMs) {
    const sid = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    db.prepare('INSERT INTO user_sessions (sid_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(fingerprint(sid), userId, new Date(now).toISOString(), new Date(now + maxAgeMs).toISOString());
    return sid;
  }

  /**
   * Session existante, non expirée, de cet utilisateur, et utilisateur toujours actif.
   * @param {unknown} sid @param {unknown} userId
   */
  function isValid(sid, userId) {
    if (typeof sid !== 'string' || !sid) return false;
    /** @type {any} */
    const row = db.prepare(
      `SELECT s.user_id, s.expires_at, u.is_active
       FROM user_sessions s JOIN users u ON u.id = s.user_id
       WHERE s.sid_hash = ?`
    ).get(fingerprint(sid));
    return Boolean(row)
      && Number(row.user_id) === Number(userId)
      && Number(row.is_active) === 1
      && String(row.expires_at) > new Date().toISOString();
  }

  /** @param {unknown} sid */
  function revoke(sid) {
    if (typeof sid !== 'string' || !sid) return 0;
    return db.prepare('DELETE FROM user_sessions WHERE sid_hash = ?').run(fingerprint(sid)).changes;
  }

  /**
   * Toutes les sessions d'un utilisateur, sauf éventuellement celle en cours.
   * @param {number} userId @param {string} [exceptSid]
   */
  function revokeAllForUser(userId, exceptSid) {
    return db.prepare('DELETE FROM user_sessions WHERE user_id = ? AND sid_hash <> ?')
      .run(userId, exceptSid ? fingerprint(exceptSid) : '').changes;
  }

  /** Toutes les sessions de l'installation, sauf éventuellement celle en cours. @param {string} [exceptSid] */
  function revokeAll(exceptSid) {
    return db.prepare('DELETE FROM user_sessions WHERE sid_hash <> ?').run(exceptSid ? fingerprint(exceptSid) : '').changes;
  }

  /** Nettoyage régulier des sessions expirées. */
  function purgeExpired() {
    return db.prepare('DELETE FROM user_sessions WHERE expires_at <= ?').run(new Date().toISOString()).changes;
  }

  return { create, isValid, revoke, revokeAllForUser, revokeAll, purgeExpired };
}
