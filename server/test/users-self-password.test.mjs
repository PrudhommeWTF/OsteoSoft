// Écran Utilisateurs : quelqu'un qui trouve une session d'administrateur ouverte changeait son mot de
// passe ou son adresse e-mail (qui reçoit les liens de réinitialisation) sans connaître le mot de passe
// actuel, en passant par PUT /api/users/:id au lieu de « Mon profil ». Désormais exigé ici aussi.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, createClient, setupCleanInstance, createUser, ADMIN_USERNAME, DEFAULT_ADMIN_PASSWORD } from './helpers/harness.mjs';

const NEW_PASSWORD = 'Nouveau-Passe-2026!';

test('écran Utilisateurs : son propre mot de passe ou e-mail exige le mot de passe actuel', async () => {
  const server = await startTestServer();
  try {
    const { client: admin } = await setupCleanInstance(server.baseUrl);
    const otherId = await createUser(admin, { username: 'collegue', password: 'Collegue-2026!x', profileId: 'secretariat' });
    const users = (await admin.get('/api/users')).body.users;
    const me = users.find((u) => u.username === ADMIN_USERNAME);
    const other = users.find((u) => u.id === otherId);

    // L'attaquant, sur la session ouverte : mot de passe puis adresse e-mail, sans le mot de passe actuel.
    for (const change of [{ password: NEW_PASSWORD }, { email: 'pirate@example.net', password: '' }]) {
      const missing = await admin.put(`/api/users/${me.id}`, { ...me, password: '', ...change });
      assert.equal(missing.status, 403, missing.raw);
      assert.equal(missing.body.code, 'CURRENT_PASSWORD_REQUIRED');
      const wrong = await admin.put(`/api/users/${me.id}`, { ...me, password: '', ...change, currentPassword: 'Faux-mot-2026!' });
      assert.equal(wrong.status, 403);
    }
    assert.equal((await createClient(server.baseUrl).login(ADMIN_USERNAME, DEFAULT_ADMIN_PASSWORD)).status, 200, 'mot de passe inchangé');

    // Le vrai titulaire, avec son mot de passe actuel.
    assert.equal((await admin.put(`/api/users/${me.id}`, { ...me, password: NEW_PASSWORD, currentPassword: DEFAULT_ADMIN_PASSWORD })).status, 204);
    // Ses autres réglages restent modifiables sans mot de passe.
    const fresh = createClient(server.baseUrl);
    assert.equal((await fresh.login(ADMIN_USERNAME, NEW_PASSWORD)).status, 200);
    assert.equal((await fresh.put(`/api/users/${me.id}`, { ...me, password: '', firstName: 'Camille' })).status, 204);
    // Le compte d'une autre personne reste modifiable par l'administrateur (mot de passe oublié).
    assert.equal((await fresh.put(`/api/users/${otherId}`, { ...other, password: 'Remplace-2026!x' })).status, 204);
  } finally {
    await server.stop();
  }
});
