// Créneaux personnels : absence créée d'un coup, supprimée (un créneau, toute l'absence, la répétition)
// ou modifiée d'un bloc. Un rendez-vous de patient ou un créneau voisin ne doit jamais bouger.

import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer, setupCleanInstance, downloadBackup, openTestDb } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';
import { linkEarlierAbsences } from '../lib/personal-absences.mjs';
import { computeBackupDataSha256 } from '../lib/backup.mjs';

const MACHINE = { env: { TZ: 'America/New_York' } };
const PARIS = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' });
const paris = (iso) => PARIS.format(new Date(iso));
const addDays = (day, days) => new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const at = (day, time) => [1, 2].map((h) => new Date(`${day}T${time}:00+0${h}:00`).toISOString()).find((iso) => paris(iso) === `${day} ${time}`);
const TODAY = paris(new Date()).slice(0, 10);
/** Un jour différent par essai. */
let nextDay = 10;
const freshDay = () => addDays(TODAY, (nextDay += 1));

function read(server, sql, ...params) {
  const db = openTestDb(server);
  try { return db.prepare(sql).all(...params); } finally { db.close(); }
}

describe('créneaux personnels', () => {
  let server; let client; let officeId; let patientId;
  const absence = async (day, hours, label = 'Congé') => {
    const created = await client.post('/api/appointments/absence', { privateReason: label, officeId, starts: hours.map((hour) => at(day, hour)) });
    assert.equal(created.status, 200, created.raw);
    return onDay(day).filter((row) => row.is_private === 1);
  };
  const single = async (day, hour, label) => (await client.post('/api/appointments', { isPrivate: true, privateReason: label, officeId, startsAt: at(day, hour), status: 'A confirmer' })).body.appointment.id;
  const book = async (day, hour) => (await client.post('/api/appointments', { patientId, officeId, startsAt: at(day, hour), status: 'A confirmer' })).body.appointment.id;
  const onDay = (day) => read(server, 'SELECT * FROM appointments ORDER BY datetime(starts_at), id').filter((row) => paris(row.starts_at).startsWith(day));
  const hours = (day) => onDay(day).map((row) => paris(row.starts_at).slice(11) + (row.is_private ? '' : ' patient'));
  const remove = (id, scope, ids) => client.request('DELETE', `/api/appointments/${id}/personal`, { body: { scope, ids } });
  const preview = (id, day, from, to) => client.post(`/api/appointments/${id}/absence/preview`, { startsAt: at(day, from), endsAt: to && at(day, to) });
  const change = async (id, day, from, to, label, seen) => {
    const { ids, conflicts } = seen ?? (await preview(id, day, from, to)).body;
    return client.put(`/api/appointments/${id}/absence`, { startsAt: at(day, from), endsAt: to && at(day, to), label, ids, conflictIds: conflicts.map((row) => row.id) });
  };

  before(async () => {
    server = await startTestServer(MACHINE);
    ({ client, officeId } = await setupCleanInstance(server.baseUrl));
    patientId = (await client.post('/api/patients', { sex: 'Femme', lastName: 'Absences', firstName: 'Aude', consentSigned: true })).body.patient.id;
  });
  after(() => server?.stop());

  test('supprimer un créneau, puis toute l\'absence : le voisin de même nom et le patient restent', async () => {
    const day = freshDay();
    const rows = await absence(day, ['09:00', '10:00', '11:00']);
    assert.equal(new Set(rows.map((row) => row.absence_id)).size, 1);
    assert.ok(rows[0].absence_id);
    await single(day, '12:00', 'Congé');
    await book(day, '14:00');
    const { body: described } = await client.get(`/api/appointments/${rows[1].id}/absence`);
    assert.deepEqual([described.ids, paris(described.startsAt), paris(described.endsAt), described.label], [rows.map((row) => row.id), `${day} 09:00`, `${day} 12:00`, 'Congé']);

    assert.equal((await remove(rows[1].id, 'one', [rows[1].id])).status, 200);
    assert.deepEqual(hours(day), ['09:00', '11:00', '12:00', '14:00 patient']);
    // Liste périmée : refus, rien n'est supprimé.
    assert.equal((await remove(rows[0].id, 'absence', rows.map((row) => row.id))).status, 409);
    assert.equal(hours(day).length, 4);
    assert.equal((await remove(rows[0].id, 'absence', [rows[0].id, rows[2].id])).status, 200);
    assert.deepEqual(hours(day), ['12:00', '14:00 patient']);
    const [log] = read(server, "SELECT metadata FROM audit_logs WHERE action = 'DELETE' AND entity = 'appointments' ORDER BY id DESC LIMIT 1");
    assert.ok(!log.metadata.includes('Congé'), 'l\'intitulé n\'est pas au journal');
  });

  test('le rendez-vous d\'un patient ne se supprime ni ne se modifie par ce chemin', async () => {
    const day = freshDay();
    const id = await book(day, '09:00');
    assert.equal((await remove(id, 'one', [id])).status, 400);
    assert.equal((await client.get(`/api/appointments/${id}/absence`)).status, 400);
    assert.equal((await change(id, day, '10:00', '12:00', 'x', { ids: [id], conflicts: [] })).status, 400);
    assert.deepEqual(hours(day), ['09:00 patient']);
  });

  test('rallonger sur un rendez-vous : signalé, gardé, et l\'absence se place autour', async () => {
    const day = freshDay();
    const rows = await absence(day, ['09:00', '10:00']);
    const patient = await book(day, '12:00');
    const { body } = await preview(rows[0].id, day, '09:00', '14:00');
    assert.equal(body.count, 4);
    assert.deepEqual(body.conflicts, [{ id: patient, startsAt: at(day, '12:00') }]);
    // Pas vu par la personne : refus.
    assert.equal((await change(rows[0].id, day, '09:00', '14:00', 'Formation', { ids: body.ids, conflicts: [] })).body.code, 'ABSENCE_CHANGED');
    assert.deepEqual(hours(day), ['09:00', '10:00', '12:00 patient']);
    assert.equal((await change(rows[0].id, day, '09:00', '14:00', 'Formation')).body.count, 4);
    assert.deepEqual(hours(day), ['09:00', '10:00', '11:00', '12:00 patient', '13:00']);
    const { body: after } = await client.get(`/api/appointments/${rows[0].id}/absence`);
    assert.deepEqual([after.ids.length, after.label], [4, 'Formation']);
    const [untouched] = read(server, 'SELECT * FROM appointments WHERE id = ?', patient);
    assert.deepEqual([untouched.patient_id, untouched.absence_id, untouched.status], [patientId, null, 'A confirmer']);
  });

  test('raccourcir, décaler, changer de jour : les créneaux gardent leur numéro', async () => {
    const day = freshDay(); const other = freshDay();
    const rows = await absence(day, ['09:00', '10:00', '11:00']);
    assert.equal((await change(rows[0].id, day, '10:30', '12:30', 'Congé')).body.count, 2);
    assert.deepEqual(hours(day), ['10:30', '11:30']);
    const [first] = onDay(day);
    assert.equal((await change(first.id, other, '08:00', '10:00', 'Congé')).status, 200);
    assert.deepEqual([hours(day), hours(other)], [[], ['08:00', '09:00']]);
    assert.ok(onDay(other).every((row) => rows.some((old) => old.id === row.id)));
    // Un seul créneau restant n'est plus une absence.
    await change(first.id, other, '08:00', null, 'Congé');
    assert.deepEqual(onDay(other).map((row) => row.absence_id), [null]);
  });

  test('plage entièrement prise, fin avant le début, deux jours : refus sans rien changer', async () => {
    const day = freshDay();
    const id = await single(day, '09:00', 'Réunion');
    await book(day, '15:00');
    assert.equal((await change(id, day, '15:00', '16:00', 'Réunion')).status, 409);
    assert.equal((await preview(id, day, '16:00', '15:00')).status, 400);
    assert.equal((await client.post(`/api/appointments/${id}/absence/preview`, { startsAt: at(day, '09:00'), endsAt: at(addDays(day, 1), '09:00') })).status, 400);
    assert.deepEqual(hours(day), ['09:00', '15:00 patient']);
  });

  test('un créneau annulé libère sa place : modifier le titre ne double pas le patient pris entre-temps', async () => {
    const day = freshDay();
    const rows = await absence(day, ['09:00', '10:00']);
    await client.patch(`/api/appointments/${rows[1].id}/cancel`, { reason: 'autre' });
    await book(day, '10:00');
    assert.equal((await change(rows[0].id, day, '09:00', '11:00', 'Congé 2')).body.count, 1);
    assert.deepEqual(hours(day), ['09:00', '10:00 patient']);
  });

  test('un créneau déplacé seul quitte son absence', async () => {
    const day = freshDay();
    const rows = await absence(day, ['09:00', '10:00', '11:00']);
    await client.patch(`/api/appointments/${rows[2].id}/reschedule`, { startsAt: at(day, '17:00') });
    assert.deepEqual((await client.get(`/api/appointments/${rows[0].id}/absence`)).body.ids, [rows[0].id, rows[1].id]);
    assert.deepEqual((await client.get(`/api/appointments/${rows[2].id}/absence`)).body.ids, [rows[2].id]);
  });

  test('absence répétée : un jour à la fois, ou la suite de la répétition', async () => {
    const day = freshDay();
    const rule = { isPrivate: true, privateReason: 'Garde', officeId, status: 'A confirmer', starts: [at(day, '15:00'), at(day, '16:00')], everyWeeks: 1, count: 3 };
    const { occurrences } = (await client.post('/api/appointments/series/preview', rule)).body;
    assert.equal((await client.post('/api/appointments/series', { ...rule, occurrences: occurrences.map(({ startsAt, closed, conflictIds }) => ({ startsAt, closed, conflictIds })) })).body.created, 6);
    const [first] = onDay(day); const [second] = onDay(addDays(day, 7));
    const { ids } = (await client.get(`/api/appointments/${first.id}/absence`)).body;
    assert.equal(ids.length, 2, 'seulement ce jour');
    assert.equal((await change(first.id, day, '15:00', '18:00', 'Garde')).body.count, 3);
    assert.ok(onDay(day).every((row) => row.series_id === first.series_id));
    assert.equal(onDay(addDays(day, 7)).length, 2);
    const targets = (await client.post(`/api/appointments/${second.id}/series/preview`, { scope: 'following' })).body.ids;
    assert.equal((await remove(second.id, 'following', targets)).body.deleted, 4);
    assert.deepEqual([0, 7, 14].map((days) => onDay(addDays(day, days)).length), [3, 0, 0]);
  });

  test('sauvegarde : le lien suit ; une sauvegarde d\'avant est reliée à la restauration', async () => {
    const day = freshDay();
    const rows = await absence(day, ['09:00', '10:00', '11:00']);
    const backup = await downloadBackup(client);
    const older = { ...backup.data, appointments: backup.data.appointments.map(({ absence_id, ...row }) => row) };
    const applied = backup.manifest.appliedMigrations;
    await Promise.all([[backup.data, applied], [older, applied.filter((version) => Number(version) !== 11)]].map(async ([data, appliedMigrations]) => {
      const target = await startTestServer({ ...MACHINE, dataKey: server.dataKey });
      try {
        const { client: other } = await setupCleanInstance(target.baseUrl);
        const restored = await other.post('/api/data-management/restore', { data, manifest: { ...backup.manifest, appliedMigrations, dataSha256: computeBackupDataSha256(data) } });
        assert.equal(restored.status, 200, restored.raw);
        const ids = read(target, `SELECT absence_id FROM appointments WHERE id IN (${rows.map((row) => row.id).join(',')})`).map((row) => row.absence_id);
        assert.ok(ids[0] && ids.every((id) => id === ids[0]));
      } finally { await target.stop(); }
    }));
  });
});

test('droits : supprimer demande son propre droit, et l\'autre cabinet reste hors de portée', async () => {
  const server = await startTestServer(MACHINE);
  try {
    const ctx = await twoOffices(server, ['read-agenda', 'create-appointment', 'edit-appointment']);
    const created = await ctx.a.post('/api/appointments', { isPrivate: true, privateReason: 'Réunion', officeId: ctx.officeA, startsAt: at(freshDay(), '09:00'), status: 'A confirmer' });
    const id = created.body.appointment.id;
    const remove = (who) => who.request('DELETE', `/api/appointments/${id}/personal`, { body: { scope: 'one', ids: [id] } });
    assert.equal((await ctx.a.get(`/api/appointments/${id}/absence`)).status, 200);
    assert.equal((await remove(ctx.a)).status, 403);
    assert.equal((await ctx.b.get(`/api/appointments/${id}/absence`)).status, 403);
    assert.equal(read(server, 'SELECT id FROM appointments WHERE id = ?', id).length, 1);
  } finally { await server.stop(); }
});

test('absences d\'avant le lien : reliées seulement si elles viennent d\'une même saisie', () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE appointments (id INTEGER PRIMARY KEY, starts_at TEXT, office_id INTEGER, local_calendar_id INTEGER, practitioner TEXT,
    private_label_cipher TEXT, is_private INTEGER, series_id TEXT, absence_id TEXT, created_at TEXT)`);
  const insert = db.prepare('INSERT INTO appointments VALUES (?, ?, 1, ?, \'\', ?, ?, NULL, NULL, ?)');
  const row = (id, start, created, { calendar = 1, label = 'Congé', priv = 1 } = {}) => insert.run(id, `2027-01-${start}:00.000Z`, calendar, label, priv, `2026-12-20 ${created}`);
  row(1, '04T08:00', '10:00:00'); row(2, '04T09:00', '10:00:01'); row(3, '04T10:00', '10:00:01');
  row(4, '04T11:00', '10:01:30'); // même nom, juste après, saisi plus tard
  row(5, '05T08:00', '11:00:00'); row(6, '05T09:00', '11:00:00', { label: 'Réunion' });
  row(7, '06T08:00', '12:00:00', { calendar: null }); row(8, '06T09:00', '12:00:00', { calendar: null }); // import WebOsteo
  row(9, '07T08:00', '13:00:00'); row(10, '07T09:00', '13:00:00', { priv: 0 }); row(11, '07T10:00', '13:00:01'); // patient au milieu
  row(12, '08T10:00', '14:00:00'); row(13, '08T09:00', '14:00:00'); // heures qui reculent
  assert.equal(linkEarlierAbsences(db, (value) => value), 1);
  assert.deepEqual(db.prepare('SELECT id FROM appointments WHERE absence_id IS NOT NULL').all().map(({ id }) => id), [1, 2, 3]);
  assert.equal(linkEarlierAbsences(db, (value) => value), 0, 'rejouée : rien de plus');
});
