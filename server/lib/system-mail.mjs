// E-mails envoyés par l'application elle-même (mot de passe oublié, confirmation, invitation).
//
// Expéditeur, dans l'ordre :
// 1. offre hébergée : le serveur SMTP de la plateforme (OSTEOSOFT_PLATFORM_SMTP_*) ;
// 2. sinon, la boîte déjà connectée par un administrateur (Microsoft 365, puis SMTP).
//    Seul un administrateur convient : il peut déjà réinitialiser les mots de passe, la boîte
//    d'un praticien ne doit pas voir passer les liens des autres comptes. Aucune copie n'est
//    gardée dans sa boîte (ni copie cachée SMTP, ni « Éléments envoyés » Microsoft 365).
// Sans expéditeur, rien n'est proposé : l'écran de connexion garde son message habituel.

import nodemailer from 'nodemailer';

/**
 * @typedef {{ host: string, port: number, security: string, username: string, password: string, from: string, fromName: string }} PlatformSmtp
 * @param {{
 *   db: any,
 *   smtpMail: { getAccount: (userId: number) => unknown, sendMail: Function },
 *   microsoft365: { getAccount: (userId: number) => unknown, sendMail: Function },
 *   platformSmtp: PlatformSmtp | null,
 *   allowInsecure?: boolean,
 *   createTransport?: typeof nodemailer.createTransport
 * }} deps
 */
export function createSystemMailer({ db, smtpMail, microsoft365, platformSmtp, allowInsecure = false, createTransport = nodemailer.createTransport }) {
  /** Premier administrateur actif dont une boîte d'envoi est connectée. */
  function adminSenderId() {
    /** @type {any} */
    const row = db.prepare(
      `SELECT u.id FROM users u
       WHERE u.is_active = 1 AND (u.role = 'admin' OR u.profile_id = 'super-admin')
         AND (EXISTS (SELECT 1 FROM microsoft365_accounts m WHERE m.user_id = u.id)
              OR EXISTS (SELECT 1 FROM smtp_accounts s WHERE s.user_id = u.id))
       ORDER BY u.id LIMIT 1`
    ).get();
    return row ? Number(row.id) : null;
  }

  const available = () => Boolean(platformSmtp) || adminSenderId() !== null;

  /**
   * @param {{ to: string, subject: string, text: string }} mail
   * @returns {Promise<'platform' | 'microsoft365' | 'smtp'>}
   */
  async function send({ to, subject, text }) {
    if (platformSmtp) {
      const transport = createTransport({
        host: platformSmtp.host,
        port: platformSmtp.port,
        // En test seulement (allowInsecure), le faux serveur local ne parle qu'en clair.
        secure: !allowInsecure && platformSmtp.security === 'ssl',
        requireTLS: !allowInsecure && platformSmtp.security === 'starttls',
        ignoreTLS: allowInsecure,
        auth: platformSmtp.username ? { user: platformSmtp.username, pass: platformSmtp.password } : undefined,
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 30000
      });
      try {
        await transport.sendMail({ from: { name: platformSmtp.fromName, address: platformSmtp.from }, to, subject, text });
      } finally {
        transport.close();
      }
      return 'platform';
    }
    const userId = adminSenderId();
    if (userId === null) throw new Error('Aucune boîte d\'envoi configurée.');
    const mail = { to, subject, body: text, attachments: [] };
    if (microsoft365.getAccount(userId)) {
      await microsoft365.sendMail(userId, mail, { noCopy: true });
      return 'microsoft365';
    }
    await smtpMail.sendMail(userId, mail, { noCopy: true });
    return 'smtp';
  }

  return { available, send };
}
