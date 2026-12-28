// Liste, recherche, carte des patients et suggestions « adressé par » : un compte sans cabinet ne
// voit aucun patient (une liste vide de cabinets voulait dire « tous »), et le responsable du
// cabinet A ne voit pas ceux du B.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

const RIGHTS = ['read-patient-record', 'create-patient-record', 'read-patient-list', 'search-patient-list'];

test('liste, recherche et carte des patients : rien pour un compte sans cabinet, rien du cabinet B pour A', async () => {
  const server = await startTestServer();
  try {
    const { a, b, orphan, officeB } = await twoOffices(server, RIGHTS);
    const created = await b.post('/api/patients', {
      sex: 'Femme', lastName: 'Cloisonnee', firstName: 'Berthe', consentSigned: true, postalCode: '29200', city: 'Brest', referredBy: 'Docteur Kerlann'
    });
    assert.equal(created.status, 201, created.raw);

    const names = async (client, query = '') => (await client.get(`/api/patients${query}`)).body.patients?.map((p) => p.fullName) ?? [];
    const referrals = async (client) => (await client.get('/api/patients/referrals')).body.referrals ?? [];
    const cities = async (client) => (await client.get('/api/patients/locations')).body.locations?.map((l) => l.city) ?? [];

    // Contrôle : le cabinet B voit sa patiente et sa ville.
    assert.ok((await names(b)).some((n) => n.includes('Cloisonnee')));
    assert.deepEqual(await cities(b), ['Brest']);
    assert.deepEqual(await referrals(b), ['Docteur Kerlann']);

    for (const [who, client] of [['A', a], ['sans cabinet', orphan]]) {
      assert.deepEqual(await names(client), [], `liste (${who})`);
      assert.deepEqual(await names(client, '?search=cloisonnee'), [], `recherche (${who})`);
      assert.deepEqual(await names(client, `?officeId=${officeB}`), [], `liste du cabinet B demandée (${who})`);
      assert.deepEqual(await cities(client), [], `carte (${who})`);
      assert.deepEqual(await referrals(client), [], `suggestions « adressé par » (${who})`);
      assert.equal((await client.get('/api/patients/count')).body.count, 0, `nombre (${who})`);
    }
  } finally {
    await server.stop();
  }
});
