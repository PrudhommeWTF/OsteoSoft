// Premier créneau disponible : créneaux libres d'un cabinet, dans l'ordre, sur six mois au plus.
//
// « Libre » a la même définition que pour les rendez-vous récurrents : la lecture des rendez-vous qui
// occupent un agenda et le test de chevauchement viennent de appointment-series.mjs. Ici, chaque agenda
// est jugé seul. La grille est celle de la fenêtre « Nouveau rendez-vous » : depuis l'ouverture, une
// séance après l'autre, tant que la séance entière tient avant la fermeture.
//
// Les heures sont celles du cabinet (fuseau du processus, voir time-zone.mjs). Rien n'est écrit.

import { OFFICE_OPENING_DAY_KEYS } from './agenda.mjs';
import { localDateKey } from './time-zone.mjs';

export const SEARCH_MONTHS = 6;
const DAY_MS = 86_400_000;
/** Minutes depuis minuit, fin exclue. */
const MOMENTS = { morning: [0, 12 * 60], afternoon: [12 * 60, 17 * 60], evening: [17 * 60, 24 * 60] };

/** @typedef {{ startsAt: string, date: string, time: string, calendarId: number }} FreeSlot */

/** @param {string} time « HH:MM » */
const toMinutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/**
 * Débuts de séance d'une journée, en minutes depuis minuit.
 * @param {Array<{ start: string, end: string }>} ranges @param {number} durationMinutes
 */
export function sessionStartMinutes(ranges, durationMinutes) {
  const starts = new Set();
  for (const { start, end } of ranges) {
    for (let minute = toMinutes(start); minute + durationMinutes <= toMinutes(end); minute += durationMinutes) starts.add(minute);
  }
  return [...starts].sort((a, b) => a - b);
}

/** Dernier jour cherché : même jour six mois plus tard, ou la fin de ce mois s'il est plus court. @param {Date} first */
function lastSearchDay(first) {
  const month = first.getMonth() + SEARCH_MONTHS;
  const monthEnd = new Date(first.getFullYear(), month + 1, 0).getDate();
  return new Date(first.getFullYear(), month, Math.min(first.getDate(), monthEnd));
}

/**
 * @param {Pick<ReturnType<typeof import('./appointment-series.mjs').createAppointmentSeries>, 'readOfficeSchedule' | 'readBusy' | 'overlaps'>} deps
 */
export function createFreeSlots({ readOfficeSchedule, readBusy, overlaps }) {
  /**
   * @param {{ officeId: number, calendarIds: number[], from?: string | null, days?: number[], moment?: keyof typeof MOMENTS | null,
   *   notBefore?: string | null, limit: number }} search from : AAAA-MM-JJ ; days : 1 (lundi) à 7 (dimanche), vide = tous ;
   *   notBefore : instant avant lequel rien n'est proposé
   * @param {Date} [now]
   * @returns {{ slots: FreeSlot[], hasMore: boolean, until: string | null, reason: 'no-hours' | 'closed' | 'full' | null }}
   */
  function find({ officeId, calendarIds, from, days = [], moment, notBefore, limit }, now = new Date()) {
    const { openingHours, hasOpeningHours, durationMs } = readOfficeSchedule(officeId);
    if (!hasOpeningHours) return { slots: [], hasMore: false, until: null, reason: 'no-hours' };

    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const [year, month, date] = (from ?? localDateKey(now)).split('-').map(Number);
    const first = new Date(Math.max(new Date(year, month - 1, date).getTime(), today.getTime()));
    const last = lastSearchDay(first);
    const until = localDateKey(last);
    const [momentStart, momentEnd] = moment ? MOMENTS[moment] : [0, 24 * 60];
    const earliest = notBefore ? new Date(notBefore).getTime() : 0;
    // Une seule lecture pour toute la période.
    const busy = readBusy(first.getTime(), last.getTime() + DAY_MS, calendarIds);

    /** @type {FreeSlot[]} */
    const slots = [];
    let open = false;
    for (let day = first; day <= last; day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)) {
      const weekday = (day.getDay() + 6) % 7;
      if (days.length > 0 && !days.includes(weekday + 1)) continue;
      const nearby = busy.filter((row) => Math.abs(row.time - day.getTime()) < 2 * DAY_MS);
      for (const minute of sessionStartMinutes(openingHours[OFFICE_OPENING_DAY_KEYS[weekday]], durationMs / 60_000)) {
        if (minute < momentStart || minute >= momentEnd) continue;
        const start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minute);
        // Heure qui n'existe pas la nuit du passage à l'heure d'été.
        if (start.getHours() * 60 + start.getMinutes() !== minute) continue;
        if (start <= now || start.getTime() < earliest) continue;
        open = true;
        for (const calendarId of calendarIds) {
          if (nearby.some((row) => row.calendarId === calendarId && overlaps(row.time, start.getTime(), durationMs))) continue;
          if (slots.length === limit) return { slots, hasMore: true, until, reason: null };
          slots.push({
            startsAt: start.toISOString(),
            date: localDateKey(start),
            time: `${String(start.getHours()).padStart(2, '0')}:${String(start.getMinutes()).padStart(2, '0')}`,
            calendarId
          });
        }
      }
    }
    return { slots, hasMore: false, until, reason: slots.length > 0 ? null : open ? 'full' : 'closed' };
  }

  /** L'agenda est-il encore libre à cette heure ? Revérifié au moment de créer. @param {number} officeId @param {number} calendarId @param {string} startsAt */
  function isFree(officeId, calendarId, startsAt) {
    const time = new Date(startsAt).getTime();
    const { durationMs } = readOfficeSchedule(officeId);
    return !readBusy(time, time, [calendarId]).some((row) => overlaps(row.time, time, durationMs));
  }

  return { find, isFree };
}
