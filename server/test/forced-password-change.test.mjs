// Changement de mot de passe imposé à la première connexion. Avant la correction, le mot de passe
// temporaire n'était pas redemandé : quelqu'un qui trouvait la session ouverte juste après la
// connexion (ou un jeton de session volé) choisissait le mot de passe définitif du compte.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, createClient, setupCleanInstance, createUser } from './helpers/harness.mjs';

const NEW_PASSWORD = 'Definitif-2026!x';

test('première connexion : le mot de passe temporaire est redemandé pour choisir le nouveau', async () => {
  const server = await startTestServer();
  try {
    const { client: admin } = await setupCleanInstance(server.baseUrl);
    const userId = await createUser(admin, { username: 'nouvelle', password: 'Initial-2026!xy', profileId: 'secretariat' });
    const reset = await admin.post(`/api/users/${userId}/reset-password`, {});
    assert.equal(reset.status, 200, reset.raw);
    const temporary = reset.body.tempPassword;
    assert.ok(temporary, reset.raw);

    const session = createClient(server.baseUrl);
    const login = await session.login('nouvelle', temporary);
    assert.equal(login.body.user.mustChangePassword, true);
    const profile = (await session.get('/api/profile/me')).body.profile;

    // L'attaquant, sur la session ouverte, sans le mot de passe temporaire.
    const missing = await session.put('/api/profile/me', { ...profile, password: NEW_PASSWORD });
    assert.equal(missing.status, 403, missing.raw);
    assert.equal(missing.body.code, 'CURRENT_PASSWORD_REQUIRED');
    assert.equal((await session.put('/api/profile/me', { ...profile, password: NEW_PASSWORD, currentPassword: 'Faux-2026!xyz' })).status, 403);

    // La titulaire, avec le mot de passe temporaire.
    assert.equal((await session.put('/api/profile/me', { ...profile, password: NEW_PASSWORD, currentPassword: temporary })).status, 204);
    const again = await createClient(server.baseUrl).login('nouvelle', NEW_PASSWORD);
    assert.equal(again.status, 200);
    assert.equal(again.body.user.mustChangePassword, false);
  } finally {
    await server.stop();
  }
});
