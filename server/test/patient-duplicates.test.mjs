// Doublons de fiches patients : liste par l'API, puis fusion (séances et liens de parenté repris par
// la fiche gardée, les autres fiches retirées de la liste). Données entièrement fictives.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, setupCleanInstance } from './helpers/harness.mjs';

let server;
let admin;

const create = async (lastName, extra = {}) => {
  const r = await admin.post('/api/patients', { sex: 'Femme', lastName, firstName: 'Maëlys', birthDate: '1975-09-12', consentSigned: true, ...extra });
  assert.equal(r.status, 201, r.raw?.slice(0, 200));
  return r.body.patient.id;
};
const consult = async (patientId, startedAt) => {
  const r = await admin.post(`/api/patients/${patientId}/consultations`, {
    startedAt, title: 'Séance', practitioner: 'Dr Test', reasonItems: [], heightCm: null, weightKg: null, evaBefore: 3, evaAfter: 1,
    profile: 'Adulte', important: false, motifMainHtml: '', testsHtml: '', schemaHtml: '', treatmentsHtml: '', remarksHtml: ''
  });
  assert.ok(r.status < 300, r.raw?.slice(0, 200));
};

before(async () => {
  server = await startTestServer();
  ({ client: admin } = await setupCleanInstance(server.baseUrl));
});
after(async () => { await server?.stop(); });

test('liste les doublons et fusionne un triplon sans perdre de séance', async () => {
  const keep = await create('Le Goff', { city: 'Quimper' });
  const typo = await create('LEGOFF', { city: 'QUIMPER' });
  const noCity = await create('le  goff');
  const other = await create('Le Goff', { city: 'Quimper', birthDate: '1975-09-13' }); // autre date de naissance
  const parent = await create('Parent', { firstName: 'Yann' });
  await consult(keep, '2025-01-10T09:00:00.000Z');
  await consult(typo, '2026-03-02T09:00:00.000Z');
  assert.ok((await admin.put(`/api/patients/${noCity}`, { relatedPatients: [{ id: parent, relation: 'père' }] })).status < 300);

  const list = await admin.get('/api/data-management/duplicates');
  assert.equal(list.status, 200);
  assert.equal(list.body.groups.length, 1);
  assert.deepEqual(list.body.groups[0].patients.map((p) => p.id), [keep, typo, noCity]);
  assert.equal(list.body.groups[0].missingCity, true);
  assert.ok(!list.body.groups[0].patients.some((p) => p.id === other));

  // Garde-fous : la fiche gardée ne peut pas être aussi dans la liste à retirer.
  assert.equal((await admin.post('/api/data-management/duplicates/merge', { keepId: keep, mergeIds: [keep] })).status, 400);

  const merged = await admin.post('/api/data-management/duplicates/merge', { keepId: keep, mergeIds: [typo, noCity] });
  assert.equal(merged.status, 200, merged.raw?.slice(0, 200));

  const consultations = (await admin.get(`/api/patients/${keep}/consultations`)).body;
  assert.equal((consultations.consultations ?? consultations).length, 2);
  const kept = (await admin.get(`/api/patients/${keep}`)).body.patient;
  assert.equal(kept.lastVisit, '02/03/2026');
  assert.deepEqual(kept.relatedPatients.map(({ id, relation }) => ({ id, relation })), [{ id: parent, relation: 'père' }]);
  const parentLinks = (await admin.get(`/api/patients/${parent}`)).body.patient.relatedPatients.map((p) => p.id);
  assert.deepEqual(parentLinks, [keep]);
  assert.equal((await admin.get(`/api/patients/${typo}`)).status, 404);
  assert.equal((await admin.get('/api/data-management/duplicates')).body.groups.length, 0);
  // Une fiche déjà fusionnée ne peut plus l'être une seconde fois.
  assert.equal((await admin.post('/api/data-management/duplicates/merge', { keepId: keep, mergeIds: [typo] })).status, 404);
});
