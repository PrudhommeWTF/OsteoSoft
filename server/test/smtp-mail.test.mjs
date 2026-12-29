// Intégration « Envoi d'e-mail (SMTP) » (server/lib/smtp-mail.mjs + routes) contre le vrai serveur,
// branché sur un FAUX serveur SMTP local (OSTEOSOFT_SMTP_ALLOW_INSECURE=1 : sans chiffrement, en test seulement).

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { startTestServer, setupCleanInstance, openTestDb } from './helpers/harness.mjs';
import { createFakeSmtp } from './helpers/fake-smtp.mjs';
import { createSmtpMail, SmtpMailError } from '../lib/smtp-mail.mjs';

const PDF = Buffer.from('%PDF-1.4 facture').toString('base64');
const fake = createFakeSmtp();
/** @type {any} */ let server;
/** @type {any} */ let admin;
/** @type {number} */ let patientId;
/** @type {number} */ let port;

const settings = (/** @type {any} */ extra = {}) => ({
  host: '127.0.0.1', port, security: 'none', username: 'camille@cabinet.example', password: 'bon-mot-de-passe',
  email: 'camille@cabinet.example', displayName: 'Camille Martin', copyToSelf: true, ...extra
});

before(async () => {
  port = await fake.listen();
  server = await startTestServer({ env: { OSTEOSOFT_SMTP_ALLOW_INSECURE: '1' } });
  admin = (await setupCleanInstance(server.baseUrl)).client;
  const created = await admin.post('/api/patients', { sex: 'Femme', lastName: 'SMTPTEST', firstName: 'Alix', birthDate: '1985-02-03' });
  assert.equal(created.status, 201, created.raw?.slice(0, 300));
  patientId = created.body.id ?? created.body.patient?.id;
});
after(async () => { await server?.stop(); fake.close(); });

describe('réglages SMTP', () => {
  test('hors test, seuls un vrai nom de serveur, un port d\'envoi et une connexion chiffrée sont acceptés', async () => {
    const strict = createSmtpMail({ exec() {}, prepare: () => ({ get: () => undefined }) }, { encrypt: (v) => v, decrypt: (v) => v });
    const base = { host: 'smtp.exemple.fr', port: 587, security: 'starttls', username: 'u', password: 'p', email: 'a@exemple.fr' };
    for (const [bad, code] of /** @type {[any, string][]} */ ([
      [{ host: '127.0.0.1' }, 'invalid_host'], [{ host: 'localhost' }, 'invalid_host'], [{ port: 5432 }, 'invalid_port'],
      [{ security: 'none' }, 'invalid_security'], [{ password: '' }, 'invalid_password'], [{ email: 'pas-une-adresse' }, 'invalid_email']
    ])) {
      await assert.rejects(strict.saveAccount(1, { ...base, ...bad }), (error) => error instanceof SmtpMailError && error.code === code, JSON.stringify(bad));
    }
  });

  test('un mauvais mot de passe n\'est pas enregistré', async () => {
    const refused = await admin.put('/api/integrations/smtp', settings({ password: 'mauvais' }));
    assert.equal(refused.status, 502, refused.raw);
    assert.equal(refused.body.code, 'auth_failed');
    assert.equal((await admin.get('/api/integrations/smtp')).body.account, null);
  });

  test('sans boîte configurée ni Microsoft 365, l\'envoi est refusé', async () => {
    const send = await admin.post(`/api/patients/${patientId}/email`, {
      to: 'patient@exemple.fr', subject: 'Votre facture', body: 'Bonjour', attachments: [{ fileName: 'f.pdf', mimeType: 'application/pdf', contentBase64: PDF }]
    });
    assert.equal(send.status, 409, send.raw);
  });

  test('enregistrement vérifié, mot de passe chiffré et jamais renvoyé, puis envoi', async () => {
    const saved = await admin.put('/api/integrations/smtp', settings());
    assert.equal(saved.status, 200, saved.raw);
    assert.equal(saved.body.account.email, 'camille@cabinet.example');
    assert.ok(!JSON.stringify(saved.body).includes('bon-mot-de-passe'));

    const db = openTestDb(server);
    const row = db.prepare('SELECT password_cipher FROM smtp_accounts').get();
    db.close();
    assert.ok(row.password_cipher && !String(row.password_cipher).includes('bon-mot-de-passe'));

    // Modifier sans ressaisir le mot de passe garde celui qui est enregistré.
    const renamed = await admin.put('/api/integrations/smtp', settings({ password: '', displayName: 'C. Martin' }));
    assert.equal(renamed.status, 200, renamed.raw);
    assert.equal(renamed.body.account.displayName, 'C. Martin');

    // Vers un autre serveur, un autre port, un autre chiffrement ou un autre identifiant : il est redemandé, et rien n'est envoyé.
    for (const changed of [{ host: 'localhost' }, { port: port + 1 }, { security: 'starttls' }, { username: 'autre@cabinet.example' }]) {
      const moved = await admin.put('/api/integrations/smtp', settings({ password: '', ...changed }));
      assert.deepEqual([moved.status, moved.body.code], [400, 'password_required'], JSON.stringify(changed));
    }
    assert.equal((await admin.get('/api/integrations/smtp')).body.account.host, '127.0.0.1');

    const send = await admin.post(`/api/patients/${patientId}/email`, {
      to: 'patient@exemple.fr', subject: 'Votre facture', body: 'Bonjour,\nvoici votre facture.',
      attachments: [{ fileName: 'facture-F-001.pdf', mimeType: 'application/pdf', contentBase64: PDF }]
    });
    assert.equal(send.status, 200, send.raw);
    assert.deepEqual([send.body.from, send.body.via], ['camille@cabinet.example', 'smtp']);
    // Le patient, et l'expéditeur en copie cachée (SMTP ne range rien dans les éléments envoyés).
    assert.deepEqual(fake.state.recipients.slice(-2).sort(), ['camille@cabinet.example', 'patient@exemple.fr']);
    const message = /** @type {string} */ (fake.state.messages.at(-1));
    assert.match(message, /^From: "?C\. Martin"? <camille@cabinet\.example>/m);
    assert.match(message, /^Subject: Votre facture/m);
    assert.ok(!/^Bcc:/mi.test(message), 'la copie cachée ne figure pas dans les en-têtes');
    assert.match(message, /Content-Type: text\/html/);
    assert.match(message, /filename="?facture-F-001\.pdf/);
  });

  test('suppression de la boîte', async () => {
    assert.equal((await admin.del('/api/integrations/smtp')).status, 200);
    assert.equal((await admin.get('/api/integrations/smtp')).body.account, null);
  });
});
