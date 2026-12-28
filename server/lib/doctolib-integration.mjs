// Intégration Doctolib : jetons d'accès pour l'extension navigateur.
//
// L'extension s'exécute dans la session Doctolib du praticien et appelle
// OsteoSoft en cross-origin. Elle ne peut donc pas réutiliser le cookie de
// session + CSRF de l'application. On lui délivre un jeton porteur (Bearer)
// dédié, lié à un utilisateur, révocable, et dont seule l'empreinte SHA-256 est
// stockée en base (jamais le jeton en clair). Le jeton n'ouvre l'accès qu'aux
// rares routes qui montent le middleware d'auth alternatif (liste/création
// patient, création de rendez-vous) ; partout ailleurs il est sans effet.
// Il expire (DOCTOLIB_TOKEN_TTL_DAYS, 90 jours par défaut) et il est révoqué par
// « Déconnecter mes autres sessions » et par toute restauration de sauvegarde.
import crypto from 'node:crypto';

const TOKEN_PREFIX = 'osteo_dl_';
const TOKEN_BYTES = 24;

/** @param {string} plaintext */
function hashToken(plaintext) {
  return crypto.createHash('sha256').update(plaintext).digest('hex');
}

/**
 * Cabinets où une personne a un jeton actif à cet instant : ni révoqué, ni expiré.
 * @param {any[]} tokens lignes de doctolib_integration_tokens (de la base ou d'une sauvegarde)
 * @param {Date} at @param {(token: any) => number[]} officesOf
 * @returns {Set<number>}
 */
export function officesUsingDoctolib(tokens, at, officesOf) {
  return new Set(tokens
    .filter((token) => !token.revoked_at && !(token.expires_at && new Date(token.expires_at) <= at))
    .flatMap(officesOf));
}

/** @param {any} db @param {{ ttlDays?: number }} [options] */
export function createDoctolibIntegration(db, { ttlDays = 90 } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS doctolib_integration_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      office_id INTEGER,
      label TEXT NOT NULL DEFAULT '',
      token_sha256 TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_used_at TEXT,
      revoked_at TEXT,
      expires_at TEXT
    );
  `);
  /** Échéance d'un jeton créé maintenant (ISO). */
  const nextExpiry = () => new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000).toISOString();

  /**
   * Délivre un jeton. Le clair n'est retourné qu'ici, une seule fois.
   * @param {{ userId: number, officeId?: number | null, label?: string }} params
   */
  function issueToken({ userId, officeId = null, label = '' }) {
    const token = TOKEN_PREFIX + crypto.randomBytes(TOKEN_BYTES).toString('hex');
    const info = db
      .prepare(
        `INSERT INTO doctolib_integration_tokens (user_id, office_id, label, token_sha256, expires_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(userId, officeId ?? null, String(label).slice(0, 120), hashToken(token), nextExpiry());
    const row = db
      .prepare('SELECT created_at, expires_at FROM doctolib_integration_tokens WHERE id = ?')
      .get(Number(info.lastInsertRowid));
    return {
      id: Number(info.lastInsertRowid),
      token,
      label: String(label).slice(0, 120),
      officeId: officeId ?? null,
      createdAt: row?.created_at ?? null,
      expiresAt: row?.expires_at ?? null
    };
  }

  /**
   * Liste les jetons d'un utilisateur, sans jamais exposer l'empreinte.
   * @param {number} userId
   */
  function listTokens(userId) {
    return db
      .prepare(
        `SELECT id, office_id AS officeId, label, created_at AS createdAt,
                last_used_at AS lastUsedAt, revoked_at AS revokedAt, expires_at AS expiresAt,
                datetime(expires_at) <= datetime('now') AS expired
         FROM doctolib_integration_tokens
         WHERE user_id = ?
         ORDER BY id DESC`
      )
      .all(userId)
      .map((/** @type {any} */ r) => ({
        id: Number(r.id),
        officeId: r.officeId ?? null,
        label: r.label ?? '',
        createdAt: r.createdAt ?? null,
        lastUsedAt: r.lastUsedAt ?? null,
        expiresAt: r.expiresAt ?? null,
        expired: Boolean(r.expired),
        revoked: Boolean(r.revokedAt)
      }));
  }

  /**
   * Révoque un jeton de l'utilisateur. Idempotent : ne révoque qu'un jeton
   * actif lui appartenant. Renvoie true si une révocation a eu lieu.
   * @param {{ id: number, userId: number }} params
   */
  function revokeToken({ id, userId }) {
    const info = db
      .prepare(
        `UPDATE doctolib_integration_tokens
         SET revoked_at = ?
         WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
      )
      .run(new Date().toISOString(), id, userId);
    return info.changes > 0;
  }

  /**
   * Vérifie un jeton porteur. Renvoie le contexte (utilisateur, cabinet) si le
   * jeton est valide, non révoqué et non expiré, sinon null. Met à jour last_used_at.
   * @param {unknown} plaintext
   * @returns {{ tokenId: number, userId: number, officeId: number | null } | null}
   */
  function verifyToken(plaintext) {
    if (typeof plaintext !== 'string' || !plaintext.startsWith(TOKEN_PREFIX)) {
      return null;
    }
    const row = db
      .prepare(
        `SELECT id, user_id AS userId, office_id AS officeId
         FROM doctolib_integration_tokens
         WHERE token_sha256 = ? AND revoked_at IS NULL AND datetime(expires_at) > datetime('now')`
      )
      .get(hashToken(plaintext));
    if (!row) {
      return null;
    }
    db.prepare('UPDATE doctolib_integration_tokens SET last_used_at = ? WHERE id = ?')
      .run(new Date().toISOString(), Number(row.id));
    return {
      tokenId: Number(row.id),
      userId: Number(row.userId),
      officeId: row.officeId ?? null
    };
  }

  /**
   * Révoque tous les jetons actifs d'un utilisateur : mot de passe changé ou réinitialisé, double
   * authentification réinitialisée, compte désactivé ou supprimé. Renvoie le nombre révoqué.
   * @param {number} userId
   */
  function revokeAllForUser(userId) {
    return db
      .prepare('UPDATE doctolib_integration_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
      .run(new Date().toISOString(), userId).changes;
  }

  return { issueToken, listTokens, revokeToken, revokeAllForUser, verifyToken, nextExpiry };
}
