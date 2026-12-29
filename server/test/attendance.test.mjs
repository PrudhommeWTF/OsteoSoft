// Présence à un rendez-vous : valeurs, retour en arrière, règles, droits, série, fiche patient, recherche,
// export, sauvegardes d'avant et d'après. Données inventées. (Doctolib : doctolib-agenda.test.mjs.)

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer, setupCleanInstance, createUser, createClient, openTestDb, downloadBackup } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';
import { buildAccessRightsForPermissions } from '../lib/access.mjs';
import { computeBackupDataSha256 } from '../lib/backup.mjs';
import { planAttendance } from '../lib/attendance.mjs';

const MACHINE = { env: { TZ: 'Europe/Paris' } };
const READ = ['read-dashboard', 'read-agenda', 'create-appointment', 'read-patient-list', 'read-patient-record', 'create-patient-record', 'export-patient-record'];
const inDays = (count) => new Date(Date.now() + count * 86_400_000).toISOString();

test('à partir du jour du rendez-vous, dès minuit', () => {
  const row = { starts_at: new Date(2027, 2, 15, 18, 30).toISOString(), status: 'A confirmer', is_private: 0 };
  assert.match(planAttendance(row, false, 'absent', new Date(2027, 2, 14, 23, 59)).refusal.message, /à partir du jour/);
  assert.equal(planAttendance(row, false, 'absent', new Date(2027, 2, 15, 0, 0)).status, 'Absent');
});

describe('présence', () => {
  /** @type {any} */ let server;
  /** @type {any} */ let ctx;
  let people = 0;
  const read = (sql, ...args) => { const db = openTestDb(server); try { return db.prepare(sql).all(...args); } finally { db.close(); } };
  const write = (sql, ...args) => { const db = new Database(server.dbPath); try { return db.prepare(sql).run(...args); } finally { db.close(); } };
  const state = (id) => { const [row] = read('SELECT status, attendance_detail FROM appointments WHERE id = ?', id); return [row.status, row.attendance_detail]; };
  const audits = (id) => read("SELECT user_id, metadata FROM audit_logs WHERE entity = 'appointments' AND entity_id = ? AND action = 'UPDATE' ORDER BY id", String(id));
  const note = (id, attendance, client = ctx.a) => client.patch(`/api/appointments/${id}/attendance`, { attendance });

  async function addPatient(client = ctx.a) {
    people += 1;
    const r = await client.post('/api/patients', { sex: 'Non renseigne', lastName: `Presence${people}`, firstName: 'Test', consentSigned: true });
    assert.equal(r.status, 201, r.raw);
    return r.body.patient.id;
  }
  async function book(patientId, startsAt = inDays(-2), { client = ctx.a, officeId = ctx.officeA, ...more } = {}) {
    const r = await client.post('/api/appointments', { patientId, startsAt, status: 'A confirmer', reason: 'Suivi', officeId, ...more });
    assert.equal(r.status, 201, r.raw);
    return r.body.appointment.id;
  }
  const consult = (patientId, startsAt) => write(
    "INSERT INTO consultations (patient_id, started_at, office_id, practitioner, title, important, eva_before, eva_after, profile) VALUES (?, ?, ?, '', '', 0, 0, 0, 'Adulte')",
    patientId, startsAt, ctx.officeA);

  before(async () => { server = await startTestServer(MACHINE); ctx = await twoOffices(server, [...READ, 'edit-appointment']); });
  after(() => server?.stop());

  test('chaque valeur, retour en arrière, une ligne de journal par changement', async () => {
    const id = await book(await addPatient());
    const steps = [['present', 'Termine', null], ['late', 'Termine', 'late'], ['absent', 'Absent', null], ['excused', 'Absent', 'excused'], [null, 'A confirmer', null]];
    for (const [value, status, detail] of steps) {
      const r = await note(id, value);
      assert.equal(r.status, 200, r.raw);
      assert.deepEqual(r.body.appointment, { id, status, attendanceDetail: detail });
      assert.deepEqual(state(id), [status, detail]);
      const event = (await ctx.a.get('/api/dashboard')).body.events.find((row) => row.id === id);
      assert.deepEqual([event.status, event.attendanceDetail], [status, detail]);
    }
    const lines = audits(id);
    assert.equal(lines.length, 5);
    assert.ok(lines.every((line) => line.user_id === ctx.userA));
    assert.match(lines[3].metadata, /Absent excusé/);
    assert.equal((await note(id, null)).status, 200);
    assert.equal(audits(id).length, 5, 'rien de changé : rien au journal');
    for (const bad of [{}, { attendance: 'Absent' }, { attendance: '' }]) {
      assert.equal((await ctx.a.patch(`/api/appointments/${id}/attendance`, bad)).status, 400);
    }
    assert.equal((await note(999_999, 'late')).status, 404);
  });

  test('ni avant le jour, ni pour un créneau personnel, ni pour un rendez-vous annulé', async () => {
    const patientId = await addPatient();
    const future = await book(patientId, inDays(2));
    const personal = await book(null, inDays(-1), { isPrivate: true, privateReason: 'Réunion' });
    const cancelled = await book(patientId, inDays(-3));
    assert.equal((await ctx.a.patch(`/api/appointments/${cancelled}/cancel`, { reason: 'patient' })).status, 200);
    for (const [id, status] of [[future, 400], [personal, 400], [cancelled, 409]]) {
      const before = state(id);
      for (const value of ['present', 'late', 'absent', 'excused']) assert.equal((await note(id, value)).status, status);
      assert.equal((await ctx.a.patch(`/api/appointments/${id}/cancel`, { reason: 'absence' })).status, status, 'mêmes règles par la fenêtre d\'annulation');
      assert.deepEqual(state(id), before);
    }
    // Déplacé après coup : la présence notée se retire encore.
    const moved = await book(patientId, inDays(-4));
    await note(moved, 'excused');
    await ctx.a.patch(`/api/appointments/${moved}/reschedule`, { startsAt: inDays(5) });
    assert.equal((await note(moved, null)).status, 200);
    assert.deepEqual(state(moved), ['A confirmer', null]);
  });

  test('motif « Absence » de l\'annulation : exactement « Absent » ; annuler retire la précision', async () => {
    const patientId = await addPatient();
    const [byWindow, byMotive] = [await book(patientId, inDays(-2)), await book(patientId, inDays(-3))];
    await note(byWindow, 'absent');
    assert.equal((await ctx.a.patch(`/api/appointments/${byMotive}/cancel`, { reason: 'absence' })).status, 200);
    assert.deepEqual(state(byMotive), state(byWindow));
    assert.deepEqual(audits(byMotive), audits(byWindow));
    await note(byMotive, 'excused');
    await ctx.a.patch(`/api/appointments/${byMotive}/cancel`, { reason: 'patient' });
    assert.deepEqual(state(byMotive), ['Annule', null]);
  });

  test('avec une consultation : terminé, en retard possible, jamais absent', async () => {
    const patientId = await addPatient();
    const startsAt = inDays(-2);
    const id = await book(patientId, startsAt);
    consult(patientId, startsAt);
    const shown = async () => (await ctx.a.get('/api/dashboard')).body.events.find((row) => row.id === id).status;
    assert.equal(await shown(), 'Termine');
    for (const value of ['absent', 'excused']) {
      const r = await note(id, value);
      assert.equal(r.status, 409);
      assert.match(r.body.message, /consultation/);
    }
    assert.equal((await ctx.a.patch(`/api/appointments/${id}/cancel`, { reason: 'absence' })).status, 409);
    assert.deepEqual(state(id), ['A confirmer', null]);
    assert.equal((await note(id, 'late')).body.appointment.attendanceDetail, 'late');
    assert.deepEqual((await note(id, null)).body.appointment, { id, status: 'Termine', attendanceDetail: null });
    assert.equal(await shown(), 'Termine');
  });

  test('noté absent puis reçu : plus compté absent, même déjà enregistré ; un vrai absent le reste', async () => {
    const patientId = await addPatient();
    const [late, excused, missed] = [inDays(-2), inDays(-9), inDays(-16)];
    const ids = [await book(patientId, late), await book(patientId, excused), await book(patientId, missed)];
    for (const [i, value] of ['absent', 'excused', 'absent'].entries()) await note(ids[i], value);
    const file = async () => (await ctx.a.get(`/api/patients/${patientId}`)).body.patient.attendance;
    const found = async (query) => (await ctx.a.get(`/api/patients?${query}`)).body.patients.some((row) => row.id === patientId);
    const exported = async (id) => {
      const row = JSON.parse((await ctx.a.get(`/api/patients/${patientId}/export`)).raw).appointments.find((item) => item.id === id);
      return [row.status, row.attendanceDetail];
    };
    const shown = async (path, list, id) => (await ctx.a.get(path)).body[list].find((row) => row.id === id);
    assert.deepEqual(await file(), { absent: [late, missed], excused: [excused], late: [], cancelled: [] });

    // Consultation ouverte depuis le rendez-vous, puis consultation du même jour non reliée (comme depuis la fiche).
    const opened = await ctx.admin.patch(`/api/appointments/${ids[0]}/consultation-meta`, { title: 'Séance', practitioner: '' });
    assert.equal(opened.status, 200, opened.raw);
    consult(patientId, excused);
    assert.deepEqual([state(ids[0]), state(ids[1])], [['Absent', null], ['Absent', 'excused']], 'rien n\'est réécrit : les absences déjà enregistrées sont couvertes');
    assert.deepEqual(await file(), { absent: [missed], excused: [], late: [], cancelled: [] });
    for (const id of ids.slice(0, 2)) {
      const event = await shown('/api/dashboard', 'events', id);
      assert.deepEqual([event.status, event.attendanceDetail], ['Termine', null]);
      assert.equal((await shown('/api/appointments', 'appointments', id)).status, 'Termine');
      assert.deepEqual(await exported(id), ['Termine', null]);
    }
    assert.equal((await shown('/api/dashboard', 'events', ids[2])).status, 'Absent');
    assert.deepEqual(await exported(ids[2]), ['Absent', null]);

    // La recherche ne retient plus que la vraie absence ; le retard se note, et une consultation supprimée rend l'absence.
    assert.equal(await found('nonExcuse=1'), true);
    await note(ids[2], null);
    assert.deepEqual([await found('absent=1'), await found('nonExcuse=1')], [false, false]);
    assert.equal((await note(ids[0], 'late')).status, 200);
    assert.deepEqual((await file()).late, [late]);
    write('DELETE FROM consultations WHERE patient_id = ? AND started_at = ?', patientId, excused);
    assert.deepEqual((await file()).excused, [excused]);
  });

  test('série : un seul rendez-vous', async () => {
    const patientId = await addPatient();
    const ids = [await book(patientId, inDays(-15)), await book(patientId, inDays(-8)), await book(patientId, inDays(-1))];
    write(`UPDATE appointments SET series_id = 'serie-test' WHERE id IN (${ids.join(',')})`);
    await note(ids[1], 'late');
    assert.deepEqual(ids.map(state), [['A confirmer', null], ['Termine', 'late'], ['A confirmer', null]]);
  });

  test('droits : « edit-appointment » et accès au cabinet', async () => {
    const id = await book(await addPatient());
    assert.equal((await note(id, 'late', ctx.b)).status, 403, 'autre cabinet');
    assert.equal((await note(id, 'late', ctx.orphan)).status, 403, 'sans cabinet');
    assert.equal((await note(id, 'late', createClient(server.baseUrl))).status, 401, 'non connecté');
    const profile = (await ctx.admin.post('/api/access-profiles', { label: 'Lecture seule' })).body.profile.id;
    await ctx.admin.put(`/api/access-profiles/${profile}/rights`, { rights: buildAccessRightsForPermissions(READ) });
    await createUser(ctx.admin, { username: 'lecture', password: 'Lecture-S3ule!2026', profileId: profile, officeIds: [ctx.officeA] });
    const reader = createClient(server.baseUrl);
    assert.equal((await reader.login('lecture', 'Lecture-S3ule!2026')).status, 200);
    assert.equal((await note(id, 'late', reader)).status, 403, 'sans le droit de modifier');
    assert.deepEqual(state(id), ['A confirmer', null]);
  });

  test('fiche et recherche : absences, excuses, retards ; rien d\'un autre cabinet ; export', async () => {
    const patientId = await addPatient();
    const at = [1, 2, 3, 4, 5].map((count) => inDays(-count));
    const ids = [];
    for (const startsAt of at) ids.push(await book(patientId, startsAt));
    assert.deepEqual((await ctx.a.get(`/api/patients/${patientId}`)).body.patient.attendance, { absent: [], excused: [], late: [], cancelled: [] });
    for (const [i, value] of ['excused', 'late', 'absent', 'present', 'late'].entries()) await note(ids[i], value);
    // Absence dans le cabinet B, pour ce même patient.
    write("INSERT INTO appointments (patient_id, starts_at, reason_cipher, status, office_id) SELECT patient_id, ?, reason_cipher, 'Absent', ? FROM appointments WHERE id = ?", inDays(-9), ctx.officeB, ids[0]);

    const file = async (client) => (await client.get(`/api/patients/${patientId}`)).body.patient.attendance;
    assert.deepEqual(await file(ctx.a), { absent: [at[2]], excused: [at[0]], late: [at[1], at[4]], cancelled: [] });
    assert.equal((await file(ctx.b)).absent.length, 1);
    assert.deepEqual((await file(ctx.b)).late, []);
    assert.equal((await file(ctx.admin)).absent.length, 2);

    const found = async (client, query) => (await client.get(`/api/patients?${query}`)).body.patients.some((row) => row.id === patientId);
    assert.deepEqual([await found(ctx.a, 'absent=1'), await found(ctx.a, 'nonExcuse=1')], [true, true]);
    await note(ids[2], 'excused');
    assert.deepEqual([await found(ctx.a, 'absent=1'), await found(ctx.a, 'nonExcuse=1')], [true, false], 'l\'absence du cabinet B ne se devine pas depuis A');
    assert.equal(await found(ctx.b, 'nonExcuse=1'), true);

    const exported = await ctx.a.get(`/api/patients/${patientId}/export`);
    assert.equal(exported.status, 200, exported.raw);
    const byId = new Map(JSON.parse(exported.raw).appointments.map((row) => [row.id, [row.status, row.attendanceDetail]]));
    assert.deepEqual([byId.get(ids[0]), byId.get(ids[1]), byId.get(ids[3])], [['Absent', 'excused'], ['Termine', 'late'], ['Termine', null]]);
  });

  test('fiche : rendez-vous annulés, avec leur provenance et leur auteur', async () => {
    const patientId = await addPatient();
    const at = [6, 5, 4, 3, 2, 1].map((count) => inDays(count));
    const ids = [];
    for (const startsAt of at) ids.push(await book(patientId, startsAt));
    const cancel = (id, client, path = 'cancel', body = { reason: 'patient' }) => client.patch(`/api/appointments/${id}/${path}`, body);
    await cancel(ids[0], ctx.a);
    await cancel(ids[0], ctx.admin); // déjà annulé : l'auteur reste le premier
    // Compte supprimé depuis : son nom reste.
    const leaver = await createUser(ctx.admin, { username: 'partant', password: 'Part4nt!2026xyz', profileId: ctx.profileId, officeIds: [ctx.officeA] });
    const leaverClient = createClient(server.baseUrl);
    assert.equal((await leaverClient.login('partant', 'Part4nt!2026xyz')).status, 200);
    assert.equal((await cancel(ids[1], leaverClient)).status, 200);
    write('UPDATE audit_logs SET user_id = NULL WHERE user_id = ?', leaver);
    // Série : chaque rendez-vous annulé a son auteur, pas seulement celui d'où part l'action.
    write(`UPDATE appointments SET series_id = 'serie-annulee' WHERE id IN (${ids[2]}, ${ids[3]})`);
    const { ids: planned } = (await ctx.a.post(`/api/appointments/${ids[3]}/series/preview`, { scope: 'upcoming' })).body;
    assert.equal(planned.length, 2);
    assert.equal((await cancel(ids[3], ctx.a, 'series/cancel', { scope: 'upcoming', reason: 'autre', ids: planned })).status, 200);
    // Repris de WebOsteo : annulé sans trace au journal. Le dernier reste actif.
    write("UPDATE appointments SET status = 'Annule' WHERE id = ?", ids[4]);

    const { cancelled } = (await ctx.a.get(`/api/patients/${patientId}`)).body.patient.attendance;
    const [{ first_name: first, last_name: last, username }] = read('SELECT first_name, last_name, username FROM users WHERE id = ?', ctx.userA);
    const author = `${first ?? ''} ${last ?? ''}`.trim() || username;
    assert.deepEqual(cancelled.map((row) => row.startsAt), at.slice(0, 5));
    assert.deepEqual([0, 2, 3].map((i) => cancelled[i]), [0, 2, 3].map((i) => ({ startsAt: at[i], source: 'osteosoft', author })));
    assert.match(cancelled[1].author, /partant.*compte supprimé/);
    assert.deepEqual(cancelled[4], { startsAt: at[4], source: null, author: null });
  });
});

test('sauvegarde : la précision suit ; une sauvegarde d\'avant se restaure sans elle', async () => {
  const server = await startTestServer(MACHINE);
  try {
    const { client, officeId } = await setupCleanInstance(server.baseUrl);
    const patientId = (await client.post('/api/patients', { sex: 'Femme', lastName: 'Archive', firstName: 'Zoe', consentSigned: true })).body.patient.id;
    const book = async (count) => (await client.post('/api/appointments', { patientId, startsAt: inDays(-count), status: 'A confirmer', reason: '', officeId })).body.appointment.id;
    await client.patch(`/api/appointments/${await book(1)}/attendance`, { attendance: 'late' });
    await client.patch(`/api/appointments/${await book(2)}/attendance`, { attendance: 'excused' });
    const backup = await downloadBackup(client);
    const older = { ...backup.data, appointments: backup.data.appointments.map(({ attendance_detail, ...row }) => row) };

    for (const [data, details] of [[backup.data, ['late', 'excused']], [older, [null, null]]]) {
      const target = await startTestServer({ ...MACHINE, dataKey: server.dataKey });
      try {
        const { client: targetClient } = await setupCleanInstance(target.baseUrl);
        const restore = await targetClient.post('/api/data-management/restore', { data, manifest: { ...backup.manifest, dataSha256: computeBackupDataSha256(data) } });
        assert.equal(restore.status, 200, restore.raw);
        const db = openTestDb(target);
        try {
          assert.deepEqual(db.prepare('SELECT status, attendance_detail FROM appointments ORDER BY id').all(),
            [{ status: 'Termine', attendance_detail: details[0] }, { status: 'Absent', attendance_detail: details[1] }]);
        } finally { db.close(); }
      } finally { await target.stop(); }
    }
  } finally {
    await server.stop();
  }
});
