// « Trouver un créneau » : réglage Doctolib du cabinet (valeur de départ, droits, audit, sauvegarde),
// recherche par la route, cloisonnement, et créneau pris entre la recherche et la validation. Le serveur
// tourne avec un fuseau de machine étranger : les heures doivent rester celles du cabinet.

import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { startTestServer, createClient, createUser, setupCleanInstance, downloadBackup, openTestDb } from './helpers/harness.mjs';
import { twoOffices, PASSWORD_A, PASSWORD_B } from './helpers/two-offices.mjs';
import { dumpDatabase } from './helpers/backup-tools.mjs';
import { computeBackupDataSha256 } from '../lib/backup.mjs';

const MACHINE = { env: { TZ: 'America/New_York' } };
const PARIS = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' });
const paris = (iso) => PARIS.format(new Date(iso));
const addDays = (day, days) => new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** Instant d'une heure de Paris. */
const at = (day, time) => [1, 2].map((h) => new Date(`${day}T${time}:00+0${h}:00`).toISOString()).find((iso) => paris(iso) === `${day} ${time}`);
const today = paris(new Date()).slice(0, 10);
/** Lundi d'au moins une semaine plus tard. */
const MONDAY = addDays(today, 14 - ((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7));
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const OPEN = Object.fromEntries(DAYS.map((day) => [day, day === 'sunday' ? [] : [{ start: '09:00', end: '12:00' }, { start: '14:00', end: '18:00' }]]));
const PERMISSIONS = ['read-agenda', 'create-appointment', 'read-office-settings', 'update-office-settings', 'read-patient-list'];

const search = (client, params) => client.get(`/api/appointments/free-slots?${new URLSearchParams(params)}`);
const read = (server, sql, ...params) => { const db = openTestDb(server); try { return db.prepare(sql).all(...params); } finally { db.close(); } };
const settings = (server) => Object.fromEntries(read(server, 'SELECT id, uses_doctolib FROM offices').map((row) => [row.id, row.uses_doctolib]));
const offices = async (client) => (await client.get('/api/offices')).body.offices;
/** Enregistre le cabinet comme l'écran des réglages : tous ses champs, avec les changements. */
async function saveOffice(client, officeId, changes) {
  const { officeUserDelegations, ...office } = (await offices(client)).find((row) => row.id === officeId);
  return client.put(`/api/offices/${officeId}`, { ...office, ...changes });
}
async function issueToken(client, password, officeId = null) {
  const created = await client.post('/api/integrations/doctolib/tokens', { label: 'Extension', password, officeId });
  assert.equal(created.status, 201, created.raw);
  return created.body;
}
/** Copie de la base dans un nouveau dossier, pour redémarrer dessus. */
async function copyInstance(server, change) {
  const dir = mkdtempSync(join(tmpdir(), 'osteosoft-e2e-'));
  mkdirSync(join(dir, 'server', 'data'), { recursive: true });
  const target = join(dir, 'server', 'data', 'osteo.db');
  const db = openTestDb(server);
  await db.backup(target);
  db.close();
  if (change) { const copy = new Database(target); change(copy); copy.close(); }
  return startTestServer({ dir, dataKey: server.dataKey });
}

describe('réglage « ce cabinet prend ses rendez-vous sur Doctolib »', () => {
  let server; let ctx;
  before(async () => {
    server = await startTestServer();
    ctx = await twoOffices(server, PERMISSIONS);
  });
  after(() => server?.stop());

  test('un nouveau cabinet démarre à non ; créer un jeton ne change rien', async () => {
    assert.deepEqual(settings(server), { [ctx.officeA]: 0, [ctx.officeB]: 0 });
    await issueToken(ctx.a, PASSWORD_A);
    assert.deepEqual(settings(server), { [ctx.officeA]: 0, [ctx.officeB]: 0 });
  });

  test('valeur de départ à la mise à jour : jeton actif, révoqué, expiré, aucun ; fixée une seule fois', async () => {
    const beforeUpdate = (tokens) => (db) => {
      db.exec('ALTER TABLE offices DROP COLUMN uses_doctolib; DELETE FROM schema_migrations WHERE version = 8; DELETE FROM doctolib_integration_tokens');
      const insert = db.prepare('INSERT INTO doctolib_integration_tokens (user_id, office_id, token_sha256, revoked_at, expires_at) VALUES (?, ?, ?, ?, ?)');
      tokens.forEach((token, i) => insert.run(token.user, token.office ?? null, `empreinte-${i}`, token.revoked ? '2026-01-01T00:00:00.000Z' : null, token.expired ? '2026-01-01T00:00:00.000Z' : '2999-01-01T00:00:00.000Z'));
    };
    const start = async (tokens) => {
      const updated = await copyInstance(server, beforeUpdate(tokens));
      const { [ctx.officeA]: a, [ctx.officeB]: b } = settings(updated);
      return { updated, values: [a, b] };
    };
    for (const [tokens, expected] of [
      [[], [0, 0]],
      [[{ user: ctx.userA, revoked: true }, { user: ctx.userB, expired: true }], [0, 0]],
      [[{ user: ctx.orphanId }], [0, 0]]
    ]) {
      const { updated, values } = await start(tokens);
      await updated.stop();
      assert.deepEqual(values, expected);
    }
    const { updated, values } = await start([{ user: ctx.userA }, { user: ctx.userB, revoked: true }]);
    assert.deepEqual(values, [1, 0], 'chaque cabinet a sa valeur');
    // Redémarrage, après révocation du jeton de A et création d'un jeton chez B : rien n'est recalculé.
    const restarted = await copyInstance(updated, (db) => {
      db.prepare("UPDATE doctolib_integration_tokens SET revoked_at = CASE user_id WHEN ? THEN '2026-01-01T00:00:00.000Z' ELSE NULL END").run(ctx.userA);
    });
    await updated.stop();
    assert.deepEqual(settings(restarted), { [ctx.officeA]: 1, [ctx.officeB]: 0 });
    await restarted.stop();
  });

  test('modifiable avec les droits du cabinet seulement, tracé, et sans effet sur l\'autre cabinet', async () => {
    const saved = await saveOffice(ctx.a, ctx.officeA, { usesDoctolib: true });
    assert.equal(saved.status, 200, saved.raw);
    assert.equal(saved.body.office.usesDoctolib, true);
    assert.deepEqual(settings(server), { [ctx.officeA]: 1, [ctx.officeB]: 0 });
    const lastAudit = () => JSON.parse(read(server, "SELECT metadata FROM audit_logs WHERE action = 'UPDATE' AND entity = 'office' ORDER BY id DESC LIMIT 1")[0].metadata);
    assert.equal(lastAudit()['rendez-vous sur Doctolib'], 'oui');
    // Un enregistrement qui n'en parle pas, ou qui ne le change pas : ni modifié, ni tracé.
    const { usesDoctolib, officeUserDelegations, ...office } = (await offices(ctx.a))[0];
    assert.equal(usesDoctolib, true);
    assert.equal((await ctx.a.put(`/api/offices/${ctx.officeA}`, office)).status, 200);
    assert.equal(settings(server)[ctx.officeA], 1);
    assert.equal('rendez-vous sur Doctolib' in lastAudit(), false);
    // Réordonner les cabinets renvoie aussi le bon réglage à l'écran.
    const reordered = await ctx.admin.post('/api/offices/reorder', { officeIds: [ctx.officeB, ctx.officeA] });
    assert.equal(reordered.body.offices.find((row) => row.id === ctx.officeA).usesDoctolib, true);
    assert.deepEqual((await ctx.a.get('/api/auth/me')).body.user.offices.map((row) => row.usesDoctolib), [true]);

    assert.equal((await ctx.b.put(`/api/offices/${ctx.officeA}`, { ...office, usesDoctolib: false })).status, 403, 'autre cabinet');
    const profile = (await ctx.admin.post('/api/access-profiles', { label: 'Sans réglages' })).body.profile;
    await createUser(ctx.admin, { username: 'sans-reglages', password: PASSWORD_A, profileId: profile.id, officeIds: [ctx.officeA] });
    const limited = createClient(server.baseUrl);
    await limited.login('sans-reglages', PASSWORD_A);
    assert.equal((await limited.put(`/api/offices/${ctx.officeA}`, { ...office, usesDoctolib: false })).status, 403, 'sans le droit');
    assert.equal(settings(server)[ctx.officeA], 1);
  });

  test('recherche refusée si oui, disponible dans l\'autre cabinet, et de nouveau après le changement', async () => {
    const refused = await search(ctx.a, { officeId: ctx.officeA });
    assert.equal(refused.status, 409, refused.raw);
    assert.match(refused.body.message, /Doctolib/);
    assert.equal((await search(ctx.b, { officeId: ctx.officeB })).status, 200);
    assert.equal((await saveOffice(ctx.a, ctx.officeA, { usesDoctolib: false })).status, 200);
    assert.equal((await search(ctx.a, { officeId: ctx.officeA })).status, 200);
  });

  test('sauvegarde et restauration ; ancienne sauvegarde sans le réglage : même valeur de départ', async () => {
    await saveOffice(ctx.b, ctx.officeB, { usesDoctolib: true });
    const backup = await downloadBackup(ctx.admin);
    const restore = async (payload) => {
      const target = await startTestServer({ dataKey: server.dataKey });
      try {
        const { client } = await setupCleanInstance(target.baseUrl);
        const restored = await client.post('/api/data-management/restore', { ...payload, manifest: { ...payload.manifest, dataSha256: computeBackupDataSha256(payload.data) } });
        assert.equal(restored.status, 200, restored.raw);
        const active = read(target, 'SELECT COUNT(*) AS n FROM doctolib_integration_tokens WHERE revoked_at IS NULL')[0].n;
        assert.equal(active, 0, 'les jetons restent révoqués par la restauration');
        return settings(target);
      } finally {
        await target.stop();
      }
    };
    assert.deepEqual(await restore(backup), { [ctx.officeA]: 0, [ctx.officeB]: 1 }, 'le choix est repris, pas recalculé, même avec un jeton actif chez A');

    const old = { ...backup.data, offices: backup.data.offices.map(({ uses_doctolib, ...office }) => office) };
    assert.deepEqual(await restore({ ...backup, data: old }), { [ctx.officeA]: 1, [ctx.officeB]: 0 }, 'jeton actif chez A');
    // Jetons jugés à la date de la sauvegarde : actif alors, expiré depuis.
    const createdAt = '2026-01-10T09:00:00.000Z';
    const aged = (expiresAt) => ({ data: { ...old, doctolibIntegrationTokens: old.doctolibIntegrationTokens.map((token) => ({ ...token, expires_at: expiresAt })) }, manifest: { ...backup.manifest, createdAt } });
    assert.equal((await restore(aged('2026-01-20T00:00:00.000Z')))[ctx.officeA], 1);
    assert.equal((await restore(aged('2026-01-05T00:00:00.000Z')))[ctx.officeA], 0);
  });
});

describe('recherche par la route', () => {
  let server; let ctx; let shared; let reserved; let patientId;
  before(async () => {
    server = await startTestServer(MACHINE);
    ctx = await twoOffices(server, [...PERMISSIONS, 'create-patient']);
    assert.equal((await saveOffice(ctx.a, ctx.officeA, { openingHours: OPEN, defaultSessionDurationMinutes: 60 })).status, 200);
    patientId = (await ctx.admin.post('/api/patients', { sex: 'Femme', lastName: 'Zorglubine', firstName: 'Odette', consentSigned: true })).body.patient.id;
    // Cabinet A : son agenda, un deuxième partagé, et un troisième réservé à une autre personne.
    const db = new Database(server.dbPath);
    db.prepare('UPDATE patients SET office_id = ?').run(ctx.officeA);
    const insert = db.prepare('INSERT INTO local_calendars (name, office_id, is_visible_to_all, visible_user_ids, display_order) VALUES (?, ?, ?, ?, ?)');
    shared = Number(insert.run('Salle 2', ctx.officeA, 1, '[]', 50).lastInsertRowid);
    reserved = Number(insert.run('Réservé', ctx.officeA, 0, JSON.stringify([ctx.userB]), 60).lastInsertRowid);
    db.close();
  });
  after(() => server?.stop());

  const times = (result) => result.body.slots.map((slot) => `${slot.date} ${slot.time}`);
  const book = (day, time, extra = {}) => ctx.a.post('/api/appointments', { isPrivate: true, privateReason: 'Zigomar secret', officeId: ctx.officeA, status: 'A confirmer', startsAt: at(day, time), ...extra });

  test('heures du cabinet sur une machine à New York ; grille de la fenêtre de création', async () => {
    const found = await search(ctx.a, { officeId: ctx.officeA, from: MONDAY, limit: 8 });
    assert.equal(found.status, 200, found.raw);
    assert.deepEqual(times(found), ['09:00', '10:00', '11:00', '14:00', '15:00', '16:00', '17:00'].map((time) => `${MONDAY} ${time}`).concat(`${addDays(MONDAY, 1)} 09:00`));
    assert.ok(found.body.slots.every((slot) => paris(slot.startsAt) === `${slot.date} ${slot.time}`));
    assert.equal(found.body.hasMore, true);
  });

  test('créneaux pris et libérés, filtres, dimanche fermé', async () => {
    const reason = await ctx.a.post('/api/appointments', { patientId, reason: 'Lumbago fictif', officeId: ctx.officeA, status: 'A confirmer', startsAt: at(MONDAY, '09:00') });
    assert.equal(reason.status, 201, reason.raw);
    assert.equal((await book(MONDAY, '10:30')).status, 201);
    const cancelled = await book(MONDAY, '14:00');
    await ctx.admin.patch(`/api/appointments/${cancelled.body.appointment.id}/cancel`, { reason: 'autre' });
    const absent = await book(MONDAY, '15:00');
    // Directement en base : une absence ne se note qu'à partir du jour du rendez-vous.
    const db = new Database(server.dbPath);
    db.prepare("UPDATE appointments SET status = 'Absent', attendance_detail = 'excused' WHERE id = ?").run(absent.body.appointment.id);
    db.close();
    assert.deepEqual(times(await search(ctx.a, { officeId: ctx.officeA, from: MONDAY, limit: 2 })), [`${MONDAY} 14:00`, `${MONDAY} 15:00`]);
    assert.deepEqual(times(await search(ctx.a, { officeId: ctx.officeA, from: MONDAY, days: '3,5', moment: 'evening', limit: 2 })), [`${addDays(MONDAY, 2)} 17:00`, `${addDays(MONDAY, 4)} 17:00`]);
    assert.equal((await search(ctx.a, { officeId: ctx.officeA, days: '7' })).body.reason, 'closed');
  });

  test('« tous mes agendas visibles » : jamais celui qui n\'est pas partagé', async () => {
    const own = await search(ctx.a, { officeId: ctx.officeA, from: MONDAY, limit: 1 });
    const all = await search(ctx.a, { officeId: ctx.officeA, from: MONDAY, calendars: 'all', limit: 4 });
    assert.deepEqual(all.body.slots.map((slot) => [slot.time, slot.calendarId]), [['09:00', shared], ['10:00', shared], ['11:00', shared], ['14:00', own.body.myCalendarId]]);
    assert.ok(!all.raw.includes('Réservé') && !all.body.calendars.some((calendar) => calendar.id === reserved));
  });

  test('« mon agenda » : celui que je suis seul à voir, sinon le premier du cabinet', async () => {
    const db = new Database(server.dbPath);
    const setViewers = (ids) => db.prepare('UPDATE local_calendars SET visible_user_ids = ? WHERE id = ?').run(JSON.stringify(ids), reserved);
    try {
      setViewers([ctx.userA]);
      assert.equal((await search(ctx.a, { officeId: ctx.officeA })).body.myCalendarId, reserved);
      setViewers([ctx.userA, ctx.userB]);
      assert.notEqual((await search(ctx.a, { officeId: ctx.officeA })).body.myCalendarId, reserved, 'partagé : pas « le mien »');
      setViewers([ctx.userB]);
    } finally {
      db.close();
    }
  });

  test('aucune donnée de patient dans la réponse, et rien n\'est écrit hors de la trace d\'accès du journal', async () => {
    const { audit_logs: logsBefore, sqlite_sequence: _s, ...before } = dumpDatabase(server);
    const found = await search(ctx.a, { officeId: ctx.officeA, from: MONDAY, calendars: 'all', limit: 50 });
    const { audit_logs: logs, sqlite_sequence: _t, ...after } = dumpDatabase(server);
    assert.deepEqual(after, before);
    assert.ok(logs.slice(logsBefore.length).every((row) => row.action === 'REQUEST'), 'comme pour toute requête, sans les filtres');
    assert.deepEqual(Object.keys(found.body).sort(), ['calendars', 'hasMore', 'myCalendarId', 'reason', 'slots', 'until']);
    assert.deepEqual(Object.keys(found.body.slots[0]).sort(), ['calendarId', 'date', 'startsAt', 'time']);
    for (const secret of ['Zorglubine', 'Odette', 'Lumbago', 'Zigomar']) assert.ok(!found.raw.includes(secret), secret);
  });

  test('refus : autre cabinet, sans session, sans le droit, jeton Doctolib, demande invalide', async () => {
    assert.equal((await search(ctx.a, { officeId: ctx.officeB })).status, 403);
    assert.equal((await search(ctx.orphan, { officeId: ctx.officeA })).status, 403);
    assert.equal((await search(createClient(server.baseUrl), { officeId: ctx.officeA })).status, 401);
    const { token } = await issueToken(ctx.b, PASSWORD_B);
    const bearer = { headers: { Authorization: `Bearer ${token}` } };
    assert.equal((await createClient(server.baseUrl).get('/api/patients', bearer)).status, 200, 'contrôle : le jeton marche ailleurs');
    assert.equal((await createClient(server.baseUrl).get(`/api/appointments/free-slots?officeId=${ctx.officeB}`, bearer)).status, 401);
    const profile = (await ctx.admin.post('/api/access-profiles', { label: 'Lecture seule' })).body.profile;
    await createUser(ctx.admin, { username: 'lecture', password: PASSWORD_A, profileId: profile.id, officeIds: [ctx.officeA] });
    const reader = createClient(server.baseUrl);
    await reader.login('lecture', PASSWORD_A);
    assert.equal((await search(reader, { officeId: ctx.officeA })).status, 403);
    for (const bad of [{}, { officeId: ctx.officeA, from: '2027-02-30' }, { officeId: ctx.officeA, days: '8' }, { officeId: ctx.officeA, moment: 'nuit' }, { officeId: ctx.officeA, limit: 5000 }]) {
      assert.equal((await search(ctx.a, bad)).status, 400, JSON.stringify(bad));
    }
  });

  test('créneau pris entre la recherche et la validation : refusé sans rien écrire, et le suivant est proposé', async () => {
    const filters = { officeId: ctx.officeA, from: addDays(MONDAY, 7), limit: 1 };
    const [slot] = (await search(ctx.a, filters)).body.slots;
    assert.equal((await book(slot.date, slot.time)).status, 201);
    const count = () => read(server, 'SELECT (SELECT COUNT(*) FROM appointments) AS appointments, (SELECT COUNT(*) FROM patients) AS patients');
    const before = count();
    const body = { patientLastName: 'Nouvelle', patientFirstName: 'Nina', officeId: ctx.officeA, status: 'A confirmer', localCalendarId: slot.calendarId, startsAt: slot.startsAt };
    const refused = await ctx.a.post('/api/appointments', { ...body, onlyIfFree: true });
    assert.equal(refused.status, 409, refused.raw);
    assert.equal(refused.body.code, 'SLOT_TAKEN');
    assert.deepEqual(count(), before, 'ni rendez-vous ni patient');
    const [next] = (await search(ctx.a, { ...filters, notBefore: slot.startsAt })).body.slots;
    assert.equal(next.time, '10:00');
    assert.equal((await ctx.a.post('/api/appointments', { ...body, startsAt: next.startsAt, onlyIfFree: true })).status, 201);
    // La création ordinaire permet toujours un double rendez-vous volontaire.
    assert.equal((await ctx.a.post('/api/appointments', { ...body, createDespiteSameName: true })).status, 201);
  });

  test('aucun horaire réglé : le dit, sans rien proposer', async () => {
    assert.equal((await saveOffice(ctx.b, ctx.officeB, { openingHours: Object.fromEntries(DAYS.map((day) => [day, []])) })).status, 200);
    const found = await search(ctx.b, { officeId: ctx.officeB });
    assert.deepEqual([found.status, found.body.reason, found.body.slots], [200, 'no-hours', []]);
  });
});
