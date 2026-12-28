// Invitation par e-mail : lien de 72 heures pour choisir son mot de passe, à usage unique,
// depuis la création d'un utilisateur et depuis le script de l'offre hébergée.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import Database from 'better-sqlite3';

import { startTestServer, setupCleanInstance, createClient } from './helpers/harness.mjs';
import { createFakeSmtp } from './helpers/fake-smtp.mjs';
import { waitForMessages, decodeMessage, linkToken } from './helpers/mail-link.mjs';

const CHOSEN = 'Ch01si!MotDePasse';

const newUser = (/** @type {any} */ extra = {}) => ({
  username: 'invitee', password: '', profileId: 'secretariat', role: 'practitioner', isActive: true,
  lastName: 'Martin', firstName: 'Alix', email: 'alix@cabinet.example', mobilePhone: '', country: 'France',
  siret: '', adeliCode: '', rppsCode: '', apeNafCode: '', nameSuffixText: '', letterHeader: '', letterFooter: '',
  signatureText: '', colorHex: '', bankName: '', iban: '', retrocessionPercent: 0, retrocessionRecipient: '',
  defaultAgendaView: '', visibleCalendars: '', defaultService: '', invoiceMentions: '',
  includeFreeConsultations: false, showConsultationHour: false, officeIds: [], sendInvitation: true, ...extra
});

test('invitation à la création d un utilisateur : acceptée une fois, rejouée refusée', async () => {
  const fake = createFakeSmtp();
  const port = await fake.listen();
  const server = await startTestServer({ env: { OSTEOSOFT_SMTP_ALLOW_INSECURE: '1' } });
  try {
    const { client: admin } = await setupCleanInstance(server.baseUrl);
    const refused = await admin.post('/api/users', newUser());
    assert.equal(refused.status, 400, 'sans envoi d e-mail configuré, pas d invitation');

    const saved = await admin.put('/api/integrations/smtp', {
      host: '127.0.0.1', port, security: 'none', username: 'admin@cabinet.example', password: 'bon-mot-de-passe',
      email: 'admin@cabinet.example', displayName: 'Cabinet', copyToSelf: true
    });
    assert.equal(saved.status, 200, saved.raw);
    const created = await admin.post('/api/users', newUser());
    assert.equal(created.status, 201, created.raw);
    assert.equal(created.body.invitationSent, true);

    const [mail] = await waitForMessages(fake, 1);
    assert.deepEqual(fake.state.recipients, ['alix@cabinet.example']);
    assert.match(decodeMessage(mail), /72 heures/);
    const token = linkToken(mail);
    assert.ok(token.length >= 43);

    const anonymous = createClient(server.baseUrl);
    const accepted = await anonymous.post('/api/auth/password-reset/confirm', { token, password: CHOSEN });
    assert.equal(accepted.status, 200, accepted.raw);
    assert.deepEqual(accepted.body, { purpose: 'invite', username: 'invitee' });
    const replay = await anonymous.post('/api/auth/password-reset/confirm', { token, password: 'Aut1e!MotDePasse' });
    assert.equal(replay.status, 400, 'invitation rejouée refusée');

    const login = await createClient(server.baseUrl).login('invitee', CHOSEN);
    assert.equal(login.status, 200);
    assert.equal(login.body.user.mustChangePassword, false);

    // Validité de 72 heures.
    const db = new Database(server.dbPath, { readonly: true });
    const row = db.prepare("SELECT created_at, expires_at FROM password_tokens WHERE purpose = 'invite'").get();
    db.close();
    assert.equal(Date.parse(row.expires_at) - Date.parse(row.created_at), 72 * 60 * 60 * 1000);
    assert.equal(server.logs().includes(token), false);
  } finally {
    await server.stop();
    fake.close();
  }
});

test('provision-office : avec le SMTP de la plateforme, envoie une invitation au lieu du mot de passe', async () => {
  const fake = createFakeSmtp({ password: 'secret-plateforme' });
  const port = await fake.listen();
  const env = {
    OSTEOSOFT_DEPLOYMENT: 'hosted', OSTEOSOFT_SMTP_ALLOW_INSECURE: '1', OSTEOSOFT_PUBLIC_URL: 'https://osteo.example.fr',
    OSTEOSOFT_PLATFORM_SMTP_HOST: '127.0.0.1', OSTEOSOFT_PLATFORM_SMTP_PORT: String(port),
    OSTEOSOFT_PLATFORM_SMTP_USER: 'plateforme', OSTEOSOFT_PLATFORM_SMTP_PASSWORD: 'secret-plateforme',
    OSTEOSOFT_PLATFORM_SMTP_FROM: 'no-reply@osteo.example.fr'
  };
  const server = await startTestServer({ env });
  try {
    // Lancement asynchrone : le faux serveur SMTP tourne dans ce processus et doit pouvoir répondre.
    const run = await promisify(execFile)(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'provision-office.mjs'),
      '--cabinet', 'Cabinet Dupont', '--prenom', 'Camille', '--nom', 'Dupont', '--email', 'camille@example.fr'], {
      cwd: server.dir, encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'development', OSTEOSOFT_DATA_KEY: server.dataKey, ...env }
    });
    assert.match(run.stdout, /Invitation envoyée à camille@example\.fr/);
    assert.doesNotMatch(run.stdout, /Mot de passe temporaire/);
    assert.equal(fake.state.messages.length, 1);
    assert.deepEqual(fake.state.recipients, ['camille@example.fr']);
    const body = decodeMessage(fake.state.messages[0]);
    assert.match(body, /https:\/\/osteo\.example\.fr\/mot-de-passe#invitation=/);
    assert.equal(server.logs().includes('secret-plateforme'), false);
    assert.equal((run.stdout + run.stderr).includes('secret-plateforme'), false);

    const accepted = await createClient(server.baseUrl).post('/api/auth/password-reset/confirm', { token: linkToken(fake.state.messages[0]), password: CHOSEN });
    assert.equal(accepted.status, 200, accepted.raw);
    assert.equal((await createClient(server.baseUrl).login('camille@example.fr', CHOSEN)).status, 200);
  } finally {
    await server.stop();
    fake.close();
  }
});
