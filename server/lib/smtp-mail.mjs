// Intégration « Envoi d'e-mail (SMTP) » : le praticien envoie depuis sa propre boîte, quel que soit
// son fournisseur, sans Microsoft 365.
//
// Exception assumée à la règle « aucun appel tiers », comme Microsoft 365 : rien n'est appelé tant
// qu'un praticien n'a pas saisi les réglages de SA boîte.
//
// - Un compte par utilisateur : chacun envoie depuis son adresse.
// - La connexion est toujours chiffrée (SSL/TLS ou STARTTLS) : le mot de passe ne part jamais en clair.
// - Le mot de passe est conservé chiffré au repos, comme les données patient, et n'est jamais renvoyé.
import nodemailer from 'nodemailer';

// Limite prudente : la plupart des fournisseurs refusent au-delà de 20 à 25 Mo, encodage compris.
export const SMTP_MAX_ATTACHMENTS_BYTES = 15 * 1024 * 1024;
// Ports d'envoi usuels seulement : l'adresse du serveur est saisie par l'utilisateur, on ne lui
// laisse pas faire sonder n'importe quel port depuis le serveur OsteoSoft.
const PORTS = [25, 465, 587, 2525];
// Un nom de serveur, pas une adresse IP : la dernière partie est faite de lettres.
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/;
const EMAIL = /^[^\s@<>,;"']+@[^\s@<>,;"']+\.[^\s@<>,;"']+$/;

export class SmtpMailError extends Error {
  /** @param {string} code @param {string} [message] */
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

/**
 * @param {any} db
 * @param {{ encrypt: (value: string) => string, decrypt: (value: string) => string, allowInsecure?: boolean, createTransport?: typeof nodemailer.createTransport }} deps
 */
export function createSmtpMail(db, deps) {
  const { encrypt, decrypt, allowInsecure = false, createTransport = nodemailer.createTransport } = deps;

  db.exec(`
    CREATE TABLE IF NOT EXISTS smtp_accounts (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      host TEXT NOT NULL,
      port INTEGER NOT NULL,
      security TEXT NOT NULL,
      username TEXT NOT NULL,
      password_cipher TEXT NOT NULL,
      from_email TEXT NOT NULL,
      from_name TEXT NOT NULL DEFAULT '',
      copy_to_self INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);

  /** @param {number} userId */
  const row = (userId) => db.prepare('SELECT * FROM smtp_accounts WHERE user_id = ?').get(userId);

  /** @param {number} userId */
  function getAccount(userId) {
    const r = row(userId);
    return r ? {
      host: String(r.host), port: Number(r.port), security: String(r.security), username: String(r.username),
      email: String(r.from_email), displayName: String(r.from_name), copyToSelf: Boolean(r.copy_to_self), updatedAt: String(r.updated_at)
    } : null;
  }

  /** @param {any} input @param {any} existing */
  function normalize(input, existing) {
    const host = String(input?.host ?? '').trim().toLowerCase();
    // En test seulement, un faux serveur local sans chiffrement est accepté.
    if (!(HOST.test(host) && host.length <= 253) && !(allowInsecure && host)) throw new SmtpMailError('invalid_host');
    const port = Number(input?.port);
    if (!Number.isInteger(port) || !(PORTS.includes(port) || allowInsecure)) throw new SmtpMailError('invalid_port');
    const security = String(input?.security ?? '');
    if (!(security === 'ssl' || security === 'starttls' || (allowInsecure && security === 'none'))) throw new SmtpMailError('invalid_security');
    const username = String(input?.username ?? '').trim();
    if (!username || username.length > 320) throw new SmtpMailError('invalid_username');
    // Mot de passe laissé vide à la modification : on garde celui qui est enregistré.
    const typed = String(input?.password ?? '');
    // Jamais vers un autre serveur ou un autre compte : il faut alors le saisir à nouveau.
    if (!typed && existing && (host !== existing.host || port !== Number(existing.port) || security !== existing.security || username !== existing.username)) {
      throw new SmtpMailError('password_required');
    }
    const password = typed || (existing ? decrypt(String(existing.password_cipher)) : '');
    if (!password || password.length > 1024) throw new SmtpMailError('invalid_password');
    const fromEmail = String(input?.email ?? '').trim();
    if (fromEmail.length > 254 || !EMAIL.test(fromEmail)) throw new SmtpMailError('invalid_email');
    const fromName = String(input?.displayName ?? '').replace(/[\r\n"<>]+/g, ' ').trim().slice(0, 120);
    return { host, port, security, username, password, fromEmail, fromName, copyToSelf: input?.copyToSelf !== false };
  }

  /** @param {{ host: string, port: number, security: string, username: string, password: string }} account */
  function transport(account) {
    return createTransport({
      host: account.host,
      port: account.port,
      // En test (allowInsecure), le faux serveur local ne parle qu'en clair, quel que soit le chiffrement choisi.
      secure: !allowInsecure && account.security === 'ssl',
      requireTLS: !allowInsecure && account.security === 'starttls',
      ignoreTLS: allowInsecure,
      auth: { user: account.username, pass: account.password },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 30000
    });
  }

  /** @param {any} error @returns {never} */
  function fail(error) {
    const detail = String(error?.response || error?.message || '').slice(0, 500);
    if (error?.code === 'EAUTH') throw new SmtpMailError('auth_failed', detail);
    if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ECONNREFUSED', 'ENOTFOUND', 'ETLS'].includes(error?.code)) throw new SmtpMailError('network', detail);
    if (error?.code === 'EENVELOPE') throw new SmtpMailError('recipient_refused', detail);
    throw new SmtpMailError('smtp_refused', detail);
  }

  /** Vérifie la connexion et l'identification, puis enregistre : un réglage enregistré est un réglage qui marche. */
  async function saveAccount(/** @type {number} */ userId, /** @type {any} */ input) {
    const account = normalize(input, row(userId));
    const mailer = transport(account);
    try {
      await mailer.verify();
    } catch (error) {
      fail(error);
    } finally {
      mailer.close();
    }
    db.prepare(`
      INSERT INTO smtp_accounts (user_id, host, port, security, username, password_cipher, from_email, from_name, copy_to_self, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET host = excluded.host, port = excluded.port, security = excluded.security,
        username = excluded.username, password_cipher = excluded.password_cipher, from_email = excluded.from_email,
        from_name = excluded.from_name, copy_to_self = excluded.copy_to_self, updated_at = CURRENT_TIMESTAMP
    `).run(userId, account.host, account.port, account.security, account.username, encrypt(account.password),
      account.fromEmail, account.fromName, account.copyToSelf ? 1 : 0);
    return getAccount(userId);
  }

  /** @param {number} userId */
  function disconnect(userId) {
    return db.prepare('DELETE FROM smtp_accounts WHERE user_id = ?').run(userId).changes > 0;
  }

  /**
   * @param {number} userId
   * @param {{ to: string, subject: string, body: string, html?: string, attachments: { fileName: string, mimeType: string, contentBase64: string }[] }} mail
   * @param {{ noCopy?: boolean }} [options] noCopy : pas de copie cachée à l'expéditeur (e-mails de l'application).
   */
  async function sendMail(userId, mail, options = {}) {
    const r = row(userId);
    if (!r) throw new SmtpMailError('not_configured');
    const bytes = mail.attachments.reduce((sum, a) => sum + Math.floor((a.contentBase64.length * 3) / 4), 0);
    if (bytes > SMTP_MAX_ATTACHMENTS_BYTES) throw new SmtpMailError('too_large');
    const mailer = transport({ host: r.host, port: r.port, security: r.security, username: r.username, password: decrypt(String(r.password_cipher)) });
    try {
      await mailer.sendMail({
        from: { name: String(r.from_name), address: String(r.from_email) },
        to: mail.to,
        // SMTP ne range rien dans « Éléments envoyés » : la copie cachée en tient lieu.
        bcc: r.copy_to_self && !options.noCopy ? String(r.from_email) : undefined,
        subject: mail.subject,
        text: mail.body,
        html: mail.html,
        attachments: mail.attachments.map((a) => ({ filename: a.fileName, content: Buffer.from(a.contentBase64, 'base64'), contentType: a.mimeType }))
      });
    } catch (error) {
      fail(error);
    } finally {
      mailer.close();
    }
    return { from: String(r.from_email) };
  }

  return { getAccount, saveAccount, disconnect, sendMail };
}
