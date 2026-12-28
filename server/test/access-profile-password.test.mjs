// Profil : une session laissée ouverte ne suffit pas pour changer de mot de passe ou d'adresse
// e-mail (qui reçoit les liens de réinitialisation) : le mot de passe actuel est redemandé, sauf au
// changement imposé à la première connexion. Un mot de passe faible est refusé partout où il est fixé.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, createClient } from './helpers/harness.mjs';
import { twoOffices, PASSWORD_A } from './helpers/two-offices.mjs';

const NEW_PASSWORD = 'Nouveau-A!2027x';

test('profil : mot de passe actuel exigé pour changer de mot de passe ou d\'adresse e-mail', async () => {
  const server = await startTestServer();
  try {
    const { a, orphan } = await twoOffices(server, ['read-patient-list']);
    const profile = async (client) => (await client.get('/api/profile/me')).body.profile;

    for (const [who, client] of [['A', a], ['sans cabinet', orphan]]) {
      const current = await profile(client);
      for (const change of [{ password: NEW_PASSWORD }, { email: 'pirate@exemple.fr' }]) {
        const missing = await client.put('/api/profile/me', { ...current, ...change });
        assert.equal(missing.status, 403, `${who} ${JSON.stringify(change)} sans mot de passe actuel`);
        const wrong = await client.put('/api/profile/me', { ...current, ...change, currentPassword: 'Faux-mot-2026!' });
        assert.equal(wrong.status, 403, `${who} ${JSON.stringify(change)} avec un mauvais mot de passe`);
      }
      assert.equal((await profile(client)).email, current.email, `${who} : adresse inchangée`);
      // Les autres champs s'enregistrent sans mot de passe.
      assert.equal((await client.put('/api/profile/me', { ...current, firstName: 'Renommé' })).status, 204);
    }

    // Avec le bon mot de passe actuel : adresse puis mot de passe changés ; un mot de passe faible est refusé.
    const current = await profile(a);
    assert.equal((await a.put('/api/profile/me', { ...current, email: 'resp-a@exemple.fr', currentPassword: PASSWORD_A })).status, 204);
    assert.equal((await a.put('/api/profile/me', { ...current, email: 'resp-a@exemple.fr', password: 'faible', currentPassword: PASSWORD_A })).status, 400);
    assert.equal((await a.put('/api/profile/me', { ...current, email: 'resp-a@exemple.fr', password: NEW_PASSWORD, currentPassword: PASSWORD_A })).status, 204);
    assert.equal((await createClient(server.baseUrl).login('resp-a', NEW_PASSWORD)).status, 200);
  } finally {
    await server.stop();
  }
});

test('mot de passe imposé à la première connexion : le mot de passe temporaire est redemandé ; mots de passe faibles refusés', async () => {
  const server = await startTestServer();
  try {
    const { admin, userA } = await twoOffices(server, ['read-patient-list']);

    // Création et modification d'un utilisateur : mot de passe faible refusé.
    const weak = await admin.post('/api/users', { username: 'faible', password: 'motdepasse', profileId: 'secretariat', role: 'practitioner', isActive: true, lastName: 'T', firstName: 'F', officeIds: [] });
    assert.equal(weak.status, 400);
    assert.equal((await admin.put(`/api/users/${userA}`, { username: 'resp-a', profileId: 'secretariat', isActive: true, password: 'court1!' })).status, 400);

    // Réinitialisation par l'administrateur : mot de passe provisoire, changement imposé à la connexion.
    const reset = await admin.post(`/api/users/${userA}/reset-password`, {});
    assert.equal(reset.status, 200, reset.raw);
    const user = createClient(server.baseUrl);
    assert.equal((await user.login('resp-a', reset.body.tempPassword)).status, 200);
    const current = (await user.get('/api/profile/me')).body.profile;
    assert.equal((await user.put('/api/profile/me', { ...current, password: 'faible' })).status, 400);
    assert.equal((await user.put('/api/profile/me', { ...current, password: NEW_PASSWORD, currentPassword: reset.body.tempPassword })).status, 204);
    assert.equal((await createClient(server.baseUrl).login('resp-a', NEW_PASSWORD)).status, 200);
  } finally {
    await server.stop();
  }
});
