import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, setupCleanInstance } from './helpers/harness.mjs';
import { splitPatientName, UNDECIPHERED_NAME } from '../lib/patients.mjs';

test('splitPatientName : parties enregistrées, sinon premier espace', () => {
  assert.deepEqual(splitPatientName('DE LA FONTAINE Jean', { lastName: 'DE LA FONTAINE', firstName: 'Jean' }), { lastName: 'DE LA FONTAINE', firstName: 'Jean' });
  // Fiche ancienne, sans parties : découpage au premier espace.
  assert.deepEqual(splitPatientName('DUPONT Jean Marc', {}), { lastName: 'DUPONT', firstName: 'Jean Marc' });
  // Parties qui ne redonnent plus le nom complet (nom changé ailleurs) : ignorées.
  assert.deepEqual(splitPatientName('MARTIN Camille', { lastName: 'DE LA FONTAINE', firstName: 'Jean' }), { lastName: 'MARTIN', firstName: 'Camille' });
  assert.deepEqual(splitPatientName('MONONYME', null), { lastName: 'MONONYME', firstName: '' });
  // Nom de remplacement WebOsteo (qui contient un espace), fiche ancienne sans parties.
  assert.deepEqual(splitPatientName(`${UNDECIPHERED_NAME} Jean Marc`, {}), { lastName: UNDECIPHERED_NAME, firstName: 'Jean Marc' });
});

test('splitPatientName : sans parties, les premiers mots en majuscules forment le nom', () => {
  assert.deepEqual(splitPatientName('LEBRUN FAURE Manon', {}), { lastName: 'LEBRUN FAURE', firstName: 'Manon' });
  assert.deepEqual(splitPatientName('BEN SALAH Nael', null), { lastName: 'BEN SALAH', firstName: 'Nael' });
  assert.deepEqual(splitPatientName('ROUX - ÉLIE Sandrine', null), { lastName: 'ROUX - ÉLIE', firstName: 'Sandrine' });
  assert.deepEqual(splitPatientName('DE LA FONTAINE Jean Marc', null), { lastName: 'DE LA FONTAINE', firstName: 'Jean Marc' });
  // Nom saisi en minuscules ou tout en majuscules : premier espace, comme avant.
  assert.deepEqual(splitPatientName("L'hermite Thomas", null), { lastName: "L'hermite", firstName: 'Thomas' });
  assert.deepEqual(splitPatientName('DUPONT JEAN', null), { lastName: 'DUPONT', firstName: 'JEAN' });
  assert.deepEqual(splitPatientName('[Patients supprimés dans WebOsteo]', null), { lastName: '[Patients supprimés dans WebOsteo]', firstName: '' });
});

let server;
let client;
let officeId;

before(async () => {
  server = await startTestServer();
  const setup = await setupCleanInstance(server.baseUrl);
  client = setup.client;
  officeId = setup.officeId;
});

after(async () => {
  await server?.stop();
});

test('un nom de famille composé reste entier à la création et à la modification', async () => {
  const created = await client.post('/api/patients', { sex: 'Homme', lastName: 'DE LA FONTAINE', firstName: 'Jean' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.patient.id;

  let detail = (await client.get(`/api/patients/${id}`)).body.patient;
  assert.equal(detail.lastName, 'DE LA FONTAINE');
  assert.equal(detail.firstName, 'Jean');

  const updated = await client.put(`/api/patients/${id}`, { lastName: 'DE LA FONTAINE BRUN', firstName: 'Jean Paul' });
  assert.ok(updated.status < 300, String(updated.status));
  detail = (await client.get(`/api/patients/${id}`)).body.patient;
  assert.equal(detail.lastName, 'DE LA FONTAINE BRUN');
  assert.equal(detail.firstName, 'Jean Paul');
  assert.equal(detail.fullName, 'DE LA FONTAINE BRUN Jean Paul');

  // Modifier un autre champ ne recoupe pas le nom.
  await client.put(`/api/patients/${id}`, { city: 'Nantes' });
  detail = (await client.get(`/api/patients/${id}`)).body.patient;
  assert.equal(detail.lastName, 'DE LA FONTAINE BRUN');
});

test('reprise WebOsteo : patients sans nom de famille listés, puis nom saisi', async () => {
  const created = await client.post('/api/patients', { sex: 'Femme', lastName: UNDECIPHERED_NAME, firstName: 'Marie Claire', birthDate: '1980-02-03' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.patient.id;

  let list = await client.get(`/api/data-management/webosteo-reconciliation?officeId=${officeId}`);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.deepEqual(list.body.patients.map((p) => [p.id, p.firstName, p.birthDate]), [[id, 'Marie Claire', '1980-02-03']]);

  const saved = await client.put(`/api/patients/${id}`, { lastName: 'DE LA FONTAINE', firstName: 'Marie Claire' });
  assert.ok(saved.status < 300, String(saved.status));
  list = await client.get(`/api/data-management/webosteo-reconciliation?officeId=${officeId}`);
  assert.deepEqual(list.body.patients, []);
  const detail = (await client.get(`/api/patients/${id}`)).body.patient;
  assert.equal(detail.lastName, 'DE LA FONTAINE');
  assert.equal(detail.firstName, 'Marie Claire');

  assert.equal((await client.get('/api/data-management/webosteo-reconciliation?officeId=abc')).status, 400);
});
