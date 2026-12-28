// Rendez-vous récurrents : création (tout ou rien), changements d'heure, conflits, jours fermés,
// modification et annulation groupées, droits, sauvegarde. Le serveur tourne avec un fuseau de machine
// étranger (TZ) : les heures doivent rester celles du cabinet.

import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer, setupCleanInstance, downloadBackup, openTestDb } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';
import { computeBackupDataSha256 } from '../lib/backup.mjs';

const MACHINE = { env: { TZ: 'America/New_York' } };
const PARIS = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' });
/** « AAAA-MM-JJ HH:MM » à Paris. */
const paris = (iso) => PARIS.format(new Date(iso));
const addDays = (day, days) => new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** Instant d'une heure de Paris. */
const at = (day, time = '09:00') => [1, 2].map((h) => new Date(`${day}T${time}:00+0${h}:00`).toISOString()).find((iso) => paris(iso) === `${day} ${time}`);

const today = paris(new Date()).slice(0, 10);
const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
/** Lundi d'au moins une semaine plus tard. */
const MONDAY = addDays(today, 14 - ((weekday + 6) % 7));

const seen = (rows) => rows.map(({ startsAt, closed, conflictIds }) => ({ startsAt, closed, conflictIds }));
const seenIds = (rows) => rows.map(({ id, closed, conflictIds }) => ({ id, closed, conflictIds }));

async function createSeries(client, rule, pick = (rows) => rows.filter((row) => row.selected)) {
  const body = { status: 'A confirmer', everyWeeks: 1, ...rule };
  const preview = await client.post('/api/appointments/series/preview', body);
  assert.equal(preview.status, 200, preview.raw);
  const created = await client.post('/api/appointments/series', { ...body, occurrences: seen(pick(preview.body.occurrences)) });
  return { body, preview: preview.body.occurrences, created };
}

function readAppointments(server, where = '1 = 1') {
  const db = openTestDb(server);
  const rows = db.prepare(`SELECT * FROM appointments WHERE ${where} ORDER BY datetime(starts_at), id`).all();
  db.close();
  return rows;
}

describe('créer une série', () => {
  let server; let client; let officeId; let patientId;
  before(async () => {
    server = await startTestServer(MACHINE);
    ({ client, officeId } = await setupCleanInstance(server.baseUrl));
    patientId = (await client.post('/api/patients', { sex: 'Femme', lastName: 'Recurrente', firstName: 'Rose', consentSigned: true })).body.patient.id;
  });
  after(() => server?.stop());

  test('un an de rendez-vous garde la même heure à l\'heure d\'été et à l\'heure d\'hiver', async () => {
    const { created } = await createSeries(client, { patientId, officeId, starts: [at(MONDAY)], count: 52, reason: 'Suivi' });
    assert.equal(created.status, 200, created.raw);
    assert.equal(created.body.created, 52);
    const rows = readAppointments(server, `patient_id = ${patientId}`);
    assert.deepEqual(rows.map((row) => paris(row.starts_at)), Array.from({ length: 52 }, (_, i) => `${addDays(MONDAY, i * 7)} 09:00`));
    assert.equal(new Set(rows.map((row) => row.starts_at.slice(11, 16))).size, 2, 'la série traverse bien les deux changements d\'heure');
    assert.equal(new Set(rows.map((row) => row.series_id)).size, 1);
    const events = (await client.get(`/api/dashboard?officeId=${officeId}`)).body.events.filter((event) => event.patientId === patientId);
    assert.ok(events.every((event) => event.isRecurring === true), 'chaque rendez-vous porte le repère');
  });

  test('créneau occupé : signalé, décoché, et recoché si la personne le veut', async () => {
    const taken = await client.post('/api/appointments', { isPrivate: true, privateReason: 'Réunion', officeId, startsAt: at(addDays(MONDAY, 8), '14:30'), status: 'A confirmer' });
    const cancelled = await client.post('/api/appointments', { isPrivate: true, privateReason: 'Annulée', officeId, startsAt: at(addDays(MONDAY, 1), '14:00'), status: 'A confirmer' });
    await client.patch(`/api/appointments/${cancelled.body.appointment.id}/cancel`, { reason: 'autre' });
    const rule = { patientId, officeId, starts: [at(addDays(MONDAY, 1), '14:00')], until: addDays(MONDAY, 15) };
    const { preview, created } = await createSeries(client, rule);
    assert.deepEqual(preview.map((row) => row.selected), [true, false, true], 'un rendez-vous annulé ne bloque rien ; la fin est comprise');
    assert.deepEqual(preview[1].conflictIds, [taken.body.appointment.id]);
    assert.equal(created.body.created, 2, created.raw);
    // La date recochée se crée ; seule, c'est un rendez-vous ordinaire.
    const forced = await createSeries(client, rule, (rows) => [rows[1]]);
    assert.equal(forced.created.body.created, 1, forced.created.raw);
    assert.equal(readAppointments(server, `starts_at = '${preview[1].startsAt}' AND is_private = 0`)[0].series_id, null);
  });

  test('créneau pris après l\'aperçu : rien n\'est créé, ni rendez-vous ni patient, et l\'aperçu revient à jour', async () => {
    const day = addDays(MONDAY, 2);
    const body = { patientLastName: 'Inconnue', patientFirstName: 'Ines', officeId, status: 'A confirmer', starts: [at(day, '11:00')], everyWeeks: 2, count: 3 };
    const preview = (await client.post('/api/appointments/series/preview', body)).body.occurrences;
    assert.ok(preview.every((row) => row.selected));
    await client.post('/api/appointments', { isPrivate: true, privateReason: 'Imprévu', officeId, startsAt: at(addDays(day, 14), '11:00'), status: 'A confirmer' });
    const count = () => { const db = openTestDb(server); const n = db.prepare('SELECT (SELECT COUNT(*) FROM appointments) AS a, (SELECT COUNT(*) FROM patients) AS p').get(); db.close(); return n; };
    const before = count();
    const refused = await client.post('/api/appointments/series', { ...body, occurrences: seen(preview) });
    assert.equal(refused.status, 409, refused.raw);
    assert.equal(refused.body.code, 'SERIES_CHANGED');
    assert.deepEqual(refused.body.occurrences.map((row) => row.selected), [true, false, true]);
    assert.deepEqual(count(), before);
    // Après avoir vu le conflit, la personne peut le garder.
    const accepted = await client.post('/api/appointments/series', { ...body, occurrences: seen(refused.body.occurrences) });
    assert.equal(accepted.body.created, 3, accepted.raw);
  });

  test('jour fermé : signalé et décoché', async () => {
    const office = (await client.get('/api/offices')).body.offices.find((o) => o.id === officeId);
    const saved = await client.put(`/api/offices/${officeId}`, { ...office, openingHours: { monday: [{ start: '09:00', end: '18:00' }], tuesday: [], wednesday: [], thursday: [], friday: [], saturday: [], sunday: [] } });
    assert.ok(saved.status < 300, saved.raw);
    const preview = (day) => client.post('/api/appointments/series/preview', { patientId, officeId, status: 'A confirmer', starts: [at(day, '17:00')], everyWeeks: 1, count: 2 });
    assert.deepEqual((await preview(addDays(MONDAY, 3))).body.occurrences.map((row) => [row.closed, row.selected]), [[true, false], [true, false]]);
    assert.deepEqual((await preview(MONDAY)).body.occurrences.map((row) => row.closed), [false, false]);
  });

  test('créneau personnel : une absence de plusieurs créneaux chaque semaine, libellé chiffré', async () => {
    const day = addDays(MONDAY, 4);
    const { created } = await createSeries(client, {
      isPrivate: true, privateReason: 'Garde alternée', officeId, starts: [at(day, '15:00'), at(day, '16:00')], count: 3
    }, (rows) => rows);
    assert.equal(created.body.created, 6, created.raw);
    const rows = readAppointments(server, 'is_private = 1 AND series_id IS NOT NULL').slice(-6);
    assert.ok(rows.every((row) => !row.private_label_cipher.includes('Garde')));
    assert.equal((await client.post('/api/appointments/series', { isPrivate: true, privateReason: ' ', officeId, status: 'A confirmer', starts: [at(day, '15:00')], everyWeeks: 1, count: 2, occurrences: [{ startsAt: at(day, '15:00'), closed: true, conflictIds: [] }] })).status, 400);
  });

  test('limites : 52 rendez-vous, un an, 12 semaines, et une vraie répétition', async () => {
    const before = readAppointments(server).length;
    const preview = (rule) => client.post('/api/appointments/series/preview', { patientId, officeId, status: 'A confirmer', starts: [at(MONDAY, '18:00')], everyWeeks: 1, ...rule });
    for (const rule of [
      { count: 53 }, { count: 15, everyWeeks: 4 }, { until: addDays(MONDAY, 400) },
      { everyWeeks: 13, count: 2 }, { everyWeeks: 0, count: 2 }, { count: 1 }, { until: MONDAY }, { until: addDays(MONDAY, -7) },
      { until: addDays(MONDAY, 14), count: 3 }, {}, { count: 20, starts: [at(MONDAY), at(MONDAY, '10:00'), at(MONDAY, '11:00')] },
      { count: 2, starts: [at(MONDAY), at(addDays(MONDAY, 1))] }
    ]) {
      const refused = await preview(rule);
      assert.equal(refused.status, 400, `${JSON.stringify(rule)} : ${refused.raw}`);
      assert.ok(refused.body.message);
    }
    // Une date hors de la série n'est jamais acceptée.
    const foreign = await client.post('/api/appointments/series', { patientId, officeId, status: 'A confirmer', starts: [at(MONDAY, '18:00')], everyWeeks: 1, count: 2, occurrences: [{ startsAt: at(addDays(MONDAY, 1)), closed: false, conflictIds: [] }] });
    assert.equal(foreign.status, 400);
    assert.equal(readAppointments(server).length, before);
  });

  test('journal d\'audit : une ligne par série, sans nom de patient', async () => {
    const db = openTestDb(server);
    const lines = db.prepare("SELECT metadata FROM audit_logs WHERE entity = 'appointments' AND action = 'CREATE'").all().map((row) => row.metadata);
    db.close();
    assert.match(lines[0], /Série de 52 rendez-vous créée/);
    assert.equal(lines.filter((line) => line.includes('Série de 52')).length, 1);
    assert.doesNotMatch(lines.join(), /Recurrente|Rose|Inconnue|Ines|Garde/);
  });
});

describe('déplacer et annuler une série', () => {
  let server; let client; let officeId; let patientId; let rows;
  const PAST = addDays(MONDAY, -21);
  before(async () => {
    server = await startTestServer(MACHINE);
    ({ client, officeId } = await setupCleanInstance(server.baseUrl));
  });
  after(() => server?.stop());

  // Série neuve : 1 ou 2 passés, puis un absent, un annulé et un lié à une consultation, puis des libres.
  async function freshSeries(time) {
    patientId = (await client.post('/api/patients', { sex: 'Homme', lastName: `Serie${time.slice(0, 2)}`, firstName: 'Paul', consentSigned: true })).body.patient.id;
    const { created } = await createSeries(client, { patientId, officeId, starts: [at(PAST, time)], count: 10 });
    assert.equal(created.body.created, 10, created.raw);
    rows = readAppointments(server, `patient_id = ${patientId}`);
    setAbsent(rows[3].id);
    assert.equal((await client.patch(`/api/appointments/${rows[4].id}/cancel`, { reason: 'patient' })).status, 200);
    assert.equal((await client.patch(`/api/appointments/${rows[5].id}/consultation-meta`, { title: 'Bilan', practitioner: '' })).status, 200);
    rows = readAppointments(server, `patient_id = ${patientId}`);
    return rows.filter((row) => new Date(row.starts_at) > new Date() && !['Absent', 'Annule'].includes(row.status) && row.consultation_id === null);
  }
  // Directement en base : une absence ne se note qu'à partir du jour du rendez-vous.
  const setAbsent = (id) => {
    const db = new Database(server.dbPath);
    db.prepare("UPDATE appointments SET status = 'Absent', attendance_detail = 'excused' WHERE id = ?").run(id);
    db.close();
  };
  const reread = () => readAppointments(server, `patient_id = ${patientId}`);
  const untouched = (free) => rows.filter((row) => !free.some((f) => f.id === row.id));
  const byId = (list, id) => list.find((row) => row.id === id);

  test('« ce rendez-vous » : seul lui bouge, et il reste dans la série', async () => {
    const free = await freshSeries('08:00');
    const moved = await client.patch(`/api/appointments/${free[0].id}/reschedule`, { startsAt: at(addDays(MONDAY, 1), '08:30') });
    assert.equal(moved.status, 200);
    const cancelled = await client.patch(`/api/appointments/${free[1].id}/cancel`, { reason: 'patient' });
    assert.equal(cancelled.status, 200);
    const after = reread();
    assert.equal(byId(after, free[0].id).series_id, rows[0].series_id);
    assert.equal(after.filter((row) => row.status !== byId(rows, row.id).status || row.starts_at !== byId(rows, row.id).starts_at).length, 2);
  });

  test('« celui-ci et les suivants » : jour et heure décalés, rien d\'autre ne bouge', async () => {
    const free = await freshSeries('10:00');
    const anchor = free[1];
    const day = paris(anchor.starts_at).slice(0, 10);
    const target = { scope: 'following', startsAt: at(addDays(day, 2), '11:30') };
    const preview = await client.post(`/api/appointments/${anchor.id}/series/preview`, target);
    assert.equal(preview.status, 200, preview.raw);
    assert.deepEqual(preview.body.occurrences.map((row) => row.id), free.slice(1).map((row) => row.id));
    const done = await client.patch(`/api/appointments/${anchor.id}/series/reschedule`, { ...target, occurrences: seenIds(preview.body.occurrences) });
    assert.equal(done.body.moved, free.length - 1, done.raw);
    const after = reread();
    for (const row of free.slice(1)) assert.equal(paris(byId(after, row.id).starts_at), `${addDays(paris(row.starts_at).slice(0, 10), 2)} 11:30`);
    for (const row of [...untouched(free), free[0]]) assert.deepEqual(byId(after, row.id), row);
  });

  test('« tous ceux à venir » : une semaine plus tard, les créneaux libérés par la série ne comptent pas comme occupés', async () => {
    const free = await freshSeries('13:00');
    const anchor = free[2];
    const target = { scope: 'upcoming', startsAt: at(addDays(paris(anchor.starts_at).slice(0, 10), 7), '13:00') };
    const { body } = await client.post(`/api/appointments/${anchor.id}/series/preview`, target);
    assert.equal(body.kept, rows.length - free.length, 'passés, absent, annulé et consultation laissés');
    assert.ok(body.occurrences.every((row) => row.selected), JSON.stringify(body));
    // Une date décochée reste en place et gêne la précédente : refus, rien n'est modifié. L'avant-dernière :
    // un lundi matin, le rendez-vous du jour est encore à venir et décale les premières.
    const partial = await client.patch(`/api/appointments/${anchor.id}/series/reschedule`, { ...target, occurrences: seenIds(body.occurrences.filter((_, i) => i !== free.length - 2)) });
    assert.equal(partial.status, 409, partial.raw);
    assert.deepEqual(reread(), rows);
    const done = await client.patch(`/api/appointments/${anchor.id}/series/reschedule`, { ...target, occurrences: seenIds(body.occurrences) });
    assert.equal(done.body.moved, free.length, done.raw);
    const after = reread();
    for (const row of untouched(free)) assert.deepEqual(byId(after, row.id), row);
  });

  test('déplacement : conflit décoché, conflit apparu avant validation, refus vers le passé', async () => {
    const free = await freshSeries('15:00');
    const day = (row) => paris(row.starts_at).slice(0, 10);
    const block = (row) => client.post('/api/appointments', { isPrivate: true, privateReason: 'Bloqué', officeId, startsAt: at(day(row), '17:00'), status: 'A confirmer' });
    await block(free[1]);
    const target = { scope: 'upcoming', startsAt: at(day(free[0]), '17:00') };
    const first = (await client.post(`/api/appointments/${free[0].id}/series/preview`, target)).body.occurrences;
    assert.deepEqual(first.map((row) => row.selected), free.map((_, i) => i !== 1));
    await block(free[2]);
    const refused = await client.patch(`/api/appointments/${free[0].id}/series/reschedule`, { ...target, occurrences: seenIds(first.filter((row) => row.selected)) });
    assert.equal(refused.status, 409);
    assert.deepEqual(refused.body.occurrences.map((row) => row.selected), free.map((_, i) => i !== 1 && i !== 2));
    assert.deepEqual(reread(), rows);
    const back = await client.post(`/api/appointments/${free[0].id}/series/preview`, { scope: 'upcoming', startsAt: at(PAST, '15:00') });
    assert.equal(back.status, 400);
    assert.match(back.body.message, /dans le passé/);
  });

  test('annuler « celui-ci et les suivants », puis « tous ceux à venir »', async () => {
    const free = await freshSeries('19:00');
    const following = (await client.post(`/api/appointments/${free[2].id}/series/preview`, { scope: 'following' })).body;
    assert.deepEqual(following.ids, free.slice(2).map((row) => row.id));
    // Un rendez-vous change entre l'annonce et la validation : refus, rien n'est annulé.
    setAbsent(free[3].id);
    const cancel = (id, body) => client.patch(`/api/appointments/${id}/series/cancel`, body);
    const refused = await cancel(free[2].id, { scope: 'following', reason: 'autre', ids: following.ids });
    assert.equal(refused.status, 409);
    assert.equal(byId(reread(), free[2].id).status, 'A confirmer');
    const done = await cancel(free[2].id, { scope: 'following', reason: 'autre', ids: refused.body.ids });
    assert.deepEqual(done.body, { cancelled: free.length - 3, kept: refused.body.kept });
    assert.equal(byId(reread(), free[1].id).status, 'A confirmer', 'les précédents restent');

    const all = (await client.post(`/api/appointments/${free[0].id}/series/preview`, { scope: 'upcoming' })).body;
    assert.deepEqual(all.ids, [free[0].id, free[1].id]);
    assert.equal((await cancel(free[0].id, { scope: 'upcoming', reason: 'patient', ids: all.ids })).body.cancelled, 2);
    const after = reread();
    for (const row of untouched(free)) assert.deepEqual(byId(after, row.id), row);
    const db = openTestDb(server);
    const lines = db.prepare("SELECT metadata FROM audit_logs WHERE metadata LIKE '%agenda-serie%'").all().map((row) => row.metadata).join('\n');
    db.close();
    assert.match(lines, /Série : 2 rendez-vous annulé\(s\) \(tous ceux à venir\)/);
    assert.doesNotMatch(lines, /Serie\d|Paul/);
  });

  test('hors série : pas d\'action groupée ; « absence » réservée à un seul rendez-vous', async () => {
    const single = (await client.post('/api/appointments', { patientId, officeId, startsAt: at(addDays(MONDAY, 200)), status: 'A confirmer' })).body.appointment.id;
    assert.equal((await client.post(`/api/appointments/${single}/series/preview`, { scope: 'upcoming' })).status, 400);
    assert.equal((await client.patch(`/api/appointments/${rows[0].id}/series/cancel`, { scope: 'upcoming', reason: 'absence', ids: [1] })).status, 400);
    assert.equal((await client.post('/api/appointments/999999/series/preview', { scope: 'upcoming' })).status, 404);
  });
});

test('droits : ni patient, ni cabinet, ni série d\'un autre cabinet ; ni droit de créer, ni jeton Doctolib', async () => {
  const server = await startTestServer();
  try {
    const { a, b, orphan, officeA, officeB, admin, adminPassword } = await twoOffices(server, ['read-patient-record', 'create-patient-record', 'read-agenda', 'create-appointment', 'edit-appointment']);
    const created = await b.post('/api/patients', { sex: 'Femme', lastName: 'Cloisonnee', firstName: 'Berthe', consentSigned: true });
    const patientB = created.body.id ?? created.body.patient?.id;
    const { body, created: seriesB } = await createSeries(b, { patientId: patientB, officeId: officeB, starts: [at(MONDAY)], count: 3 });
    assert.equal(seriesB.body.created, 3, seriesB.raw);
    const ids = readAppointments(server).map((row) => row.id);

    const slot = [{ startsAt: at(MONDAY), closed: false, conflictIds: [] }];
    for (const [client, officeId] of [[a, officeB], [a, officeA], [orphan, officeB]]) {
      assert.equal((await client.post('/api/appointments/series/preview', { ...body, officeId })).status, 403);
      assert.equal((await client.post('/api/appointments/series', { ...body, officeId, occurrences: slot })).status, 403);
    }
    for (const client of [a, orphan]) {
      assert.equal((await client.post(`/api/appointments/${ids[0]}/series/preview`, { scope: 'upcoming' })).status, 403);
      assert.equal((await client.patch(`/api/appointments/${ids[0]}/series/cancel`, { scope: 'upcoming', reason: 'autre', ids })).status, 403);
      assert.equal((await client.patch(`/api/appointments/${ids[0]}/series/reschedule`, { scope: 'upcoming', startsAt: at(MONDAY, '11:00'), occurrences: seenIds(ids.map((id) => ({ id, closed: false, conflictIds: [] }))) })).status, 403);
    }
    const token = (await admin.post('/api/integrations/doctolib/tokens', { label: 'Test', password: adminPassword })).body.token;
    const withToken = await fetch(`${server.baseUrl}/api/appointments/series`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ ...body, occurrences: slot })
    });
    assert.ok(token);
    assert.ok([401, 403].includes(withToken.status), `jeton refusé (${withToken.status})`);
    assert.equal(readAppointments(server).length, 3);
    assert.ok(readAppointments(server).every((row) => row.status === 'A confirmer'));
  } finally {
    await server.stop();
  }
});

test('sauvegarde puis restauration : la série est conservée ; une sauvegarde sans séries se restaure', async () => {
  const source = await startTestServer();
  const target = await startTestServer({ dataKey: source.dataKey });
  try {
    const { client, officeId } = await setupCleanInstance(source.baseUrl);
    const { created } = await createSeries(client, { patientLastName: 'Sauvegarde', patientFirstName: 'Sam', officeId, starts: [at(MONDAY)], count: 4 });
    assert.equal(created.body.created, 4, created.raw);
    const backup = await downloadBackup(client);
    const seriesId = readAppointments(source)[0].series_id;
    assert.ok(seriesId);

    const { client: other } = await setupCleanInstance(target.baseUrl);
    const restored = await other.post('/api/data-management/restore', backup);
    assert.equal(restored.status, 200, restored.raw);
    assert.deepEqual(readAppointments(target).map((row) => row.series_id), Array(4).fill(seriesId));

    // Sauvegarde d'avant : la colonne n'existe pas.
    for (const row of backup.data.appointments) delete row.series_id;
    backup.manifest.dataSha256 = computeBackupDataSha256(backup.data);
    const old = await client.post('/api/data-management/restore', backup);
    assert.equal(old.status, 200, old.raw);
    assert.deepEqual(readAppointments(source).map((row) => row.series_id), Array(4).fill(null));
  } finally {
    await source.stop();
    await target.stop();
  }
});

test('base d\'avant les séries : la colonne s\'ajoute au démarrage, les rendez-vous sont intacts', async () => {
  const first = await startTestServer();
  let second;
  try {
    const { client, officeId } = await setupCleanInstance(first.baseUrl);
    await client.post('/api/appointments', { patientLastName: 'Ancien', patientFirstName: 'Aline', officeId, startsAt: at(MONDAY), status: 'A confirmer' });
    const db = new Database(first.dbPath);
    db.exec('DROP INDEX idx_appointments_series_id; ALTER TABLE appointments DROP COLUMN series_id');
    const before = db.prepare('SELECT * FROM appointments').all();
    db.close();
    second = await startTestServer({ dir: first.dir, dataKey: first.dataKey });
    assert.deepEqual(readAppointments(second), before.map((row) => ({ ...row, series_id: null })));
  } finally {
    await second?.stop();
    await first.stop();
  }
});
