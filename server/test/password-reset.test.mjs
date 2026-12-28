// Mot de passe oublié : lien par e-mail, à usage unique, 15 minutes, réponse identique pour
// tout identifiant, limitation par compte et par adresse IP, sessions fermées après le changement.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import Database from 'better-sqlite3';
import { startTestServer, setupCleanInstance, createClient, createUser } from './helpers/harness.mjs';
import { createFakeSmtp } from './helpers/fake-smtp.mjs';
import { waitForMessages, decodeMessage, linkToken } from './helpers/mail-link.mjs';

const NEW_PASSWORD = 'N0uveau!MotDePasse';
const OTHER_PASSWORD = 'Aut1e!MotDePasse';

/** Instance avec la boîte SMTP de l'administrateur branchée sur le faux serveur. */
async function instanceWithMail(fake) {
  const port = await fake.listen();
  const server = await startTestServer({ env: { OSTEOSOFT_SMTP_ALLOW_INSECURE: '1' } });
  const { client: admin } = await setupCleanInstance(server.baseUrl);
  const anonymous = createClient(server.baseUrl);
  assert.deepEqual((await anonymous.get('/api/auth/password-reset/available')).body, { available: false }, 'sans boîte d envoi : pas de lien');
  const saved = await admin.put('/api/integrations/smtp', {
    host: '127.0.0.1', port, security: 'none', username: 'admin@cabinet.example', password: 'bon-mot-de-passe',
    email: 'admin@cabinet.example', displayName: 'Cabinet', copyToSelf: true
  });
  assert.equal(saved.status, 200, saved.raw);
  assert.deepEqual((await anonymous.get('/api/auth/password-reset/available')).body, { available: true });
  return { server, admin, anonymous };
}

test('mot de passe oublié : parcours complet, jeton à usage unique, remplacé ou expiré refusé', async () => {
  const fake = createFakeSmtp();
  const { server, admin, anonymous } = await instanceWithMail(fake);
  try {
    const userId = await createUser(admin, { username: 'secretaire', password: OTHER_PASSWORD, profileId: 'secretariat' });
    const db0 = new Database(server.dbPath);
    db0.prepare("UPDATE users SET email = 'secretaire@cabinet.example' WHERE id = ?").run(userId);
    db0.close();

    // Réponse identique, que le compte existe ou non.
    const unknown = await anonymous.post('/api/auth/password-reset/request', { identifier: 'personne' });
    const known = await anonymous.post('/api/auth/password-reset/request', { identifier: 'Secretaire' });
    assert.equal(unknown.status, 202);
    assert.deepEqual([known.status, known.raw], [unknown.status, unknown.raw]);

    const [first] = await waitForMessages(fake, 1);
    assert.deepEqual(fake.state.recipients, ['secretaire@cabinet.example'], 'aucune copie à la boîte de l administrateur');
    assert.match(decodeMessage(first), /valable|15 minutes/);
    const token = linkToken(first);
    assert.ok(token.length >= 43, 'jeton d au moins 32 octets');

    // Une session ouverte avant le changement.
    const user = createClient(server.baseUrl);
    assert.equal((await user.login('secretaire', OTHER_PASSWORD)).status, 200);

    // Mot de passe trop faible : refusé, le lien reste utilisable.
    assert.equal((await anonymous.post('/api/auth/password-reset/confirm', { token, password: 'faible' })).status, 400);
    const done = await anonymous.post('/api/auth/password-reset/confirm', { token, password: NEW_PASSWORD });
    assert.equal(done.status, 200, done.raw);
    assert.equal(done.body.purpose, 'reset');
    assert.equal(done.raw.includes('os_session'), false);
    assert.equal((await user.get('/api/auth/me')).status, 401, 'sessions fermées');

    // E-mail de confirmation, sans lien.
    const messages = await waitForMessages(fake, 2);
    assert.match(decodeMessage(messages[1]), /vient d'être modifié/);
    assert.equal(linkToken(messages[1]), '');

    // Déjà utilisé.
    const reused = await anonymous.post('/api/auth/password-reset/confirm', { token, password: OTHER_PASSWORD });
    assert.equal(reused.status, 400);
    assert.match(reused.body.message, /plus valable/);
    assert.equal((await createClient(server.baseUrl).login('secretaire', NEW_PASSWORD)).status, 200);

    // Remplacé par une demande plus récente.
    await anonymous.post('/api/auth/password-reset/request', { identifier: 'secretaire' });
    const older = linkToken((await waitForMessages(fake, 3))[2]);
    await anonymous.post('/api/auth/password-reset/request', { identifier: 'secretaire' });
    const newer = linkToken((await waitForMessages(fake, 4))[3]);
    assert.equal((await anonymous.post('/api/auth/password-reset/confirm', { token: older, password: OTHER_PASSWORD })).status, 400, 'ancien lien annulé');

    // Expiré (au-delà de 15 minutes).
    const db = new Database(server.dbPath);
    db.prepare("UPDATE password_tokens SET expires_at = '2000-01-01T00:00:00.000Z' WHERE used_at IS NULL").run();
    db.close();
    assert.equal((await anonymous.post('/api/auth/password-reset/confirm', { token: newer, password: OTHER_PASSWORD })).status, 400, 'lien expiré');

    // Aucun jeton ne fuit : ni journal du serveur, ni base (seules les empreintes y sont).
    const dbBytes = readFileSync(server.dbPath).toString('latin1');
    for (const t of [token, older, newer]) {
      assert.equal(server.logs().includes(t), false);
      assert.equal(dbBytes.includes(t), false);
    }
  } finally {
    await server.stop();
    fake.close();
  }
});

test('mot de passe oublié : limitation par compte (3 par heure) et par adresse IP (5 par quart d heure)', async () => {
  const fake = createFakeSmtp();
  const { server, admin, anonymous } = await instanceWithMail(fake);
  try {
    const userId = await createUser(admin, { username: 'kine', password: OTHER_PASSWORD, profileId: 'secretariat' });
    const db = new Database(server.dbPath);
    db.prepare("UPDATE users SET email = 'kine@cabinet.example' WHERE id = ?").run(userId);
    db.close();

    for (let i = 0; i < 5; i += 1) {
      assert.equal((await anonymous.post('/api/auth/password-reset/request', { identifier: 'kine' })).status, 202);
    }
    await waitForMessages(fake, 3);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(fake.state.messages.length, 3, 'pas plus de 3 liens par heure pour un compte');

    const blocked = await anonymous.post('/api/auth/password-reset/request', { identifier: 'autre' });
    assert.equal(blocked.status, 429, 'sixième demande de la même adresse IP refusée');
  } finally {
    await server.stop();
    fake.close();
  }
});
