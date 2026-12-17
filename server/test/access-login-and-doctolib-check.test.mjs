// Connexion : un mauvais mot de passe reçoit la même réponse que le compte soit actif, désactivé ou
// bloqué ; « compte désactivé » n'est dit qu'à qui donne le bon mot de passe. Pré-vérification
// Doctolib (appointment-exists) : ne répond que pour les patients que la personne peut voir.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer, createClient } from './helpers/harness.mjs';
import { twoOffices, PASSWORD_A, PASSWORD_B } from './helpers/two-offices.mjs';

const RIGHTS = ['read-patient-record', 'create-patient-record', 'read-patient-list', 'read-agenda', 'create-appointment'];

test('connexion : compte désactivé ou bloqué indiscernable d\'un mauvais mot de passe', async () => {
  // Serveur à l'heure de Paris : la fin du blocage (UTC sans fuseau) ne doit pas être lue en heure locale.
  const server = await startTestServer({ env: { TZ: 'Europe/Paris' } });
  try {
    const { admin, userB, profileId, officeB } = await twoOffices(server, RIGHTS);
    const attempt = (username, password) => createClient(server.baseUrl).login(username, password);
    const reference = await attempt('resp-a', 'Mauvais-mot!2026');
    assert.equal(reference.status, 401);

    // Compte désactivé : mauvais mot de passe = réponse ordinaire ; bon mot de passe = « désactivé ».
    assert.equal((await admin.put(`/api/users/${userB}`, { username: 'resp-b', profileId, isActive: false, officeIds: [officeB] })).status, 204);
    const disabledWrong = await attempt('resp-b', 'Mauvais-mot!2026');
    assert.deepEqual([disabledWrong.status, disabledWrong.body], [reference.status, reference.body]);
    assert.equal((await attempt('resp-b', PASSWORD_B)).status, 403);

    // Compte bloqué : même réponse qu'un mauvais mot de passe, y compris avec le bon (rien à deviner).
    const db = new Database(server.dbPath);
    try {
      db.prepare("UPDATE users SET locked_until = datetime('now', '+15 minutes') WHERE username = 'resp-a'").run();
    } finally {
      db.close();
    }
    for (const password of ['Mauvais-mot!2026', PASSWORD_A]) {
      const locked = await attempt('resp-a', password);
      assert.deepEqual([locked.status, locked.body], [reference.status, reference.body], `bloqué (${password === PASSWORD_A ? 'bon' : 'mauvais'} mot de passe)`);
    }
  } finally {
    await server.stop();
  }
});

test('pré-vérification Doctolib : refusée pour un patient du cabinet B et pour un compte sans cabinet', async () => {
  const server = await startTestServer();
  try {
    const { a, b, orphan, officeB } = await twoOffices(server, RIGHTS);
    const created = await b.post('/api/patients', { sex: 'Femme', lastName: 'Doctolib', firstName: 'Berthe', consentSigned: true });
    const patientB = created.body.patient?.id ?? created.body.id;
    const startsAt = '2027-03-15T09:00:00.000Z';
    assert.equal((await b.post('/api/appointments', { patientId: patientB, officeId: officeB, startsAt, status: 'A confirmer', reason: '' })).status, 201);
    const check = (client) => client.get(`/api/integrations/doctolib/appointment-exists?patientId=${patientB}&startsAt=${encodeURIComponent(startsAt)}`);

    const own = await check(b);
    assert.equal(own.status, 200);
    assert.equal(own.body.exists, true, 'contrôle : le cabinet B voit son rendez-vous');
    for (const [who, client] of [['A', a], ['sans cabinet', orphan]]) {
      const refused = await check(client);
      assert.equal(refused.status, 403, who);
      assert.equal(refused.body.exists, undefined, who);
    }

    // Même chose avec le jeton de l'extension du cabinet A.
    const token = (await a.post('/api/integrations/doctolib/tokens', { label: 'Extension', password: PASSWORD_A })).body.token;
    const viaToken = await createClient(server.baseUrl).get(
      `/api/integrations/doctolib/appointment-exists?patientId=${patientB}&startsAt=${encodeURIComponent(startsAt)}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    assert.equal(viaToken.status, 403);
  } finally {
    await server.stop();
  }
});
