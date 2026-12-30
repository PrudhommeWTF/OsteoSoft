// Rendez-vous récurrents : calcul des dates d'une série, contrôle des créneaux et modification groupée.
//
// Une série n'a pas de table : ses rendez-vous portent le même `series_id`. Chacun reste un
// rendez-vous ordinaire, qui se déplace, s'annule ou devient une consultation seul.
//
// Les dates se calculent en heure du cabinet (fuseau du processus, voir time-zone.mjs) : 9 h reste
// 9 h après un changement d'heure, quel que soit le fuseau de la machine.
//
// db est typé de façon lâche (any) : better-sqlite3 n'expose pas de types.

import { OFFICE_OPENING_DAY_KEYS } from './agenda.mjs';
import { normalizeOfficeDefaultSessionDurationMinutes, parseOfficeOpeningHours } from './office-settings.mjs';

export const SERIES_MAX_APPOINTMENTS = 52;
export const SERIES_MAX_WEEKS = 12;

/** @typedef {any} Db */
/** @typedef {{ startsAt: string, closed: boolean, conflictIds: number[], selected: boolean }} SeriesSlot */
/** @typedef {{ closed: boolean, conflictIds: number[] }} Acknowledgement ce que la personne a vu et accepté */
/** @typedef {{ officeId: number | null, calendarIds: number[] }} SeriesPlace cabinet et agendas visibles */

/** Refus d'une action sur une série : lancé dans la transaction, pour que rien ne soit écrit. */
export class SeriesRefusal extends Error {
  /** @param {number} status @param {Record<string, unknown>} body */
  constructor(status, body) {
    super(String(body.message ?? body.error ?? 'Série refusée'));
    this.status = status;
    this.body = body;
  }
}

/** @param {string} message */
const badRequest = (message) => new SeriesRefusal(400, { message });

/** Même heure affichée, `days` jours et `minutes` minutes plus loin. @param {Date} date @param {number} days */
function shiftLocal(date, days, minutes = 0) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, date.getHours(), date.getMinutes() + minutes);
}

/** Jours de calendrier entre deux dates, sans tenir compte de l'heure. @param {Date} from @param {Date} to */
function calendarDaysBetween(from, to) {
  return Math.round((Date.UTC(to.getFullYear(), to.getMonth(), to.getDate())
    - Date.UTC(from.getFullYear(), from.getMonth(), from.getDate())) / 86_400_000);
}

/**
 * Dates d'une série, dans l'ordre. `starts` : les créneaux du premier jour (plusieurs pour une absence
 * qui en couvre plusieurs). Fin par nombre de fois (`count`) ou à une date comprise (`until`).
 * @param {{ starts: string[], everyWeeks: number, count?: number | null, until?: string | null }} rule
 * @returns {string[]}
 */
export function buildSeriesDates({ starts, everyWeeks, count, until }) {
  const first = [...new Set(starts)].map((value) => new Date(value)).sort((a, b) => a.getTime() - b.getTime());
  if (first.some((date) => Number.isNaN(date.getTime())) || calendarDaysBetween(first[0], first[first.length - 1]) !== 0) {
    throw badRequest('Date de départ invalide.');
  }
  const lastDay = new Date(first[0].getFullYear() + 1, first[0].getMonth(), first[0].getDate());
  const maxDays = calendarDaysBetween(first[0], lastDay);
  const stepDays = everyWeeks * 7;

  let repeats;
  if (until) {
    const [year, month, day] = until.split('-').map(Number);
    const end = new Date(year, month - 1, day);
    if (end.getMonth() !== month - 1) throw badRequest('Date de fin invalide.');
    const days = calendarDaysBetween(first[0], end);
    if (days > maxDays) throw badRequest('Une série dure un an au plus. Choisissez une date de fin plus proche.');
    repeats = Math.floor(days / stepDays) + 1;
  } else {
    repeats = Number(count);
    if ((repeats - 1) * stepDays > maxDays) throw badRequest('Une série dure un an au plus. Réduisez le nombre de fois.');
  }
  if (!(repeats >= 2)) throw badRequest('Avec cette fin, le rendez-vous ne se répète pas. Choisissez une fin plus tardive.');
  if (repeats * first.length > SERIES_MAX_APPOINTMENTS) {
    throw badRequest(`Une série compte ${SERIES_MAX_APPOINTMENTS} rendez-vous au plus : celle-ci en demande ${repeats * first.length}.`
      + (first.length > 1 ? ` Avec ${first.length} créneaux par jour, elle peut se répéter ${Math.floor(SERIES_MAX_APPOINTMENTS / first.length)} fois.` : ''));
  }

  return Array.from({ length: repeats }, (_, index) => first.map((date) => shiftLocal(date, index * stepDays).toISOString())).flat();
}

/** La personne a-t-elle vu tout ce qui gêne ce créneau ? @param {SeriesSlot} slot @param {Acknowledgement | undefined} seen */
function isAcknowledged(slot, seen) {
  return (!slot.closed || seen?.closed === true) && slot.conflictIds.every((id) => seen?.conflictIds.includes(id));
}

/** « 06/01/2027 » à l'heure du cabinet. @param {string} iso */
export function formatSeriesDate(iso) {
  return new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(iso));
}

/**
 * @param {Db} db
 * @param {{ resolveAppointmentCalendarId: (row: any, calendars: any) => number | null, firstCalendarIdByOffice: () => any }} deps
 */
export function createAppointmentSeries(db, { resolveAppointmentCalendarId, firstCalendarIdByOffice }) {
  /** Horaires et durée de séance du cabinet. @param {number | null} officeId */
  function readOfficeSchedule(officeId) {
    /** @type {any} */
    const office = db.prepare('SELECT opening_hours_json, default_session_duration_minutes FROM offices WHERE id = ?').get(officeId);
    const openingHours = /** @type {Record<string, any[]>} */ (parseOfficeOpeningHours(office?.opening_hours_json));
    return {
      openingHours,
      hasOpeningHours: OFFICE_OPENING_DAY_KEYS.some((day) => openingHours[day].length > 0),
      durationMs: normalizeOfficeDefaultSessionDurationMinutes(office?.default_session_duration_minutes) * 60_000
    };
  }

  /** Deux séances de même durée se touchent-elles ? @param {number} a @param {number} b @param {number} durationMs */
  const overlaps = (a, b, durationMs) => Math.abs(a - b) < durationMs;

  /**
   * Rendez-vous et créneaux personnels qui occupent ces agendas autour de la période, en une lecture.
   * Un rendez-vous annulé ou manqué n'occupe rien.
   * @param {number} from @param {number} to @param {number[]} calendarIds @param {Set<number>} [ignoredIds]
   * @returns {Array<{ id: number, time: number, calendarId: number }>}
   */
  function readBusy(from, to, calendarIds, ignoredIds = new Set()) {
    // Marge de deux jours : starts_at peut porter un autre fuseau ; la comparaison exacte se fait ensuite.
    const day = (/** @type {number} */ time) => new Date(time).toISOString().slice(0, 10);
    const visible = new Set(calendarIds);
    const calendars = firstCalendarIdByOffice();
    return db.prepare(
      `SELECT a.id, a.starts_at, a.local_calendar_id, a.office_id, p.office_id AS patient_office_id
       FROM appointments a
       LEFT JOIN patients p ON p.id = a.patient_id
       WHERE a.starts_at >= ? AND a.starts_at < ?
         AND a.status NOT IN ('Annule', 'Annulé', 'Absent')
         AND (a.is_private = 1 OR (p.id IS NOT NULL AND p.is_deleted = 0))`
    ).all(day(from - 2 * 86_400_000), day(to + 2 * 86_400_000))
      .map((/** @type {any} */ row) => ({
        id: Number(row.id), time: new Date(row.starts_at).getTime(), calendarId: Number(resolveAppointmentCalendarId(row, calendars))
      }))
      .filter((/** @type {any} */ row) => !ignoredIds.has(row.id) && visible.has(row.calendarId));
  }

  /**
   * Signale, pour chaque date, le jour fermé et les rendez-vous qui occupent déjà le créneau dans les
   * agendas du cabinet que la personne voit.
   * @param {string[]} dates @param {SeriesPlace} place @param {Set<number>} [ignoredIds] rendez-vous en cours de déplacement
   * @returns {SeriesSlot[]}
   */
  function checkSlots(dates, { officeId, calendarIds }, ignoredIds = new Set()) {
    if (dates.length === 0) return [];
    const { openingHours, hasOpeningHours, durationMs } = readOfficeSchedule(officeId);
    const times = dates.map((date) => new Date(date).getTime());
    const busy = readBusy(Math.min(...times), Math.max(...times), calendarIds, ignoredIds);

    return dates.map((startsAt, index) => {
      // Aucun horaire réglé pour la semaine : on ne sait pas quand le cabinet est fermé, on ne signale rien.
      const closed = hasOpeningHours && openingHours[OFFICE_OPENING_DAY_KEYS[(new Date(startsAt).getDay() + 6) % 7]].length === 0;
      const conflictIds = busy.filter((row) => overlaps(row.time, times[index], durationMs)).map((row) => row.id);
      return { startsAt, closed, conflictIds, selected: !closed && conflictIds.length === 0 };
    });
  }

  /**
   * Dates à créer, revérifiées au moment d'écrire. Refus (409) avec l'aperçu à jour si un créneau choisi
   * est gêné par quelque chose que la personne n'avait pas vu.
   * @param {string[]} dates @param {SeriesPlace} place @param {Array<{ startsAt: string } & Acknowledgement>} chosen
   * @returns {string[]}
   */
  function confirmCreation(dates, place, chosen) {
    const seen = new Map(chosen.map((slot) => [new Date(slot.startsAt).toISOString(), slot]));
    if (seen.size === 0) throw badRequest('Cochez au moins une date.');
    if ([...seen.keys()].some((startsAt) => !dates.includes(startsAt))) throw badRequest('Une date choisie ne fait pas partie de la série.');
    const slots = checkSlots(dates, place).map((slot) => ({
      ...slot, selected: seen.has(slot.startsAt) && isAcknowledged(slot, seen.get(slot.startsAt))
    }));
    if (slots.filter((slot) => slot.selected).length !== seen.size) {
      throw new SeriesRefusal(409, {
        code: 'SERIES_CHANGED', occurrences: slots,
        message: 'Un créneau vient d\'être pris. Rien n\'a été créé : vérifiez les dates mises à jour, puis validez à nouveau.'
      });
    }
    return slots.filter((slot) => slot.selected).map((slot) => slot.startsAt);
  }

  /**
   * Rendez-vous de la série qu'une action groupée peut toucher, et nombre de ceux qu'elle laisse :
   * passés, terminés, absents, annulés ou liés à une consultation (rattachée, ou du même jour, comme à l'écran).
   * @param {{ series_id: string, office_id: number | null, starts_at: string }} anchor
   * @param {'following' | 'upcoming'} scope @param {Date} now
   */
  function findTargets(anchor, scope, now) {
    const from = scope === 'following' ? new Date(anchor.starts_at).getTime() : -Infinity;
    const rows = db.prepare(
      `SELECT a.id, a.starts_at, a.status,
              (a.consultation_id IS NOT NULL OR EXISTS (
                SELECT 1 FROM consultations c WHERE c.patient_id = a.patient_id AND date(c.started_at) = date(a.starts_at)
              )) AS has_consultation
       FROM appointments a
       WHERE a.series_id = ? AND a.office_id IS ?
       ORDER BY datetime(a.starts_at) ASC, a.id ASC`
    ).all(anchor.series_id, anchor.office_id)
      .filter((/** @type {any} */ row) => new Date(row.starts_at).getTime() >= from);
    const targets = rows
      .filter((/** @type {any} */ row) => new Date(row.starts_at) > now && ['A confirmer', 'En attente'].includes(row.status) && !row.has_consultation)
      .map((/** @type {any} */ row) => ({ id: Number(row.id), startsAt: String(row.starts_at) }));
    return { targets, kept: rows.length - targets.length };
  }

  /**
   * Déplacement groupé : chaque rendez-vous est décalé d'autant de jours et de minutes que celui d'où
   * part l'action. Sans `chosen`, propose les dates libres ; avec, vérifie le choix de la personne.
   * @param {any} anchor @param {'following' | 'upcoming'} scope @param {string} newStartsAt @param {SeriesPlace} place
   * @param {Date} now @param {Array<{ id: number } & Acknowledgement> | null} [chosen]
   */
  function planMove(anchor, scope, newStartsAt, place, now, chosen = null) {
    const from = new Date(anchor.starts_at);
    const to = new Date(newStartsAt);
    const days = calendarDaysBetween(from, to);
    const minutes = (to.getHours() * 60 + to.getMinutes()) - (from.getHours() * 60 + from.getMinutes());
    if (days === 0 && minutes === 0) throw badRequest('Choisissez une date ou une heure différente.');

    const { targets, kept } = findTargets(anchor, scope, now);
    const dates = targets.map((/** @type {any} */ target) => shiftLocal(new Date(target.startsAt), days, minutes).toISOString());
    const past = dates.findIndex((/** @type {string} */ date) => new Date(date) <= now);
    if (past >= 0) {
      throw badRequest(`Ce décalage placerait le rendez-vous du ${formatSeriesDate(targets[past].startsAt)} dans le passé. Choisissez une date plus tardive.`);
    }

    const seen = new Map((chosen ?? []).map((slot) => [slot.id, slot]));
    // Un rendez-vous laissé en place peut gêner un autre rendez-vous de la série : on recommence
    // jusqu'à ce que la sélection ne bouge plus (elle ne fait que diminuer).
    let moving = new Set(targets.map((/** @type {any} */ target) => target.id).filter((/** @type {number} */ id) => !chosen || seen.has(id)));
    /** @type {Array<SeriesSlot & { id: number, previousStartsAt: string }>} */
    let occurrences;
    for (;;) {
      occurrences = checkSlots(dates, place, moving).map((slot, index) => ({
        ...slot, id: targets[index].id, previousStartsAt: targets[index].startsAt,
        selected: moving.has(targets[index].id) && isAcknowledged(slot, seen.get(targets[index].id))
      }));
      const next = new Set(occurrences.filter((slot) => slot.selected).map((slot) => slot.id));
      if (next.size === moving.size) break;
      moving = next;
    }
    if (chosen && moving.size !== seen.size) {
      throw new SeriesRefusal(409, {
        code: 'SERIES_CHANGED', occurrences, kept,
        message: 'L\'agenda a changé, ou un créneau reste occupé par un rendez-vous non déplacé. Rien n\'a été modifié : vérifiez les dates mises à jour, puis validez à nouveau.'
      });
    }
    return { occurrences, kept };
  }

  /** @param {any} anchor @param {'following' | 'upcoming'} scope @param {Date} now @param {number[] | null} [expectedIds] rendez-vous annoncés à la personne */
  function planCancel(anchor, scope, now, expectedIds = null) {
    const { targets, kept } = findTargets(anchor, scope, now);
    const ids = targets.map((/** @type {any} */ target) => target.id);
    if (expectedIds && (new Set(expectedIds).size !== ids.length || !ids.every((/** @type {number} */ id) => expectedIds.includes(id)))) {
      throw new SeriesRefusal(409, {
        code: 'SERIES_CHANGED', ids, kept,
        message: 'La série a changé entre-temps. Rien n\'a été modifié : vérifiez le nombre de rendez-vous, puis validez à nouveau.'
      });
    }
    return { ids, kept };
  }

  return { checkSlots, confirmCreation, planMove, planCancel, readOfficeSchedule, readBusy, overlaps };
}
