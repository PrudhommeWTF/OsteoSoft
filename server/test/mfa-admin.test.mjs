// Double authentification : réinitialisation par un administrateur et script de dernier recours.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import Database from 'better-sqlite3';

import { createClient, ADMIN_USERNAME, DEFAULT_ADMIN_PASSWORD } from './helpers/harness.mjs';
import { createFakeSmtp } from './helpers/fake-smtp.mjs';
import { waitForMessages, decodeMessage } from './helpers/mail-link.mjs';
import { USER_PASSWORD, totp, enableTotp, instance } from './helpers/mfa.mjs';

test('réinitialisation par un administrateur, puis script de dernier recours', async () => {
  const fake = createFakeSmtp();
  const port = await fake.listen();
  const { server, admin, userId } = await instance({ OSTEOSOFT_SMTP_ALLOW_INSECURE: '1' });
  try {
    await admin.put('/api/integrations/smtp', {
      host: '127.0.0.1', port, security: 'none', username: 'a@cabinet.example', password: 'bon-mot-de-passe',
      email: 'a@cabinet.example', displayName: 'Cabinet', copyToSelf: false
    });
    const db = new Database(server.dbPath);
    db.prepare("UPDATE users SET email = 'kine@cabinet.example' WHERE id = ?").run(userId);
    db.prepare("UPDATE offices SET email = 'cabinet@cabinet.example'").run();
    db.close();

    const user = createClient(server.baseUrl);
    await user.login('kine', USER_PASSWORD);
    await enableTotp(user);
    const adminId = (await admin.get('/api/auth/me')).body.user?.id ?? (await admin.get('/api/auth/me')).body.id;

    assert.equal((await admin.post(`/api/users/${adminId}/mfa/reset`, { password: DEFAULT_ADMIN_PASSWORD })).status, 403, 'pas le sien');
    assert.equal((await admin.post(`/api/users/${userId}/mfa/reset`, { password: 'faux' })).status, 403, 'mot de passe de l administrateur exigé');
    const reset = await admin.post(`/api/users/${userId}/mfa/reset`, { password: DEFAULT_ADMIN_PASSWORD });
    assert.equal(reset.status, 200, reset.raw);
    assert.equal((await user.get('/api/auth/me')).status, 401, 'sessions de l utilisateur fermées');
    const plain = await createClient(server.baseUrl).login('kine', USER_PASSWORD);
    assert.equal(plain.body.user?.username, 'kine', 'plus de second facteur');
    await waitForMessages(fake, 1);
    assert.deepEqual(fake.state.recipients, ['kine@cabinet.example']);
    assert.match(decodeMessage(fake.state.messages[0]), /réinitialiser la double authentification/);

    // L'administrateur active son second facteur, puis perd tout : script sur le serveur.
    await enableTotp(admin, DEFAULT_ADMIN_PASSWORD);
    const script = join(import.meta.dirname, '..', 'scripts', 'reset-admin-access.mjs');
    const run = (input) => new Promise((resolve) => {
      const child = execFile(process.execPath, [script, '--identifiant', ADMIN_USERNAME], {
        cwd: server.dir, encoding: 'utf8',
        env: { ...process.env, NODE_ENV: 'development', OSTEOSOFT_DATA_KEY: server.dataKey, OSTEOSOFT_SMTP_ALLOW_INSECURE: '1', ...server.modeEnv }
      }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
      child.stdin.end(input);
    });
    const refused = await run('autre\n');
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /rien n'a été modifié/);
    assert.equal((await admin.get('/api/auth/me')).status, 200, 'sans confirmation, rien ne change');

    const done = await run(`${ADMIN_USERNAME}\n`);
    assert.equal(done.code, 0, done.stderr);
    const temporary = done.stdout.match(/Mot de passe temporaire \(affiché une seule fois\) : (\S+)/)?.[1] ?? '';
    assert.match(temporary, /^\S{20}$/);
    assert.match(done.stdout, /alerte a été envoyée/);
    assert.equal((await admin.get('/api/auth/me')).status, 401, 'sessions fermées');
    const back = createClient(server.baseUrl);
    const login = await back.login(ADMIN_USERNAME, temporary);
    assert.equal(login.status, 200);
    assert.equal(login.body.user.mustChangePassword, true, 'mot de passe à changer, plus de second facteur');
    await waitForMessages(fake, 2);
    assert.equal(fake.state.recipients[1], 'cabinet@cabinet.example');
    assert.equal(server.logs().includes(temporary), false);

    const check = new Database(server.dbPath, { readonly: true });
    const audit = check.prepare("SELECT group_concat(metadata, ' ') AS m FROM audit_logs").get().m;
    check.close();
    assert.match(audit, /admin_access_reset_by_server_script/);
    assert.equal(audit.includes(temporary), false);
  } finally {
    await server.stop();
    fake.close();
  }
});
