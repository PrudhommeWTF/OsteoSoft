// Double authentification : application TOTP, codes de secours, verrouillage, politique du
// cabinet, mot de passe oublié. Les passkeys sont testées dans le navigateur (e2e/09-mfa.spec.ts).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

import { createClient } from './helpers/harness.mjs';
import { createFakeSmtp } from './helpers/fake-smtp.mjs';
import { waitForMessages, linkToken } from './helpers/mail-link.mjs';
import { USER_PASSWORD, totp, enableTotp, instance } from './helpers/mfa.mjs';

test('TOTP : sans second facteur on se connecte comme avant ; activation, connexion, code rejoué refusé', async () => {
  const { server } = await instance();
  try {
    const user = createClient(server.baseUrl);
    const plain = await user.login('kine', USER_PASSWORD);
    assert.equal(plain.status, 200);
    assert.equal(plain.body.user.username, 'kine', 'sans second facteur : session ouverte directement');
    assert.equal((await user.get('/api/profile/mfa')).body.enabled, false);

    const { secret } = await enableTotp(user);
    const status = await user.get('/api/profile/mfa');
    assert.equal(status.body.totp, true);
    assert.equal(status.body.recoveryCodesRemaining, 10);
    assert.equal(JSON.stringify(status.body).includes(secret), false, 'le secret n est plus jamais renvoyé');
    assert.equal((await user.post('/api/profile/mfa/totp/start', {})).status, 403, 'mot de passe exigé pour ajouter une méthode');
    assert.equal((await user.post('/api/profile/mfa/passkeys/options', { password: 'faux' })).status, 403);
    assert.equal((await user.post('/api/profile/mfa/totp/start', { password: USER_PASSWORD })).status, 409);

    // Mot de passe seul : pas de session, seulement une étape intermédiaire.
    const next = createClient(server.baseUrl);
    const step1 = await next.login('kine', USER_PASSWORD);
    assert.equal(step1.status, 200);
    assert.equal(step1.body.mfaRequired, true);
    assert.deepEqual(step1.body.methods, { totp: true, passkey: false, recoveryCode: true });
    assert.equal(next.cookies.has('os_session'), false);
    assert.equal((await next.get('/api/auth/me')).status, 401);
    // Le jeton d'étape n'ouvre aucune route de l'API.
    const asBearer = await next.get('/api/patients', { headers: { Authorization: `Bearer ${step1.body.pendingToken}`, Cookie: `os_session=${step1.body.pendingToken}` } });
    assert.equal(asBearer.status, 401);

    const code = totp(secret, 1);
    const ok = await next.post('/api/auth/mfa/verify', { pendingToken: step1.body.pendingToken, method: 'totp', code });
    assert.equal(ok.status, 200, ok.raw);
    assert.equal(ok.body.user.username, 'kine');
    assert.equal((await next.get('/api/auth/me')).status, 200);
    assert.equal((await next.post('/api/auth/mfa/verify', { pendingToken: step1.body.pendingToken, method: 'totp', code })).status, 401, 'étape à usage unique');

    // Même code sur une nouvelle connexion : rejoué, refusé.
    const again = createClient(server.baseUrl);
    const step2 = await again.login('kine', USER_PASSWORD);
    const replay = await again.post('/api/auth/mfa/verify', { pendingToken: step2.body.pendingToken, method: 'totp', code });
    assert.equal(replay.status, 401);
    assert.equal(again.cookies.has('os_session'), false);

    assert.equal(server.logs().includes(secret), false, 'secret absent du journal');
    const db = new Database(server.dbPath, { readonly: true });
    const stored = db.prepare('SELECT secret_cipher FROM user_mfa_totp').get();
    const audit = db.prepare("SELECT group_concat(metadata, ' ') AS m FROM audit_logs").get().m;
    db.close();
    assert.equal(String(stored.secret_cipher).includes(secret), false, 'secret chiffré en base');
    assert.equal(audit.includes(secret), false);
    assert.match(audit, /totp_enabled/);
    assert.match(audit, /second_factor_failed/);
  } finally {
    await server.stop();
  }
});

test('TOTP : mauvais codes puis verrouillage temporaire du compte', async () => {
  const { server } = await instance();
  try {
    const user = createClient(server.baseUrl);
    await user.login('kine', USER_PASSWORD);
    const { secret } = await enableTotp(user);
    const attempt = createClient(server.baseUrl);
    const step = await attempt.login('kine', USER_PASSWORD);
    const statuses = [];
    for (let i = 0; i < 5; i += 1) {
      statuses.push((await attempt.post('/api/auth/mfa/verify', { pendingToken: step.body.pendingToken, method: 'totp', code: '000000' })).status);
    }
    assert.deepEqual(statuses, [401, 401, 401, 401, 429]);
    // Verrouillé : même le bon code, même avec une nouvelle étape, est refusé.
    const step2 = await attempt.login('kine', USER_PASSWORD);
    const locked = await attempt.post('/api/auth/mfa/verify', { pendingToken: step2.body.pendingToken, method: 'totp', code: totp(secret, 1) });
    assert.equal(locked.status, 429);
    assert.equal(attempt.cookies.has('os_session'), false);
  } finally {
    await server.stop();
  }
});

test('codes de secours : chacun sert une fois, régénération avec le mot de passe', async () => {
  const { server } = await instance();
  try {
    const user = createClient(server.baseUrl);
    await user.login('kine', USER_PASSWORD);
    const { recoveryCodes } = await enableTotp(user);

    const login = async (code) => {
      const c = createClient(server.baseUrl);
      const step = await c.login('kine', USER_PASSWORD);
      return c.post('/api/auth/mfa/verify', { pendingToken: step.body.pendingToken, method: 'recovery', code });
    };
    assert.equal((await login(recoveryCodes[0].toLowerCase())).status, 200, 'casse et tirets indifférents');
    assert.equal((await login(recoveryCodes[0])).status, 401, 'déjà utilisé');
    assert.equal((await user.get('/api/profile/mfa')).body.recoveryCodesRemaining, 9);

    assert.equal((await user.post('/api/profile/mfa/recovery-codes', { password: 'faux' })).status, 403);
    const fresh = await user.post('/api/profile/mfa/recovery-codes', { password: USER_PASSWORD });
    assert.equal(fresh.status, 200);
    assert.equal(fresh.body.recoveryCodes.length, 10);
    assert.equal((await login(recoveryCodes[1])).status, 401, 'anciens codes invalides');
    assert.equal((await login(fresh.body.recoveryCodes[0])).status, 200);

    const db = new Database(server.dbPath, { readonly: true });
    const hashes = db.prepare('SELECT code_hash FROM user_recovery_codes').all().map((r) => r.code_hash).join(' ');
    db.close();
    for (const code of fresh.body.recoveryCodes) assert.equal(hashes.includes(code), false, 'codes stockés hachés');
  } finally {
    await server.stop();
  }
});

test('politique « obligatoire » : activation forcée à la connexion, dernier facteur protégé', async () => {
  const { server, admin } = await instance();
  try {
    assert.equal((await admin.get('/api/settings/mfa-policy')).body.policy, 'optional', 'facultative par défaut');
    const user = createClient(server.baseUrl);
    await user.login('kine', USER_PASSWORD);
    assert.equal((await user.put('/api/settings/mfa-policy', { policy: 'disabled' })).status, 403, 'réservé aux administrateurs');
    assert.equal((await admin.put('/api/settings/mfa-policy', { policy: 'required' })).status, 200);

    const next = createClient(server.baseUrl);
    const step = await next.login('kine', USER_PASSWORD);
    assert.equal(step.body.mfaEnrollmentRequired, true);
    assert.equal(next.cookies.has('os_session'), false);
    assert.equal((await next.get('/api/patients')).status, 401);
    // L'étape d'activation ne sert pas à valider une connexion.
    assert.equal((await next.post('/api/auth/mfa/verify', { pendingToken: step.body.pendingToken, method: 'totp', code: '123456' })).status, 401);

    const start = await next.post('/api/profile/mfa/totp/start', { pendingToken: step.body.pendingToken });
    assert.equal(start.status, 200, start.raw);
    const done = await next.post('/api/profile/mfa/totp/confirm', { pendingToken: step.body.pendingToken, code: totp(start.body.secret) });
    assert.equal(done.status, 200, done.raw);
    assert.equal(done.body.recoveryCodes.length, 10);
    assert.equal(done.body.user.username, 'kine');
    assert.equal((await next.get('/api/auth/me')).status, 200, 'session ouverte après activation');

    const remove = await next.post('/api/profile/mfa/totp/remove', { password: USER_PASSWORD });
    assert.equal(remove.status, 409, 'dernier facteur gardé en politique obligatoire');

    // « Désactivée » : connexion sans second facteur, facteurs gardés.
    assert.equal((await admin.put('/api/settings/mfa-policy', { policy: 'disabled' })).status, 200);
    const off = await createClient(server.baseUrl).login('kine', USER_PASSWORD);
    assert.equal(off.body.user?.username, 'kine');
  } finally {
    await server.stop();
  }
});

test('mot de passe oublié puis connexion : le second facteur est demandé', async () => {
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
    db.close();
    const user = createClient(server.baseUrl);
    await user.login('kine', USER_PASSWORD);
    await enableTotp(user);

    const anonymous = createClient(server.baseUrl);
    await anonymous.post('/api/auth/password-reset/request', { identifier: 'kine' });
    const [mail] = await waitForMessages(fake, 1);
    const reset = await anonymous.post('/api/auth/password-reset/confirm', { token: linkToken(mail), password: 'N0uveau!MotDePasse' });
    assert.equal(reset.status, 200);
    assert.equal(anonymous.cookies.has('os_session'), false);
    const login = await anonymous.login('kine', 'N0uveau!MotDePasse');
    assert.equal(login.body.mfaRequired, true);
    assert.equal(anonymous.cookies.has('os_session'), false);
  } finally {
    await server.stop();
    fake.close();
  }
});
