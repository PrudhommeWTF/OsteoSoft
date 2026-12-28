// Instance de démonstration : aucun e-mail ne part (Microsoft 365, SMTP du praticien ou de la
// plateforme) ; l'envoi est simulé et journalisé.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { startTestServer, createClient, openTestDb, prepareDemoInstance } from './helpers/harness.mjs';
import { createFakeSmtp } from './helpers/fake-smtp.mjs';

const SCRIPTS = join(import.meta.dirname, '..', 'scripts');
const accounts = (stdout) => [...stdout.matchAll(/identifiant : (\S+)\n\s+mot de passe : (\S+)/g)].map((m) => [m[1], m[2]]);

test('démo : aucun e-mail ne part, l\'envoi est simulé et journalisé', async () => {
  const fake = createFakeSmtp();
  const port = await fake.listen();
  const server = await startTestServer({ env: { OSTEOSOFT_SMTP_ALLOW_INSECURE: '1' } });
  try {
    await prepareDemoInstance(server);
    const run = await promisify(execFile)(process.execPath, [join(SCRIPTS, 'seed-demo.mjs'), '--patients', '10'], {
      cwd: server.dir, encoding: 'utf8', env: { ...process.env, NODE_ENV: 'development', OSTEOSOFT_DATA_KEY: server.dataKey, OSTEOSOFT_DEMO: '1', ...server.modeEnv }
    });
    const [[username, password]] = accounts(run.stdout);
    const admin = createClient(server.baseUrl);
    assert.equal((await admin.login(username, password)).status, 200);
    const saved = await admin.put('/api/integrations/smtp', {
      host: '127.0.0.1', port, security: 'none', username: 'cabinet@example.com', password: 'bon-mot-de-passe',
      email: 'cabinet@example.com', displayName: 'Cabinet', copyToSelf: true
    });
    assert.equal(saved.status, 200, saved.raw);
    const patientId = (await admin.get('/api/patients')).body.patients?.[0]?.id ?? (await admin.get('/api/patients')).body[0]?.id;
    const sent = await admin.post(`/api/patients/${patientId}/email`, {
      to: 'patient@example.com', subject: 'Votre facture', body: 'Bonjour',
      attachments: [{ fileName: 'facture.pdf', mimeType: 'application/pdf', contentBase64: Buffer.from('%PDF-1.4 facture').toString('base64') }]
    });
    assert.equal(sent.status, 200, sent.raw);
    // Mot de passe oublié : e-mail de l'application, simulé aussi.
    await createClient(server.baseUrl).post('/api/auth/password-reset/request', { username });
    assert.equal(fake.state.messages.length, 0, 'aucun message n\'a atteint le serveur SMTP');
    assert.match(server.logs(), /\[démo\] E-mail simulé \(smtp\)/);
    const db = openTestDb(server);
    try {
      assert.ok(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE entity = 'mail'").get().n >= 1);
    } finally {
      db.close();
    }
  } finally {
    await server.stop();
    fake.close();
  }
});
