// Agenda : créer la consultation d'un rendez-vous qui n'en a pas encore. Avant la correction, le
// serveur répondait 500 (variable inexistante) : la consultation ne pouvait jamais être créée.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, openTestDb } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

const RIGHTS = ['read-patient-record', 'create-patient-record', 'read-patient-list', 'search-patient-list',
  'read-agenda', 'read-dashboard', 'create-appointment', 'edit-appointment', 'create-consultation', 'read-consultation'];

test('agenda : la consultation d\'un rendez-vous sans consultation est créée dans le cabinet du rendez-vous', async () => {
  const server = await startTestServer();
  try {
    const { a, b, officeA } = await twoOffices(server, RIGHTS);
    const appointment = await a.post('/api/appointments', {
      startsAt: '2027-03-15T09:00:00.000Z', status: 'A confirmer', reason: '',
      patientLastName: 'Martin', patientFirstName: 'Paul', officeId: officeA
    });
    assert.equal(appointment.status, 201, appointment.raw);
    const appointmentId = appointment.body.appointment?.id ?? appointment.body.id;

    const created = await a.patch(`/api/appointments/${appointmentId}/consultation-meta`, { title: 'Lombalgie', practitioner: 'Test resp-a' });
    assert.equal(created.status, 200, created.raw);
    const consultationId = created.body.consultation.id;
    assert.equal(created.body.consultation.linkedToExisting, false);

    const db = openTestDb(server);
    try {
      const row = db.prepare('SELECT office_id, patient_id FROM consultations WHERE id = ?').get(consultationId);
      assert.equal(Number(row.office_id), officeA, 'la consultation est rangée dans le cabinet du rendez-vous');
      const link = db.prepare('SELECT consultation_id FROM appointments WHERE id = ?').get(appointmentId);
      assert.equal(Number(link.consultation_id), consultationId, 'le rendez-vous pointe vers la consultation');
    } finally {
      db.close();
    }

    // Un second appel met à jour la même consultation au lieu d'en créer une autre.
    const again = await a.patch(`/api/appointments/${appointmentId}/consultation-meta`, { title: 'Lombalgie aiguë', practitioner: 'Test resp-a' });
    assert.equal(again.status, 200, again.raw);
    assert.equal(again.body.consultation.id, consultationId);

    // L'agenda (détail du rendez-vous, exports Excel et JSON) reçoit le titre lisible, pas le texte chiffré.
    const event = (await a.get(`/api/dashboard?officeId=${officeA}`)).body.events.find((item) => item.id === appointmentId);
    assert.equal(event.consultationTitle, 'Lombalgie aiguë');

    // Le cabinet B ne peut pas créer la consultation d'un rendez-vous du cabinet A.
    assert.equal((await b.patch(`/api/appointments/${appointmentId}/consultation-meta`, { title: 'Intrus' })).status, 403);
  } finally {
    await server.stop();
  }
});
