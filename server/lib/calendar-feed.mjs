// Agenda sur le téléphone : fichier iCalendar (.ics) et lien privé en lecture seule.
//
// Ces informations partent chez Apple, Google ou un autre fournisseur : le calendrier ne contient que
// des horaires et un titre fixe (« Rendez-vous », « Indisponible »), plus les initiales du patient si
// la personne l'a choisi. Jamais de nom, de motif, de coordonnées ni de libellé de créneau.
//
// Le lien porte un jeton, dont seule l'empreinte SHA-256 est en base. Un par personne. Il n'ouvre que
// ce calendrier, et les droits de la personne sont relus à chaque lecture. Il n'est pas sauvegardé et
// tombe avec les jetons Doctolib (mot de passe changé, restauration…).
//
// db est typé de façon lâche (any) : better-sqlite3 n'expose pas de types.
import crypto from 'node:crypto';

import { hasPermission, isApplicationSuperAdmin, restrictAccessToPermissions, getAccessibleBillingOfficeIds } from './access.mjs';
import { splitPatientName } from './patients.mjs';

const TOKEN_PATTERN = /^osteo_cal_[0-9a-f]{64}$/;
const DAY_MS = 86_400_000;

/** @param {string} plaintext */
const hashToken = (plaintext) => crypto.createHash('sha256').update(plaintext).digest('hex');

/** Instant en UTC : l'heure affichée par le téléphone est juste été comme hiver. @param {number} time */
const icsDate = (time) => new Date(time).toISOString().replace(/[-:]|\.\d{3}/g, '');

/** Initiales du nom et du prénom : des lettres seulement, donc rien à échapper dans le fichier. @param {string} fullName @param {any} notes */
export function patientInitials(fullName, notes) {
  const { lastName, firstName } = splitPatientName(fullName, notes);
  const letter = (/** @type {string} */ value) => [...value.replace(/[^\p{L}]/gu, '')][0] ?? '';
  return (letter(lastName) + letter(firstName)).toLocaleUpperCase('fr-FR');
}

/**
 * Fichier iCalendar (RFC 5545). Un rendez-vous garde le même UID quand il est déplacé : l'agenda du
 * téléphone le met à jour au lieu d'en créer un second.
 * @param {Array<{ uid: string, start: number, end: number, title: string }>} events @param {Date} now
 */
export function buildIcs(events, now) {
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//OsteoSoft//Agenda//FR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:OsteoSoft', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H',
    ...events.flatMap(({ uid, start, end, title }) => [
      'BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${icsDate(now.getTime())}`,
      `DTSTART:${icsDate(start)}`, `DTEND:${icsDate(end)}`, `SUMMARY:${title}`, 'END:VEVENT'
    ]),
    'END:VCALENDAR', ''
  ].join('\r\n');
}

/**
 * @param {any} db
 * @param {{
 *   publicOrigin: () => string,
 *   getUserAccessContext: (userId: number) => any,
 *   getAccessibleCalendarIdsForUser: (userId: number, officeId: number | null, officeIds: number[] | null) => number[],
 *   resolveAppointmentCalendarId: (row: any, calendars: any) => number | null,
 *   firstCalendarIdByOffice: () => any,
 *   readSessionMinutes: (userId: number, officeId: number | null) => number,
 *   decrypt: (value: any) => string,
 *   readPatientNotes: (value: any) => any
 * }} deps
 */
export function createCalendarFeed(db, deps) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS calendar_feed_tokens (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      token_sha256 TEXT NOT NULL UNIQUE,
      show_initials INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      last_read_at TEXT
    );
  `);

  /** Pourquoi aucun lien n'est possible, ou null. Un lien en clair (http) laisserait passer le jeton. */
  const linkProblem = () => {
    const origin = deps.publicOrigin();
    return !origin ? 'missing' : !origin.startsWith('https://') ? 'insecure' : null;
  };

  /** @param {number} userId */
  function getLink(userId) {
    const row = db.prepare('SELECT show_initials, created_at, last_read_at FROM calendar_feed_tokens WHERE user_id = ?').get(userId);
    return row ? { showInitials: row.show_initials === 1, createdAt: row.created_at, lastReadAt: row.last_read_at } : null;
  }

  /** Crée le lien et remplace le précédent. L'adresse n'est retournée qu'ici. @param {number} userId @param {boolean} showInitials */
  function createLink(userId, showInitials) {
    const token = `osteo_cal_${crypto.randomBytes(32).toString('hex')}`;
    db.prepare(
      `INSERT OR REPLACE INTO calendar_feed_tokens (user_id, token_sha256, show_initials, created_at, last_read_at)
       VALUES (?, ?, ?, ?, NULL)`
    ).run(userId, hashToken(token), showInitials ? 1 : 0, new Date().toISOString());
    return `${deps.publicOrigin()}/api/calendar-feed/${token}.ics`;
  }

  /** @param {number} userId @returns {boolean} un lien a été supprimé */
  const removeLink = (userId) => db.prepare('DELETE FROM calendar_feed_tokens WHERE user_id = ?').run(userId).changes > 0;

  /** La personne est-elle le seul compte actif du cabinet ? @param {number} userId @param {number | null} officeId */
  function isOnlyAccount(userId, officeId) {
    const attached = db.prepare(
      `SELECT id FROM users WHERE is_active = 1 AND (office_id = @officeId
         OR id IN (SELECT user_id FROM user_offices WHERE office_id = @officeId)
         OR id IN (SELECT user_id FROM office_user_delegations WHERE office_id = @officeId))`
    ).all({ officeId });
    const accounts = attached.length > 0 ? attached : db.prepare('SELECT id FROM users WHERE is_active = 1').all();
    return accounts.length === 1 && Number(accounts[0].id) === userId;
  }

  /**
   * Rendez-vous de la personne entre deux instants, dans les agendas qu'elle peut lire maintenant.
   * Null si le compte est désactivé ou n'a plus le droit de lire l'agenda. Un rendez-vous sans
   * praticien (pris depuis Doctolib, par exemple) n'est le sien que si elle est seule dans le cabinet ;
   * sinon, ou au nom d'un praticien sans compte, il est compté dans `unassigned`.
   * @param {number} userId @param {{ from: number, to: number, showInitials: boolean }} options
   */
  function readEvents(userId, { from, to, showInitials }) {
    const fullAccess = deps.getUserAccessContext(userId);
    if (!fullAccess || !(isApplicationSuperAdmin(fullAccess) || hasPermission(fullAccess.rights, 'read-agenda'))) return null;
    const access = restrictAccessToPermissions(fullAccess, ['read-agenda']);
    const visible = new Set(deps.getAccessibleCalendarIdsForUser(
      userId, null, isApplicationSuperAdmin(access) ? null : getAccessibleBillingOfficeIds(access)
    ));
    const calendars = deps.firstCalendarIdByOffice();
    const officeByCalendar = new Map(db.prepare('SELECT id, office_id FROM local_calendars').all()
      .map((/** @type {any} */ row) => [Number(row.id), row.office_id != null ? Number(row.office_id) : null]));

    // Marge de deux jours : starts_at peut porter un autre fuseau ; la comparaison exacte se fait dessous.
    const day = (/** @type {number} */ time) => new Date(time).toISOString().slice(0, 10);
    const rows = db.prepare(
      `SELECT a.id, a.starts_at, a.created_at, a.user_id, a.practitioner, a.is_private, a.local_calendar_id, a.office_id,
              p.office_id AS patient_office_id, p.cipher_full_name, p.cipher_medical_notes
       FROM appointments a
       LEFT JOIN patients p ON p.id = a.patient_id
       WHERE (a.user_id = ? OR a.user_id IS NULL)
         AND a.starts_at >= ? AND a.starts_at < ?
         AND a.status NOT IN ('Annule', 'Annulé')
         AND (a.is_private = 1 OR (p.id IS NOT NULL AND p.is_deleted = 0))
       ORDER BY datetime(a.starts_at), a.id`
    ).all(userId, day(from - 2 * DAY_MS), day(to + 3 * DAY_MS));

    /** @type {Map<number | null, { minutes: number, alone: boolean }>} */
    const offices = new Map();
    let unassigned = 0;
    const events = [];
    for (const row of rows) {
      const start = new Date(row.starts_at).getTime();
      const calendarId = deps.resolveAppointmentCalendarId(row, calendars);
      if (!(start >= from && start < to) || calendarId === null || !visible.has(calendarId)) continue;
      const officeId = row.office_id != null ? Number(row.office_id) : (officeByCalendar.get(calendarId) ?? null);
      let office = offices.get(officeId);
      if (!office) {
        office = { minutes: deps.readSessionMinutes(userId, officeId), alone: isOnlyAccount(userId, officeId) };
        offices.set(officeId, office);
      }
      if (row.user_id === null && (!office.alone || String(row.practitioner ?? '').trim())) {
        unassigned += 1;
        continue;
      }
      const initials = showInitials && row.is_private !== 1
        ? patientInitials(deps.decrypt(row.cipher_full_name), deps.readPatientNotes(row.cipher_medical_notes)) : '';
      events.push({
        // Stable d'une lecture et d'une restauration à l'autre, et ne révèle pas le numéro du rendez-vous.
        uid: `${hashToken(`${row.id}|${row.created_at}`).slice(0, 32)}@osteosoft`,
        start,
        end: start + office.minutes * 60_000,
        title: row.is_private === 1 ? 'Indisponible' : `Rendez-vous${initials ? ` ${initials}` : ''}`
      });
    }
    return { events, unassigned };
  }

  /** Fichier à télécharger : tous les rendez-vous à venir. @param {number} userId @param {boolean} showInitials @param {Date} now */
  function buildFile(userId, showInitials, now = new Date()) {
    const result = readEvents(userId, { from: now.getTime(), to: now.getTime() + 100 * 366 * DAY_MS, showInitials });
    return result && buildIcs(result.events, now);
  }

  /** Rendez-vous à venir absents du calendrier faute de praticien. @param {number} userId @param {Date} now */
  function countUnassigned(userId, now = new Date()) {
    return readEvents(userId, { from: now.getTime(), to: now.getTime() + 366 * DAY_MS, showInitials: false })?.unassigned ?? 0;
  }

  /** Lecture par le lien : le calendrier, ou null quelle que soit la raison du refus. @param {unknown} token @param {Date} now */
  function readFeed(token, now = new Date()) {
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
    const row = db.prepare('SELECT user_id, show_initials FROM calendar_feed_tokens WHERE token_sha256 = ?').get(hashToken(token));
    if (!row) return null;
    const inOneYear = new Date(now.getFullYear() + 1, now.getMonth(), now.getDate() + 1).getTime();
    const result = readEvents(Number(row.user_id), { from: now.getTime() - 30 * DAY_MS, to: inOneYear, showInitials: row.show_initials === 1 });
    if (!result) return null;
    db.prepare('UPDATE calendar_feed_tokens SET last_read_at = ? WHERE user_id = ?').run(now.toISOString(), Number(row.user_id));
    return buildIcs(result.events, now);
  }

  return { linkProblem, getLink, createLink, removeLink, buildFile, countUnassigned, readFeed };
}
