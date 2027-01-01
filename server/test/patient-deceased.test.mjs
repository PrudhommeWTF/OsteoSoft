// « Patient décédé », coché dans « Modifier la fiche », est enregistré, retrouvé par le filtre de recherche
// et noté dans l'historique. Corriger un autre champ ne le change pas. Données fictives.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, setupCleanInstance } from './helpers/harness.mjs';

let server;
let admin;
before(async () => {
  server = await startTestServer();
  ({ client: admin } = await setupCleanInstance(server.baseUrl));
});
after(async () => { await server?.stop(); });

test('patient décédé : enregistré, gardé, puis retiré', async () => {
  const id = (await admin.post('/api/patients', { sex: 'Femme', lastName: 'Fictive', firstName: 'Iris', consentSigned: true })).body.patient.id;
  const url = `/api/patients/${id}`;
  const isDeceased = async () => {
    const { body } = await admin.get(url);
    return (body.patient ?? body).isDeceased;
  };
  const found = async () => JSON.stringify((await admin.get('/api/patients?decede=1')).body).includes('Fictive');

  assert.equal(await isDeceased(), false);
  assert.equal((await admin.put(url, { isDeceased: true })).status, 204);
  assert.equal(await isDeceased(), true);
  assert.equal(await found(), true, 'le filtre « Patient décédé » la trouve');
  assert.match(JSON.stringify((await admin.get(`${url}/audit-logs`)).body), /Patient decede/);

  assert.equal((await admin.put(url, { city: 'Brest' })).status, 204);
  assert.equal(await isDeceased(), true, 'un autre champ corrigé ne le change pas');

  assert.equal((await admin.put(url, { isDeceased: false })).status, 204);
  assert.equal(await isDeceased(), false);
  assert.equal(await found(), false);
});
