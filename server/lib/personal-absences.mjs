// Créneaux personnels : suppression définitive, et modification d'une absence d'un bloc.
//
// Un rendez-vous n'a pas de durée : une absence longue est une suite de créneaux personnels, un par
// séance. Ceux d'une même absence portent le même `absence_id` ; un créneau seul n'en a pas. Rien n'est
// jamais regroupé d'après l'heure ou l'intitulé : un créneau voisin, même de même nom, reste à part.
//
// Ce lien est distinct de `series_id` (répétition de semaine en semaine) : chaque jour d'une absence
// répétée est une absence.
//
// db est typé de façon lâche (any) : better-sqlite3 n'expose pas de types.

import crypto from 'node:crypto';

import { SeriesRefusal } from './appointment-series.mjs';
import { localDateKey } from './time-zone.mjs';

/** @typedef {any} Db */
/** @typedef {{ id: number, startsAt: string, status: string }} AbsenceSlot */

/** Une journée entière en séances de 15 minutes, la plus courte réglable. */
export const ABSENCE_MAX_SLOTS = 96;

const OFF = ['Annule', 'Annulé', 'Absent'];
/** Écart maximal, en secondes, entre deux créneaux enregistrés par la même validation (voir linkEarlierAbsences). */
const SAME_SUBMIT_SECONDS = 5;

/**
 * Un identifiant d'absence par jour qui compte plusieurs créneaux, null pour les autres.
 * @param {string[]} dates
 * @returns {Array<string | null>}
 */
export function absenceIdsByDay(dates) {
  const days = dates.map(localDateKey);
  /** @type {Map<string, string>} */
  const ids = new Map();
  return days.map((day) => {
    if (days.filter((other) => other === day).length < 2) return null;
    if (!ids.has(day)) ids.set(day, crypto.randomUUID());
    return ids.get(day) ?? null;
  });
}

/**
 * Reprise unique des absences enregistrées avant `absence_id`. L'écran envoyait leurs créneaux un par un,
 * à la suite : numéros consécutifs, heures croissantes le même jour, même intitulé, même agenda, à quelques
 * secondes d'écart. Personne ne remplit deux fois la fenêtre en si peu de temps. Au moindre doute, les
 * créneaux restent seuls. Les reprises WebOsteo, écrites en rafale, n'ont pas d'agenda propre : écartées.
 * @param {Db} db @param {(value: any) => string} decrypt
 * @returns {number} absences reliées
 */
export function linkEarlierAbsences(db, decrypt) {
  const rows = db.prepare(
    `SELECT id, starts_at, office_id, local_calendar_id, practitioner, private_label_cipher, unixepoch(created_at) AS created
     FROM appointments
     WHERE is_private = 1 AND series_id IS NULL AND absence_id IS NULL AND local_calendar_id IS NOT NULL
     ORDER BY id`
  ).all();
  const label = (/** @type {any} */ row) => { try { return decrypt(row.private_label_cipher); } catch { return null; } };
  const follows = (/** @type {any} */ a, /** @type {any} */ b) => b.id === a.id + 1
    && a.office_id === b.office_id && a.local_calendar_id === b.local_calendar_id && a.practitioner === b.practitioner
    && new Date(b.starts_at) > new Date(a.starts_at) && localDateKey(a.starts_at) === localDateKey(b.starts_at)
    && b.created >= a.created && b.created - a.created <= SAME_SUBMIT_SECONDS
    && label(a) !== null && label(a) === label(b);

  const update = db.prepare('UPDATE appointments SET absence_id = ? WHERE id = ?');
  let linked = 0;
  for (let first = 0; first < rows.length;) {
    let last = first;
    while (last + 1 < rows.length && follows(rows[last], rows[last + 1])) last += 1;
    if (last > first) {
      const absenceId = crypto.randomUUID();
      for (let index = first; index <= last; index += 1) update.run(absenceId, rows[index].id);
      linked += 1;
    }
    first = last + 1;
  }
  return linked;
}

/**
 * @param {Db} db
 * @param {{
 *   appointmentSeries: { readOfficeSchedule: (officeId: number | null) => { durationMs: number },
 *     readBusy: (from: number, to: number, calendarIds: number[], ignoredIds?: Set<number>) => Array<{ id: number, time: number }>,
 *     overlaps: (a: number, b: number, durationMs: number) => boolean },
 *   insertAppointment: (appointment: any) => { lastInsertRowid: number | bigint },
 *   encrypt: (value: string) => string, decrypt: (value: any) => string
 * }} deps
 */
export function createPersonalAbsences(db, { appointmentSeries, insertAppointment, encrypt, decrypt }) {
  /**
   * Créneaux de l'absence, ou ce créneau seul. Un créneau de la même absence passé à un autre jour n'en fait plus partie.
   * @param {any} anchor @returns {AbsenceSlot[]}
   */
  function members(anchor) {
    const rows = anchor.absence_id
      ? db.prepare(
        `SELECT id, starts_at, status FROM appointments
         WHERE absence_id = ? AND is_private = 1 AND office_id IS ? ORDER BY datetime(starts_at), id`
      ).all(anchor.absence_id, anchor.office_id)
        .filter((/** @type {any} */ row) => localDateKey(row.starts_at) === localDateKey(anchor.starts_at))
      : [anchor];
    return rows.map((/** @type {any} */ row) => ({ id: Number(row.id), startsAt: new Date(row.starts_at).toISOString(), status: String(row.status) }));
  }

  /** @param {any} anchor */
  function describe(anchor) {
    const slots = members(anchor);
    const { durationMs } = appointmentSeries.readOfficeSchedule(anchor.office_id);
    return {
      ids: slots.map((slot) => slot.id),
      startsAt: slots[0].startsAt,
      endsAt: new Date(new Date(slots[slots.length - 1].startsAt).getTime() + durationMs).toISOString(),
      label: decrypt(anchor.private_label_cipher)
    };
  }

  /**
   * Ce que donnerait l'absence sur cette plage. Un horaire occupé par un rendez-vous ou un autre créneau
   * n'est pas bloqué, et ce qui l'occupe n'est jamais touché. Un créneau déjà en place à la même heure le reste.
   * @param {any} anchor @param {number} calendarId @param {string} startsAt @param {string | null} endsAt fin exclue ; null : une séance
   */
  function plan(anchor, calendarId, startsAt, endsAt) {
    const { durationMs } = appointmentSeries.readOfficeSchedule(anchor.office_id);
    const start = new Date(startsAt).getTime();
    const end = endsAt ? new Date(endsAt).getTime() : start + durationMs;
    if (!(end > start)) throw new SeriesRefusal(400, { message: 'L\'heure de fin doit être après l\'heure de début.' });
    if (localDateKey(start) !== localDateKey(end - 1)) throw new SeriesRefusal(400, { message: 'Une absence tient dans une seule journée.' });
    const times = Array.from({ length: Math.min(Math.ceil((end - start) / durationMs), ABSENCE_MAX_SLOTS) }, (_, index) => start + index * durationMs);

    const slots = members(anchor);
    const busy = appointmentSeries.readBusy(start, end, [calendarId], new Set(slots.map((slot) => slot.id)));
    /** @type {AbsenceSlot[]} */
    const kept = [];
    /** @type {string[]} */
    const added = [];
    /** @type {Map<number, string>} */
    const conflicts = new Map();
    for (const time of times) {
      const inWay = busy.filter((row) => appointmentSeries.overlaps(row.time, time, durationMs));
      const existing = slots.find((slot) => new Date(slot.startsAt).getTime() === time && !kept.includes(slot));
      if (existing && (inWay.length === 0 || !OFF.includes(existing.status))) {
        kept.push(existing);
      } else if (inWay.length === 0) {
        added.push(new Date(time).toISOString());
      } else {
        for (const row of inWay) conflicts.set(row.id, new Date(row.time).toISOString());
      }
    }
    return {
      ids: slots.map((slot) => slot.id),
      count: kept.length + added.length,
      conflicts: [...conflicts].map(([id, at]) => ({ id, startsAt: at })).sort((a, b) => a.startsAt.localeCompare(b.startsAt)),
      kept, added
    };
  }

  /**
   * Enregistre ce que la personne a vu. À appeler dans une transaction.
   * @param {any} anchor @param {number} calendarId
   * @param {{ startsAt: string, endsAt: string | null, label: string, ids: number[], conflictIds: number[] }} change
   */
  function apply(anchor, calendarId, { startsAt, endsAt, label, ids, conflictIds }) {
    const planned = plan(anchor, calendarId, startsAt, endsAt);
    confirmIds(planned.ids, ids);
    if (planned.conflicts.some((conflict) => !conflictIds.includes(conflict.id))) {
      throw changed('Un horaire vient d\'être pris. Rien n\'a été modifié : vérifiez les horaires signalés, puis enregistrez à nouveau.');
    }
    if (planned.count === 0) throw new SeriesRefusal(409, { message: 'Tous les horaires de cette plage sont déjà pris. Rien n\'a été modifié.' });

    const absenceId = planned.count > 1 ? crypto.randomUUID() : null;
    const free = planned.ids.filter((id) => !planned.kept.some((slot) => slot.id === id));
    const write = db.prepare(
      `UPDATE appointments SET starts_at = ?, private_label_cipher = ?, absence_id = ?,
              status = CASE WHEN status IN ('Annule', 'Annulé', 'Absent') THEN 'A confirmer' ELSE status END
       WHERE id = ?`
    );
    // Un créneau garde son numéro quand il change d'heure : ce qui le désigne ailleurs (agenda du téléphone, Doctolib) le suit.
    for (const slot of planned.kept) write.run(slot.startsAt, encrypt(label), absenceId, slot.id);
    for (const at of planned.added) {
      const reused = free.shift();
      if (reused !== undefined) {
        write.run(at, encrypt(label), absenceId, reused);
      } else {
        insertAppointment({
          patientId: Number(anchor.patient_id), startsAt: at, status: 'A confirmer', reason: decrypt(anchor.reason_cipher),
          practitioner: String(anchor.practitioner ?? ''), calendarId, officeId: anchor.office_id,
          privateReason: label, seriesId: anchor.series_id, absenceId
        });
      }
    }
    remove(free);
    return { count: planned.count, removed: free.length };
  }

  /** @param {number[]} ids */
  function remove(ids) {
    const erase = db.prepare('DELETE FROM appointments WHERE id = ? AND is_private = 1');
    for (const id of ids) erase.run(id);
  }

  /** @param {string} message */
  const changed = (message) => new SeriesRefusal(409, { code: 'ABSENCE_CHANGED', message });

  /** Refus si l'absence n'est plus celle montrée à la personne. @param {number[]} actual @param {number[]} seen */
  function confirmIds(actual, seen) {
    if (actual.length !== new Set(seen).size || !actual.every((id) => seen.includes(id))) {
      throw changed('Cette absence a changé entre-temps. Rien n\'a été modifié : vérifiez, puis validez à nouveau.');
    }
  }

  return { members, describe, plan, apply, remove, confirmIds };
}
