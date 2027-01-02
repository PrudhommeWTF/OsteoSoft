// Mise à jour de l'agenda OsteoSoft depuis l'agenda affiché dans Doctolib (extension navigateur).
//
// L'extension envoie les rendez-vous de la période affichée ; ce module compare avec OsteoSoft et décide.
// Le résumé (plan) n'écrit rien. L'application recalcule le même plan dans sa transaction : s'il diffère
// de celui que la personne a confirmé, rien n'est écrit. Sens unique : rien ne repart vers Doctolib.
//
// Un lien garde l'empreinte SHA-256 de l'identifiant Doctolib, calculée par l'extension : l'identifiant
// lui-même n'arrive jamais ici. `managed` = rendez-vous venu de Doctolib ; un rendez-vous créé dans
// OsteoSoft peut être relié (pour ne pas être doublé), mais il n'est jamais modifié.
//
// Une séance garde l'heure où la consultation a commencé (09:22 pour un rendez-vous de 09:00) : à défaut du
// même instant, un rendez-vous d'OsteoSoft du même patient, le même jour, est reconnu et garde son heure.
//
// Dans le doute, rien n'est écrit : le cas est « à vérifier » (check).
//
// db est typé de façon lâche (any) : better-sqlite3 n'expose pas de types.

import crypto from 'node:crypto';
import { createDoctolibAbsences } from './doctolib-absences.mjs';
import { fold } from './patient-search.mjs';

export const SYNC_MAX_DAYS = 45;
export const SYNC_MAX_APPOINTMENTS = 500;
/** Motif posé par l'extension : reconnaît aussi les rendez-vous repris avant l'existence des liens. */
export const DOCTOLIB_REASON = 'Import Doctolib';

const DAY_MS = 86_400_000;
/**
 * Statut Doctolib → statut OsteoSoft. Doctolib nomme no_show « unexcused » et no_show_but_ok « excused » : le
 * second est une absence excusée (attendanceDetail).
 * @type {Record<string, string>}
 */
const TARGET_STATUS = { confirmed: 'A confirmer', done: 'Termine', no_show: 'Absent', no_show_but_ok: 'Absent', deleted: 'Annule' };
export const DOCTOLIB_STATUSES = /** @type {[string, ...string[]]} */ (Object.keys(TARGET_STATUS));
const sameDay = (/** @type {number} */ a, /** @type {number} */ b) => new Date(a).toDateString() === new Date(b).toDateString();
const isOff = (/** @type {string} */ status) => ['Annule', 'Annulé', 'Absent'].includes(status);

const REASONS = {
  several: 'Plusieurs fiches OsteoSoft correspondent à ce patient.',
  hidden: 'Une fiche à ce nom existe déjà dans OsteoSoft, mais vous n\'y avez pas accès.',
  birthDate: 'Une fiche à ce nom existe déjà, mais une date de naissance manque ou est imprécise : impossible de savoir si c\'est la même personne.',
  swapped: 'Une fiche existe avec le nom et le prénom inversés, mais la date de naissance manque ou est imprécise : impossible de savoir si c\'est la même personne.',
  unreadableName: 'Ce nom ne peut pas être comparé aux fiches OsteoSoft.',
  patientGone: 'Ce patient est supprimé dans Doctolib et n\'a pas de fiche dans OsteoSoft.',
  otherPatient: 'Le patient n\'est plus le même dans Doctolib et dans OsteoSoft.',
  restricted: 'Le consentement de ce patient a été retiré : aucun nouveau rendez-vous n\'est ajouté.',
  otherCalendar: 'Ce rendez-vous est déjà dans un autre agenda OsteoSoft.',
  erasedPatient: 'Le patient d\'un rendez-vous à cet instant a été effacé dans OsteoSoft : rien n\'est recréé.',
  reopened: 'Annulé ou absent dans OsteoSoft, mais actif dans Doctolib.',
  finished: 'Terminé dans OsteoSoft, mais pas dans Doctolib.',
  native: 'Créé dans OsteoSoft, et différent dans Doctolib : à modifier à la main.',
  locked: 'Une consultation ou une facture existe pour ce rendez-vous : il n\'est ni déplacé ni annulé.',
  twice: 'Deux rendez-vous Doctolib correspondent au même rendez-vous OsteoSoft.',
  repeated: 'Ce rendez-vous figure deux fois dans Doctolib : un seul est repris.',
  deletedHere: 'Supprimé dans OsteoSoft : il n\'est pas recréé.',
  deletedPatient: 'Patient effacé dans OsteoSoft : rien n\'est recréé.',
  missing: 'Dans OsteoSoft, mais plus dans Doctolib sur cette période : il n\'est pas annulé.',
  possibleMove: 'Peut-être déplacé : ce patient a un nouveau rendez-vous. L\'ancien n\'est pas annulé.',
  noCreate: 'Votre compte n\'a pas le droit de créer un rendez-vous dans ce cabinet.',
  noEdit: 'Votre compte n\'a pas le droit de modifier un rendez-vous dans ce cabinet.',
  noPatient: 'Nouveau patient : votre compte n\'a pas le droit de créer une fiche dans ce cabinet.'
};

/** @typedef {any} Db */
/** @typedef {{ lastName: string, firstName: string, birthName?: string, birthDate?: string, birthDateComplete?: boolean, deleted?: boolean, contact?: any }} Person */
/** @typedef {{ ref: string, agendaId: string, startsAt: string, status: string, patient: Person }} SyncItem */
/** @typedef {{ id: number, name: string, officeId: number, officeName: string }} SyncCalendar */
/** @typedef {{ from: string, to: string, agendas: Array<{ id: string, calendarId: number }>, unreadableRefs: string[], appointments: SyncItem[],
 *   absences?: import('./doctolib-absences.mjs').AbsenceItem[], absencesComplete?: boolean }} SyncRequest absences : absent si l'extension ne les a pas lues, rien n'est alors touché */
/** @typedef {{ access: any, userId: number, calendars: SyncCalendar[], can: (permission: string, officeId: number) => boolean }} SyncUser */
/**
 * @typedef {{ index: number, kind: 'create' | 'move' | 'cancel' | 'absent' | 'done' | 'link' | 'same' | 'check' | 'skipped' | 'ignored',
 *   reason?: string, newPatient?: boolean, previousStartsAt?: string, overlap?: boolean,
 *   appointmentId?: number, patientId?: number | null, plannedPatient?: number | null, managed?: boolean, changes?: { startsAt?: string, status?: string } }} SyncEntry
 */

/** Refus d'une mise à jour : rien n'est écrit. */
export class SyncRefusal extends Error {
  /** @param {number} status @param {Record<string, unknown>} body */
  constructor(status, body) {
    super(String(body.message));
    this.status = status;
    this.body = body;
  }
}

/** Nom comparable : sans accents, majuscules, tirets, apostrophes ni espaces. @param {unknown} value */
export const nameKey = (value) => fold(String(value ?? '').replace(/œ/gi, 'oe').replace(/æ/gi, 'ae')).replace(/ /g, '');

/** Date de naissance complète en AAAA-MM-JJ, sinon ''. @param {unknown} value */
export function birthDateKey(value) {
  const text = String(value ?? '').trim();
  const french = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  const iso = french ? `${french[3]}-${french[2]}-${french[1]}` : text.slice(0, 10);
  const date = new Date(`${iso}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) && !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso) ? iso : '';
}

/**
 * Doctolib donne un 1er du mois quand il ne connaît que le mois ou l'année : sans preuve du contraire
 * (`birthDateComplete`, dit par l'extension), un 1er peut cacher une autre date de la même année.
 * @param {Person} person
 */
const mayBeImprecise = (person) => birthDateKey(person.birthDate).endsWith('-01') && !person.birthDateComplete;

/** @param {Person} person @returns {string[]} */
const personKeys = ({ lastName, firstName, birthName }) => [...new Set([lastName, birthName]
  .map(nameKey).filter(Boolean).map((name) => name + nameKey(firstName)))];

/** Les mêmes clés, nom et prénom inversés (erreur de saisie dans Doctolib ou ici). @param {Person} person @returns {string[]} */
const swappedKeys = ({ lastName, firstName, birthName }) => [...new Set([lastName, birthName]
  .map(nameKey).filter(Boolean).map((name) => nameKey(firstName) + name))];

/**
 * @param {Db} db
 * @param {{ decrypt: (value: string) => string, canUserAccessPatient: (id: number, access: any) => boolean,
 *   resolveAppointmentCalendarId: (row: any, calendars: any) => number | null, firstCalendarIdByOffice: () => any,
 *   readOfficeSchedule: (officeId: number) => { durationMs: number, openingHours: Record<string, any[]> }, encrypt: (value: string) => string,
 *   privatePatientId: (officeId: number) => number, hidesNotes: (officeId: number) => boolean, insertAppointment: (appointment: any) => any,
 *   insertPatient: (person: Person, officeId: number, userId: number) => number,
 *   writeAuditLog: (userId: number, action: string, entity: string, entityId: any, metadata?: any) => void }} deps
 */
export function createDoctolibSync(db, deps) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS doctolib_appointment_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      office_id INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE,
      doctolib_ref TEXT NOT NULL,
      appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
      managed INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(office_id, doctolib_ref)
    );
    CREATE INDEX IF NOT EXISTS idx_doctolib_links_appointment ON doctolib_appointment_links(appointment_id);
  `);

  const absenceSync = createDoctolibAbsences(db, deps);

  /** @param {number} officeId @param {string} ref @param {number} appointmentId @param {boolean} managed */
  function recordLink(officeId, ref, appointmentId, managed = true) {
    db.prepare('INSERT OR IGNORE INTO doctolib_appointment_links (office_id, doctolib_ref, appointment_id, managed) VALUES (?, ?, ?, ?)')
      .run(officeId, ref, appointmentId, managed ? 1 : 0);
  }

  /** Lien d'un rendez-vous Doctolib dans ces cabinets (null : tous). @param {string} ref @param {number[] | null} officeIds */
  function findLink(ref, officeIds) {
    return db.prepare(
      `SELECT l.appointment_id, a.starts_at, a.patient_id FROM doctolib_appointment_links l
       LEFT JOIN appointments a ON a.id = l.appointment_id
       WHERE l.doctolib_ref = ? AND (? IS NULL OR l.office_id IN (SELECT value FROM json_each(?)))
       ORDER BY l.appointment_id IS NULL, l.id LIMIT 1`
    ).get(ref, officeIds && 1, JSON.stringify(officeIds ?? []));
  }

  /** Fiches par nom comparable. @returns {Map<string, any[]>} */
  function readPeople() {
    const people = new Map();
    for (const row of db.prepare('SELECT id, cipher_full_name, birth_date, processing_restricted FROM patients WHERE is_deleted = 0').all()) {
      let key = '';
      try { key = nameKey(deps.decrypt(row.cipher_full_name)); } catch { /* fiche illisible : jamais reconnue */ }
      if (key) people.set(key, [...(people.get(key) ?? []), { id: Number(row.id), birthDate: birthDateKey(row.birth_date), restricted: Boolean(row.processing_restricted) }]);
    }
    return people;
  }

  /**
   * Règle unique de reconnaissance d'un patient, pour l'agenda et pour le menu d'un rendez-vous.
   * Nom et prénom inversés : reconnu seulement si la date de naissance est la même et sûre, car « Martin
   * Thomas » et « Thomas Martin » peuvent être deux personnes. Date absente ou imprécise : à vérifier.
   * @param {Person} person @param {Map<string, any[]>} people @param {any} access
   * @param {number | null} [linkedId] patient du rendez-vous OsteoSoft déjà relié : le lien lève un
   *   doute sur la date, mais cède si elle est sûrement différente et désigne une autre fiche
   * @returns {{ found?: any, check?: string }} ni l'un ni l'autre : nouveau patient
   */
  function recognise(person, people, access, linkedId = null) {
    if (!nameKey(person.lastName) || !nameKey(person.firstName)) return { check: REASONS.unreadableName };
    const birthDate = birthDateKey(person.birthDate);
    const rowsFor = (/** @type {string[]} */ keys) => keys.flatMap((key) => people.get(key) ?? []);
    const straight = new Set(rowsFor(personKeys(person)));
    const homonyms = [...new Set([...straight, ...rowsFor(swappedKeys(person))])];
    // Une fiche prévue dans ce même envoi (id null) est forcément visible.
    const visible = homonyms.filter((row) => row.id === null || deps.canUserAccessPatient(row.id, access));
    const same = (/** @type {any} */ row) => Boolean(birthDate) && row.birthDate === birthDate
      && (straight.has(row) || !mayBeImprecise(person));
    const unsure = (/** @type {any} */ row) => !birthDate || !row.birthDate
      || (mayBeImprecise(person) && row.birthDate.slice(0, 4) === birthDate.slice(0, 4));
    const exact = visible.filter(same);
    const linked = linkedId === null ? undefined : visible.find((row) => row.id === linkedId);
    if (linked && (exact.length === 0 || same(linked) || unsure(linked))) return { found: linked };
    if (exact.length === 1) return { found: exact[0] };
    if (exact.length > 1) return { check: REASONS.several };
    if (homonyms.some(same)) return { check: REASONS.hidden };
    const doubtful = visible.filter(unsure);
    if (doubtful.length > 0) return { check: doubtful.some((row) => straight.has(row)) ? REASONS.birthDate : REASONS.swapped };
    return homonyms.some(unsure) ? { check: REASONS.hidden } : {};
  }

  /** @param {number} from @param {number} to @param {number[]} linkedIds */
  function readAppointments(from, to, linkedIds) {
    const calendars = deps.firstCalendarIdByOffice();
    // Marge de deux jours : starts_at peut porter un autre fuseau ; les comparaisons exactes se font ensuite.
    const day = (/** @type {number} */ time) => new Date(time).toISOString().slice(0, 10);
    return db.prepare(
      `SELECT a.id, a.patient_id, a.starts_at, a.status, a.is_private, a.series_id, a.reason_cipher, a.local_calendar_id, a.office_id,
              p.office_id AS patient_office_id, p.is_deleted AS patient_deleted,
              (SELECT MAX(l.managed) FROM doctolib_appointment_links l WHERE l.appointment_id = a.id) AS link_managed,
              (a.consultation_id IS NOT NULL
                OR EXISTS (SELECT 1 FROM consultations c WHERE c.patient_id = a.patient_id AND date(c.started_at) = date(a.starts_at))
                OR EXISTS (SELECT 1 FROM invoices i WHERE i.patient_id = a.patient_id AND date(i.issued_at) = date(a.starts_at))) AS locked
       FROM appointments a LEFT JOIN patients p ON p.id = a.patient_id
       WHERE (a.starts_at >= ? AND a.starts_at < ?) OR a.id IN (SELECT value FROM json_each(?))
       ORDER BY a.id`
    ).all(day(from - 2 * DAY_MS), day(to + 3 * DAY_MS), JSON.stringify(linkedIds)).map((/** @type {any} */ row) => {
      const isPrivate = Boolean(row.is_private);
      let reason = '';
      try { reason = deps.decrypt(row.reason_cipher); } catch { /* motif illisible : pas venu de Doctolib */ }
      return {
        id: Number(row.id), patientId: Number(row.patient_id), startsAt: String(row.starts_at), time: new Date(row.starts_at).getTime(),
        status: String(row.status), isPrivate, erased: !isPrivate && row.patient_deleted !== 0, locked: Boolean(row.locked),
        calendarId: deps.resolveAppointmentCalendarId(row, calendars), linked: row.link_managed !== null,
        managed: !isPrivate && !row.series_id && (row.link_managed !== null ? row.link_managed === 1 : reason === DOCTOLIB_REASON)
      };
    });
  }

  /** @param {SyncRequest} request @param {SyncUser} user @param {number} now */
  function plan({ from, to, agendas, unreadableRefs, appointments, absences, absencesComplete = true }, user, now = Date.now()) {
    // Bornes en jours du cabinet (fuseau du processus) ; `to` est exclu.
    const start = new Date(`${from}T00:00:00`).getTime();
    const end = new Date(`${to}T00:00:00`).getTime();
    if (!(end > start)) throw new SyncRefusal(400, { message: 'Période invalide. Rechargez la page Doctolib.' });
    if (Math.round((end - start) / DAY_MS) > SYNC_MAX_DAYS) {
      throw new SyncRefusal(400, { code: 'TOO_LONG', message: `La période affichée dépasse ${SYNC_MAX_DAYS} jours. Affichez un mois ou une semaine.` });
    }
    const calendars = new Map(user.calendars.map((calendar) => [calendar.id, calendar]));
    if (agendas.some((agenda) => !calendars.has(agenda.calendarId))) {
      throw new SyncRefusal(409, { code: 'CALENDAR_UNAVAILABLE', calendars: user.calendars, message: 'L\'agenda OsteoSoft choisi n\'est plus accessible. Choisissez-en un autre.' });
    }
    const calendarOf = new Map(agendas.map((agenda) => [agenda.id, /** @type {SyncCalendar} */ (calendars.get(agenda.calendarId))]));
    // Deux agendas Doctolib dans un même agenda OsteoSoft : l'un ferait passer les rendez-vous de l'autre pour absents.
    if (calendarOf.size !== agendas.length || new Set(agendas.map((agenda) => agenda.calendarId)).size !== agendas.length) {
      throw new SyncRefusal(400, { message: 'Chaque agenda Doctolib doit être relié à un agenda OsteoSoft différent. Corrigez-le dans les réglages de l\'extension.' });
    }

    const items = appointments.map((item, index) => {
      const calendar = calendarOf.get(item.agendaId);
      const time = new Date(item.startsAt).getTime();
      if (!calendar || time < start - DAY_MS || time >= end + DAY_MS) {
        throw new SyncRefusal(400, { message: 'Un rendez-vous ne correspond pas à la période ou aux agendas affichés. Rechargez la page Doctolib.' });
      }
      return { ...item, index, calendar, time, target: TARGET_STATUS[item.status], attendanceDetail: item.status === 'no_show_but_ok' ? 'excused' : null };
    });

    const officeIds = [...new Set(agendas.map((agenda) => Number(calendarOf.get(agenda.id)?.officeId)))];
    const links = new Map(db.prepare(
      `SELECT office_id, doctolib_ref, appointment_id FROM doctolib_appointment_links
       WHERE office_id IN (SELECT value FROM json_each(?)) AND doctolib_ref IN (SELECT value FROM json_each(?))`
    ).all(JSON.stringify(officeIds), JSON.stringify([...items.map((item) => item.ref), ...unreadableRefs]))
      .map((/** @type {any} */ row) => [`${row.office_id}|${row.doctolib_ref}`, row.appointment_id === null ? null : Number(row.appointment_id)]));
    const rows = readAppointments(start, end, [...links.values()].filter((id) => id !== null));
    const rowById = new Map(rows.map((/** @type {any} */ row) => [row.id, row]));
    const people = readPeople();

    /** @type {SyncEntry[]} */
    const entries = [];
    /** Rendez-vous OsteoSoft retrouvés, avec les rendez-vous Doctolib qui les désignent. @type {Map<number, any[]>} */
    const claims = new Map();
    const claim = (/** @type {any} */ row, /** @type {any} */ item) => claims.set(row.id, [...(claims.get(row.id) ?? []), item]);
    /** @type {any[]} */
    const plannedPatients = [];
    const plannedSlots = new Set();
    const add = (/** @type {any} */ item, /** @type {SyncEntry['kind']} */ kind, /** @type {Partial<SyncEntry>} */ more = {}) => {
      entries.push({ index: item.index, kind, ...more });
    };

    /**
     * Rendez-vous d'OsteoSoft du même patient, le même jour, à une autre heure. Un autre rendez-vous Doctolib de
     * ce patient plus proche en heure l'emporte. Venu de Doctolib et pas encore fait : non, son heure ferait foi.
     * @param {any} item @param {number} patientId
     */
    function findSameDay(item, patientId) {
      const keys = [...personKeys(item.patient), ...swappedKeys(item.patient)];
      const others = items.filter((other) => other !== item && other.target !== 'Annule' && other.calendar.id === item.calendar.id
        && birthDateKey(other.patient.birthDate) === birthDateKey(item.patient.birthDate) && personKeys(other.patient).some((key) => keys.includes(key)));
      const gap = (/** @type {any} */ row, /** @type {any} */ other) => Math.abs(row.time - other.time);
      return rows.filter((/** @type {any} */ row) => !row.isPrivate && !row.linked && !isOff(row.status) && row.patientId === patientId
        && row.calendarId === item.calendar.id && sameDay(row.time, item.time) && (!row.managed || row.locked || row.status === 'Termine')
        && !others.some((other) => gap(row, other) < gap(row, item)))
        .sort((/** @type {any} */ a, /** @type {any} */ b) => gap(a, item) - gap(b, item))[0];
    }

    /** Rendez-vous sans lien : retrouvé dans OsteoSoft, à créer, ou à vérifier. @param {any} item */
    function planUnlinked(item) {
      const cancelled = item.target === 'Annule';
      const { found, check } = recognise(item.patient, people, user.access);
      if (found?.id) {
        const here = rows.filter((/** @type {any} */ row) => !row.isPrivate && row.patientId === found.id && row.time === item.time);
        const sameCalendar = here.filter((/** @type {any} */ row) => row.calendarId === item.calendar.id);
        const row = sameCalendar.find((/** @type {any} */ candidate) => !isOff(candidate.status)) ?? sameCalendar[0];
        if (row) return claim(row, item);
        if (!cancelled && here.some((/** @type {any} */ candidate) => !isOff(candidate.status))) return add(item, 'check', { reason: REASONS.otherCalendar });
        const held = cancelled ? undefined : findSameDay(item, found.id);
        if (held) return claim(held, item);
      }
      if (cancelled) return add(item, 'ignored');
      if (!user.can('create-appointment', item.calendar.officeId)) return add(item, 'check', { reason: REASONS.noCreate });
      if (check) return add(item, 'check', { reason: check });
      if (rows.some((/** @type {any} */ row) => row.erased && row.time === item.time && row.calendarId === item.calendar.id)) {
        return add(item, 'check', { reason: REASONS.erasedPatient });
      }
      if (found?.restricted) return add(item, 'check', { reason: REASONS.restricted });
      let person = found;
      if (!person) {
        if (item.patient.deleted) return add(item, 'check', { reason: REASONS.patientGone });
        if (!user.can('create-patient-record', item.calendar.officeId)) return add(item, 'check', { reason: REASONS.noPatient });
        person = { id: null, planned: plannedPatients.length, birthDate: birthDateKey(item.patient.birthDate), restricted: false };
        plannedPatients.push(item);
        for (const key of personKeys(item.patient)) people.set(key, [...(people.get(key) ?? []), person]);
      }
      const slot = `${person.id ?? `n${person.planned}`}|${item.time}|${item.calendar.id}`;
      if (plannedSlots.has(slot)) return add(item, 'skipped', { reason: REASONS.repeated });
      plannedSlots.add(slot);
      return add(item, 'create', {
        patientId: person.id, plannedPatient: person.id === null ? person.planned : null,
        newPatient: person.id === null && plannedPatients[person.planned] === item
      });
    }

    /** Rendez-vous retrouvé : ce qui change, ou pourquoi on n'y touche pas. @param {any} item @param {any} row */
    function planKnown(item, row) {
      const check = (/** @type {string} */ reason) => add(item, 'check', { reason, appointmentId: row.id });
      if (row.erased) return add(item, 'skipped', { reason: REASONS.deletedPatient });
      if (row.calendarId !== item.calendar.id) return check(REASONS.otherCalendar);
      const { found } = recognise(item.patient, people, user.access, row.patientId);
      if (found && found.id !== row.patientId) return check(REASONS.otherPatient);

      const linked = links.has(`${item.calendar.officeId}|${item.ref}`);
      const unchanged = () => add(item, linked ? 'same' : 'link', { appointmentId: row.id, managed: row.managed });
      const sameTime = row.time === item.time;
      const off = isOff(item.target);
      if (isOff(row.status)) return off ? unchanged() : check(REASONS.reopened);
      if (row.status === 'Termine') {
        // Une séance passée souvent pas marquée « terminée » dans Doctolib : rien à signaler.
        return !off && sameDay(row.time, item.time) && (item.target === 'Termine' || item.time <= now) ? unchanged() : check(REASONS.finished);
      }
      // Créé dans OsteoSoft : l'heure peut différer si la séance a eu lieu (consultation ou facture ce jour-là).
      if (!row.managed) return !off && (sameTime || (row.locked && sameDay(row.time, item.time))) ? unchanged() : check(REASONS.native);
      /** @type {{ startsAt?: string, status?: string }} */
      const changes = {};
      if (!sameTime && item.target !== 'Annule') changes.startsAt = new Date(item.time).toISOString();
      if (item.target !== 'A confirmer') changes.status = item.target;
      if (Object.keys(changes).length === 0) return unchanged();
      if (row.locked && (changes.startsAt || off)) return check(REASONS.locked);
      if (!user.can('edit-appointment', item.calendar.officeId)) return check(REASONS.noEdit);
      const kind = item.target === 'Annule' ? 'cancel' : item.target === 'Absent' ? 'absent' : changes.startsAt ? 'move' : 'done';
      return add(item, kind, { appointmentId: row.id, changes, ...(changes.startsAt ? { previousStartsAt: row.startsAt } : {}) });
    }

    // Les rendez-vous reliés d'abord, puis les patients dont la date de naissance est sûre, imprécise, absente :
    // elle départage les homonymes d'un même envoi.
    const doubt = (/** @type {Person} */ person) => (!birthDateKey(person.birthDate) ? 2 : mayBeImprecise(person) ? 1 : 0);
    const unlinked = [];
    for (const item of items) {
      const key = `${item.calendar.officeId}|${item.ref}`;
      if (!links.has(key)) { unlinked.push(item); continue; }
      const row = rowById.get(links.get(key));
      if (row) claim(row, item);
      else add(item, item.target === 'Annule' ? 'ignored' : 'skipped', { reason: REASONS.deletedHere });
    }
    unlinked.sort((a, b) => doubt(a.patient) - doubt(b.patient) || a.time - b.time || a.index - b.index);
    unlinked.forEach(planUnlinked);

    for (const [id, claimants] of claims) {
      const row = rowById.get(id);
      // Annulé puis repris au même créneau : le rendez-vous actif l'emporte sur l'annulé.
      const active = claimants.filter((item) => item.target !== 'Annule');
      const ranked = (active.length > 0 ? active : claimants).sort((a, b) => Number(b.time === row.time) - Number(a.time === row.time) || a.index - b.index);
      claimants.filter((item) => !ranked.includes(item)).forEach((item) => add(item, 'ignored'));
      ranked.forEach((item, rank) => {
        if (rank === 0 || item.time === row.time) planKnown(item, row);
        else add(item, 'check', { reason: REASONS.twice, appointmentId: id });
      });
    }
    entries.sort((a, b) => a.index - b.index);

    // Venus de Doctolib, dans la période relue, mais que Doctolib ne donne plus.
    const unreadableIds = new Set(unreadableRefs.flatMap((ref) => officeIds.map((officeId) => links.get(`${officeId}|${ref}`))));
    const calendarIds = new Set(agendas.map((agenda) => agenda.calendarId));
    const createdFor = new Set(entries.filter((entry) => entry.kind === 'create' && entry.patientId).map((entry) => entry.patientId));
    const unresolved = new Set(entries.filter((entry) => entry.kind === 'check' && !entry.appointmentId)
      .map(({ index }) => `${items[index].time}|${items[index].calendar.id}`));
    const missing = rows.filter((/** @type {any} */ row) => row.managed && !row.erased && calendarIds.has(row.calendarId)
      && row.time >= start && row.time < end && ['A confirmer', 'En attente'].includes(row.status)
      && !claims.has(row.id) && !unreadableIds.has(row.id) && !unresolved.has(`${row.time}|${row.calendarId}`)
      && (row.time > now || createdFor.has(row.patientId)))
      .map((/** @type {any} */ row) => ({
        id: row.id, startsAt: new Date(row.time).toISOString(), possibleMove: createdFor.has(row.patientId),
        reason: createdFor.has(row.patientId) ? REASONS.possibleMove : REASONS.missing
      }));

    if (absences?.some((item) => !calendarOf.has(item.agendaId) || new Date(item.startsAt).getTime() >= end + DAY_MS || new Date(item.endsAt).getTime() <= start - DAY_MS)) {
      throw new SyncRefusal(400, { message: 'Une absence ne correspond pas à la période ou aux agendas affichés. Rechargez la page Doctolib.' });
    }
    // Un créneau repris d'une absence laisse la place à un rendez-vous : il ne compte pas comme un chevauchement.
    const ownSlots = absences ? absenceSync.managedIds([...calendarIds]) : new Set();
    const timetable = finalTimetable(entries, items, rows.filter((/** @type {any} */ row) => !ownSlots.has(row.id)));
    markOverlaps(items, timetable);
    const plannedAbsences = absences ? absenceSync.plan({
      start, end, absences, complete: absencesComplete, calendarOf, can: user.can,
      busy: timetable.filter((slot) => !slot.off).map(({ time, calendarId, patient }) => ({ time, calendarId, patient }))
    }) : null;

    const count = (/** @type {string} */ kind) => entries.filter((entry) => entry.kind === kind).length;
    const counts = {
      create: count('create'), newPatients: plannedPatients.length, move: count('move'), cancel: count('cancel'), absent: count('absent'),
      done: count('done'), link: count('link'), same: count('same'), check: count('check') + missing.length, skipped: count('skipped'),
      overlap: entries.filter((entry) => entry.overlap).length
    };
    // Ce que la personne confirme : toute différence au moment d'écrire est un refus.
    const planId = crypto.createHash('sha256').update(JSON.stringify([
      from, to, agendas, missing, entries.map((entry) => [entry, items[entry.index].ref, items[entry.index].time, items[entry.index].status,
        personKeys(items[entry.index].patient), items[entry.index].patient.birthDate ?? '']), plannedAbsences
    ])).digest('hex');
    return { planId, counts, entries, missing, items, plannedPatients, absences: plannedAbsences };
  }

  /** L'agenda une fois tout appliqué. @param {SyncEntry[]} entries @param {any[]} items @param {any[]} rows @returns {any[]} */
  function finalTimetable(entries, items, rows) {
    const changed = new Map(entries.filter((entry) => entry.changes).map((entry) => [entry.appointmentId, entry]));
    // Séance retrouvée : c'est l'heure prévue dans Doctolib qui compte, pas celle où elle a commencé.
    const planned = new Map(entries.filter((entry) => ['link', 'same'].includes(entry.kind)).map((entry) => [entry.appointmentId, items[entry.index].time]));
    const slots = rows.filter((row) => !row.erased).map((row) => {
      const changes = changed.get(row.id)?.changes;
      return { entry: changed.get(row.id), patient: !row.isPrivate, calendarId: row.calendarId, off: isOff(changes?.status ?? row.status), time: changes?.startsAt ? new Date(changes.startsAt).getTime() : planned.get(row.id) ?? row.time };
    });
    for (const entry of entries.filter((candidate) => candidate.kind === 'create')) {
      const item = items[entry.index];
      slots.push({ entry, patient: true, calendarId: item.calendar.id, off: isOff(item.target), time: item.time });
    }
    return slots;
  }

  /** Signale les rendez-vous ajoutés ou déplacés qui en touchent un autre. @param {any[]} items @param {any[]} slots */
  function markOverlaps(items, slots) {
    /** @type {Map<number, number>} */
    const durations = new Map();
    for (const slot of slots) {
      if (slot.off || !slot.entry || !(slot.entry.kind === 'create' || slot.entry.changes?.startsAt)) continue;
      const { officeId } = items[slot.entry.index].calendar;
      if (!durations.has(officeId)) durations.set(officeId, deps.readOfficeSchedule(officeId).durationMs);
      const duration = Number(durations.get(officeId));
      slot.entry.overlap = slots.some((other) => other !== slot && !other.off && other.calendarId === slot.calendarId && Math.abs(other.time - slot.time) < duration);
    }
  }

  /** Ce que l'extension reçoit : ni identifiant interne, ni donnée que l'extension n'a pas envoyée. @param {ReturnType<typeof plan>} result */
  const describe = ({ planId, counts, entries, missing, absences }) => ({
    planId, counts,
    entries: entries.filter((entry) => entry.kind !== 'ignored')
      .map(({ index, kind, reason, newPatient, previousStartsAt, overlap }) => ({ index, kind, reason, newPatient, previousStartsAt, overlap })),
    missing: missing.map((/** @type {any} */ { startsAt, reason }) => ({ startsAt, reason })),
    ...(absences ? {
      absences: {
        counts: absences.counts,
        entries: absences.entries.map(({ index, kind, reason, conflicts }) => ({ index, kind, reason, conflicts })),
        removed: absences.removed.filter((absence) => absence.visible).map(({ startsAt, endsAt, reason }) => ({ startsAt, endsAt, reason }))
      }
    } : {})
  });

  /** Résumé, sans rien écrire. @param {SyncRequest} request @param {SyncUser} user */
  const preview = (request, user) => ({ calendars: user.calendars, ...describe(plan(request, user)) });

  /**
   * Applique le résumé confirmé, tout ou rien.
   * @param {SyncRequest} request @param {SyncUser} user @param {string} planId
   */
  function apply(request, user, planId) {
    return db.transaction(() => {
      const current = plan(request, user);
      if (current.planId !== planId) {
        throw new SyncRefusal(409, {
          code: 'PLAN_CHANGED', calendars: user.calendars, ...describe(current),
          message: 'La situation a changé depuis le résumé. Rien n\'a été écrit : vérifiez le nouveau résumé, puis confirmez.'
        });
      }
      const audit = (/** @type {string} */ action, /** @type {string} */ entity, /** @type {any} */ id, /** @type {any} */ metadata) =>
        deps.writeAuditLog(user.userId, action, entity, id, { source: 'doctolib', ...metadata });
      const patientIds = current.plannedPatients.map((item) => deps.insertPatient(item.patient, item.calendar.officeId, user.userId));
      for (const entry of current.entries) {
        const item = current.items[entry.index];
        if (entry.kind === 'create') {
          const startsAt = new Date(item.time).toISOString();
          const inserted = deps.insertAppointment({
            patientId: entry.patientId ?? patientIds[Number(entry.plannedPatient)], startsAt, status: item.target, reason: DOCTOLIB_REASON,
            practitioner: '', calendarId: item.calendar.id, officeId: item.calendar.officeId, privateReason: null, attendanceDetail: item.attendanceDetail
          });
          recordLink(item.calendar.officeId, item.ref, Number(inserted.lastInsertRowid));
          audit('CREATE', 'appointments', Number(inserted.lastInsertRowid), { startsAt, status: item.target });
        } else if (entry.changes) {
          const { startsAt, status } = entry.changes;
          // Jamais une présence déjà notée : planKnown ne change ni un « Absent » ni un « Termine ».
          db.prepare('UPDATE appointments SET starts_at = COALESCE(?, starts_at), status = COALESCE(?, status), attendance_detail = ? WHERE id = ?')
            .run(startsAt ?? null, status ?? null, item.attendanceDetail, entry.appointmentId);
          recordLink(item.calendar.officeId, item.ref, Number(entry.appointmentId));
          audit('UPDATE', 'appointments', entry.appointmentId, {
            ...(startsAt ? { previousStartsAt: entry.previousStartsAt, newStartsAt: startsAt } : {}), ...(status ? { newStatus: status } : {})
          });
        } else if (entry.kind === 'link') {
          recordLink(item.calendar.officeId, item.ref, Number(entry.appointmentId), entry.managed);
        }
      }
      const absenceCounts = current.absences?.counts;
      if (current.absences) absenceSync.apply(current.absences);
      const { counts } = current;
      if (['create', 'move', 'cancel', 'absent', 'done', 'link'].some((kind) => /** @type {any} */ (counts)[kind] > 0)
        || (absenceCounts && absenceCounts.create + absenceCounts.update + absenceCounts.remove > 0)) {
        audit('UPDATE', 'doctolib-agenda', null, { from: request.from, to: request.to, calendarIds: request.agendas.map((agenda) => agenda.calendarId), counts, ...(absenceCounts ? { absences: absenceCounts } : {}) });
      }
      return { applied: true, ...describe(current) };
    }).immediate();
  }

  /**
   * Menu d'un rendez-vous Doctolib : la personne a-t-elle une fiche (même règle que l'agenda) ?
   * @param {Person} person @param {any} access @param {number | null} linkedId patient du rendez-vous déjà relié
   */
  function matchPatient(person, access, linkedId) {
    const { found, check } = recognise(person, readPeople(), access, linkedId);
    return { patientId: found?.id ?? null, check: check ?? null };
  }

  return { preview, apply, recordLink, findLink, matchPatient, hideAbsenceNotes: absenceSync.hideNotes };
}
