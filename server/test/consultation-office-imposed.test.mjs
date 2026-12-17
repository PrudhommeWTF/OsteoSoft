// Cabinet imposé à la création (revue du 17 décembre, constat 10). Un praticien du cabinet A
// enregistrait une consultation, ou un patient avec sa première consultation, au nom du cabinet B en
// indiquant son identifiant : seule l'existence du cabinet était vérifiée. Corrigé par le lot S1
// (contrôle du cabinet demandé) ; ce test le garde.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, openTestDb } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

const RIGHTS = ['read-patient-record', 'create-patient-record', 'create-consultation', 'read-patient-list', 'read-agenda', 'create-appointment'];

test('consultation, patient avec consultation et rendez-vous au nom d\'un autre cabinet : 403', async () => {
  const server = await startTestServer();
  try {
    const { a, officeA, officeB } = await twoOffices(server, RIGHTS);
    const created = await a.post('/api/patients', { sex: 'Femme', lastName: 'Patiente', firstName: 'A', consentSigned: true });
    assert.equal(created.status, 201, created.raw);
    const patientId = created.body.patient?.id ?? created.body.id;

    const consultation = { startedAt: new Date().toISOString(), practitioner: 'resp-a', title: 'Séance', reasonItems: [] };
    const intoB = await a.post(`/api/patients/${patientId}/consultations`, { ...consultation, officeId: officeB });
    assert.equal(intoB.status, 403, intoB.raw);

    const note = JSON.stringify({ officeId: officeB, title: 'Première séance', startedAt: new Date().toISOString() });
    const withNote = await a.post('/api/patients', { sex: 'Homme', lastName: 'Nouveau', firstName: 'B', consentSigned: true, consultationNote: note });
    assert.equal(withNote.status, 403, withNote.raw);

    const appointment = await a.post('/api/appointments', { startsAt: '2027-03-15T09:00:00.000Z', status: 'A confirmer', reason: '', patientId, officeId: officeB });
    assert.equal(appointment.status, 403, appointment.raw);

    // Rien n'a été écrit dans B ; dans A, la consultation passe.
    const db = openTestDb(server);
    try {
      for (const table of ['consultations', 'appointments']) {
        assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE office_id = ?`).get(officeB).n, 0, table);
      }
    } finally {
      db.close();
    }
    assert.equal((await a.post(`/api/patients/${patientId}/consultations`, { ...consultation, officeId: officeA })).status, 201);
  } finally {
    await server.stop();
  }
});
