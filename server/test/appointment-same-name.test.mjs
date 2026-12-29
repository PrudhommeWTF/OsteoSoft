// « Nouveau patient » au nom d'une fiche existante : rien n'est créé ni rattaché sans que la personne
// ait dit s'il s'agit du même patient.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, setupCleanInstance, openTestDb } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

test('nouveau patient homonyme : refus avec les fiches, puis choix de la personne', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId } = await setupCleanInstance(server.baseUrl);
    const created = await admin.post('/api/patients', { sex: 'Femme', lastName: 'Lefèvre', firstName: 'Alix', birthDate: '1980-02-03', mobilePhone: '06 00 00 00 01', consentSigned: true, officeId });
    assert.equal(created.status, 201, created.raw);
    const existingId = created.body.patient.id;
    const counts = () => {
      const db = openTestDb(server);
      try { return db.prepare('SELECT (SELECT COUNT(*) FROM patients) AS p, (SELECT COUNT(*) FROM appointments) AS a').get(); } finally { db.close(); }
    };
    const patientsWithAppointment = () => {
      const db = openTestDb(server);
      try { return db.prepare('SELECT patient_id FROM appointments ORDER BY id').all().map((row) => row.patient_id); } finally { db.close(); }
    };
    const homonym = { patientLastName: 'LEFEVRE', patientFirstName: 'alix', officeId, status: 'A confirmer' };
    const startsAt = (/** @type {number} */ hour) => `2027-03-01T${String(hour).padStart(2, '0')}:00:00.000Z`;

    const before = counts();
    const refused = await admin.post('/api/appointments', { ...homonym, startsAt: startsAt(9) });
    assert.equal(refused.status, 409, refused.raw);
    assert.equal(refused.body.code, 'SAME_NAME_PATIENT');
    assert.deepEqual(refused.body.patients.map(({ id, birthDate, phone }) => [id, birthDate, phone]), [[existingId, '1980-02-03', '06 00 00 00 01']]);
    assert.deepEqual(counts(), before, 'un refus n\'écrit rien');

    // La même personne : le rendez-vous va sur sa fiche. Une autre : une nouvelle fiche.
    assert.equal((await admin.post('/api/appointments', { ...homonym, patientId: existingId, startsAt: startsAt(10) })).status, 201);
    assert.equal(counts().p, before.p);
    assert.equal((await admin.post('/api/appointments', { ...homonym, createDespiteSameName: true, startsAt: startsAt(11) })).status, 201);
    assert.equal(counts().p, before.p + 1);
    const [first, second] = patientsWithAppointment();
    assert.equal(first, existingId);
    assert.notEqual(second, existingId);

    // Un nom inconnu passe sans question.
    assert.equal((await admin.post('/api/appointments', { ...homonym, patientLastName: 'Inconnu', startsAt: startsAt(12) })).status, 201);

    // Même règle pour une série.
    const series = { ...homonym, starts: [startsAt(14)], everyWeeks: 1, count: 2 };
    const occurrences = (await admin.post('/api/appointments/series/preview', series)).body.occurrences
      .map(({ startsAt: at, closed, conflictIds }) => ({ startsAt: at, closed, conflictIds }));
    const beforeSeries = counts();
    const refusedSeries = await admin.post('/api/appointments/series', { ...series, occurrences });
    assert.equal(refusedSeries.status, 409, refusedSeries.raw);
    assert.equal(refusedSeries.body.code, 'SAME_NAME_PATIENT');
    assert.equal(refusedSeries.body.patients.length, 2);
    assert.deepEqual(counts(), beforeSeries);
    const accepted = await admin.post('/api/appointments/series', { ...series, createDespiteSameName: true, occurrences });
    assert.equal(accepted.body.created, 2, accepted.raw);
    assert.deepEqual(counts(), { p: beforeSeries.p + 1, a: beforeSeries.a + 2 });
  } finally {
    await server.stop();
  }
});

test('homonyme d\'un autre cabinet : jamais révélé ; sans droit sur la liste des patients, seul le nom est donné', async () => {
  const server = await startTestServer();
  try {
    const { a, b, officeA, officeB } = await twoOffices(server, ['read-agenda', 'create-appointment', 'create-patient-record', 'create-patient']);
    const created = await a.post('/api/patients', { sex: 'Femme', lastName: 'Secrète', firstName: 'Alix', birthDate: '1980-02-03', mobilePhone: '06 00 00 00 01', consentSigned: true });
    assert.equal(created.status, 201, created.raw);
    const body = { patientLastName: 'Secrète', patientFirstName: 'Alix', status: 'A confirmer', startsAt: '2027-03-01T09:00:00.000Z' };
    assert.equal((await b.post('/api/appointments', { ...body, officeId: officeB })).status, 201);
    const refused = await a.post('/api/appointments', { ...body, officeId: officeA });
    assert.equal(refused.status, 409, refused.raw);
    assert.deepEqual(refused.body.patients.map(({ id, birthDate, phone }) => [id, birthDate, phone]), [[created.body.patient.id, '', '']]);
  } finally {
    await server.stop();
  }
});
