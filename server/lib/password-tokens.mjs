// Liens à usage unique pour choisir un mot de passe : « mot de passe oublié » (15 minutes)
// et invitation d'un nouvel utilisateur (72 heures).
//
// - Jeton aléatoire de 32 octets, transmis une seule fois (dans l'e-mail) ; seule son
//   empreinte SHA-256 est stockée : une copie de la base ne permet pas de s'en servir.
// - Un jeton ne sert qu'une fois ; un nouveau lien pour un compte annule les précédents.
// - Les lignes restent quelques jours pour compter les demandes récentes (limitation par
//   compte), puis sont purgées.

import crypto from 'node:crypto';

export const RESET_TOKEN_TTL_MS = 15 * 60 * 1000;
export const INVITE_TOKEN_TTL_MS = 72 * 60 * 60 * 1000;

/** @param {string} token */
const fingerprint = (token) => crypto.createHash('sha256').update(token).digest('hex');

/** @param {any} db */
export function createPasswordTokens(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS password_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      purpose TEXT NOT NULL CHECK (purpose IN ('reset', 'invite')),
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_password_tokens_user ON password_tokens(user_id);
  `);

  /**
   * Crée un lien pour ce compte et annule ceux encore ouverts. Renvoie le jeton en clair,
   * à mettre dans l'e-mail et nulle part ailleurs.
   * @param {number} userId @param {'reset' | 'invite'} purpose @param {number} ttlMs
   */
  function issue(userId, purpose, ttlMs) {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = new Date();
    db.transaction(() => {
      db.prepare('UPDATE password_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL').run(now.toISOString(), userId);
      db.prepare('INSERT INTO password_tokens (user_id, purpose, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
        .run(userId, purpose, fingerprint(token), now.toISOString(), new Date(now.getTime() + ttlMs).toISOString());
    })();
    return token;
  }

  /**
   * Utilise un jeton : valable, non expiré, jamais servi. Renvoie le compte et l'usage, ou null.
   * @param {unknown} token
   * @returns {{ userId: number, purpose: 'reset' | 'invite' } | null}
   */
  function consume(token) {
    if (typeof token !== 'string' || token.length < 40 || token.length > 100) return null;
    const now = new Date().toISOString();
    return db.transaction(() => {
      /** @type {any} */
      const row = db.prepare('SELECT id, user_id, purpose FROM password_tokens WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?')
        .get(fingerprint(token), now);
      if (!row) return null;
      db.prepare('UPDATE password_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL').run(now, row.user_id);
      return { userId: Number(row.user_id), purpose: row.purpose };
    })();
  }

  /** Liens demandés pour ce compte depuis windowMs (limitation par compte). @param {number} userId @param {'reset' | 'invite'} purpose @param {number} windowMs */
  function countRecent(userId, purpose, windowMs) {
    const since = new Date(Date.now() - windowMs).toISOString();
    return Number(db.prepare('SELECT COUNT(*) AS n FROM password_tokens WHERE user_id = ? AND purpose = ? AND created_at > ?').get(userId, purpose, since).n);
  }

  /** Annule les liens encore ouverts : d'un compte, ou de tous (restauration : les numéros de compte changent de titulaire). @param {number} [userId] */
  function revoke(userId) {
    const now = new Date().toISOString();
    return userId === undefined
      ? db.prepare('UPDATE password_tokens SET used_at = ? WHERE used_at IS NULL').run(now).changes
      : db.prepare('UPDATE password_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL').run(now, userId).changes;
  }

  /** Purge des liens de plus de 7 jours. */
  function purge() {
    const before = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    return db.prepare('DELETE FROM password_tokens WHERE expires_at < ?').run(before).changes;
  }

  return { issue, consume, countRecent, revoke, purge };
}
