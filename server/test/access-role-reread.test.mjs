// Rôle relu en base (revue du 17 décembre, constat 13). Le rôle était lu dans le jeton de session :
// un administrateur rétrogradé gardait jusqu'à 12 heures l'accès au répertoire de tous les cabinets.
// Désormais le rôle est relu en base, et les sessions d'une personne dont le rôle, le profil ou une
// délégation change sont fermées.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer, createClient, setupCleanInstance, createOffice, createUser } from './helpers/harness.mjs';

const PASSWORD = 'Ancien-admin!2026';

test('administrateur rétrogradé : plus d\'accès au répertoire des autres cabinets, sessions fermées', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId: officeA } = await setupCleanInstance(server.baseUrl);
    const officeB = await createOffice(admin, 'Cabinet B');
    const userId = await createUser(admin, { username: 'ancien-admin', password: PASSWORD, profileId: 'secretariat', officeIds: [officeA], role: 'admin' });
    const login = async () => {
      const client = createClient(server.baseUrl);
      assert.equal((await client.login('ancien-admin', PASSWORD)).status, 200);
      return client;
    };

    // Rôle retiré en base sans passer par l'écran (aucune session fermée) : les routes relisent le rôle.
    let x = await login();
    assert.equal((await x.get('/api/auth/me')).body.user.displayName, 'ancien-admin Test', 'le menu affiche la personne, pas son profil d\'accès');
    assert.equal((await x.get(`/api/directory/contacts?officeId=${officeB}`)).status, 200, 'contrôle : administrateur, il voit B');
    const db = new Database(server.dbPath);
    try { db.prepare("UPDATE users SET role = 'practitioner' WHERE id = ?").run(userId); } finally { db.close(); }
    assert.equal((await x.get(`/api/directory/contacts?officeId=${officeB}`)).status, 403);
    assert.equal((await x.post('/api/directory/contacts', { officeId: officeB, kind: 'person', lastName: 'Piège' })).status, 403);

    // Rétrogradé par l'écran des utilisateurs : ses sessions sont fermées.
    const db2 = new Database(server.dbPath);
    try { db2.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(userId); } finally { db2.close(); }
    x = await login();
    const updated = await admin.put(`/api/users/${userId}`, { username: 'ancien-admin', role: 'practitioner', profileId: 'secretariat', isActive: true, officeIds: [officeA] });
    assert.equal(updated.status, 204, updated.raw);
    assert.equal((await x.get('/api/auth/me')).status, 401, 'session fermée après le changement de rôle');

    // Profil changé : sessions fermées.
    x = await login();
    assert.equal((await admin.put(`/api/users/${userId}/access-profile`, { profileId: 'assistant' })).status, 204);
    assert.equal((await x.get('/api/auth/me')).status, 401, 'session fermée après le changement de profil');

    // Délégation ajoutée, changée, retirée : sessions fermées à chaque fois.
    for (const change of [
      () => admin.post(`/api/offices/${officeB}/delegations`, { userId, profileId: 'assistant' }),
      () => admin.put(`/api/offices/${officeB}/delegations/${userId}`, { profileId: 'secretariat' }),
      () => admin.del(`/api/offices/${officeB}/delegations/${userId}`)
    ]) {
      x = await login();
      const r = await change();
      assert.ok(r.status < 300, r.raw);
      assert.equal((await x.get('/api/auth/me')).status, 401, 'session fermée après un changement de délégation');
    }

    // Une modification sans effet sur les droits (nom) ne déconnecte personne.
    x = await login();
    assert.equal((await admin.put(`/api/users/${userId}`, { username: 'ancien-admin', lastName: 'Renommée', role: 'practitioner', profileId: 'assistant', isActive: true, officeIds: [officeA] })).status, 204);
    assert.equal((await x.get('/api/auth/me')).status, 200);
  } finally {
    await server.stop();
  }
});
