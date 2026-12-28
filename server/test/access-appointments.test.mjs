// Rendez-vous : prendre un rendez-vous rattache le patient au cabinet de l'agenda. Le responsable
// du cabinet A ne doit donc jamais en prendre un pour un patient du cabinet B (le patient lui
// deviendrait visible), ni modifier un rendez-vous du cabinet B ; un compte sans cabinet, rien.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

const RIGHTS = ['read-patient-record', 'create-patient-record', 'read-patient-list', 'search-patient-list',
  'read-agenda', 'create-appointment', 'edit-appointment'];

const slot = (hour) => ({ startsAt: `2027-03-15T${String(hour).padStart(2, '0')}:00:00.000Z`, status: 'A confirmer', reason: '' });

test('rendez-vous : refus pour un patient ou un rendez-vous du cabinet B, et pour un compte sans cabinet', async () => {
  const server = await startTestServer();
  try {
    const { a, b, orphan, officeA, officeB } = await twoOffices(server, RIGHTS);
    const created = await b.post('/api/patients', { sex: 'Femme', lastName: 'Cloisonnee', firstName: 'Berthe', consentSigned: true });
    assert.equal(created.status, 201, created.raw);
    const patientB = created.body.id ?? created.body.patient?.id;
    assert.notEqual((await a.get(`/api/patients/${patientB}`)).status, 200, 'avant : patient invisible depuis A');

    // A : un rendez-vous pour le patient de B, dans son propre agenda ou sans préciser de cabinet.
    assert.equal((await a.post('/api/appointments', { ...slot(9), patientId: patientB, officeId: officeA })).status, 403);
    assert.equal((await a.post('/api/appointments', { ...slot(10), patientId: patientB })).status, 403);
    assert.notEqual((await a.get(`/api/patients/${patientB}`)).status, 200, 'après : toujours invisible depuis A');

    // Un rendez-vous normal reste possible dans son cabinet.
    const own = await a.post('/api/appointments', { ...slot(11), patientLastName: 'Martin', patientFirstName: 'Paul', officeId: officeA });
    assert.equal(own.status, 201, own.raw);

    // Modification d'un rendez-vous du cabinet B.
    const appointmentB = await b.post('/api/appointments', { ...slot(14), patientId: patientB, officeId: officeB });
    assert.equal(appointmentB.status, 201, appointmentB.raw);
    const idB = appointmentB.body.appointment?.id ?? appointmentB.body.id;
    assert.equal((await a.patch(`/api/appointments/${idB}/reschedule`, { startsAt: '2027-03-16T09:00:00.000Z' })).status, 403);
    assert.equal((await a.patch(`/api/appointments/${idB}/cancel`, { reason: 'patient' })).status, 403);

    // Compte sans cabinet : ni création, ni modification.
    assert.equal((await orphan.post('/api/appointments', { ...slot(15), patientId: patientB })).status, 403);
    assert.equal((await orphan.post('/api/appointments', { ...slot(16), patientLastName: 'Durand', patientFirstName: 'Lea' })).status, 403);
    assert.equal((await orphan.patch(`/api/appointments/${idB}/cancel`, { reason: 'patient' })).status, 403);
  } finally {
    await server.stop();
  }
});
