// Double authentification : application TOTP (RFC 6238), passkeys / clés de sécurité
// (WebAuthn, vérifiées par @simplewebauthn/server dans index.mjs), codes de secours,
// verrouillage après échecs, et étape intermédiaire de connexion.
//
// - Secret TOTP chiffré avec la clé de données ; il n'est montré qu'à l'activation.
// - Un code TOTP déjà accepté est refusé ensuite (dernier pas de 30 s mémorisé).
// - Codes de secours : 80 bits d'aléa chacun, seule leur empreinte SHA-256 est stockée.
// - Étape intermédiaire : jeton de 32 octets, 5 minutes, usage unique, gardé en mémoire
//   (un redémarrage du serveur demande de retaper le mot de passe). Il n'ouvre aucune route
//   de l'API : seules les routes de second facteur le lisent.

import crypto from 'node:crypto';
import * as OTPAuth from 'otpauth';
import QRCode from 'qrcode';

export const MFA_POLICIES = /** @type {const} */ (['disabled', 'optional', 'required']);
export const MFA_PENDING_TTL_MS = 5 * 60 * 1000;
export const MFA_LOCK_THRESHOLD = 5;
export const MFA_LOCK_MINUTES = 15;
const RECOVERY_CODE_COUNT = 10;
const TOTP_PERIOD_S = 30;
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const sha256 = (/** @type {string} */ value) => crypto.createHash('sha256').update(value).digest('hex');

/** Code de secours lisible : 4 groupes de 4 caractères sans ambiguïté (0/O, 1/I/L). */
function newRecoveryCode() {
  let code = '';
  for (let i = 0; i < 16; i += 1) {
    code += RECOVERY_ALPHABET[crypto.randomInt(RECOVERY_ALPHABET.length)];
    if (i % 4 === 3 && i < 15) code += '-';
  }
  return code;
}

const normalizeRecoveryCode = (/** @type {unknown} */ code) => String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * @param {any} db
 * @param {{ encrypt: (value: string) => string, decrypt: (value: string) => string }} crypt
 */
export function createMfaStore(db, { encrypt, decrypt }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_mfa_totp (
      user_id INTEGER PRIMARY KEY,
      secret_cipher TEXT NOT NULL,
      confirmed_at TEXT,
      last_used_step INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_passkeys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      credential_id TEXT NOT NULL UNIQUE,
      public_key TEXT NOT NULL,
      counter INTEGER NOT NULL DEFAULT 0,
      transports TEXT NOT NULL DEFAULT '[]',
      name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_user_passkeys_user ON user_passkeys(user_id);
    CREATE TABLE IF NOT EXISTS user_recovery_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      code_hash TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_user_recovery_codes_user ON user_recovery_codes(user_id);
    CREATE TABLE IF NOT EXISTS user_mfa_lockout (
      user_id INTEGER PRIMARY KEY,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT
    );
  `);

  // ----- TOTP -----

  /** @param {number} userId */
  function totpRow(userId) {
    return /** @type {any} */ (db.prepare('SELECT secret_cipher, confirmed_at, last_used_step FROM user_mfa_totp WHERE user_id = ?').get(userId));
  }

  /** @param {string} base32 @param {string} label */
  const totpFor = (base32, label = '') => new OTPAuth.TOTP({
    issuer: 'OsteoSoft', label, algorithm: 'SHA1', digits: 6, period: TOTP_PERIOD_S, secret: OTPAuth.Secret.fromBase32(base32)
  });

  /**
   * Prépare l'activation : nouveau secret, en attente du premier code. Renvoie la clé et le QR code
   * (seul moment où le secret quitte le serveur). null si une application est déjà active.
   * @param {number} userId @param {string} label
   */
  async function startTotp(userId, label) {
    if (totpRow(userId)?.confirmed_at) return null;
    const secret = new OTPAuth.Secret({ size: 20 }).base32;
    db.prepare(
      `INSERT INTO user_mfa_totp (user_id, secret_cipher, confirmed_at, last_used_step, created_at) VALUES (?, ?, NULL, 0, ?)
       ON CONFLICT(user_id) DO UPDATE SET secret_cipher = excluded.secret_cipher, confirmed_at = NULL, last_used_step = 0, created_at = excluded.created_at`
    ).run(userId, encrypt(secret), new Date().toISOString());
    const uri = totpFor(secret, label).toString();
    return { secret, uri, qrDataUrl: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) };
  }

  /**
   * Vérifie un code : une période avant ou après au plus, et jamais un pas déjà utilisé.
   * @param {any} row @param {number} userId @param {unknown} code
   */
  function checkTotp(row, userId, code) {
    const token = String(code ?? '').replace(/\s+/g, '');
    if (!row || !/^\d{6}$/.test(token)) return false;
    let delta;
    try {
      // Secret illisible (sauvegarde restaurée avec une autre clé) : code refusé, sans erreur.
      delta = totpFor(decrypt(row.secret_cipher)).validate({ token, window: 1 });
    } catch {
      return false;
    }
    if (delta === null) return false;
    const step = Math.floor(Date.now() / 1000 / TOTP_PERIOD_S) + delta;
    // Mise à jour conditionnelle : deux requêtes simultanées avec le même code, une seule passe.
    return db.prepare('UPDATE user_mfa_totp SET last_used_step = ? WHERE user_id = ? AND last_used_step < ?').run(step, userId, step).changes === 1;
  }

  /** Premier code : l'application devient active. @param {number} userId @param {unknown} code */
  function confirmTotp(userId, code) {
    const row = totpRow(userId);
    if (!row || row.confirmed_at || !checkTotp(row, userId, code)) return false;
    db.prepare('UPDATE user_mfa_totp SET confirmed_at = ? WHERE user_id = ?').run(new Date().toISOString(), userId);
    return true;
  }

  /** @param {number} userId @param {unknown} code */
  function verifyTotp(userId, code) {
    const row = totpRow(userId);
    return Boolean(row?.confirmed_at) && checkTotp(row, userId, code);
  }

  // ----- Passkeys -----

  /** @param {number} userId */
  function listPasskeys(userId) {
    return db.prepare('SELECT id, name, created_at, last_used_at FROM user_passkeys WHERE user_id = ? ORDER BY id').all(userId)
      .map((/** @type {any} */ row) => ({ id: Number(row.id), name: String(row.name), createdAt: row.created_at, lastUsedAt: row.last_used_at ?? null }));
  }

  /** Identifiants et transports, pour excludeCredentials / allowCredentials. @param {number} userId */
  function passkeyDescriptors(userId) {
    return db.prepare('SELECT credential_id, transports FROM user_passkeys WHERE user_id = ?').all(userId)
      .map((/** @type {any} */ row) => ({ id: String(row.credential_id), transports: JSON.parse(row.transports || '[]') }));
  }

  /** @param {number} userId @param {string} credentialId */
  function passkeyForUser(userId, credentialId) {
    /** @type {any} */
    const row = db.prepare('SELECT id, credential_id, public_key, counter, transports FROM user_passkeys WHERE user_id = ? AND credential_id = ?').get(userId, credentialId);
    return row ? {
      rowId: Number(row.id),
      credential: {
        id: String(row.credential_id),
        publicKey: new Uint8Array(Buffer.from(String(row.public_key), 'base64url')),
        counter: Number(row.counter),
        transports: JSON.parse(row.transports || '[]')
      }
    } : null;
  }

  /**
   * @param {number} userId
   * @param {{ id: string, publicKey: Uint8Array, counter: number, transports?: string[] }} credential
   * @param {string} name
   */
  function addPasskey(userId, credential, name) {
    db.prepare(
      'INSERT INTO user_passkeys (user_id, credential_id, public_key, counter, transports, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(userId, credential.id, Buffer.from(credential.publicKey).toString('base64url'), credential.counter,
      JSON.stringify(credential.transports ?? []), name, new Date().toISOString());
  }

  /** @param {number} rowId @param {number} counter */
  function touchPasskey(rowId, counter) {
    db.prepare('UPDATE user_passkeys SET counter = ?, last_used_at = ? WHERE id = ?').run(counter, new Date().toISOString(), rowId);
  }

  /** @param {number} userId @param {number} passkeyId */
  function removePasskey(userId, passkeyId) {
    return db.prepare('DELETE FROM user_passkeys WHERE user_id = ? AND id = ?').run(userId, passkeyId).changes === 1;
  }

  // ----- Codes de secours -----

  /** Nouveaux codes : les anciens ne valent plus rien. Renvoie les codes en clair, à montrer une fois. @param {number} userId */
  function regenerateRecoveryCodes(userId) {
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare('DELETE FROM user_recovery_codes WHERE user_id = ?').run(userId);
      const insert = db.prepare('INSERT INTO user_recovery_codes (user_id, code_hash, created_at) VALUES (?, ?, ?)');
      for (const code of codes) insert.run(userId, sha256(normalizeRecoveryCode(code)), now);
    })();
    return codes;
  }

  /** @param {number} userId @param {unknown} code */
  function useRecoveryCode(userId, code) {
    const normalized = normalizeRecoveryCode(code);
    if (normalized.length !== 16) return false;
    return db.prepare('UPDATE user_recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL')
      .run(new Date().toISOString(), userId, sha256(normalized)).changes === 1;
  }

  /** @param {number} userId */
  const remainingRecoveryCodes = (userId) =>
    Number(db.prepare('SELECT COUNT(*) AS n FROM user_recovery_codes WHERE user_id = ? AND used_at IS NULL').get(userId).n);

  // ----- État global -----

  /** @param {number} userId */
  function status(userId) {
    const totp = Boolean(totpRow(userId)?.confirmed_at);
    const passkeys = listPasskeys(userId);
    return { enabled: totp || passkeys.length > 0, totp, passkeys, recoveryCodesRemaining: remainingRecoveryCodes(userId) };
  }

  /** @param {number} userId */
  const hasFactor = (userId) => status(userId).enabled;

  /** @param {number} userId */
  function removeTotp(userId) {
    return db.prepare('DELETE FROM user_mfa_totp WHERE user_id = ?').run(userId).changes === 1;
  }

  /** Plus aucun facteur : les codes de secours n'ont plus d'objet. @param {number} userId */
  function dropRecoveryCodesIfNoFactor(userId) {
    if (!hasFactor(userId)) db.prepare('DELETE FROM user_recovery_codes WHERE user_id = ?').run(userId);
  }

  /** Supprime tous les seconds facteurs d'un compte (réinitialisation, suppression du compte). @param {number} userId */
  function clearAll(userId) {
    db.transaction(() => {
      for (const table of ['user_mfa_totp', 'user_passkeys', 'user_recovery_codes', 'user_mfa_lockout']) {
        db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(userId);
      }
    })();
    for (const [key, entry] of pending) if (entry.userId === userId) pending.delete(key);
  }

  // ----- Verrouillage après échecs -----

  /** @param {number} userId */
  function isLocked(userId) {
    /** @type {any} */
    const row = db.prepare('SELECT locked_until FROM user_mfa_lockout WHERE user_id = ?').get(userId);
    return Boolean(row?.locked_until && new Date(row.locked_until) > new Date());
  }

  /** Échec : après MFA_LOCK_THRESHOLD échecs, compte verrouillé MFA_LOCK_MINUTES minutes. Renvoie true si verrouillé. @param {number} userId */
  function recordFailure(userId) {
    db.prepare(
      `INSERT INTO user_mfa_lockout (user_id, failed_attempts, locked_until) VALUES (?, 1, NULL)
       ON CONFLICT(user_id) DO UPDATE SET failed_attempts = failed_attempts + 1`
    ).run(userId);
    /** @type {any} */
    const row = db.prepare('SELECT failed_attempts FROM user_mfa_lockout WHERE user_id = ?').get(userId);
    if (Number(row.failed_attempts) >= MFA_LOCK_THRESHOLD) {
      db.prepare('UPDATE user_mfa_lockout SET failed_attempts = 0, locked_until = ? WHERE user_id = ?')
        .run(new Date(Date.now() + MFA_LOCK_MINUTES * 60 * 1000).toISOString(), userId);
      return true;
    }
    return false;
  }

  /** @param {number} userId */
  function resetFailures(userId) {
    db.prepare('DELETE FROM user_mfa_lockout WHERE user_id = ?').run(userId);
  }

  // ----- Étape intermédiaire de connexion (mémoire) -----

  /** @type {Map<string, { userId: number, remember: boolean, stage: 'verify' | 'enroll', expiresAt: number, challenge?: string }>} */
  const pending = new Map();

  /** @param {number} userId @param {boolean} remember @param {'verify' | 'enroll'} stage */
  function createPending(userId, remember, stage) {
    const now = Date.now();
    for (const [key, entry] of pending) if (entry.expiresAt <= now || entry.userId === userId) pending.delete(key);
    const token = crypto.randomBytes(32).toString('base64url');
    pending.set(sha256(token), { userId, remember, stage, expiresAt: now + MFA_PENDING_TTL_MS });
    return token;
  }

  /** Lit l'étape sans la consommer. @param {unknown} token @param {'verify' | 'enroll'} stage */
  function getPending(token, stage) {
    if (typeof token !== 'string' || token.length < 40 || token.length > 100) return null;
    const entry = pending.get(sha256(token));
    if (!entry || entry.stage !== stage || entry.expiresAt <= Date.now()) return null;
    return entry;
  }

  /** Usage unique : supprimée au moment d'ouvrir la session. @param {string} token */
  function consumePending(token) {
    return pending.delete(sha256(token));
  }

  /** Restauration : les numéros de compte changent de titulaire. */
  function clearPending() {
    pending.clear();
    challenges.clear();
  }

  // ----- Défis WebAuthn d'enregistrement (profil), usage unique -----

  /** @type {Map<number, { challenge: string, expiresAt: number }>} */
  const challenges = new Map();

  /** @param {number} userId @param {string} challenge */
  function setRegistrationChallenge(userId, challenge) {
    challenges.set(userId, { challenge, expiresAt: Date.now() + MFA_PENDING_TTL_MS });
  }

  /** @param {number} userId */
  function takeRegistrationChallenge(userId) {
    const entry = challenges.get(userId);
    challenges.delete(userId);
    return entry && entry.expiresAt > Date.now() ? entry.challenge : null;
  }

  return {
    startTotp, confirmTotp, verifyTotp, removeTotp,
    listPasskeys, passkeyDescriptors, passkeyForUser, addPasskey, touchPasskey, removePasskey,
    regenerateRecoveryCodes, useRecoveryCode, remainingRecoveryCodes,
    status, hasFactor, dropRecoveryCodesIfNoFactor, clearAll,
    isLocked, recordFailure, resetFailures,
    createPending, getPending, consumePending, clearPending,
    setRegistrationChallenge, takeRegistrationChallenge
  };
}
