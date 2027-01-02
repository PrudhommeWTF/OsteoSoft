// Boîte d'envoi du praticien (Microsoft 365, SMTP), agenda du téléphone et jetons de l'extension Doctolib.
//
// Extrait de server/index.mjs sans changement de comportement. L'ordre des routes est celui
// d'avant ; ce qui sert aussi à d'autres domaines reste dans index.mjs et arrive par `deps`.

import rateLimit from 'express-rate-limit';
import { SUPER_ADMIN_PROFILE_ID } from '../access.mjs';
import { Microsoft365Error } from '../microsoft365.mjs';
import { renderPatientEmailHtml } from '../patient-email-template.mjs';
import { SmtpMailError } from '../smtp-mail.mjs';

/** @param {import('express').Express} app @param {Record<string, any>} deps */
export function registerIntegrationRoutes(app, deps) {
  const {
    authMiddleware, calendarFeed, canUserAccessPatient, db, doctolibIntegration, getUserAccessContext,
    isPatientProcessingRestricted, microsoft365, parseLargeBody, PROCESSING_RESTRICTED_MESSAGE, requirePermission,
    smtpMail, verifyOwnPassword, writeAuditLog, writeAuthSecurityLog
  } = deps;

  // --- Intégration Microsoft 365 : envoi de documents depuis la boîte du praticien ---
  // Le cabinet saisit l'identifiant de sa propre application Entra ID ; chaque praticien
  // connecte ensuite son compte (code à saisir, ou redirection si l'instance est en HTTPS).
  const MICROSOFT365_MESSAGES = {
    invalid_client_id: [400, 'Identifiant d\'application invalide : un identifiant de la forme xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx est attendu.'],
    invalid_tenant: [400, 'Identifiant d\'annuaire (locataire) invalide.'],
    invalid_origin: [400, 'Adresse d\'OsteoSoft invalide.'],
    https_required: [400, 'La connexion par redirection exige qu\'OsteoSoft soit servi en HTTPS. Utilisez la connexion par code.'],
    invalid_state: [400, 'Connexion Microsoft expirée ou invalide. Recommencez.'],
    not_configured: [409, 'Microsoft 365 n\'est pas configuré pour ce cabinet.'],
    not_connected: [409, 'Aucun compte Microsoft 365 connecté. Connectez-le dans Paramètres > Connexions.'],
    reconnect: [409, 'La connexion Microsoft 365 a expiré. Reconnectez votre compte dans Paramètres > Connexions.'],
    no_refresh_token: [502, 'Microsoft n\'a pas accordé de connexion durable. Vérifiez les autorisations de l\'application.'],
    too_large: [413, 'Pièces jointes trop volumineuses : 3 Mo au maximum par e-mail.'],
    network: [502, 'Microsoft 365 est injoignable depuis le serveur OsteoSoft.'],
    microsoft_refused: [502, 'Microsoft a refusé la demande.'],
    send_failed: [502, 'Microsoft n\'a pas accepté l\'envoi.']
  };

  /** @param {any} res @param {unknown} error */
  function sendMicrosoft365Error(res, error) {
    if (!(error instanceof Microsoft365Error)) throw error;
    const [status, message] = MICROSOFT365_MESSAGES[/** @type {keyof typeof MICROSOFT365_MESSAGES} */ (error.code)] ?? [500, 'Erreur Microsoft 365'];
    // Le détail renvoyé par Microsoft aide à corriger l'inscription d'application.
    const detail = error.message && error.message !== error.code ? String(error.message).slice(0, 500) : undefined;
    return res.status(status).json({ message, code: error.code, detail });
  }

  // --- Intégration « Envoi d'e-mail (SMTP) » : la boîte du praticien, quel que soit son fournisseur ---
  const SMTP_MESSAGES = {
    invalid_host: [400, 'Serveur d\'envoi invalide : un nom de serveur est attendu, par exemple smtp.gmail.com.'],
    invalid_port: [400, 'Port invalide : 465, 587, 2525 ou 25.'],
    invalid_security: [400, 'Choisissez un chiffrement : SSL/TLS ou STARTTLS.'],
    invalid_username: [400, 'Identifiant requis (souvent votre adresse e-mail).'],
    invalid_password: [400, 'Mot de passe requis.'],
    password_required: [400, 'Saisissez à nouveau le mot de passe : il est demandé dès que le serveur, le port, le chiffrement ou l\'identifiant change.'],
    invalid_email: [400, 'Adresse d\'expédition invalide.'],
    not_configured: [409, 'Aucune boîte d\'envoi configurée. Renseignez-la dans Paramètres > Connexions.'],
    too_large: [413, 'Pièces jointes trop volumineuses : 15 Mo au maximum par e-mail.'],
    auth_failed: [502, 'Le serveur d\'envoi refuse l\'identifiant ou le mot de passe. Chez Gmail, Yahoo ou iCloud, il faut un mot de passe d\'application.'],
    network: [502, 'Serveur d\'envoi injoignable depuis le serveur OsteoSoft : vérifiez le nom du serveur, le port et le chiffrement.'],
    recipient_refused: [502, 'Le serveur d\'envoi a refusé l\'adresse du destinataire ou celle de l\'expéditeur.'],
    smtp_refused: [502, 'Le serveur d\'envoi a refusé la demande.']
  };

  /** @param {any} res @param {unknown} error */
  function sendSmtpError(res, error) {
    if (!(error instanceof SmtpMailError)) throw error;
    const [status, message] = SMTP_MESSAGES[/** @type {keyof typeof SMTP_MESSAGES} */ (error.code)] ?? [500, 'Erreur d\'envoi SMTP'];
    // La réponse du serveur d'envoi aide à corriger les réglages.
    const detail = error.message && error.message !== error.code ? String(error.message).slice(0, 500) : undefined;
    return res.status(status).json({ message, code: error.code, detail });
  }

  app.get('/api/integrations/smtp', authMiddleware, (req, res) => res.json({ account: smtpMail.getAccount(req.user.sub) }));

  app.put('/api/integrations/smtp', authMiddleware, async (req, res) => {
    try {
      const account = await smtpMail.saveAccount(req.user.sub, req.body);
      // Ni mot de passe ni identifiant dans le journal.
      writeAuditLog(req.user.sub, 'UPDATE', 'smtp_accounts', String(req.user.sub), { host: account?.host, port: account?.port });
      return res.json({ account });
    } catch (error) {
      return sendSmtpError(res, error);
    }
  });

  app.delete('/api/integrations/smtp', authMiddleware, (req, res) => {
    if (smtpMail.disconnect(req.user.sub)) writeAuditLog(req.user.sub, 'DELETE', 'smtp_accounts', String(req.user.sub), {});
    return res.json({ account: null });
  });

  /** Cabinet demandé, s'il est accessible à l'utilisateur ; sinon null. @param {any} req @param {unknown} raw */
  function resolveAccessibleOfficeId(req, raw) {
    const officeId = Number(raw);
    if (!Number.isInteger(officeId) || officeId <= 0) return null;
    // Les routes sans requirePermission n'ont pas encore chargé les droits de l'utilisateur.
    const access = req.userAccess ?? getUserAccessContext(req.user.sub);
    const isAdmin = access?.role === 'admin' || access?.profileId === SUPER_ADMIN_PROFILE_ID;
    const officeIds = Array.isArray(access?.officeIds) ? access.officeIds : [];
    return isAdmin || officeIds.includes(officeId) ? officeId : null;
  }

  app.get('/api/integrations/microsoft365', authMiddleware, (req, res) => {
    const officeId = resolveAccessibleOfficeId(req, req.query.officeId);
    return res.json({
      settings: officeId ? microsoft365.getSettings(officeId) : null,
      account: microsoft365.getAccount(req.user.sub)
    });
  });

  app.put('/api/integrations/microsoft365/settings', authMiddleware, requirePermission('update-office-settings'), (req, res) => {
    const officeId = resolveAccessibleOfficeId(req, req.body?.officeId);
    if (!officeId) return res.status(403).json({ message: 'Cabinet non accessible' });
    try {
      const settings = microsoft365.saveSettings(officeId, { clientId: req.body?.clientId, tenantId: req.body?.tenantId });
      writeAuditLog(req.user.sub, settings ? 'UPDATE' : 'DELETE', 'microsoft365_settings', String(officeId), {});
      return res.json({ settings });
    } catch (error) {
      return sendMicrosoft365Error(res, error);
    }
  });

  app.post('/api/integrations/microsoft365/device/start', authMiddleware, async (req, res) => {
    const officeId = resolveAccessibleOfficeId(req, req.body?.officeId);
    if (!officeId) return res.status(403).json({ message: 'Cabinet non accessible' });
    try {
      return res.json(await microsoft365.startDeviceFlow(req.user.sub, officeId));
    } catch (error) {
      return sendMicrosoft365Error(res, error);
    }
  });

  app.post('/api/integrations/microsoft365/device/poll', authMiddleware, async (req, res) => {
    try {
      const result = await microsoft365.pollDeviceFlow(req.user.sub);
      if (result.status === 'connected') writeAuditLog(req.user.sub, 'CREATE', 'microsoft365_accounts', String(req.user.sub), {});
      return res.json(result);
    } catch (error) {
      return sendMicrosoft365Error(res, error);
    }
  });

  app.post('/api/integrations/microsoft365/authorize', authMiddleware, (req, res) => {
    const officeId = resolveAccessibleOfficeId(req, req.body?.officeId);
    if (!officeId) return res.status(403).json({ message: 'Cabinet non accessible' });
    try {
      return res.json(microsoft365.buildAuthorizeUrl(req.user.sub, officeId, req.body?.origin));
    } catch (error) {
      return sendMicrosoft365Error(res, error);
    }
  });

  // Retour de Microsoft : navigation du navigateur, donc session par cookie et réponse par redirection.
  app.get('/api/integrations/microsoft365/callback', authMiddleware, async (req, res) => {
    let outcome = 'connecte';
    try {
      await microsoft365.completeAuthorization(req.user.sub, req.query.state, req.query.code);
      writeAuditLog(req.user.sub, 'CREATE', 'microsoft365_accounts', String(req.user.sub), {});
    } catch (error) {
      if (!(error instanceof Microsoft365Error)) throw error;
      outcome = 'echec';
    }
    return res.redirect(`/parametres?section=integrations&microsoft365=${outcome}`);
  });

  app.delete('/api/integrations/microsoft365/account', authMiddleware, (req, res) => {
    if (microsoft365.disconnect(req.user.sub)) {
      writeAuditLog(req.user.sub, 'DELETE', 'microsoft365_accounts', String(req.user.sub), {});
    }
    return res.status(204).end();
  });

  // Envoi d'un ou plusieurs documents du dossier au patient, depuis la boîte du praticien connecté.
  // Le PDF est fourni par le navigateur (factures et comptes rendus y sont générés).
  app.post('/api/patients/:id/email', authMiddleware, requirePermission('read-patient-record'), parseLargeBody, async (req, res) => {
    const patientId = Number(req.params.id);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      return res.status(400).json({ message: 'Identifiant patient invalide' });
    }
    if (!db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(patientId)) {
      return res.status(404).json({ message: 'Patient introuvable' });
    }
    if (!canUserAccessPatient(patientId, req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé' });
    }
    if (isPatientProcessingRestricted(patientId)) {
      return res.status(409).json({ message: PROCESSING_RESTRICTED_MESSAGE, code: 'PROCESSING_RESTRICTED' });
    }

    const to = String(req.body?.to ?? '').trim();
    const subject = String(req.body?.subject ?? '').replace(/[\r\n]+/g, ' ').trim();
    const body = String(req.body?.body ?? '');
    const rawAttachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    if (to.length > 254 || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(to)) {
      return res.status(400).json({ message: 'Adresse e-mail du destinataire invalide' });
    }
    if (!subject || subject.length > 200) {
      return res.status(400).json({ message: 'Objet requis (200 caractères au maximum)' });
    }
    if (body.length > 10000) {
      return res.status(400).json({ message: 'Message trop long (10 000 caractères au maximum)' });
    }
    if (rawAttachments.length === 0 || rawAttachments.length > 10) {
      return res.status(400).json({ message: 'Joignez entre 1 et 10 documents' });
    }
    const attachments = rawAttachments.map((/** @type {any} */ item) => ({
      fileName: String(item?.fileName ?? '').replace(/[\\/\r\n\0]/g, '_').trim().slice(0, 200),
      mimeType: String(item?.mimeType ?? ''),
      contentBase64: String(item?.contentBase64 ?? '')
    }));
    if (attachments.some((/** @type {any} */ a) => !a.fileName || !/^[\w.+-]+\/[\w.+-]+$/.test(a.mimeType)
      || !a.contentBase64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(a.contentBase64))) {
      return res.status(400).json({ message: 'Pièce jointe invalide' });
    }

    try {
      /** @type {any} */
      const sender = db.prepare('SELECT first_name, last_name, name_suffix_text, office_id FROM users WHERE id = ?').get(req.user.sub) ?? {};
      /** @type {any} */
      const office = db.prepare(`SELECT o.name, o.address_line1, o.address_line2, o.postal_code, o.city, o.phone_landline, o.phone_mobile, o.email
      FROM offices o WHERE o.id = coalesce((SELECT office_id FROM patients WHERE id = ?), ?)`).get(patientId, sender.office_id ?? null) ?? {};
      const html = renderPatientEmailHtml({
        subject, body, attachments,
        office: {
          name: office.name, addressLine1: office.address_line1, addressLine2: office.address_line2, postalCode: office.postal_code,
          city: office.city, phone: office.phone_landline || office.phone_mobile, email: office.email
        },
        practitioner: {
          name: `${sender.first_name ?? ''} ${sender.last_name ?? ''}`.trim() || microsoft365.getAccount(req.user.sub)?.displayName,
          title: sender.name_suffix_text
        }
      });
      // Microsoft 365 s'il est connecté ; sinon la boîte SMTP du praticien.
      const viaSmtp = !microsoft365.getAccount(req.user.sub) && Boolean(smtpMail.getAccount(req.user.sub));
      const sent = await (viaSmtp ? smtpMail : microsoft365).sendMail(req.user.sub, { to, subject, body, html, attachments });
      // Ni destinataire ni noms de fichiers dans le journal : ils peuvent nommer le patient.
      writeAuditLog(req.user.sub, 'SEND_EMAIL', 'patients', String(patientId), { attachments: attachments.length, via: viaSmtp ? 'smtp' : 'microsoft365' });
      return res.json({ sent: true, from: sent.from, via: viaSmtp ? 'smtp' : 'microsoft365' });
    } catch (error) {
      return error instanceof SmtpMailError ? sendSmtpError(res, error) : sendMicrosoft365Error(res, error);
    }
  });

  // --- Agenda sur le téléphone (server/lib/calendar-feed.mjs) ---
  const CALENDAR_LINK_PROBLEMS = {
    missing: 'L\'adresse d\'OsteoSoft n\'est pas encore connue : un administrateur doit d\'abord se connecter par son adresse en https://.',
    insecure: 'L\'adresse d\'OsteoSoft n\'est pas en https:// : un administrateur doit d\'abord se connecter par son adresse en https://.'
  };

  app.get('/api/agenda/phone-calendar', authMiddleware, requirePermission('read-agenda'), (req, res) => {
    const userId = Number(req.user.sub);
    return res.json({ link: calendarFeed.getLink(userId), linkProblem: calendarFeed.linkProblem(), unassigned: calendarFeed.countUnassigned(userId) });
  });

  app.get('/api/agenda/phone-calendar/file', authMiddleware, requirePermission('read-agenda'), (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', 'attachment; filename="agenda-osteosoft.ics"');
    return res.type('text/calendar').send(calendarFeed.buildFile(Number(req.user.sub), req.query.initials === '1'));
  });

  app.post('/api/agenda/phone-calendar/link', authMiddleware, requirePermission('read-agenda'), async (req, res) => {
    const problem = calendarFeed.linkProblem();
    if (problem) {
      return res.status(409).json({ message: CALENDAR_LINK_PROBLEMS[problem] });
    }
    // Comme pour un jeton Doctolib : une session laissée ouverte ne suffit pas pour ouvrir un accès durable.
    if (!(await verifyOwnPassword(Number(req.user.sub), req.body?.password))) {
      writeAuthSecurityLog(req, 'calendar_link_password_rejected', { userId: req.user.sub });
      return res.status(403).json({ message: 'Mot de passe incorrect.', code: 'CURRENT_PASSWORD_REQUIRED' });
    }
    const showInitials = req.body?.showInitials === true;
    const url = calendarFeed.createLink(Number(req.user.sub), showInitials);
    writeAuditLog(req.user.sub, 'CREATE', 'calendar_feed_tokens', String(req.user.sub), { showInitials });
    res.setHeader('Cache-Control', 'no-store');
    return res.status(201).json({ url, link: calendarFeed.getLink(Number(req.user.sub)) });
  });

  app.delete('/api/agenda/phone-calendar/link', authMiddleware, requirePermission('read-agenda'), (req, res) => {
    if (calendarFeed.removeLink(Number(req.user.sub))) {
      writeAuditLog(req.user.sub, 'DELETE', 'calendar_feed_tokens', String(req.user.sub), {});
    }
    return res.status(204).send();
  });

  const calendarFeedLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 60,
    handler: (_req, res) => res.status(429).json({ message: 'Trop de requêtes. Réessayez dans quelques minutes.' })
  });

  // Lecture par l'agenda du téléphone, sans session. Le jeton est dans l'adresse : la route ne pose pas
  // req.user (sinon l'adresse irait au journal d'audit) et n'écrit rien en cas de refus. app.use plutôt
  // que app.get('/:jeton') : Express mettrait une adresse mal encodée dans le journal d'erreurs.
  app.use('/api/calendar-feed', calendarFeedLimiter, (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const token = ['GET', 'HEAD'].includes(req.method) ? /^\/([^/]+)\.ics$/.exec(req.path)?.[1] : undefined;
    let calendar = null;
    try {
      calendar = calendarFeed.readFeed(token);
    } catch (error) {
      console.error('Lien d\'agenda :', error instanceof Error ? error.message : 'erreur');
    }
    if (calendar === null) {
      return res.status(404).json({ message: 'Calendrier introuvable' });
    }
    return res.type('text/calendar').send(calendar);
  });

  // --- Intégration Doctolib : gestion des jetons (auth session classique) ---
  // Le praticien génère, liste et révoque ses jetons depuis les Réglages. Le
  // clair du jeton n'est renvoyé qu'à la création.
  app.post('/api/integrations/doctolib/tokens', authMiddleware, requirePermission('create-appointment'), async (req, res) => {
    // Un jeton ouvre un accès durable aux patients : une session laissée ouverte ne suffit pas pour en créer un.
    if (!(await verifyOwnPassword(Number(req.user.sub), req.body?.password))) {
      writeAuthSecurityLog(req, 'doctolib_token_password_rejected', { userId: req.user.sub });
      return res.status(403).json({ message: 'Mot de passe incorrect.', code: 'CURRENT_PASSWORD_REQUIRED' });
    }
    const label = String(req.body?.label ?? '').slice(0, 120);
    const rawOfficeId = Number(req.body?.officeId);
    const officeId = Number.isInteger(rawOfficeId) && rawOfficeId > 0 ? rawOfficeId : null;
    if (officeId !== null) {
      const isAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
      const officeIds = Array.isArray(req.userAccess?.officeIds) ? req.userAccess.officeIds : [];
      if (!isAdmin && !officeIds.includes(officeId)) {
        return res.status(403).json({ message: 'Cabinet non accessible' });
      }
    }
    const created = doctolibIntegration.issueToken({ userId: req.user.sub, officeId, label });
    writeAuditLog(req.user.sub, 'CREATE', 'doctolib_integration_tokens', String(created.id), { label });
    return res.status(201).json(created);
  });

  app.get('/api/integrations/doctolib/tokens', authMiddleware, requirePermission('create-appointment'), (req, res) => {
    return res.json({ tokens: doctolibIntegration.listTokens(req.user.sub) });
  });

  app.delete('/api/integrations/doctolib/tokens/:id', authMiddleware, requirePermission('create-appointment'), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: 'Identifiant invalide' });
    }
    if (!doctolibIntegration.revokeToken({ id, userId: req.user.sub })) {
      return res.status(404).json({ message: 'Jeton introuvable' });
    }
    writeAuditLog(req.user.sub, 'DELETE', 'doctolib_integration_tokens', String(id), {});
    return res.json({ revoked: true });
  });
}
