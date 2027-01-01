// Absences de Doctolib, reprises en créneaux personnels par la mise à jour de l'agenda (doctolib-sync.mjs).
//
// Un rendez-vous d'OsteoSoft n'a pas de durée : une absence est une suite de créneaux, un par séance. Chaque
// créneau repris est noté ici avec l'horaire prévu (`slot_at`) et son rendez-vous. Seuls ces créneaux sont
// retirés ou renommés : ceux créés à la main ne sont jamais touchés, même au même horaire.
//
// Un horaire occupé par un rendez-vous n'est pas bloqué : le rendez-vous est gardé et signalé. Un créneau
// supprimé à la main n'est pas recréé, tant que l'absence couvre cet horaire dans Doctolib.
//
// Le titre est la note écrite dans Doctolib, sauf si le cabinet a choisi de la masquer.
//
// db est typé de façon lâche (any) : better-sqlite3 n'expose pas de types.

import crypto from 'node:crypto';

import { OFFICE_OPENING_DAY_KEYS } from './agenda.mjs';
import { localDateKey } from './time-zone.mjs';

export const SYNC_MAX_ABSENCES = 600;
export const ABSENCE_LABEL = 'Absence Doctolib';
const LABEL_MAX = 180;
/** Journée retenue pour une absence de jour entier, quand le cabinet n'a pas d'horaires. */
const DEFAULT_DAY = { start: '08:00', end: '20:00' };
const MINUTE_MS = 60_000;

const REASONS = {
  repeated: 'Cette absence figure deux fois dans Doctolib : une seule est reprise.',
  invalid: 'Les heures de cette absence ne sont pas lisibles.',
  full: 'Tous ses horaires sont déjà pris dans OsteoSoft.',
  closed: 'Le cabinet est fermé à ces horaires : rien à bloquer.',
  noCreate: 'Votre compte n\'a pas le droit de créer un créneau dans ce cabinet.',
  noEdit: 'Votre compte n\'a pas le droit de modifier un créneau dans ce cabinet.'
};

/** @typedef {any} Db */
/** @typedef {{ ref: string, agendaId: string, startsAt: string, endsAt: string, title?: string }} AbsenceItem */
/** @typedef {{ time: number, calendarId: number, patient: boolean }} Busy rendez-vous et créneaux actifs une fois la mise à jour appliquée, hors créneaux venus de Doctolib */
/**
 * @typedef {{ index: number, kind: 'create' | 'update' | 'same' | 'skipped' | 'check', reason?: string, conflicts: string[],
 *   calendarId: number, officeId: number, ref: string, label: string, add: string[], remove: number[], rename: number[] }} AbsenceEntry
 */

/** Titre d'un créneau : la note sur une ligne, à la longueur qu'accepte l'agenda. @param {unknown} note */
export const absenceLabel = (note) => String(note ?? '').replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX).trim() || ABSENCE_LABEL;

/**
 * @param {Db} db
 * @param {{ decrypt: (value: any) => string, encrypt: (value: string) => string, insertAppointment: (appointment: any) => any,
 *   readOfficeSchedule: (officeId: number) => { durationMs: number, openingHours: Record<string, any[]> },
 *   privatePatientId: (officeId: number) => number, hidesNotes: (officeId: number) => boolean }} deps
 */
export function createDoctolibAbsences(db, deps) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS doctolib_absence_slots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      office_id INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE,
      calendar_id INTEGER NOT NULL,
      doctolib_ref TEXT NOT NULL,
      slot_at TEXT NOT NULL,
      appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(calendar_id, doctolib_ref, slot_at)
    );
    CREATE INDEX IF NOT EXISTS idx_doctolib_absence_slots_appointment ON doctolib_absence_slots(appointment_id);
  `);

  /** Créneaux déjà repris de Doctolib dans ces agendas. @param {number[]} calendarIds */
  const readSlots = (calendarIds) => db.prepare(
    `SELECT s.id, s.calendar_id, s.doctolib_ref, s.slot_at, s.appointment_id, a.starts_at, a.private_label_cipher
     FROM doctolib_absence_slots s LEFT JOIN appointments a ON a.id = s.appointment_id AND a.is_private = 1
     WHERE s.calendar_id IN (SELECT value FROM json_each(?)) ORDER BY s.slot_at, s.id`
  ).all(JSON.stringify(calendarIds)).map((/** @type {any} */ row) => {
    let label = '';
    try { label = row.starts_at === null ? '' : deps.decrypt(row.private_label_cipher); } catch { /* titre illisible : réécrit */ }
    return {
      id: Number(row.id), key: `${row.calendar_id}|${row.doctolib_ref}`, calendarId: Number(row.calendar_id), at: new Date(row.slot_at).getTime(),
      appointmentId: row.starts_at === null ? null : Number(row.appointment_id), time: row.starts_at === null ? null : new Date(row.starts_at).getTime(), label
    };
  });

  /**
   * Horaires à bloquer, jour par jour. Une absence qui commence ou finit à minuit (jour entier, vacances) suit
   * les horaires du cabinet ce jour-là : la nuit et les jours de fermeture ne sont pas remplis de créneaux.
   * Seuls les jours de la période relue sont parcourus : une absence peut durer des mois.
   * @param {number} start @param {number} end @param {number} officeId @param {number} periodStart @param {number} periodEnd fin exclue
   */
  function slotTimes(start, end, officeId, periodStart, periodEnd) {
    const { durationMs, openingHours } = deps.readOfficeSchedule(officeId);
    const hasHours = OFFICE_OPENING_DAY_KEYS.some((key) => (openingHours[key] ?? []).length > 0);
    const times = [];
    for (let day = new Date(new Date(Math.max(start, periodStart)).setHours(0, 0, 0, 0)); day.getTime() < Math.min(end, periodEnd);) {
      const midnight = day.getTime();
      const next = new Date(day);
      next.setDate(next.getDate() + 1);
      const at = (/** @type {string} */ time) => new Date(midnight).setHours(Number(time.slice(0, 2)), Number(time.slice(3, 5)), 0, 0);
      const ranges = hasHours ? openingHours[OFFICE_OPENING_DAY_KEYS[(day.getDay() + 6) % 7]] ?? [] : [DEFAULT_DAY];
      const wholeStart = start <= midnight;
      const wholeEnd = end >= next.getTime() - MINUTE_MS;
      const open = ranges.length === 0 ? null
        : { start: Math.min(...ranges.map((range) => at(range.start))), end: Math.max(...ranges.map((range) => at(range.end))) };
      if (open || !(wholeStart || wholeEnd)) {
        const from = wholeStart && open ? open.start : Math.max(start, midnight);
        const to = wholeEnd && open ? open.end : Math.min(end, next.getTime());
        for (let time = from; time < to; time += durationMs) times.push(time);
      }
      day = next;
    }
    return times;
  }

  /** Créneaux repris de Doctolib dans ces agendas : la mise à jour ne les compte pas comme occupés. @param {number[]} calendarIds */
  const managedIds = (calendarIds) => new Set(readSlots(calendarIds).map((/** @type {any} */ slot) => slot.appointmentId).filter((/** @type {any} */ id) => id !== null));

  /**
   * @param {{ start: number, end: number, absences: AbsenceItem[], complete: boolean, busy: Busy[],
   *   calendarOf: Map<string, { id: number, officeId: number }>, can: (permission: string, officeId: number) => boolean }} request
   */
  function plan({ start, end, absences, complete, busy, calendarOf, can }) {
    const calendars = [...calendarOf.values()];
    const slots = readSlots(calendars.map((calendar) => calendar.id));
    const inPeriod = (/** @type {number} */ time) => time >= start && time < end;
    const duration = new Map(calendars.map((calendar) => [calendar.id, deps.readOfficeSchedule(calendar.officeId).durationMs]));
    const touches = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ calendarId) => Math.abs(a - b) < Number(duration.get(calendarId));

    /** @type {AbsenceEntry[]} */
    const entries = [];
    const seen = new Set();
    /** Horaires tenus par une absence une fois la mise à jour appliquée. @type {Array<{ time: number, calendarId: number }>} */
    const held = [];
    /** @type {Array<{ entry: AbsenceEntry, times: number[], known: any[] }>} */
    const open = [];

    // D'abord ce qui reste et ce qui part, pour toutes les absences ; les ajouts ensuite, sur ce qui est libre.
    absences.forEach((item, index) => {
      const calendar = /** @type {{ id: number, officeId: number }} */ (calendarOf.get(item.agendaId));
      const from = new Date(item.startsAt).getTime();
      const to = new Date(item.endsAt).getTime();
      const key = `${calendar.id}|${item.ref}`;
      /** @type {AbsenceEntry} */
      const entry = {
        index, kind: 'same', conflicts: [], calendarId: calendar.id, officeId: calendar.officeId, ref: item.ref,
        label: deps.hidesNotes(calendar.officeId) ? ABSENCE_LABEL : absenceLabel(item.title), add: [], remove: [], rename: []
      };
      entries.push(entry);
      if (seen.has(key)) return void Object.assign(entry, { kind: 'skipped', reason: REASONS.repeated });
      seen.add(key);
      if (!(to > from)) return void Object.assign(entry, { kind: 'check', reason: REASONS.invalid });

      const patients = busy.filter((other) => other.patient && other.calendarId === calendar.id);
      entry.conflicts = [...new Set(patients.filter((other) => inPeriod(other.time) && other.time < to && other.time + Number(duration.get(calendar.id)) > from)
        .map((other) => new Date(other.time).toISOString()))].sort();

      const times = slotTimes(from, to, calendar.officeId, start, end);
      const known = slots.filter((/** @type {any} */ slot) => slot.key === key);
      for (const slot of known) {
        // Hors de la période affichée, on ne sait que les heures de l'absence : un créneau qu'elle couvre reste.
        const wanted = inPeriod(slot.at) ? times.includes(slot.at) : slot.at >= from && slot.at < to;
        const taken = slot.time !== null && patients.some((other) => touches(other.time, slot.time, calendar.id));
        if (!wanted || taken) {
          entry.remove.push(slot.id);
        } else if (slot.time !== null) {
          held.push({ time: slot.time, calendarId: calendar.id });
          if (slot.label !== entry.label) entry.rename.push(slot.id);
        }
      }
      open.push({ entry, times: times.filter(inPeriod), known });
    });

    // Repris de Doctolib, dans la période relue, mais que Doctolib ne donne plus.
    /** @type {Map<string, any>} */
    const gone = new Map();
    for (const slot of slots) {
      if (seen.has(slot.key) || !complete) {
        // Lecture incomplète : gardé tel quel, et toujours occupé.
        if (!seen.has(slot.key) && slot.time !== null) held.push({ time: slot.time, calendarId: slot.calendarId });
        continue;
      }
      if (!inPeriod(slot.at)) continue;
      const calendar = calendars.find((candidate) => candidate.id === slot.calendarId);
      const absence = gone.get(slot.key) ?? { calendarId: slot.calendarId, officeId: calendar?.officeId, remove: [], times: [] };
      absence.remove.push(slot.id);
      if (slot.time !== null) absence.times.push(slot.time);
      gone.set(slot.key, absence);
    }
    const removed = [...gone.values()].map((absence) => {
      const allowed = can('edit-appointment', absence.officeId);
      if (!allowed) for (const time of absence.times) held.push({ time, calendarId: absence.calendarId });
      return {
        remove: absence.remove, visible: absence.times.length > 0, allowed, reason: allowed ? undefined : REASONS.noEdit,
        startsAt: absence.times.length > 0 ? new Date(Math.min(...absence.times)).toISOString() : null,
        endsAt: absence.times.length > 0 ? new Date(Math.max(...absence.times) + Number(duration.get(absence.calendarId))).toISOString() : null
      };
    });

    for (const { entry, times, known } of open) {
      const taken = (/** @type {number} */ time) => [...busy, ...held].some((other) => other.calendarId === entry.calendarId && touches(other.time, time, entry.calendarId));
      for (const time of times) {
        if (known.some((slot) => slot.at === time && !entry.remove.includes(slot.id)) || taken(time)) continue;
        entry.add.push(new Date(time).toISOString());
        held.push({ time, calendarId: entry.calendarId });
      }
      const changes = entry.add.length + entry.remove.length + entry.rename.length;
      if (known.length === 0 && changes === 0) {
        if (times.length > 0) Object.assign(entry, { kind: 'skipped', reason: REASONS.full });
        else Object.assign(entry, { kind: 'skipped', reason: REASONS.closed });
      } else if (changes > 0) {
        entry.kind = known.length === 0 ? 'create' : 'update';
        const refused = entry.add.length > 0 && !can('create-appointment', entry.officeId) ? REASONS.noCreate
          : entry.kind === 'update' && !can('edit-appointment', entry.officeId) ? REASONS.noEdit : undefined;
        if (refused) Object.assign(entry, { kind: 'check', reason: refused, add: [], remove: [], rename: [] });
      }
    }

    const count = (/** @type {string} */ kind) => entries.filter((entry) => entry.kind === kind).length;
    return {
      entries, removed,
      counts: {
        create: count('create'), update: count('update'), remove: removed.filter((absence) => absence.allowed && absence.visible).length,
        same: count('same'), skipped: count('skipped'), check: count('check') + removed.filter((absence) => !absence.allowed && absence.visible).length,
        conflicts: new Set(entries.flatMap((entry) => entry.conflicts.map((at) => `${entry.calendarId}|${at}`))).size
      }
    };
  }

  /** Enregistre ce que la personne a vu. À appeler dans la transaction de la mise à jour. @param {ReturnType<typeof plan>} planned */
  function apply({ entries, removed }) {
    const removeSlots = (/** @type {number[]} */ ids) => {
      for (const id of ids) {
        db.prepare('DELETE FROM appointments WHERE is_private = 1 AND id = (SELECT appointment_id FROM doctolib_absence_slots WHERE id = ?)').run(id);
        db.prepare('DELETE FROM doctolib_absence_slots WHERE id = ?').run(id);
      }
    };
    removed.filter((absence) => absence.allowed).forEach((absence) => removeSlots(absence.remove));
    entries.forEach((entry) => removeSlots(entry.remove));
    for (const entry of entries) {
      for (const id of entry.rename) {
        db.prepare('UPDATE appointments SET private_label_cipher = ? WHERE is_private = 1 AND id = (SELECT appointment_id FROM doctolib_absence_slots WHERE id = ?)')
          .run(deps.encrypt(entry.label), id);
      }
      for (const startsAt of entry.add) {
        const inserted = deps.insertAppointment({
          patientId: deps.privatePatientId(entry.officeId), startsAt, status: 'A confirmer', reason: '', practitioner: '',
          calendarId: entry.calendarId, officeId: entry.officeId, privateReason: entry.label
        });
        db.prepare('INSERT INTO doctolib_absence_slots (office_id, calendar_id, doctolib_ref, slot_at, appointment_id) VALUES (?, ?, ?, ?, ?)')
          .run(entry.officeId, entry.calendarId, entry.ref, startsAt, Number(inserted.lastInsertRowid));
      }
      if (entry.add.length > 0) linkByDay(entry);
    }
  }

  /** Les créneaux d'un même jour forment une absence, modifiable d'un bloc dans l'agenda. @param {AbsenceEntry} entry */
  function linkByDay({ calendarId, ref }) {
    /** @type {Map<string, any[]>} */
    const days = new Map();
    for (const row of db.prepare(
      `SELECT a.id, a.starts_at, a.absence_id FROM doctolib_absence_slots s JOIN appointments a ON a.id = s.appointment_id
       WHERE s.calendar_id = ? AND s.doctolib_ref = ?`
    ).all(calendarId, ref)) {
      const day = localDateKey(row.starts_at);
      days.set(day, [...(days.get(day) ?? []), row]);
    }
    for (const rows of days.values()) {
      if (rows.length < 2) continue;
      const absenceId = rows.find((row) => row.absence_id)?.absence_id ?? crypto.randomUUID();
      for (const row of rows) if (row.absence_id !== absenceId) db.prepare('UPDATE appointments SET absence_id = ? WHERE id = ?').run(absenceId, row.id);
    }
  }

  /** Note masquée par le cabinet : les titres déjà repris de Doctolib sont remplacés, toutes périodes confondues. @param {number} officeId */
  function hideNotes(officeId) {
    const rows = db.prepare(
      'SELECT a.id FROM doctolib_absence_slots s JOIN appointments a ON a.id = s.appointment_id WHERE s.office_id = ? AND a.is_private = 1'
    ).all(officeId);
    for (const row of rows) db.prepare('UPDATE appointments SET private_label_cipher = ? WHERE id = ?').run(deps.encrypt(ABSENCE_LABEL), row.id);
    return rows.length;
  }

  return { plan, apply, managedIds, hideNotes };
}
