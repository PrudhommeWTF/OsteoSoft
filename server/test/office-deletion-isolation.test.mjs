// Un cabinet supprimé détacherait ses données, qui deviendraient visibles par tous les utilisateurs
// (server/lib/access.mjs : données sans cabinet = données anciennes, ouvertes à tous). La suppression
// est donc refusée tant que le cabinet contient des données, et ses patients restent cloisonnés.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer, createClient, setupCleanInstance, createOffice, createUser } from './helpers/harness.mjs';

const count = (server, table) => {
  const db = new Database(server.dbPath, { readonly: true });
  try {
    return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
  } finally {
    db.close();
  }
};

test('un cabinet qui a des données ne se supprime pas ; ses patients restent cloisonnés', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId: officeA } = await setupCleanInstance(server.baseUrl);
    const officeB = await createOffice(admin, 'Cabinet B');
    const empty = await createOffice(admin, 'Cabinet créé par erreur');
    await createUser(admin, { username: 'prat-a', password: 'Test-prat-a-1', profileId: 'secretariat', officeIds: [officeA] });
    await createUser(admin, { username: 'prat-b', password: 'Test-prat-b-1', profileId: 'secretariat', officeIds: [officeB] });
    const clientA = createClient(server.baseUrl);
    assert.equal((await clientA.login('prat-a', 'Test-prat-a-1')).status, 200);
    const clientB = createClient(server.baseUrl);
    assert.equal((await clientB.login('prat-b', 'Test-prat-b-1')).status, 200);

    const created = await clientB.post('/api/patients', { sex: 'Femme', lastName: 'Cloisonnee', firstName: 'Berthe', consentSigned: true });
    assert.equal(created.status, 201);
    const patientB = created.body.id ?? created.body.patient?.id;
    assert.ok(Number.isInteger(patientB));
    assert.notEqual((await clientA.get(`/api/patients/${patientB}`)).status, 200, 'avant : invisible depuis le cabinet A');

    const refused = await admin.del(`/api/offices/${officeB}`);
    assert.equal(refused.status, 409);
    assert.match(refused.body.message, /1 patient/);
    assert.equal(count(server, 'offices'), 3);

    // Le patient garde son cabinet : toujours invisible depuis le cabinet A, dans sa fiche comme dans la liste.
    assert.notEqual((await clientA.get(`/api/patients/${patientB}`)).status, 200);
    const listA = await clientA.get('/api/patients?search=Cloisonnee');
    assert.ok(!JSON.stringify(listA.body ?? '').includes('Cloisonnee'));
    assert.equal((await clientB.get(`/api/patients/${patientB}`)).status, 200);

    // Un cabinet vide (créé par erreur) se supprime toujours.
    assert.equal((await admin.del(`/api/offices/${empty}`)).status, 200);
    assert.equal(count(server, 'offices'), 2);
  } finally {
    await server.stop();
  }
});
