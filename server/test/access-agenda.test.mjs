// Agenda : un compte rattaché à aucun cabinet ne voit aucun agenda (il voyait ceux « visibles par
// tous » de tous les cabinets, avec le nom des patients) ; le responsable du cabinet A ne voit pas
// les rendez-vous du B. Le super administrateur global garde la vue de tous les cabinets.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

const RIGHTS = ['read-patient-record', 'create-patient-record', 'read-patient-list', 'read-agenda', 'create-appointment'];

test('agenda : rien pour un compte sans cabinet, rien du cabinet B pour A', async () => {
  const server = await startTestServer();
  try {
    const { a, b, orphan, officeB } = await twoOffices(server, RIGHTS);
    const created = await b.post('/api/patients', { sex: 'Femme', lastName: 'Agenda', firstName: 'Berthe', consentSigned: true });
    const patientB = created.body.patient?.id ?? created.body.id;
    assert.equal((await b.post('/api/appointments', { patientId: patientB, officeId: officeB, startsAt: '2027-03-15T09:00:00.000Z', status: 'A confirmer', reason: '' })).status, 201);
    const patients = async (client) => ((await client.get('/api/appointments')).body.appointments ?? []).map((row) => row.patient);

    assert.ok((await patients(b)).some((name) => name.includes('Agenda')), 'contrôle : le cabinet B voit son rendez-vous');
    assert.deepEqual(await patients(a), [], 'cabinet A');
    assert.deepEqual(await patients(orphan), [], 'compte sans cabinet');
  } finally {
    await server.stop();
  }
});
