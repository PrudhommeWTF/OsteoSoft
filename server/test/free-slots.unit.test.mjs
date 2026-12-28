// Créneaux libres : calcul seul, avec une horloge fixée (heure déjà passée, changements d'heure, limite
// de six mois). Heures de Paris, comme dans le serveur. Données entièrement fictives.

process.env.TZ = 'Europe/Paris';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createAppointmentSeries } from '../lib/appointment-series.mjs';
import { createFreeSlots } from '../lib/free-slots.mjs';

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const everyDay = (...ranges) => Object.fromEntries(DAYS.map((day) => [day, ranges.map(([start, end]) => ({ start, end }))]));

/** Cabinet 1, agendas 10 et 11. */
function setup({ hours = everyDay(['09:00', '12:00'], ['14:00', '18:00']), duration = 60 } = {}) {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE offices (id INTEGER, opening_hours_json TEXT, default_session_duration_minutes INTEGER);
    CREATE TABLE patients (id INTEGER, office_id INTEGER, is_deleted INTEGER);
    CREATE TABLE appointments (id INTEGER PRIMARY KEY, patient_id INTEGER, office_id INTEGER, starts_at TEXT, status TEXT, is_private INTEGER, local_calendar_id INTEGER);
    INSERT INTO patients VALUES (1, 1, 0), (2, 1, 1);`);
  db.prepare('INSERT INTO offices VALUES (1, ?, ?)').run(JSON.stringify(hours), duration);
  let reads = 0;
  const counted = { prepare: (sql) => { if (/FROM appointments/.test(sql)) reads += 1; return db.prepare(sql); } };
  const series = createAppointmentSeries(counted, { resolveAppointmentCalendarId: (row) => row.local_calendar_id, firstCalendarIdByOffice: () => new Map() });
  const slots = createFreeSlots(series);
  return {
    book: (local, { calendar = 10, status = 'A confirmer', isPrivate = 0, patient = 1 } = {}) => db
      .prepare('INSERT INTO appointments (patient_id, office_id, starts_at, status, is_private, local_calendar_id) VALUES (?, 1, ?, ?, ?, ?)')
      .run(isPrivate ? null : patient, new Date(local).toISOString(), status, isPrivate, calendar),
    find: (search = {}, now = '2027-01-04T07:00') => {
      const result = slots.find({ officeId: 1, calendarIds: [10], limit: 5, ...search }, new Date(now));
      return { ...result, times: result.slots.map((slot) => `${slot.date} ${slot.time}`) };
    },
    isFree: (local, calendar = 10) => slots.isFree(1, calendar, new Date(local).toISOString()),
    reads: () => reads
  };
}

test('agenda vide : depuis l\'ouverture, une séance après l\'autre, pause de midi respectée', () => {
  const { find } = setup();
  const found = find({ limit: 8 });
  assert.deepEqual(found.times, ['09:00', '10:00', '11:00', '14:00', '15:00', '16:00', '17:00'].map((time) => `2027-01-04 ${time}`).concat('2027-01-05 09:00'));
  assert.equal(found.hasMore, true);
  assert.equal(found.slots[0].startsAt, '2027-01-04T08:00:00.000Z');
});

test('une séance qui déborderait sur la pause ou la fermeture n\'est jamais proposée', () => {
  const { find } = setup({ hours: everyDay(['09:00', '12:00'], ['14:00', '15:30']), duration: 45 });
  assert.deepEqual(find({ limit: 6 }).times.map((time) => time.slice(11)), ['09:00', '09:45', '10:30', '11:15', '14:00', '14:45']);
  const long = setup({ hours: everyDay(['09:00', '10:00']), duration: 90 });
  assert.equal(long.find().reason, 'closed');
});

test('occupé : rendez-vous, créneau personnel, hors grille ; libéré : annulé, absent, patient supprimé', () => {
  const { book, find, isFree } = setup();
  book('2027-01-04T09:00');
  book('2027-01-04T10:00', { isPrivate: 1 });
  book('2027-01-04T14:30'); // hors grille : touche 14 h et 15 h
  book('2027-01-04T11:00', { status: 'Annule' });
  book('2027-01-04T16:00', { status: 'Absent' });
  book('2027-01-04T17:00', { patient: 2 });
  assert.deepEqual(find({ limit: 3 }).times, ['2027-01-04 11:00', '2027-01-04 16:00', '2027-01-04 17:00']);
  // La revérification à la création suit la même règle.
  for (const [time, free] of [['09:00', false], ['10:00', false], ['11:00', true], ['14:00', false], ['15:00', false], ['16:00', true]]) {
    assert.equal(isFree(`2027-01-04T${time}`), free, time);
  }
});

test('deux agendas : l\'un pris n\'empêche pas l\'autre à la même heure', () => {
  const { book, find } = setup();
  book('2027-01-04T09:00');
  const both = find({ calendarIds: [10, 11], limit: 3 });
  assert.deepEqual(both.slots.map((slot) => [slot.time, slot.calendarId]), [['09:00', 11], ['10:00', 10], ['10:00', 11]]);
  assert.deepEqual(find({ limit: 1 }).times, ['2027-01-04 10:00']);
});

test('jamais un créneau déjà commencé, ni un jour passé', () => {
  const { find } = setup();
  assert.deepEqual(find({ limit: 1 }, '2027-01-04T10:00').times, ['2027-01-04 11:00']);
  assert.deepEqual(find({ limit: 1 }, '2027-01-04T17:30').times, ['2027-01-05 09:00']);
  assert.deepEqual(find({ from: '2020-01-01', limit: 1 }).times, ['2027-01-04 09:00']);
});

test('filtres : date de départ, jours, moment, et « pas avant »', () => {
  const { find } = setup({ hours: everyDay(['09:00', '12:00'], ['13:00', '20:00']) });
  assert.deepEqual(find({ from: '2027-01-20', limit: 1 }).times, ['2027-01-20 09:00']);
  assert.deepEqual(find({ days: [3, 7], limit: 11 }).times.map((time) => time.slice(0, 10)).filter((day, i, all) => all.indexOf(day) === i), ['2027-01-06', '2027-01-10']);
  const moments = (moment) => find({ moment, days: [1], limit: 20 }).times.filter((time) => time.startsWith('2027-01-04')).map((time) => time.slice(11));
  assert.deepEqual(moments('morning'), ['09:00', '10:00', '11:00']);
  assert.deepEqual(moments('afternoon'), ['13:00', '14:00', '15:00', '16:00']);
  assert.deepEqual(moments('evening'), ['17:00', '18:00', '19:00']);
  assert.deepEqual(find({ notBefore: new Date('2027-01-05T11:00').toISOString(), limit: 1 }).times, ['2027-01-05 11:00']);
});

test('jour fermé sauté ; aucun jour ouvert avec ces filtres ; aucun horaire réglé', () => {
  const { find } = setup({ hours: { ...everyDay(), tuesday: [{ start: '09:00', end: '10:00' }] } });
  assert.deepEqual(find({ limit: 2 }).times, ['2027-01-05 09:00', '2027-01-12 09:00']);
  assert.equal(find({ days: [1] }).reason, 'closed');
  assert.deepEqual({ ...setup({ hours: everyDay() }).find() }, { slots: [], hasMore: false, until: null, reason: 'no-hours', times: [] });
});

test('limite de six mois, dite dans la réponse ; tout est pris', () => {
  const { find, book } = setup({ hours: { ...everyDay(), monday: [{ start: '09:00', end: '10:00' }] } });
  const all = find({ limit: 200 });
  assert.equal(all.until, '2027-07-04');
  assert.equal(all.hasMore, false);
  assert.equal(all.times.at(-1), '2027-06-28 09:00');
  // Fin de mois plus court : 31 août + 6 mois = 29 février 2028.
  assert.equal(find({ from: '2027-08-31' }).until, '2028-02-29');
  for (const slot of all.slots) book(slot.startsAt);
  const full = find();
  assert.deepEqual([full.slots.length, full.reason, full.until], [0, 'full', '2027-07-04']);
});

test('changements d\'heure : l\'heure du cabinet reste juste, et une heure inexistante n\'est pas proposée', () => {
  const { find, book } = setup({ hours: everyDay(['01:00', '05:00']) });
  const day = (date) => find({ from: date, limit: 20 }).slots.filter((slot) => slot.date === date);
  // 28 mars 2027 : 2 h devient 3 h. 31 octobre 2027 : 3 h redevient 2 h.
  assert.deepEqual(day('2027-03-28').map((slot) => slot.time), ['01:00', '03:00', '04:00']);
  assert.equal(day('2027-03-28')[1].startsAt, '2027-03-28T01:00:00.000Z');
  assert.deepEqual(day('2027-10-31').map((slot) => slot.time), ['01:00', '02:00', '03:00', '04:00']);
  book('2027-03-29T03:00');
  assert.deepEqual(day('2027-03-29').map((slot) => slot.time), ['01:00', '02:00', '04:00']);
  const office = setup();
  assert.deepEqual(['2027-03-26', '2027-03-29', '2027-10-29', '2027-11-01'].map((from) => office.find({ from, limit: 1 }).slots[0].startsAt.slice(11, 16)),
    ['08:00', '07:00', '07:00', '08:00']);
});

test('une seule lecture des rendez-vous, même sur six mois et un gros agenda', () => {
  const { find, book, reads } = setup();
  for (let day = 0; day < 180; day += 1) {
    for (const hour of [9, 10, 11, 14, 15, 16, 17]) book(new Date(2027, 0, 4 + day, hour));
  }
  const startedAt = Date.now();
  assert.deepEqual(find().times[0], '2027-07-03 09:00');
  assert.equal(reads(), 1);
  assert.ok(Date.now() - startedAt < 1000);
});
