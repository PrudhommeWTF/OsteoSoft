// Jetons de l'extension Doctolib : comme les sessions, ils sont révoqués quand le mot de passe
// change (profil, administrateur, lien de réinitialisation), quand la double authentification est
// réinitialisée et quand le compte est désactivé. Sinon un jeton volé survivait à tout cela.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, createClient } from './helpers/harness.mjs';
import { twoOffices, PASSWORD_A } from './helpers/two-offices.mjs';

const RIGHTS = ['read-agenda', 'create-appointment', 'read-patient-list', 'read-patient-record'];
const NEW_PASSWORD = 'Nouveau-A!2027x';

test('jetons Doctolib révoqués : mot de passe changé ou réinitialisé, double authentification réinitialisée, compte désactivé', async () => {
  const server = await startTestServer();
  try {
    const { admin, adminPassword, a, userA, officeA } = await twoOffices(server, RIGHTS);
    const issue = async (client) => {
      const created = await client.post('/api/integrations/doctolib/tokens', { label: 'Extension', officeId: officeA, password });
      assert.equal(created.status, 201, created.raw);
      return created.body.token;
    };
    const works = async (token) => (await createClient(server.baseUrl).get('/api/patients', { headers: { Authorization: `Bearer ${token}` } })).status === 200;
    let session = a;
    let password = PASSWORD_A;
    const relogin = async () => {
      session = createClient(server.baseUrl);
      assert.equal((await session.login('resp-a', password)).status, 200);
    };

    // Mot de passe changé depuis le profil.
    let token = await issue(session);
    assert.ok(await works(token), 'contrôle : le jeton fonctionne');
    const profile = (await session.get('/api/profile/me')).body.profile;
    assert.equal((await session.put('/api/profile/me', { ...profile, password: NEW_PASSWORD, currentPassword: password })).status, 204);
    password = NEW_PASSWORD;
    assert.equal(await works(token), false, 'mot de passe changé depuis le profil');

    // Mot de passe modifié par l'administrateur.
    await relogin();
    token = await issue(session);
    password = 'Par-admin!2027x';
    assert.equal((await admin.put(`/api/users/${userA}`, { username: 'resp-a', profileId: profile.profileId, isActive: true, password, officeIds: [officeA] })).status, 204);
    assert.equal(await works(token), false, 'mot de passe modifié par l\'administrateur');

    // Double authentification réinitialisée par l'administrateur.
    await relogin();
    token = await issue(session);
    const mfaReset = await admin.post(`/api/users/${userA}/mfa/reset`, { password: adminPassword });
    assert.equal(mfaReset.status, 200, mfaReset.raw);
    assert.equal(await works(token), false, 'double authentification réinitialisée');

    // Compte désactivé puis réactivé : l'ancien jeton reste révoqué.
    await relogin();
    token = await issue(session);
    assert.equal((await admin.put(`/api/users/${userA}`, { username: 'resp-a', profileId: profile.profileId, isActive: false, officeIds: [officeA] })).status, 204);
    assert.equal((await admin.put(`/api/users/${userA}`, { username: 'resp-a', profileId: profile.profileId, isActive: true, officeIds: [officeA] })).status, 204);
    assert.equal(await works(token), false, 'compte désactivé');

    // Mot de passe réinitialisé par l'administrateur (mot de passe provisoire).
    await relogin();
    token = await issue(session);
    assert.equal((await admin.post(`/api/users/${userA}/reset-password`, {})).status, 200);
    assert.equal(await works(token), false, 'mot de passe réinitialisé');
  } finally {
    await server.stop();
  }
});
