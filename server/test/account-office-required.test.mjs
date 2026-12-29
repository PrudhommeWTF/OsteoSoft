// Tout compte est rattaché à au moins un cabinet, sauf un administrateur de l'instance ; une fiche patient
// a toujours un cabinet, celui demandé par la personne.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer, createClient, setupCleanInstance, createOffice, createUser, detachUser } from './helpers/harness.mjs';

const PASSWORD = 'Praticienne-2026!x';

test('un compte a toujours un cabinet, une fiche patient aussi', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId } = await setupCleanInstance(server.baseUrl);
    const users = async () => (await admin.get('/api/users')).body.users;
    const user = async (id) => (await users()).find((item) => item.id === id);
    const account = (username, extra = {}) => ({
      username, password: PASSWORD, profileId: 'secretariat', role: 'practitioner', isActive: true, lastName: 'Test', firstName: username, officeIds: [], ...extra
    });
    const homeOffice = (id) => {
      const db = new Database(server.dbPath, { readonly: true });
      const row = db.prepare('SELECT office_id FROM patients WHERE id = ?').get(id);
      db.close();
      return row.office_id;
    };
    const patient = (client, lastName, extra = {}) => client.post('/api/patients', { sex: 'Femme', lastName, firstName: 'Test', ...extra });

    // Un seul cabinet : rattachement d'office.
    const alone = await createUser(admin, account('seule'));
    assert.deepEqual((await user(alone)).officeIds, [officeId]);

    // Plusieurs cabinets : il faut choisir, à la création comme à la modification.
    const second = await createOffice(admin, 'Annexe');
    const refused = await admin.post('/api/users', account('indecise'));
    assert.deepEqual([refused.status, refused.body.code], [400, 'OFFICE_REQUIRED']);
    assert.ok(!(await users()).some((item) => item.username === 'indecise'));
    assert.equal((await admin.put(`/api/users/${alone}`, account('seule', { password: '' }))).status, 400);
    assert.deepEqual((await user(alone)).officeIds, [officeId]);
    assert.equal((await admin.put(`/api/users/${alone}`, account('seule', { password: '', officeIds: [second] }))).status, 204);
    assert.deepEqual((await user(alone)).officeIds, [second]);

    // L'administrateur de l'instance n'a pas besoin de cabinet ; sa fiche va dans celui où il travaille.
    await createUser(admin, account('admin2', { profileId: 'super-admin' }));
    const instanceAdmin = createClient(server.baseUrl);
    assert.equal((await instanceAdmin.login('admin2', PASSWORD)).status, 200);
    for (const wanted of [officeId, second]) {
      const created = await patient(instanceAdmin, `Fiche${wanted}`, { officeId: wanted });
      assert.equal(created.status, 201, created.raw);
      assert.equal(homeOffice(created.body.patient.id), wanted);
    }
    assert.ok(homeOffice((await patient(instanceAdmin, 'Sansprecision')).body.patient.id) > 0);
    assert.equal((await patient(instanceAdmin, 'Inconnu', { officeId: 9999 })).status, 403);

    // Un cabinet qui n'est pas le sien, puis un compte d'avant resté sans cabinet.
    const client = createClient(server.baseUrl);
    assert.equal((await client.login('seule', PASSWORD)).status, 200);
    assert.equal((await patient(client, 'Ailleurs', { officeId })).status, 403);
    detachUser(server.dbPath, alone);
    assert.equal((await patient(client, 'Orpheline')).status, 403);
  } finally {
    await server.stop();
  }
});
