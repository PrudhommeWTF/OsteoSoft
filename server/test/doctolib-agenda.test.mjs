// Mise à jour de l'agenda OsteoSoft depuis l'agenda Doctolib : règles, droits, tout ou rien, sauvegarde.
// Données inventées. Chaque test prend sa propre semaine et ses propres noms, sur une instance partagée.
import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';

import { startTestServer, setupCleanInstance, createUser, createClient, openTestDb, decryptField, downloadBackup } from './helpers/harness.mjs';
import { twoOffices, PASSWORD_A, PASSWORD_B } from './helpers/two-offices.mjs';
import { buildAccessRightsForPermissions } from '../lib/access.mjs';
import { computeBackupDataSha256 } from '../lib/backup.mjs';
import { birthDateKey, nameKey } from '../lib/doctolib-sync.mjs';

const MACHINE = { env: { TZ: 'Europe/Paris' } };
const PERMISSIONS = ['read-agenda', 'create-appointment', 'edit-appointment', 'read-patient-list', 'create-patient-record', 'read-patient-record', 'edit-patient-record'];
const ref = (id) => createHash('sha256').update(`doctolib-appointment:${id}`).digest('hex');
const day = (date, count) => new Date(Date.parse(`${date}T00:00:00Z`) + count * 86_400_000).toISOString().slice(0, 10);

/** @type {any} */ let server;
/** @type {any} */ let ctx;
/** @type {any} */ let calendars;
/** @type {any} */ let tokens;
let nextWeek = '2035-11-05'; // un lundi

const read = (sql, ...args) => { const db = openTestDb(server); try { return db.prepare(sql).all(...args); } finally { db.close(); } };
const write = (sql, ...args) => { const db = new Database(server.dbPath); try { db.pragma('foreign_keys = ON'); return db.prepare(sql).run(...args); } finally { db.close(); } };
const appointment = (id) => read('SELECT * FROM appointments WHERE id = ?', id)[0];
const totals = () => read(`SELECT (SELECT COUNT(*) FROM patients) AS patients, (SELECT COUNT(*) FROM appointments) AS appointments,
  (SELECT COUNT(*) FROM doctolib_appointment_links) AS links, (SELECT COUNT(*) FROM audit_logs WHERE entity <> 'http_request' AND action <> 'REQUEST') AS audits`)[0];

async function call(path, body, token = tokens.a, method = 'POST', headers = {}) {
  const res = await fetch(`${server.baseUrl}${path}`, {
    method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body)
  });
  const raw = await res.text();
  let json; try { json = JSON.parse(raw); } catch { json = undefined; }
  return { status: res.status, body: json, raw };
}

/** Une semaine Doctolib : rendez-vous par identifiant, résumé puis application. */
function week(options = {}) {
  const from = options.from ?? nextWeek;
  if (!options.from) nextWeek = day(nextWeek, 7);
  const items = new Map();
  const payload = (extra = {}) => ({ from, to: day(from, options.days ?? 7), agendas: options.agendas ?? [{ id: '11', calendarId: calendars.a }], appointments: [...items.values()], ...extra });
  const self = {
    from,
    at: (dayIndex, time) => new Date(`${day(from, dayIndex)}T${time}:00${options.offset ?? '+01:00'}`).toISOString(),
    set(id, dayIndex, time, person, status = 'confirmed', more = {}) {
      const [lastName, firstName, birthDate = '', birthName = ''] = person;
      items.set(id, { ref: ref(id), agendaId: '11', startsAt: self.at(dayIndex, time), status, patient: { lastName, firstName, birthDate, birthName }, ...more });
      return self;
    },
    remove(id) { items.delete(id); return self; },
    payload,
    preview: (token, extra) => call('/api/integrations/doctolib/agenda/preview', payload(extra), token),
    apply: (planId, token, extra) => call('/api/integrations/doctolib/agenda/apply', payload({ planId, ...extra }), token),
    async sync(token) {
      const preview = await self.preview(token);
      assert.equal(preview.status, 200, preview.raw);
      const applied = await self.apply(preview.body.planId, token);
      assert.equal(applied.status, 200, applied.raw);
      assert.deepEqual(applied.body.counts, preview.body.counts);
      return applied.body;
    }
  };
  return self;
}
const kinds = (body) => body.entries.map((entry) => entry.kind);
const linkOf = (id) => read('SELECT * FROM doctolib_appointment_links WHERE doctolib_ref = ?', ref(id))[0];
const created = (id) => appointment(linkOf(id).appointment_id);

async function addPatient(lastName, firstName, birthDate = '', client = ctx.a) {
  const r = await client.post('/api/patients', { sex: 'Non renseigne', lastName, firstName, birthDate });
  assert.equal(r.status, 201, r.raw);
  return r.body.patient.id;
}
async function addAppointment(patientId, startsAt, body = {}, client = ctx.a) {
  const r = await client.post('/api/appointments', { patientId, startsAt, status: 'A confirmer', reason: 'Mal de dos', officeId: ctx.officeA, calendarId: calendars.a, ...body });
  assert.equal(r.status, 201, r.raw);
  return r.body.appointment.id;
}
async function issue(client, officeId, password) {
  const r = await client.post('/api/integrations/doctolib/tokens', { label: 'Extension', officeId, password });
  assert.equal(r.status, 201, r.raw);
  return r.body;
}

before(async () => {
  server = await startTestServer(MACHINE);
  ctx = await twoOffices(server, PERMISSIONS);
  const first = (officeId) => read('SELECT id FROM local_calendars WHERE office_id = ? ORDER BY display_order, id', officeId)[0].id;
  calendars = { a: first(ctx.officeA), b: first(ctx.officeB) };
  tokens = { b: (await issue(ctx.b, ctx.officeB, PASSWORD_B)).token };
});
// Un jeton par test : le rythme des demandes est limité par jeton.
beforeEach(async () => { tokens.a = (await issue(ctx.a, ctx.officeA, PASSWORD_A)).token; });
after(async () => { await server?.stop(); });

describe('Reconnaître le patient', () => {
  test('clés de comparaison : accents, majuscules, tirets, apostrophes, espaces ; dates', () => {
    assert.equal(nameKey('Éléonore-Zoé  D’Œuvre'), nameKey('eleonore zoe d\'oeuvre'));
    assert.equal(nameKey('LE GOFF'), nameKey('Legoff'));
    assert.deepEqual(['1980-02-30', '1980', '', null, '05/03/1980', '1980-03-05T00:00:00Z'].map(birthDateKey), ['', '', '', '', '1980-03-05', '1980-03-05']);
  });

  test('même nom (accents, tirets, nom de naissance) et même date : fiche existante, jamais modifiée', async () => {
    const accents = await addPatient('LE GOËLIC-MORVAN', 'Anne Laure', '1981-04-12');
    const birthName = await addPatient('KERVELLA', 'Maëlle', '1979-07-30');
    const before = read('SELECT * FROM patients WHERE id IN (?, ?)', accents, birthName);
    const w = week().set('p1', 0, '09:00', ['Le Goelic Morvan', 'ANNE-LAURE', '1981-04-12']).set('p2', 0, '10:00', ['Tanguy', 'Maelle', '1979-07-30', 'Kervella']);
    const done = await w.sync();
    assert.deepEqual([done.counts.create, done.counts.newPatients], [2, 0]);
    assert.deepEqual([created('p1').patient_id, created('p2').patient_id], [accents, birthName]);
    assert.deepEqual(read('SELECT * FROM patients WHERE id IN (?, ?)', accents, birthName), before);
  });

  test('nom inconnu, ou même nom avec une autre date : fiche créée, chiffrée, consentement non signé, une seule par personne', async () => {
    const homonym = await addPatient('ABGRALL', 'Louis', '1950-01-02');
    const contact = { sex: 'Homme', mobilePhone: '0600000001', email: 'louis@example.org', address1: '1 rue des Tests', postalCode: '29000', city: 'Quimper' };
    const w = week().set('n1', 0, '09:00', ['Abgrall', 'Louis', '1990-06-15']).set('n2', 2, '09:00', ['ABGRALL', 'Louis', '1990-06-15']).set('n3', 1, '09:00', ['Inconnue', 'Zélie']);
    const preview = await w.preview();
    assert.deepEqual([preview.body.counts.create, preview.body.counts.newPatients], [3, 2]);
    assert.deepEqual(preview.body.entries.map((entry) => entry.newPatient), [true, false, true]);
    const body = w.payload({ planId: preview.body.planId });
    body.appointments[0].patient.contact = contact;
    assert.equal((await call('/api/integrations/doctolib/agenda/apply', body)).status, 200);
    assert.equal(created('n1').patient_id, created('n2').patient_id);
    assert.notEqual(created('n1').patient_id, homonym);
    const row = read('SELECT * FROM patients WHERE id = ?', created('n1').patient_id)[0];
    assert.equal(decryptField(server.dataKey, row.cipher_full_name), 'Abgrall Louis');
    assert.deepEqual([row.birth_date, row.consent_signed, row.office_id, row.sex], ['1990-06-15', 0, ctx.officeA, 'M']);
    assert.equal(JSON.stringify(row).includes('0600000001'), false, 'coordonnées chiffrées');
    const record = await ctx.a.get(`/api/patients/${row.id}`);
    assert.match(record.raw, /0600000001/);
    assert.match(record.raw, /Quimper/);
  });

  test('date absente d\'un côté, ou plusieurs fiches : à vérifier, rien n\'est créé', async () => {
    await addPatient('SANSDATE', 'Ici', '');
    await addPatient('AVECDATE', 'Ici', '1970-05-05');
    await addPatient('DOUBLON', 'Paul', '1960-08-08');
    await addPatient('DOUBLON', 'Paul', '1960-08-08');
    const before = totals();
    const w = week().set('v1', 0, '09:00', ['Sansdate', 'Ici', '1970-05-05']).set('v2', 0, '10:00', ['Avecdate', 'Ici']).set('v3', 0, '11:00', ['Doublon', 'Paul', '1960-08-08']);
    const { entries } = await w.sync();
    assert.deepEqual(entries.map((entry) => entry.kind), ['check', 'check', 'check']);
    assert.match(entries[0].reason, /date de naissance/);
    assert.match(entries[1].reason, /date de naissance/);
    assert.match(entries[2].reason, /Plusieurs fiches/);
    assert.deepEqual(totals(), before, 'ni fiche, ni rendez-vous, ni lien, ni ligne d\'audit');
  });

  test('nom et prénom inversés, même date de naissance : fiche et séance reconnues, rien n\'est créé', async () => {
    const patient = await addPatient('INVERSION', 'Capucine', '1988-09-14');
    const w = week();
    const seance = await addAppointment(patient, w.at(0, '12:20'), { status: 'Termine' });
    const before = totals();
    const { entries, counts } = await w.set('i1', 0, '12:00', ['capucine', 'inversion', '1988-09-14'], 'done').sync();
    assert.deepEqual([entries[0].kind, entries[0].overlap ?? false, counts.newPatients], ['link', false, 0]);
    assert.equal(linkOf('i1').appointment_id, seance);
    assert.deepEqual([totals().patients, totals().appointments], [before.patients, before.appointments]);
    const menu = await call('/api/integrations/doctolib/match', { startsAt: w.at(0, '12:00'), patient: { lastName: 'capucine', firstName: 'inversion', birthDate: '1988-09-14' } });
    assert.equal(menu.body.patientId, patient);
  });

  test('nom et prénom inversés, date autre, absente ou imprécise : jamais relié d\'office', async () => {
    await addPatient('RENAUD', 'Martin', '1970-05-05');
    await addPatient('BENOIT', 'Simon', '');
    await addPatient('ARNAUD', 'Gilles', '1975-01-01');
    const w = week().set('j1', 0, '09:00', ['Martin', 'Renaud', '1991-06-06']).set('j2', 0, '10:00', ['Simon', 'Benoit', '1980-02-02'])
      .set('j3', 0, '11:00', ['Martin', 'Renaud']).set('j4', 0, '12:00', ['Gilles', 'Arnaud', '1975-01-01']);
    const { entries } = (await w.preview()).body;
    assert.deepEqual(entries.map((entry) => entry.kind), ['create', 'check', 'check', 'check']);
    assert.equal(entries[0].newPatient, true, 'date différente : une autre personne');
    assert.match(entries[1].reason, /inversés/);
    assert.match(entries[3].reason, /inversés/);
  });

  test('deux fiches, une dans chaque sens, ou fiche inversée sans accès : à vérifier', async () => {
    await addPatient('ENDROIT', 'Lise', '1982-03-03');
    await addPatient('LISE', 'Endroit', '1982-03-03');
    await addPatient('INVISIBLE', 'Jade', '1983-04-04', ctx.b);
    const { entries } = await week().set('k1', 0, '09:00', ['Endroit', 'Lise', '1982-03-03']).set('k2', 0, '10:00', ['Jade', 'Invisible', '1983-04-04']).sync();
    assert.deepEqual(entries.map((entry) => entry.kind), ['check', 'check']);
    assert.match(entries[0].reason, /Plusieurs fiches/);
    assert.match(entries[1].reason, /pas accès/);
  });

  test('nouveau patient présent deux fois, dont une inversée : une seule fiche', async () => {
    const { counts } = await week().set('l1', 0, '09:00', ['Nouvelle', 'Sidonie', '1994-07-07']).set('l2', 1, '09:00', ['Sidonie', 'Nouvelle', '1994-07-07']).sync();
    assert.deepEqual([counts.create, counts.newPatients], [2, 1]);
  });

  test('annulé ou patient supprimé dans Doctolib : pas de fiche', async () => {
    const before = totals();
    const w = week().set('x1', 0, '09:00', ['Jamaisvu', 'Annulé', '1980-01-01'], 'deleted');
    w.set('x2', 0, '10:00', ['Jamaisvu', 'Supprimé', '1980-01-01'], 'confirmed', { patient: { lastName: 'Jamaisvu', firstName: 'Supprimé', birthDate: '1980-01-01', deleted: true } });
    const { entries, counts } = await w.sync();
    assert.deepEqual([entries.map((entry) => entry.index), entries[0].kind, counts.create], [[1], 'check', 0], 'annulé et inconnu : ignoré');
    assert.deepEqual(totals(), before);
  });

  test('patient d\'un autre cabinet : à vérifier, sans dire où', async () => {
    await addPatient('AILLEURS', 'Rose', '1985-02-02', ctx.b);
    const { entries, counts } = await week().set('h1', 0, '09:00', ['Ailleurs', 'Rose', '1985-02-02']).sync();
    assert.deepEqual([entries[0].kind, counts.create], ['check', 0]);
    assert.match(entries[0].reason, /pas accès/);
    assert.doesNotMatch(entries[0].reason, /cabinet/i);
  });

  test('patient effacé dans OsteoSoft : ni fiche ni rendez-vous recréés, avec ou sans lien', async () => {
    const w = week().set('e1', 0, '09:00', ['Efface', 'Lien', '1985-02-02']);
    await w.sync();
    const old = await addPatient('EFFACE', 'Sanslien', '1985-03-03');
    await addAppointment(old, w.at(1, '09:00'), { reason: 'Import Doctolib' });
    for (const id of [created('e1').patient_id, old]) write('UPDATE patients SET is_deleted = 1, birth_date = NULL, cipher_full_name = \'illisible\' WHERE id = ?', id);
    const before = totals();
    const { entries } = await w.set('e2', 1, '09:00', ['Efface', 'Sanslien', '1985-03-03']).sync();
    assert.deepEqual(entries.map((entry) => entry.kind), ['skipped', 'check']);
    assert.deepEqual(totals(), before);
  });

  test('menu d\'un rendez-vous : même règle, jamais le premier homonyme', async () => {
    await addPatient('MENU', 'Alix', '1960-01-05');
    const right = await addPatient('MENU', 'Alix', '1990-01-05');
    const match = (birthDate, id = 'm-inconnu') => call('/api/integrations/doctolib/match', { ref: ref(id), startsAt: '2035-01-01T09:00:00Z', patient: { lastName: 'Menu', firstName: 'Alix', birthDate } });
    assert.equal((await match('1990-01-05')).body.patientId, right);
    const doubtful = (await match('')).body;
    assert.equal(doubtful.patientId, null);
    assert.match(doubtful.check, /date de naissance/);
    assert.deepEqual([(await match('2001-01-05')).body.patientId, (await match('2001-01-05')).body.check], [null, null], 'nouveau patient');
    assert.equal((await call('/api/integrations/doctolib/match', { startsAt: 'demain' })).status, 400);
  });
});

describe('Patient né un 1er du mois', () => {
  const match = (person, more = {}, token = tokens.a) => {
    const [lastName, firstName, birthDate = '', birthDateComplete] = person;
    return call('/api/integrations/doctolib/match', { startsAt: '2035-01-01T09:00:00Z', patient: { lastName, firstName, birthDate, birthDateComplete }, ...more }, token);
  };
  /** Même réponse attendue du menu et de l'agenda : une fiche, 'nouveau' ou un doute. */
  async function both(person, expected) {
    const [lastName, firstName, birthDate, birthDateComplete] = person;
    const menu = (await match(person)).body;
    const agenda = (await week().set(`both-${nextWeek}`, 0, '09:00', person, 'confirmed', { patient: { lastName, firstName, birthDate, birthDateComplete } }).preview()).body.entries[0];
    if (expected instanceof RegExp) {
      assert.deepEqual([menu.patientId, agenda.kind], [null, 'check']);
      assert.match(menu.check, expected);
      assert.equal(agenda.reason, menu.check);
    } else {
      assert.deepEqual([menu.patientId, menu.check], [expected === 'nouveau' ? null : expected, null]);
      assert.deepEqual([agenda.kind, agenda.newPatient], ['create', expected === 'nouveau']);
    }
  }

  test('même nom et même date : fiche existante, 1er janvier compris', async () => {
    await both(['Premier', 'Jean', '1985-03-01'], 'nouveau');
    await both(['Premier', 'Jean', '1985-03-01'], await addPatient('PREMIER', 'Jean', '1985-03-01'));
    await both(['Janvier', 'Rose', '1972-01-01'], await addPatient('JANVIER', 'Rose', '1972-01-01'));
  });

  test('nouvelle patiente : date enregistrée telle quelle, rendez-vous suivant reconnu', async () => {
    const person = ['Juin', 'Nouvelle', '1991-06-01'];
    const w = week().set('juin-1', 0, '09:00', person);
    assert.equal((await w.sync()).counts.newPatients, 1);
    assert.equal(read('SELECT birth_date FROM patients WHERE id = ?', created('juin-1').patient_id)[0].birth_date, '1991-06-01');
    const { entries, counts } = await w.set('juin-2', 1, '09:00', person).sync();
    assert.deepEqual([entries.map((entry) => entry.kind), counts.newPatients], [['same', 'create'], 0]);
    assert.equal(created('juin-2').patient_id, created('juin-1').patient_id);
  });

  test('autre date : à vérifier la même année sans preuve ; sinon une autre personne', async () => {
    await addPatient('AUTREDATE', 'Lise', '1985-07-14');
    await both(['Autredate', 'Lise', '1985-01-01'], /imprécise/);
    await both(['Autredate', 'Lise', '1985-03-01', false], /imprécise/);
    await both(['Autredate', 'Lise', '1985-03-01', true], 'nouveau');
    await both(['Autredate', 'Lise', '1986-01-01'], 'nouveau');
    await both(['Autredate', 'Lise', '1985-07-15', false], 'nouveau');
  });

  test('deux homonymes, dont un né un 1er : chacun sa fiche', async () => {
    const first = await addPatient('JUMEAUX', 'Alex', '1985-03-01');
    const other = await addPatient('JUMEAUX', 'Alex', '1985-07-14');
    await both(['Jumeaux', 'Alex', '1985-03-01'], first);
    await both(['Jumeaux', 'Alex', '1985-07-14'], other);
    await both(['Jumeaux', 'Alex', '1985-01-01'], /imprécise/);
  });

  test('homonymes nouveaux dans un même envoi : la date sûre d\'abord, quel que soit l\'ordre', async () => {
    const { entries, counts } = (await week().set('ordre-1', 0, '09:00', ['Ordre', 'Sam', '1985-01-01']).set('ordre-2', 1, '09:00', ['Ordre', 'Sam', '1985-07-14']).preview()).body;
    assert.deepEqual([entries.map((entry) => entry.kind), counts.newPatients], [['check', 'create'], 1]);
  });

  test('fiche sans accès : le menu et l\'agenda le disent, sans la désigner', async () => {
    const hidden = await addPatient('CACHE', 'Noé', '1985-03-01', ctx.b);
    await both(['Cache', 'Noe', '1985-03-01'], /pas accès/);
    await both(['Cache', 'Noe', '1985-01-01'], /pas accès/);
    await both(['Cache', 'Noe', '1990-01-01'], 'nouveau');
    // Même avec un rendez-vous relié : dans l'autre cabinet, ou dans le sien si la fiche reste hors d'accès.
    const elsewhere = await addAppointment(hidden, '2035-01-02T09:00:00.000Z', { officeId: ctx.officeB, calendarId: calendars.b }, ctx.b);
    write('INSERT INTO doctolib_appointment_links (office_id, doctolib_ref, appointment_id) VALUES (?, ?, ?)', ctx.officeB, ref('cache-b'), elsewhere);
    write('INSERT INTO doctolib_appointment_links (office_id, doctolib_ref, appointment_id) VALUES (?, ?, ?)', ctx.officeA, ref('cache-a'), elsewhere);
    for (const id of ['cache-a', 'cache-b']) {
      const { body } = await match(['Cache', 'Noe', '1985-03-01'], { ref: ref(id) });
      assert.deepEqual([body.patientId, body.appointmentExists], [null, false]);
      assert.match(body.check, /pas accès/);
    }
    assert.equal((await match(['Cache', 'Noe', ''], { ref: ref('cache-b') }, tokens.b)).body.patientId, hidden, 'avec accès');
  });

  test('rendez-vous déjà relié : le menu ouvre la fiche malgré un doute sur la date, si le nom correspond', async () => {
    const w = week().set('relie', 0, '09:00', ['Relie', 'Eve', '1985-07-14']);
    await w.sync();
    const patientId = created('relie').patient_id;
    const linked = async (person, more = {}) => (await match(person, { ref: ref('relie'), startsAt: w.at(0, '09:00'), ...more })).body;
    for (const birthDate of ['', '1985-01-01']) {
      assert.match((await match(['Relie', 'Eve', birthDate])).body.check, /imprécise/, 'sans le lien : doute');
      const body = await linked(['Relie', 'Eve', birthDate]);
      assert.deepEqual([body.patientId, body.check, body.appointmentExists, body.note], [patientId, null, true, null]);
    }
    // Date absente de la fiche : pareil, même avec un homonyme dont la date est la bonne.
    write('UPDATE patients SET birth_date = NULL WHERE id = ?', patientId);
    assert.equal((await linked(['Relie', 'Eve', '1985-07-14'])).patientId, patientId);
    const homonym = await addPatient('RELIE', 'Eve', '1990-05-05');
    assert.equal((await linked(['Relie', 'Eve', '1990-05-05'])).patientId, patientId);
    // Date sûrement différente, qui désigne l'homonyme : c'est lui, et l'écart est signalé, comme dans l'agenda.
    write("UPDATE patients SET birth_date = '1985-07-14' WHERE id = ?", patientId);
    const other = await linked(['Relie', 'Eve', '1990-05-05']);
    assert.equal(other.patientId, homonym);
    assert.match(other.note, /autre patient/);
    const { entries } = (await w.set('relie', 0, '09:00', ['Relie', 'Eve', '1990-05-05']).preview()).body;
    assert.match(entries[0].reason, /plus le même/);
    // Autre nom : le lien ne suffit pas.
    assert.equal((await linked(['Autrenom', 'Eve', '1985-07-14'])).patientId, null);
  });
});

describe('Reconnaître le rendez-vous', () => {
  test('création, relance sans changement, déplacement, absence, annulation, terminé', async () => {
    const people = ['Un', 'Deux', 'Trois', 'Quatre'].map((name, i) => [`Cycle${name}`, 'Test', `198${i}-01-15`]);
    const w = week();
    people.forEach((person, i) => w.set(`c${i}`, i, '09:00', person));
    assert.equal((await w.sync()).counts.create, 4);
    const row = created('c0');
    assert.deepEqual([row.starts_at, row.status, row.office_id, row.local_calendar_id], [w.at(0, '09:00'), 'A confirmer', ctx.officeA, calendars.a]);
    assert.equal(decryptField(server.dataKey, row.reason_cipher), 'Import Doctolib');

    const before = totals();
    const again = await w.sync();
    assert.deepEqual([again.counts.same, kinds(again)], [4, ['same', 'same', 'same', 'same']]);
    assert.deepEqual(totals(), before, 'rien d\'écrit');

    w.set('c0', 4, '14:00', people[0]).set('c1', 1, '09:00', people[1], 'no_show_but_ok').set('c2', 2, '09:00', people[2], 'deleted').set('c3', 3, '09:00', people[3], 'done');
    const changed = await w.sync();
    assert.deepEqual(kinds(changed), ['move', 'absent', 'cancel', 'done']);
    assert.equal(changed.entries[0].previousStartsAt, w.at(0, '09:00'));
    assert.deepEqual(['c0', 'c1', 'c2', 'c3'].map((id) => created(id).status), ['A confirmer', 'Absent', 'Annule', 'Termine']);
    assert.equal(created('c0').starts_at, w.at(4, '14:00'));
    assert.equal(created('c1').attendance_detail, 'excused');
    const { cancelled } = (await ctx.a.get(`/api/patients/${created('c2').patient_id}`)).body.patient.attendance;
    assert.deepEqual(cancelled, [{ startsAt: w.at(2, '09:00'), source: 'doctolib', author: null }]);
    assert.equal((await w.sync()).counts.same, 4);

    // Jamais en arrière.
    const back = await w.set('c1', 1, '09:00', people[1]).set('c2', 2, '09:00', people[2]).set('c3', 3, '09:00', people[3]).sync();
    assert.deepEqual(kinds(back), ['same', 'check', 'check', 'check']);
    assert.deepEqual(['c1', 'c2', 'c3'].map((id) => created(id).status), ['Absent', 'Annule', 'Termine']);
  });

  test('présence notée à la main : jamais effacée ni changée ; absence excusée reprise seulement quand rien n\'est noté', async () => {
    // Semaine passée : la présence se note à partir du jour du rendez-vous.
    const w = week({ from: '2026-03-02' });
    const people = [0, 1, 2, 3, 4].map((i) => [`Presence${'abcde'[i]}`, 'Test', `199${i}-02-15`]);
    const set = (status) => people.slice(0, 3).forEach((person, i) => w.set(`p${i}`, i, '09:00', person, status));
    set('confirmed');
    await w.sync();
    const notes = ['late', 'absent', 'excused'];
    for (const [i, attendance] of notes.entries()) {
      const r = await ctx.a.patch(`/api/appointments/${created(`p${i}`).id}/attendance`, { attendance });
      assert.equal(r.status, 200, r.raw);
    }
    const noted = () => [0, 1, 2].map((i) => created(`p${i}`)).map((row) => [row.status, row.attendance_detail]);
    const expected = [['Termine', 'late'], ['Absent', null], ['Absent', 'excused']];
    assert.deepEqual(noted(), expected);
    for (const status of ['confirmed', 'done', 'no_show', 'no_show_but_ok', 'deleted']) {
      set(status);
      await w.sync();
      assert.deepEqual(noted(), expected, status);
    }
    await w.set('p3', 3, '09:00', people[3], 'no_show').set('p4', 4, '09:00', people[4], 'no_show_but_ok').sync();
    assert.deepEqual(['p3', 'p4'].map(created).map((row) => [row.status, row.attendance_detail]), [['Absent', null], ['Absent', 'excused']]);
  });

  test('journal d\'audit : bilan, créations, déplacements et annulations, avec Doctolib, sans nom', async () => {
    const since = read('SELECT MAX(id) AS id FROM audit_logs')[0].id;
    const w = week().set('j1', 0, '09:00', ['Auditnom', 'Prenomaudit', '1980-01-15']);
    await w.sync();
    await w.set('j1', 1, '09:00', ['Auditnom', 'Prenomaudit', '1980-01-15']).sync();
    await w.set('j1', 1, '09:00', ['Auditnom', 'Prenomaudit', '1980-01-15'], 'deleted').sync();
    const lines = read("SELECT * FROM audit_logs WHERE id > ? AND action IN ('CREATE', 'UPDATE') ORDER BY id", since);
    assert.deepEqual(lines.map((line) => `${line.action} ${line.entity}`), [
      'CREATE patients', 'CREATE appointments', 'UPDATE doctolib-agenda', 'UPDATE appointments', 'UPDATE doctolib-agenda', 'UPDATE appointments', 'UPDATE doctolib-agenda'
    ]);
    for (const line of lines) assert.match(JSON.stringify(line), /doctolib/i);
    assert.doesNotMatch(JSON.stringify(read('SELECT * FROM audit_logs WHERE id > ?', since)) + server.logs(), /auditnom|prenomaudit/i);
  });

  test('rendez-vous déjà repris par le menu, ou saisi dans OsteoSoft : relié, jamais doublé', async () => {
    const w = week();
    const patientId = await addPatient('ADOPTE', 'Lou', '1980-02-15');
    const byMenu = await call('/api/appointments', { patientId, startsAt: w.at(0, '09:00'), status: 'A confirmer', reason: 'Import Doctolib', doctolibRef: ref('menu-1') });
    assert.equal(byMenu.status, 201, byMenu.raw);
    assert.equal(linkOf('menu-1').appointment_id, byMenu.body.appointment.id, 'le menu enregistre le lien');
    const before0 = await addAppointment(patientId, w.at(1, '09:00'), { reason: 'Import Doctolib' });
    const native = await addAppointment(patientId, w.at(2, '09:00'));
    const person = ['Adopte', 'Lou', '1980-02-15'];
    w.set('menu-1', 0, '09:00', person).set('a1', 1, '09:00', person).set('a2', 2, '09:00', person);
    const count = totals().appointments;
    assert.deepEqual(kinds(await w.sync()), ['same', 'link', 'link']);
    assert.deepEqual([linkOf('a1').appointment_id, linkOf('a2').appointment_id, linkOf('a2').managed], [before0, native, 0]);
    // Créé dans OsteoSoft : jamais modifié, même relié. Repris de Doctolib : suit.
    w.set('a1', 3, '09:00', person).set('a2', 4, '09:00', person);
    const moved = await w.sync();
    assert.deepEqual(kinds(moved), ['same', 'move', 'check']);
    assert.equal(appointment(native).starts_at, w.at(2, '09:00'));
    assert.equal(totals().appointments, count);

    // Le menu refuse un rendez-vous déjà connu par son lien, même déplacé ; une session n'enregistre pas de lien.
    const again = await call('/api/appointments', { patientId, startsAt: w.at(5, '09:00'), status: 'A confirmer', reason: 'Import Doctolib', doctolibRef: ref('a1') });
    assert.equal(again.status, 409);
    const match = await call('/api/integrations/doctolib/match', { ref: ref('a1'), startsAt: w.at(5, '09:00'), patient: { lastName: 'Adopte', firstName: 'Lou', birthDate: '1980-02-15' } });
    assert.deepEqual([match.body.appointmentExists, /autre heure/.test(match.body.note)], [true, true]);
    await addAppointment(patientId, w.at(6, '09:00'), { doctolibRef: ref('session') });
    assert.equal(linkOf('session'), undefined);
  });

  test('séance commencée à une autre heure le même jour : reliée, jamais doublée ni modifiée', async () => {
    const w = week({ from: '2020-02-03' });
    const people = ['Finie', 'Consultee', 'Prevue', 'Matinsoir', 'Annulee', 'Suivante'].map((name, i) => ['Decalee', name, `198${i}-05-10`]);
    const ids = [];
    for (const [lastName, firstName, birthDate] of people) ids.push(await addPatient(lastName, firstName, birthDate));
    // Comme une reprise WebOsteo : séance terminée, sans agenda attribué, à l'heure réelle de la consultation.
    const done = await addAppointment(ids[0], w.at(0, '09:22'));
    write("UPDATE appointments SET status = 'Termine', local_calendar_id = NULL WHERE id = ?", done);
    const seen = await addAppointment(ids[1], w.at(0, '11:18'));
    write('INSERT INTO consultations (patient_id, started_at, office_id) VALUES (?, ?, ?)', ids[1], w.at(0, '11:18'), ctx.officeA);
    await addAppointment(ids[2], w.at(1, '10:30'));
    const evening = await addAppointment(ids[3], w.at(2, '17:12'), { status: 'Termine' });
    await addAppointment(ids[4], w.at(3, '10:10'), { status: 'Termine' });
    await addAppointment(ids[5], w.at(3, '15:10'), { status: 'Termine' });
    const before = read('SELECT * FROM appointments ORDER BY id');

    w.set('sd0', 0, '09:00', people[0]).set('sd1', 0, '11:00', people[1]).set('sd2', 1, '10:00', people[2]);
    w.set('sd3', 2, '09:00', people[3]).set('sd4', 2, '17:00', people[3]);
    w.set('sd5', 3, '10:00', people[4], 'deleted').set('sd6', 4, '15:00', people[5]);
    // 10:00 suit la séance prévue à 09:00, commencée à 09:22 : pas de chevauchement.
    w.set('sd7', 0, '10:00', ['Decalee', 'Nouvelle', '1990-05-10']);
    const res = await w.sync();
    // Annulé dans Doctolib : ignoré. Heure différente et pas de séance : à vérifier. Autre jour : créé.
    assert.deepEqual(res.entries.map((entry) => [entry.index, entry.kind]),
      [[0, 'link'], [1, 'link'], [2, 'check'], [3, 'create'], [4, 'link'], [6, 'create'], [7, 'create']]);
    assert.deepEqual([linkOf('sd0').appointment_id, linkOf('sd1').appointment_id, linkOf('sd4').appointment_id], [done, seen, evening]);
    assert.deepEqual([linkOf('sd2'), linkOf('sd5')], [undefined, undefined]);
    assert.equal(res.counts.overlap, 0);
    assert.deepEqual(read('SELECT * FROM appointments WHERE id <= ? ORDER BY id', before.at(-1).id), before, 'rien de modifié');

    const count = totals().appointments;
    const again = await w.sync();
    assert.deepEqual(kinds(again), ['same', 'same', 'check', 'same', 'same', 'same', 'same']);
    assert.equal(totals().appointments, count);
  });

  test('identifiant changé : même instant = même rendez-vous ; autre heure = créé, ancien signalé', async () => {
    const person = ['Idchange', 'Max', '1980-02-20'];
    const w = week().set('old-1', 0, '09:00', person).set('old-2', 1, '09:00', ['Idchange', 'Eva', '1982-02-20']).set('old-3', 2, '09:00', ['Idchange', 'Zoe', '1984-02-20']);
    await w.sync();
    const count = totals().appointments;
    w.remove('old-1').remove('old-2').remove('old-3').set('new-1', 0, '09:00', person).set('new-2', 4, '09:00', ['Idchange', 'Eva', '1982-02-20']);
    const res = await w.sync();
    assert.deepEqual(kinds(res), ['link', 'create']);
    assert.deepEqual(res.missing.map((row) => row.startsAt), [w.at(1, '09:00'), w.at(2, '09:00')]);
    assert.match(res.missing[0].reason, /déplacé/);
    assert.match(res.missing[1].reason, /plus dans Doctolib/);
    assert.deepEqual(['old-2', 'old-3'].map((id) => created(id).status), ['A confirmer', 'A confirmer'], 'jamais annulé tout seul');
    assert.equal(totals().appointments, count + 1);
    // Reçu mais illisible : connu, donc pas « absent ».
    assert.equal((await w.preview(undefined, { unreadableRefs: [ref('old-3')] })).body.missing.length, 1);
  });

  test('supprimé dans OsteoSoft : jamais recréé', async () => {
    const person = ['Supprimeici', 'Ada', '1980-02-21'];
    const w = week().set('s1', 0, '09:00', person);
    await w.sync();
    write('DELETE FROM appointments WHERE id = ?', linkOf('s1').appointment_id);
    assert.equal(linkOf('s1').appointment_id, null, 'le lien reste');
    const res = await w.sync();
    assert.deepEqual([kinds(res), res.counts.create], [['skipped'], 0]);
    const menu = await call('/api/appointments', { patientId: 1, startsAt: w.at(0, '09:00'), status: 'A confirmer', reason: 'Import Doctolib', doctolibRef: ref('s1') });
    assert.notEqual(menu.status, 201);
  });

  test('consultation ou facture liée : ni déplacé ni annulé', async () => {
    const w = week().set('l1', 0, '09:00', ['Lie', 'Consultation', '1980-02-22']).set('l2', 1, '09:00', ['Lie', 'Facture', '1980-02-23']);
    await w.sync();
    write('INSERT INTO consultations (patient_id, started_at, office_id) VALUES (?, ?, ?)', created('l1').patient_id, w.at(0, '09:05'), ctx.officeA);
    write("INSERT INTO invoices (patient_id, invoice_number, amount_cents, status, issued_at, due_at, notes_cipher, office_id) VALUES (?, 'T-1', 5000, 'payee', ?, ?, '', ?)",
      created('l2').patient_id, w.at(1, '09:30'), w.at(1, '09:30'), ctx.officeA);
    const res = await w.set('l1', 3, '09:00', ['Lie', 'Consultation', '1980-02-22']).set('l2', 1, '09:00', ['Lie', 'Facture', '1980-02-23'], 'deleted').sync();
    assert.deepEqual(res.entries.map((entry) => [entry.kind, /consultation ou une facture/.test(entry.reason)]), [['check', true], ['check', true]]);
    assert.deepEqual([created('l1').starts_at, created('l2').status], [w.at(0, '09:00'), 'A confirmer']);
  });

  test('créneau personnel, série et rendez-vous d\'OsteoSoft : jamais touchés ni signalés ; chevauchement créé et signalé', async () => {
    const w = week();
    const patientId = await addPatient('SERIE', 'Ugo', '1980-02-24');
    const serie = await addAppointment(patientId, w.at(0, '09:00'), { reason: 'Import Doctolib' });
    write("UPDATE appointments SET series_id = 'serie-test' WHERE id = ?", serie);
    const personal = await ctx.a.post('/api/appointments', { isPrivate: true, privateReason: 'Réunion', startsAt: w.at(1, '09:00'), status: 'A confirmer', reason: 'Réunion', officeId: ctx.officeA, calendarId: calendars.a });
    assert.equal(personal.status, 201, personal.raw);
    const before = read('SELECT * FROM appointments WHERE id IN (?, ?)', serie, personal.body.appointment.id);
    const res = await w.set('o1', 1, '09:10', ['Chevauche', 'Tom', '1980-02-25']).set('o2', 0, '09:00', ['Serie', 'Ugo', '1980-02-24'], 'deleted').sync();
    assert.deepEqual(kinds(res), ['create', 'check']);
    assert.deepEqual([res.entries[0].overlap, res.counts.overlap, res.missing], [true, 1, []]);
    assert.deepEqual(read('SELECT * FROM appointments WHERE id IN (?, ?)', serie, personal.body.appointment.id), before);
  });

  test('changement d\'heure et minuit en limite de période', async () => {
    // Passage à l'heure d'été le dimanche 25 mars 2035.
    const w = week({ from: '2035-03-19' });
    w.set('d1', 5, '09:00', ['Heure', 'Hiver', '1980-03-01']).set('d2', 6, '08:00', ['Heure', 'Ete', '1980-03-02']);
    w.set('d3', 0, '00:00', ['Minuit', 'Debut', '1980-03-03']);
    await w.sync();
    assert.deepEqual([created('d1').starts_at, created('d2').starts_at, created('d3').starts_at],
      ['2035-03-24T08:00:00.000Z', '2035-03-25T07:00:00.000Z', '2035-03-18T23:00:00.000Z']);
    // Minuit du lundi suivant (heure d'été) : hors de cette semaine, dans la suivante.
    const next = week({ from: '2035-03-26' }).set('d4', 0, '00:00', ['Minuit', 'Fin', '1980-03-04'], 'confirmed', { startsAt: '2035-03-25T22:00:00.000Z' });
    await next.sync();
    assert.deepEqual((await w.preview()).body.missing, []);
    next.remove('d4');
    assert.equal((await next.preview()).body.missing.length, 1);
    w.remove('d3');
    assert.deepEqual((await w.preview()).body.missing.map((row) => row.startsAt), ['2035-03-18T23:00:00.000Z']);
  });

  test('passé : une séance « terminée » ici et « confirmée » dans Doctolib n\'est pas signalée', async () => {
    const person = ['Passe', 'Iris', '1980-03-05'];
    const w = week({ from: '2020-01-06' }).set('t1', 0, '09:00', person);
    await w.sync();
    write("UPDATE appointments SET status = 'Termine' WHERE id = ?", linkOf('t1').appointment_id);
    assert.deepEqual(kinds(await w.sync()), ['same']);
    assert.deepEqual((await w.remove('t1').preview()).body.missing, [], 'plus à venir');
  });
});

describe('Agendas et droits', () => {
  test('sans agenda relié : la liste où choisir, limitée au cabinet du jeton', async () => {
    const list = await call('/api/integrations/doctolib/agenda/preview', { agendas: [] });
    assert.deepEqual([list.status, list.body.calendars?.map((row) => row.officeId)], [200, [ctx.officeA]]);
    const other = await week({ agendas: [{ id: '11', calendarId: calendars.b }] }).set('g1', 0, '09:00', ['Autre', 'Cabinet', '1980-01-15']).preview();
    assert.deepEqual([other.status, other.body.code], [409, 'CALENDAR_UNAVAILABLE']);
    const mixed = await week({ agendas: [{ id: '11', calendarId: calendars.a }, { id: '12', calendarId: calendars.a }] }).preview();
    assert.equal(mixed.status, 400, 'deux agendas Doctolib dans un même agenda OsteoSoft');
    const unknown = await week().set('g2', 0, '09:00', ['Autre', 'Agenda', '1980-01-15'], 'confirmed', { agendaId: '99' }).preview();
    assert.equal(unknown.status, 400, 'agenda non déclaré');
  });

  test('droits par action', async () => {
    const w = week().set('r1', 0, '09:00', ['Droits', 'Connu', '1980-03-06']);
    await w.sync();
    const as = async (name, permissions) => {
      const profile = (await ctx.admin.post('/api/access-profiles', { label: name })).body.profile;
      const allow = async (rights) => assert.equal((await ctx.admin.put(`/api/access-profiles/${profile.id}/rights`, { rights: buildAccessRightsForPermissions(rights) })).status, 204);
      await allow(PERMISSIONS);
      await createUser(ctx.admin, { username: name, password: PASSWORD_A, profileId: profile.id, officeIds: [ctx.officeA] });
      const client = createClient(server.baseUrl);
      await client.login(name, PASSWORD_A);
      const { token } = await issue(client, ctx.officeA, PASSWORD_A);
      await allow(permissions); // droits relus à chaque demande
      return token;
    };
    w.set('r1', 1, '09:00', ['Droits', 'Connu', '1980-03-06']).set('r2', 2, '09:00', ['Droits', 'Connu', '1980-03-06']).set('r3', 3, '09:00', ['Droits', 'Nouveau', '1980-03-07']);
    assert.deepEqual(kinds((await w.preview()).body), ['move', 'create', 'create']);
    assert.deepEqual(kinds((await w.preview(await as('sans-fiche', ['read-agenda', 'read-patient-list', 'read-patient-record', 'create-appointment', 'edit-appointment']))).body), ['move', 'create', 'check']);
    assert.deepEqual(kinds((await w.preview(await as('creer-seul', ['read-agenda', 'read-patient-list', 'read-patient-record', 'create-appointment', 'create-patient-record']))).body), ['check', 'create', 'create']);
    assert.deepEqual(kinds((await w.preview(await as('modifier-seul', ['read-agenda', 'read-patient-list', 'read-patient-record', 'edit-appointment']))).body), ['move', 'check', 'check']);
    assert.equal((await w.preview(await as('lecture', ['read-agenda', 'read-patient-list']))).status, 403);
  });

  test('réservé au jeton : session, jeton absent, révoqué ou expiré refusés ; jeton refusé ailleurs', async () => {
    const w = week();
    assert.equal((await ctx.a.post('/api/integrations/doctolib/agenda/preview', w.payload())).status, 401);
    assert.equal((await ctx.a.post('/api/integrations/doctolib/match', {})).status, 401);
    assert.equal((await w.preview('')).status, 401);
    const revoked = await issue(ctx.a, ctx.officeA, PASSWORD_A);
    assert.equal((await w.preview(revoked.token)).status, 200);
    await ctx.a.del(`/api/integrations/doctolib/tokens/${revoked.id}`);
    assert.equal((await w.preview(revoked.token)).status, 401);
    const expired = await issue(ctx.a, ctx.officeA, PASSWORD_A);
    write("UPDATE doctolib_integration_tokens SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", expired.id);
    assert.equal((await w.preview(expired.token)).status, 401);
    assert.equal((await w.preview(tokens.b)).status, 409, 'jeton d\'un autre cabinet');
    for (const [method, path] of [['GET', '/api/appointments'], ['GET', '/api/dashboard'], ['POST', '/api/appointments/series'], ['PATCH', '/api/appointments/1/cancel'], ['PATCH', '/api/appointments/1/reschedule'],
      ['GET', '/api/data-management/backup'], ['GET', '/api/audit-logs'], ['GET', '/api/patients/1'], ['GET', '/api/integrations/doctolib/tokens']]) {
      const res = await call(path, method === 'GET' ? undefined : {}, tokens.a, method);
      assert.ok([401, 403, 404].includes(res.status), `${method} ${path} : ${res.status}`);
      assert.equal(res.status === 404 && res.body !== undefined, false, `${path} répond au jeton`);
    }
  });
});

describe('Écriture', () => {
  test('situation changée depuis le résumé : rien n\'est écrit, nouveau résumé', async () => {
    const w = week().set('w1', 0, '09:00', ['Change', 'Entre', '1980-03-08']);
    const preview = await w.preview();
    await addPatient('CHANGE', 'Entre', '1980-03-08');
    const before = totals();
    const refused = await w.apply(preview.body.planId);
    assert.deepEqual([refused.status, refused.body.code, refused.body.counts.newPatients], [409, 'PLAN_CHANGED', 0]);
    assert.deepEqual(totals(), before);
    assert.equal((await w.apply(refused.body.planId)).status, 200);
    // Contenu différent de celui du résumé : refusé aussi.
    const other = await w.preview();
    assert.equal((await w.set('w2', 1, '09:00', ['Change', 'Ajout', '1980-03-09']).apply(other.body.planId)).status, 409);
    assert.equal((await w.apply(undefined)).status, 400);
  });

  test('envois simultanés : aucun doublon', async () => {
    const w = week().set('q1', 0, '09:00', ['Simultane', 'Un', '1980-03-10']).set('q2', 1, '09:00', ['Simultane', 'Deux', '1980-03-11']);
    const { body } = await w.preview();
    const before = totals();
    const results = await Promise.all([1, 2, 3, 4].map(() => w.apply(body.planId)));
    assert.deepEqual(results.map((res) => res.status).sort(), [200, 409, 409, 409]);
    const after = totals();
    assert.deepEqual([after.patients - before.patients, after.appointments - before.appointments, after.links - before.links], [2, 2, 2]);
  });

  test('tout ou rien : une erreur en cours de route n\'écrit rien', async () => {
    const w = week().set('z1', 0, '09:00', ['Rien', 'Un', '1980-03-12']).set('z2', 1, '09:00', ['Rien', 'Deux', '1980-03-13']);
    const { body } = await w.preview();
    write(`CREATE TRIGGER test_fail BEFORE INSERT ON appointments WHEN NEW.starts_at = '${w.at(1, '09:00')}' BEGIN SELECT RAISE(ABORT, 'panne de test'); END`);
    const before = totals();
    try {
      const failed = await w.apply(body.planId);
      assert.equal(failed.status, 500);
      assert.match(failed.body.message, /Rien n'a été écrit/);
      assert.deepEqual(totals(), before);
    } finally {
      write('DROP TRIGGER test_fail');
    }
    assert.equal((await w.apply(body.planId)).status, 200);
  });

  test('limites : 45 jours, 500 rendez-vous, taille ; formes refusées', async () => {
    assert.equal((await week({ from: '2036-01-07', days: 45 }).preview()).status, 200);
    const long = await week({ from: '2036-01-07', days: 46 }).preview();
    assert.deepEqual([long.status, /45 jours/.test(long.body.message)], [400, true]);
    const w = week({ from: '2036-03-03' });
    for (let i = 0; i < 500; i += 1) w.set(`many-${i}`, i % 7, `${String(8 + (i % 10)).padStart(2, '0')}:00`, [`Nombre${i}`, 'Test', '1980-03-14'], 'deleted');
    assert.equal((await w.preview()).status, 200);
    const many = await w.set('many-500', 0, '09:00', ['Nombre', 'Test'], 'deleted').preview();
    assert.deepEqual([many.status, /500 au plus/.test(many.body.message)], [400, true]);
    const huge = await week().preview(undefined, { filler: 'x'.repeat(1_100_000) });
    assert.equal(huge.status, 413);
    assert.equal((await week().set('f1', 0, '09:00', ['Forme', 'Test'], 'inconnu').preview()).status, 400);
    assert.equal((await week().set('f2', 0, '09:00', ['Forme', 'Test'], 'confirmed', { startsAt: '2035-01-01' }).preview()).status, 400);
    assert.equal((await week().set('f3', 20, '09:00', ['Forme', 'Test']).preview()).status, 400, 'hors période');
  });
});

describe('Absences de Doctolib', () => {
  const person = ['Surabsence', 'Rose', '1980-02-11'];
  const slotsOf = (id) => read(`SELECT a.* FROM doctolib_absence_slots s JOIN appointments a ON a.id = s.appointment_id WHERE s.doctolib_ref = ? ORDER BY a.starts_at`, ref(id));
  const titles = (rows) => [...new Set(rows.map((row) => decryptField(server.dataKey, row.private_label_cipher)))];
  const office = async () => (await ctx.admin.get('/api/offices')).body.offices.find((row) => row.id === ctx.officeA);
  const hideNotes = async (hideDoctolibAbsenceNotes) => {
    const r = await ctx.admin.put(`/api/offices/${ctx.officeA}`, { ...(await office()), hideDoctolibAbsenceNotes });
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.body.office.hideDoctolibAbsenceNotes, hideDoctolibAbsenceNotes);
  };
  /** Semaine avec des absences : absence(id, jour, début, fin, note, jour de fin). */
  function weekWithAbsences(options) {
    const w = week(options);
    const absences = new Map();
    const extra = (more = {}) => ({ absences: [...absences.values()], ...more });
    return Object.assign(Object.create(w), {
      absence(id, dayIndex, start, end, title = '', endDay = dayIndex) {
        absences.set(id, { ref: ref(id), agendaId: '11', startsAt: w.at(dayIndex, start), endsAt: w.at(endDay, end), title });
        return this;
      },
      forget(id) { absences.delete(id); return this; },
      extra,
      async sync(token, more) {
        const preview = await w.preview(token, extra(more));
        assert.equal(preview.status, 200, preview.raw);
        const applied = await w.apply(preview.body.planId, token, extra(more));
        assert.equal(applied.status, 200, applied.raw);
        assert.deepEqual(applied.body.absences, preview.body.absences);
        return applied.body.absences;
      }
    });
  }

  test('créée avec la note en titre, relancée sans changement, déplacée, renommée, puis retirée', async () => {
    const w = weekWithAbsences().absence('ab1', 0, '09:00', '12:00', '  Formation\n Rennes ').absence('ab2', 1, '14:00', '15:00');
    const first = await w.sync();
    assert.deepEqual([first.counts.create, first.entries.map((entry) => entry.kind)], [2, ['create', 'create']]);
    const slots = slotsOf('ab1');
    assert.deepEqual(slots.map((row) => row.starts_at), [w.at(0, '09:00'), w.at(0, '10:00'), w.at(0, '11:00')]);
    assert.deepEqual([slots.every((row) => row.is_private === 1 && row.local_calendar_id === calendars.a), new Set(slots.map((row) => row.absence_id)).size, titles(slots)], [true, 1, ['Formation Rennes']]);
    assert.ok(slots[0].absence_id);
    assert.deepEqual([titles(slotsOf('ab2')), slotsOf('ab2')[0].absence_id], [['Absence Doctolib'], null], 'note vide');
    assert.equal(JSON.stringify(first).includes('Formation'), false);

    const before = totals();
    assert.deepEqual((await w.sync()).counts, { create: 0, update: 0, remove: 0, same: 2, skipped: 0, check: 0, conflicts: 0 });
    assert.deepEqual(totals(), before);

    const moved = await w.absence('ab1', 2, '10:00', '12:00', 'Congrès').sync();
    assert.deepEqual([moved.counts.update, moved.counts.same], [1, 1]);
    assert.deepEqual([slotsOf('ab1').map((row) => row.starts_at), titles(slotsOf('ab1'))], [[w.at(2, '10:00'), w.at(2, '11:00')], ['Congrès']]);
    assert.equal((await w.absence('ab1', 2, '10:00', '12:00', 'Salon').sync()).counts.update, 1);
    assert.deepEqual(titles(slotsOf('ab1')), ['Salon']);

    const gone = await w.forget('ab1').sync();
    assert.deepEqual([gone.counts.remove, gone.removed.map((row) => [row.startsAt, row.endsAt])], [1, [[w.at(2, '10:00'), w.at(2, '12:00')]]]);
    assert.deepEqual([slotsOf('ab1').length, slotsOf('ab2').length], [0, 1]);
    assert.equal(read("SELECT metadata FROM audit_logs WHERE entity <> 'http_request'").some((row) => /Formation Rennes|Congrès|Salon/.test(row.metadata)), false, 'journal sans note');
  });

  test('sans le champ, ou lecture incomplète : rien n\'est retiré', async () => {
    const w = weekWithAbsences().absence('ab3', 0, '09:00', '11:00');
    await w.sync();
    assert.equal((await w.sync(undefined, { absences: undefined })), undefined);
    assert.equal(slotsOf('ab3').length, 2);
    assert.equal((await w.forget('ab3').sync(undefined, { absencesComplete: false })).counts.remove, 0);
    assert.equal(slotsOf('ab3').length, 2);
    assert.equal((await w.sync()).counts.remove, 1);
  });

  test('rendez-vous sur une absence : gardé et signalé ; créneaux faits à la main jamais touchés', async () => {
    const w = weekWithAbsences();
    const patientId = await addPatient('SURPLACE', 'Yann', '1970-02-03');
    const kept = await addAppointment(patientId, w.at(0, '10:00'));
    const byHand = await ctx.a.post('/api/appointments', { isPrivate: true, privateReason: 'Réunion', startsAt: w.at(0, '11:00'), status: 'A confirmer', reason: '', officeId: ctx.officeA, calendarId: calendars.a, localCalendarId: calendars.a });
    assert.equal(byHand.status, 201, byHand.raw);
    const done = await w.absence('ab4', 0, '09:00', '13:00', 'Dentiste').sync();
    assert.deepEqual([done.counts.create, done.counts.conflicts, done.entries[0].conflicts], [1, 1, [w.at(0, '10:00')]]);
    assert.deepEqual(slotsOf('ab4').map((row) => row.starts_at), [w.at(0, '09:00'), w.at(0, '12:00')]);

    // Un rendez-vous Doctolib arrive sur l'absence : le créneau lui laisse la place, sans faux chevauchement.
    w.set('sur1', 0, '12:00', person);
    const preview = await w.preview(undefined, w.extra());
    assert.deepEqual([preview.body.counts.overlap, preview.body.absences.counts.update, preview.body.absences.counts.conflicts], [0, 1, 2]);
    await w.sync();
    assert.deepEqual(slotsOf('ab4').map((row) => row.starts_at), [w.at(0, '09:00')]);
    // Annulé : l'horaire est de nouveau bloqué.
    w.set('sur1', 0, '12:00', person, 'deleted');
    await w.sync();
    assert.deepEqual(slotsOf('ab4').map((row) => row.starts_at), [w.at(0, '09:00'), w.at(0, '12:00')]);
    await w.forget('ab4').sync();
    assert.ok(appointment(kept) && appointment(byHand.body.appointment.id));
    assert.deepEqual([appointment(kept).status, titles([appointment(byHand.body.appointment.id)])], ['A confirmer', ['Réunion']]);
  });

  test('supprimé à la main dans OsteoSoft : pas recréé tant que l\'absence ne change pas', async () => {
    const w = weekWithAbsences().absence('ab5', 0, '09:00', '11:00');
    await w.sync();
    write('DELETE FROM appointments WHERE id = ?', slotsOf('ab5')[0].id);
    assert.equal((await w.sync()).counts.same, 1);
    assert.equal(slotsOf('ab5').length, 1);
  });

  test('vacances : horaires du cabinet, ni nuit ni jour fermé ; la semaine suivante reste quand seule la première est relue', async () => {
    const before = await office();
    const hours = [{ start: '09:00', end: '12:00' }, { start: '14:00', end: '18:00' }];
    const openingHours = { ...before.openingHours, monday: hours, tuesday: hours, wednesday: [], thursday: hours, friday: hours, saturday: [], sunday: [] };
    assert.equal((await ctx.admin.put(`/api/offices/${ctx.officeA}`, { ...before, openingHours })).status, 200);
    try {
      const w = weekWithAbsences({ from: '2034-01-09' }).absence('ab6', 3, '14:00', '00:00', 'Vacances', 9);
      await w.sync();
      const days = slotsOf('ab6').map((row) => row.starts_at);
      assert.deepEqual([days[0], days.at(-1), days.length], [w.at(3, '14:00'), w.at(4, '17:00'), 4 + 9]);
      const next = weekWithAbsences({ from: day(w.from, 7) });
      const absence = w.extra().absences;
      await next.sync(undefined, { absences: absence });
      assert.equal(slotsOf('ab6').length, 13 + 18);
      await w.sync();
      assert.equal(slotsOf('ab6').length, 31);
      // Raccourcie : ce qui dépasse part, même hors de la semaine affichée.
      await w.absence('ab6', 3, '14:00', '00:00', 'Vacances', 5).sync();
      assert.equal(slotsOf('ab6').length, 13);
      const closed = await w.absence('ab7', 2, '00:00', '00:00', '', 3).sync();
      assert.equal(closed.entries[1].kind, 'skipped');
    } finally {
      await ctx.admin.put(`/api/offices/${ctx.officeA}`, before);
    }
  });

  test('note masquée par le cabinet : l\'extension le sait, les titres repris sont remplacés tout de suite, la note reçue est ignorée', async () => {
    const w = weekWithAbsences().absence('ab8', 0, '09:00', '11:00', 'Rendez-vous médical');
    await w.sync();
    const list = () => call('/api/integrations/doctolib/agenda/preview', { agendas: [] });
    assert.deepEqual((await list()).body.calendars.map((row) => row.hideAbsenceNotes), [false]);
    await hideNotes(true);
    try {
      assert.deepEqual((await list()).body.calendars.map((row) => row.hideAbsenceNotes), [true]);
      assert.deepEqual(titles(slotsOf('ab8')), ['Absence Doctolib']);
      const { hideDoctolibAbsenceNotes: _hide, ...without } = await office();
      assert.equal((await ctx.admin.put(`/api/offices/${ctx.officeA}`, without)).body.office.hideDoctolibAbsenceNotes, true, 'sans le champ, inchangé');
      assert.equal((await w.sync()).counts.same, 1);
      assert.deepEqual(titles(slotsOf('ab8')), ['Absence Doctolib']);
    } finally {
      await hideNotes(false);
    }
    await w.sync();
    assert.deepEqual(titles(slotsOf('ab8')), ['Rendez-vous médical']);
  });

  test('situation changée depuis le résumé, droits et formes refusées', async () => {
    const w = weekWithAbsences().absence('ab9', 0, '09:00', '11:00');
    const preview = await w.preview(undefined, w.extra());
    await addAppointment(await addPatient('ENTRETEMPS', 'Ana', '1970-02-04'), w.at(0, '09:00'));
    const refused = await w.apply(preview.body.planId, undefined, w.extra());
    assert.deepEqual([refused.status, refused.body.code, slotsOf('ab9').length], [409, 'PLAN_CHANGED', 0]);
    const outside = { ...w.extra().absences[0], startsAt: w.at(20, '09:00'), endsAt: w.at(20, '10:00') };
    assert.equal((await w.preview(undefined, { absences: [outside] })).status, 400);
    assert.equal((await w.preview(undefined, { absences: [{ ...outside, endsAt: 'hier' }] })).status, 400);
    const reversed = await w.preview(undefined, { absences: [{ ...w.extra().absences[0], endsAt: w.at(0, '08:00') }] });
    assert.equal(reversed.body.absences.entries[0].kind, 'check');
    const twice = await w.preview(undefined, { absences: [...w.extra().absences, ...w.extra().absences] });
    assert.deepEqual(twice.body.absences.entries.map((entry) => entry.kind), ['create', 'skipped']);
  });

  test('absence bien plus longue que la période relue : seule la période est remplie, aux mêmes horaires', async () => {
    const w = weekWithAbsences().absence('ab10', 0, '00:00', '00:00', 'Congé long', 7);
    const { absences } = w.extra();
    const expected = await w.preview(undefined, { absences });
    const long = await w.preview(undefined, { absences: [{ ...absences[0], startsAt: '2001-01-01T00:00:00.000Z', endsAt: '2099-01-01T00:00:00.000Z' }] });
    assert.deepEqual(long.body.absences, expected.body.absences);
    await w.sync(undefined, { absences: [{ ...absences[0], startsAt: '2001-01-01T00:00:00.000Z', endsAt: '2099-01-01T00:00:00.000Z' }] });
    const slots = slotsOf('ab10').map((row) => row.starts_at);
    assert.ok(slots.length > 0 && slots.every((at) => at >= w.at(0, '00:00') && at < w.at(7, '00:00')));
  });
});

describe('Sauvegarde', () => {
  test('le lien est sauvegardé et restauré ; une ancienne sauvegarde sans lien se restaure', async () => {
    const w = week().set('b1', 0, '09:00', ['Sauve', 'Garde', '1980-03-15']);
    await w.sync();
    const backup = await downloadBackup(ctx.admin);
    const links = read('SELECT office_id, doctolib_ref, appointment_id, managed FROM doctolib_appointment_links ORDER BY id');
    assert.equal(backup.data.doctolibAppointmentLinks.length, links.length);
    const slots = read('SELECT calendar_id, doctolib_ref, slot_at, appointment_id FROM doctolib_absence_slots ORDER BY id');
    assert.ok(slots.length > 0);
    const { doctolibAppointmentLinks: _links, doctolibAbsenceSlots: _slots, ...old } = backup.data;
    // Sauvegarde d'avant le réglage de la note : les cabinets n'ont pas la colonne.
    old.offices = old.offices.map(({ hide_doctolib_absence_notes: _hide, ...office }) => office);
    for (const [data, expected] of [[backup.data, links], [old, []]]) {
      const target = await startTestServer({ ...MACHINE, dataKey: server.dataKey });
      try {
        const { client } = await setupCleanInstance(target.baseUrl);
        const restored = await client.post('/api/data-management/restore', { data, manifest: { ...backup.manifest, dataSha256: computeBackupDataSha256(data) } });
        assert.equal(restored.status, 200, restored.raw);
        const db = openTestDb(target);
        assert.deepEqual(db.prepare('SELECT office_id, doctolib_ref, appointment_id, managed FROM doctolib_appointment_links ORDER BY id').all(), expected);
        assert.deepEqual(db.prepare('SELECT calendar_id, doctolib_ref, slot_at, appointment_id FROM doctolib_absence_slots ORDER BY id').all(), expected.length > 0 ? slots : []);
        assert.ok(db.prepare('SELECT hide_doctolib_absence_notes AS hide FROM offices').all().every((row) => row.hide === 0));
        db.close();
      } finally {
        await target.stop();
      }
    }
  });

  test('trop de demandes : refus', async () => {
    let status = 200;
    for (let i = 0; i < 40 && status !== 429; i += 1) status = (await call('/api/integrations/doctolib/agenda/preview', { agendas: [] })).status;
    assert.equal(status, 429);
  });
});
