// Rendez-vous : agenda, création, séries, absences, présence et mise à jour depuis Doctolib.
//
// Extrait de server/index.mjs sans changement de comportement. L'ordre des routes est celui
// d'avant ; ce qui sert aussi à d'autres domaines reste dans index.mjs et arrive par `deps`.

import crypto from 'node:crypto';
import { z } from 'zod';
import {
  SERIES_MAX_APPOINTMENTS, SERIES_MAX_WEEKS, SeriesRefusal, buildSeriesDates, formatSeriesDate
} from '../appointment-series.mjs';
import { ABSENCE_MAX_SLOTS, absenceIdsByDay, createPersonalAbsences } from '../personal-absences.mjs';
import { createFreeSlots } from '../free-slots.mjs';
import { ATTENDANCES, planAttendance, statusSql } from '../attendance.mjs';
import { SyncRefusal, DOCTOLIB_STATUSES, SYNC_MAX_APPOINTMENTS, SYNC_MAX_DAYS } from '../doctolib-sync.mjs';
import { SYNC_MAX_ABSENCES } from '../doctolib-absences.mjs';
import {
  SUPER_ADMIN_PROFILE_ID, isApplicationSuperAdmin, getAccessibleBillingOfficeIds, hasOfficePermission,
  restrictAccessToPermissions
} from '../access.mjs';
import { OFFICE_OPENING_DAY_KEYS } from '../agenda.mjs';
import { parseOfficeOpeningHours } from '../office-settings.mjs';
import { localDateKey } from '../time-zone.mjs';

/** @param {import('express').Express} app @param {Record<string, any>} deps */
export function registerAppointmentRoutes(app, deps) {
  const {
    appointmentSeries, authIntegrationToken, authMiddleware, authSessionOrToken, canUserAccessAppointment,
    canUserAccessPatient, createAppointmentSchema, createPatientSchema, createQuickPatientForAppointment, db,
    decryptSensitiveField, doctolibAgendaLimiter, doctolibSync, encryptSensitiveField,
    findOrCreatePrivatePlaceholderPatient, findPatientsBySameName, firstCalendarIdByOffice,
    getAccessibleCalendarIdsForUser, getDefaultCalendarForUser, getUserOfficeOptions, hidesDoctolibAbsenceNotes,
    insertAppointment, invoicedPractitionerRefusal, isOfficeAccessible, isPatientProcessingRestricted,
    normalizeColorHex, parseDoctolibAgendaBody, parseVisibleUserIds, PROCESSING_RESTRICTED_MESSAGE,
    readAgendaSettings, readAppointmentPeriod, requireAnyPermission, requirePermission, resolveAppointmentCalendarId,
    resolveUserIdFromPractitionerText, routeOfficeScope, safeDecryptField, updatedPractitionerUserId, usesDoctolib,
    visibleLocalCalendars, writeAuditLog
  } = deps;

  // --- Extension Doctolib : reconnaissance d'un patient et mise à jour de l'agenda (server/lib/doctolib-sync.mjs) ---
  const doctolibRefSchema = z.string().regex(/^[0-9a-f]{64}$/);
  const doctolibPersonSchema = z.object({
    lastName: createPatientSchema.shape.lastName,
    firstName: createPatientSchema.shape.firstName,
    birthName: z.string().max(100).optional().default(''),
    birthDate: z.literal('').or(z.string().date()).optional().default(''),
    // Sûrement complète ? Doctolib donne un 1er du mois quand il ne connaît que le mois ou l'année.
    birthDateComplete: z.boolean().optional().default(false)
  });
  const doctolibMatchSchema = z.object({ ref: doctolibRefSchema.optional(), startsAt: z.string().datetime({ offset: true }), patient: doctolibPersonSchema });
  const doctolibAgendaSchema = z.object({
    from: z.string().date(),
    to: z.string().date(),
    agendas: z.array(z.object({ id: z.string().min(1).max(40), calendarId: z.number().int().positive() })).min(1).max(50),
    // Rendez-vous que l'extension n'a pas su lire : connus, ils ne passent pas pour absents.
    unreadableRefs: z.array(doctolibRefSchema).max(SYNC_MAX_APPOINTMENTS).optional().default([]),
    appointments: z.array(z.object({
      ref: doctolibRefSchema,
      agendaId: z.string().min(1).max(40),
      startsAt: z.string().datetime({ offset: true }),
      status: z.enum(DOCTOLIB_STATUSES),
      patient: doctolibPersonSchema.extend({
        deleted: z.boolean().optional().default(false),
        // Coordonnées : seulement à l'application, et seulement pour un nouveau patient.
        contact: createPatientSchema.pick({
          sex: true, mobilePhone: true, landlinePhone: true, email: true, address1: true, postalCode: true, city: true, country: true, socialSecurityNumber: true
        }).optional()
      })
    })),
    // Absences du praticien, avec leur note comme titre. Sans le champ, celles déjà reprises restent telles quelles.
    absences: z.array(z.object({
      ref: doctolibRefSchema,
      agendaId: z.string().min(1).max(40),
      startsAt: z.string().datetime({ offset: true }),
      endsAt: z.string().datetime({ offset: true }),
      title: z.string().max(300).optional().default('')
    })).max(SYNC_MAX_ABSENCES).optional(),
    // Faux si une absence n'a pas pu être lue : aucune n'est alors retirée.
    absencesComplete: z.boolean().optional().default(true)
  });

  const freeSlotsQuerySchema = z.object({
    officeId: z.coerce.number().int().positive(),
    from: z.string().date().optional(),
    calendars: z.enum(['mine', 'all']).optional().default('mine'),
    // Jours de la semaine, de 1 (lundi) à 7 (dimanche).
    days: z.string().regex(/^[1-7](,[1-7]){0,6}$/).transform((value) => value.split(',').map(Number)).optional(),
    moment: z.enum(['morning', 'afternoon', 'evening']).optional(),
    notBefore: z.string().datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional().default(5)
  });

  // Date d'une série telle que la personne l'a vue dans l'aperçu : les gênes affichées, et donc acceptées.
  const seriesSlotSeenSchema = {
    closed: z.boolean(),
    conflictIds: z.array(z.number().int().positive()).max(200)
  };
  const createSeriesSchema = createAppointmentSchema.omit({ startsAt: true, consultationId: true, onlyIfFree: true }).extend({
    starts: z.array(z.string().datetime({ offset: true })).min(1).max(SERIES_MAX_APPOINTMENTS),
    everyWeeks: z.number().int().min(1).max(SERIES_MAX_WEEKS),
    count: z.number().int().min(1).max(10000).optional().nullable(),
    until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable()
  }).refine((data) => Boolean(data.until) !== Boolean(data.count), 'Une date de fin ou un nombre de fois');
  const seriesScopeSchema = z.enum(['following', 'upcoming']);
  // Absence : une suite de créneaux personnels, créés ensemble.
  const createAbsenceSchema = createAppointmentSchema.pick({
    practitioner: true, reason: true, localCalendarId: true, officeId: true
  }).extend({
    privateReason: z.string().trim().min(1).max(300),
    starts: z.array(z.string().datetime({ offset: true })).min(1).max(ABSENCE_MAX_SLOTS)
  });
  // Fin exclue ; null : une seule séance.
  const absenceRangeSchema = z.object({
    startsAt: z.string().datetime({ offset: true }),
    endsAt: z.string().datetime({ offset: true }).nullable()
  });
  const appointmentIdsSchema = z.array(z.number().int().positive()).max(ABSENCE_MAX_SLOTS);

  app.get('/api/appointments', authMiddleware, requirePermission('read-agenda'), (req, res) => {
    const period = readAppointmentPeriod(req.query);
    if (!period) return res.status(400).json({ message: 'Période invalide' });
    const requestedOfficeId = Number(req.query.officeId);
    const officeIdFilter = Number.isInteger(requestedOfficeId) && requestedOfficeId > 0 ? requestedOfficeId : null;
    if (!isOfficeAccessible(req.userAccess, officeIdFilter)) {
      return res.status(403).json({ message: 'Accès refusé - cabinet non autorisé' });
    }
    const agendaConfig = readAgendaSettings(req.user.sub, officeIdFilter);
    const accessibleCalendarIds = new Set(getAccessibleCalendarIdsForUser(req.user.sub, officeIdFilter, routeOfficeScope(req.userAccess)));
    const userOffices = getUserOfficeOptions(req.user.sub);
    const firstCalendarByOffice = firstCalendarIdByOffice();

    // Les 30 derniers jours et aujourd'hui servent aux chiffres, même hors de la période demandée.
    const statsDay = (/** @type {number} */ days) => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const rows = db
      .prepare(
        // Même règle que le tableau de bord : « À confirmer » devient « Terminé » dès qu'une consultation existe.
        `SELECT a.id, a.starts_at, a.reason_cipher, a.local_calendar_id, a.office_id, p.office_id AS patient_office_id,
              CASE WHEN a.status = 'A confirmer' AND (a.consultation_id IS NOT NULL OR EXISTS (
                SELECT 1 FROM consultations c WHERE c.patient_id = a.patient_id AND date(c.started_at) = date(a.starts_at)
              )) THEN 'Termine' ELSE ${statusSql('a')} END AS status,
              a.is_private, a.private_label_cipher,
              p.cipher_full_name
       FROM appointments a
       LEFT JOIN patients p ON p.id = a.patient_id
       WHERE (a.is_private = 1 OR (p.id IS NOT NULL AND p.is_deleted = 0))
         AND ((a.starts_at >= ? AND a.starts_at < ?) OR (a.starts_at >= ? AND a.starts_at < ?))
       ORDER BY a.starts_at ASC`
      )
      .all(period.from, period.to, statsDay(-32), statsDay(2));

    const currentUser = db.prepare('SELECT id, color_hex FROM users WHERE id = ?').get(req.user.sub);
    const practitionerColor = normalizeColorHex(currentUser?.color_hex, '#4d92d1');

    const appointments = rows
      .filter((row) => {
        if (row.starts_at < period.from || row.starts_at >= period.to) return false;
        const effectiveCalendarId = resolveAppointmentCalendarId(row, firstCalendarByOffice);
        if (effectiveCalendarId == null) {
          return false;
        }
        return accessibleCalendarIds.has(effectiveCalendarId);
      })
      .map((row) => ({
        isPrivate: Number(row.is_private) === 1,
        id: Number(row.id),
        time: new Intl.DateTimeFormat('fr-FR', {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false
        }).format(new Date(row.starts_at)),
        startsAt: String(row.starts_at),
        calendarId: resolveAppointmentCalendarId(row, firstCalendarByOffice),
        patient: Number(row.is_private) === 1 ? 'Prive' : decryptSensitiveField(row.cipher_full_name),
        reason: decryptSensitiveField(row.reason_cipher),
        status: row.status
      }));

    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth();
    const currentDay = now.getDate();
    const monthStart = new Date(currentYear, currentMonth, 1);
    const nextMonthStart = new Date(currentYear, currentMonth + 1, 1);
    const monthStartIso = monthStart.toISOString();
    const nextMonthStartIso = nextMonthStart.toISOString();

    const isAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
    const accessibleOfficeIds = isAdmin ? [] : getAccessibleBillingOfficeIds(req.userAccess);

    const consultationsToday = rows
      .filter((row) => {
        const effectiveCalendarId = resolveAppointmentCalendarId(row, firstCalendarByOffice);
        if (effectiveCalendarId == null || !accessibleCalendarIds.has(effectiveCalendarId)) {
          return false;
        }

        const startsAt = new Date(row.starts_at);
        if (Number.isNaN(startsAt.getTime())) {
          return false;
        }

        return startsAt.getFullYear() === currentYear
          && startsAt.getMonth() === currentMonth
          && startsAt.getDate() === currentDay;
      })
      .length;

    let newPatients = 0;

    if (officeIdFilter !== null) {
      newPatients = Number(
        db
          .prepare(
            `SELECT COUNT(*) AS count
           FROM patients
           WHERE is_deleted = 0
             AND office_id = ?
             AND created_at >= ?
             AND created_at < ?`
          )
          .get(officeIdFilter, monthStartIso, nextMonthStartIso)?.count ?? 0
      );
    } else if (isAdmin) {
      newPatients = Number(
        db
          .prepare(
            `SELECT COUNT(*) AS count
           FROM patients
           WHERE is_deleted = 0
             AND created_at >= ?
             AND created_at < ?`
          )
          .get(monthStartIso, nextMonthStartIso)?.count ?? 0
      );
    } else if (accessibleOfficeIds.length > 0) {
      const placeholders = accessibleOfficeIds.map(() => '?').join(', ');
      newPatients = Number(
        db
          .prepare(
            `SELECT COUNT(*) AS count
           FROM patients
           WHERE is_deleted = 0
             AND created_at >= ?
             AND created_at < ?
             AND (office_id IN (${placeholders}) OR office_id IS NULL)`
          )
          .get(monthStartIso, nextMonthStartIso, ...accessibleOfficeIds)?.count ?? 0
      );
    }

    const rollingWindowEnd = new Date();
    const rollingWindowStart = new Date(rollingWindowEnd);
    rollingWindowStart.setDate(rollingWindowStart.getDate() - 30);

    const calendarsById = new Map(agendaConfig.localCalendars.map((calendar) => [Number(calendar.id), calendar]));
    const scopedOfficeIds = Array.from(
      new Set(
        agendaConfig.localCalendars
          .filter((calendar) => accessibleCalendarIds.has(Number(calendar.id)))
          .map((calendar) => (calendar.officeId != null ? Number(calendar.officeId) : null))
          .filter((officeId) => Number.isInteger(officeId) && officeId > 0)
      )
    );

    const officeOpeningHoursById = new Map();
    if (scopedOfficeIds.length > 0) {
      const placeholders = scopedOfficeIds.map(() => '?').join(', ');
      const officeRows = db
        .prepare(`SELECT id, opening_hours_json FROM offices WHERE id IN (${placeholders})`)
        .all(...scopedOfficeIds);

      for (const officeRow of officeRows) {
        const officeId = Number(officeRow.id);
        if (!Number.isInteger(officeId) || officeId <= 0) {
          continue;
        }
        officeOpeningHoursById.set(officeId, parseOfficeOpeningHours(officeRow.opening_hours_json));
      }
    }

    const parseTimeToMinutes = (value) => {
      const match = /^(\d{2}):(\d{2})$/.exec(String(value ?? '').trim());
      if (!match) {
        return null;
      }

      const hours = Number(match[1]);
      const minutes = Number(match[2]);
      if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
        return null;
      }

      return (hours * 60) + minutes;
    };

    const getDayOpenIntervals = (date) => {
      const dayKey = OFFICE_OPENING_DAY_KEYS[(date.getDay() + 6) % 7];
      const startBound = (agendaConfig.settings.dayStartHour ?? 8) * 60;
      const endBound = (agendaConfig.settings.dayEndHour ?? 20) * 60;

      const intervals = [];
      for (const officeId of scopedOfficeIds) {
        const openingHours = officeOpeningHoursById.get(officeId);
        const ranges = Array.isArray(openingHours?.[dayKey]) ? openingHours[dayKey] : [];
        for (const range of ranges) {
          const start = parseTimeToMinutes(range.start);
          const end = parseTimeToMinutes(range.end);
          if (start == null || end == null || end <= start) {
            continue;
          }

          const clampedStart = Math.max(startBound, start);
          const clampedEnd = Math.min(endBound, end);
          if (clampedEnd <= clampedStart) {
            continue;
          }

          intervals.push({ start: clampedStart, end: clampedEnd });
        }
      }

      if (intervals.length === 0) {
        return [];
      }

      intervals.sort((a, b) => a.start - b.start || a.end - b.end);
      const merged = [];
      for (const interval of intervals) {
        const last = merged[merged.length - 1];
        if (!last || interval.start > last.end) {
          merged.push({ ...interval });
        } else {
          last.end = Math.max(last.end, interval.end);
        }
      }

      return merged;
    };

    let consultationsRollingMonth = 0;
    for (const row of rows) {
      const effectiveCalendarId = resolveAppointmentCalendarId(row, firstCalendarByOffice);
      if (effectiveCalendarId == null || !accessibleCalendarIds.has(effectiveCalendarId)) {
        continue;
      }

      const startsAt = new Date(row.starts_at);
      if (Number.isNaN(startsAt.getTime())) {
        continue;
      }

      if (startsAt >= rollingWindowStart && startsAt <= rollingWindowEnd) {
        consultationsRollingMonth += 1;
      }
    }

    let openMinutesRollingMonth = 0;
    if (scopedOfficeIds.length > 0) {
      const dayCursor = new Date(rollingWindowStart);
      dayCursor.setHours(0, 0, 0, 0);
      const endDay = new Date(rollingWindowEnd);
      endDay.setHours(0, 0, 0, 0);

      while (dayCursor <= endDay) {
        const dayStart = new Date(dayCursor);
        const dayEnd = new Date(dayCursor);
        dayEnd.setDate(dayEnd.getDate() + 1);

        const sliceStart = new Date(Math.max(dayStart.getTime(), rollingWindowStart.getTime()));
        const sliceEnd = new Date(Math.min(dayEnd.getTime(), rollingWindowEnd.getTime()));

        if (sliceEnd > sliceStart) {
          const intervals = getDayOpenIntervals(dayCursor);
          for (const interval of intervals) {
            const intervalStart = new Date(dayCursor);
            intervalStart.setHours(0, 0, 0, 0);
            intervalStart.setMinutes(interval.start);

            const intervalEnd = new Date(dayCursor);
            intervalEnd.setHours(0, 0, 0, 0);
            intervalEnd.setMinutes(interval.end);

            const effectiveStart = new Date(Math.max(intervalStart.getTime(), sliceStart.getTime()));
            const effectiveEnd = new Date(Math.min(intervalEnd.getTime(), sliceEnd.getTime()));
            if (effectiveEnd > effectiveStart) {
              openMinutesRollingMonth += (effectiveEnd.getTime() - effectiveStart.getTime()) / 60000;
            }
          }
        }

        dayCursor.setDate(dayCursor.getDate() + 1);
      }
    }

    const defaultSessionDurationMinutes = Math.max(5, Number(agendaConfig.settings.defaultSessionDurationMinutes ?? 30));
    const theoreticalCapacity = openMinutesRollingMonth / defaultSessionDurationMinutes;
    const occupancyPercent = theoreticalCapacity > 0
      ? Math.max(0, Math.min(100, (consultationsRollingMonth / theoreticalCapacity) * 100))
      : 0;
    const occupancyRate = `${occupancyPercent.toFixed(1).replace('.', ',')}%`;

    const stats = {
      consultationsToday,
      newPatients,
      occupancyRate
    };

    writeAuditLog(req.user.sub, 'READ_LIST', 'appointments', null, { count: appointments.length });
    return res.json({
      appointments,
      stats,
      agendaSettings: agendaConfig.settings,
      localCalendars: visibleLocalCalendars(req.userAccess, agendaConfig.localCalendars),
      practitionerColor,
      offices: userOffices,
      selectedOfficeId: officeIdFilter
    });
  });

  // Anti-doublon de l'intégration : un RDV existe-t-il déjà pour ce patient à cet instant ?
  // datetime() normalise le fuseau : « 13:00+01:00 » et « 12:00Z » sont le même RDV.
  function findAppointmentAtInstant(patientId, startsAt) {
    return db
      .prepare(
        `SELECT id FROM appointments
       WHERE patient_id = ? AND (starts_at = ? OR datetime(starts_at) = datetime(?))
       LIMIT 1`
      )
      .get(patientId, startsAt, startsAt);
  }

  // Consultation correspondant à un RDV, selon la règle de l'agenda : celle liée au RDV
  // OsteoSoft, sinon la plus récente du patient le même jour.
  function findConsultationForAppointment(patientId, startsAt, appointmentId) {
    const row = db
      .prepare(
        `SELECT COALESCE(
         (SELECT c.id FROM appointments a JOIN consultations c ON c.id = a.consultation_id WHERE a.id = ?),
         (SELECT id FROM consultations
          WHERE patient_id = ? AND date(started_at) = date(?)
          ORDER BY datetime(started_at) DESC, id DESC LIMIT 1)
       ) AS id`
      )
      .get(appointmentId ?? null, patientId, startsAt);
    return row?.id ?? null;
  }

  // Pré-vérification de l'extension, à l'ouverture d'un RDV Doctolib.
  app.get('/api/integrations/doctolib/appointment-exists', authSessionOrToken, requirePermission('create-appointment'), (req, res) => {
    const patientId = Number(req.query.patientId);
    const startsAt = typeof req.query.startsAt === 'string' ? req.query.startsAt : '';
    if (!Number.isInteger(patientId) || patientId <= 0 || !startsAt) {
      return res.status(400).json({ message: 'Paramètres invalides' });
    }
    // Seulement pour un patient que la personne a le droit de voir : sinon la réponse dirait si un
    // patient d'un autre cabinet a rendez-vous, et à quelle heure.
    if (!canUserAccessPatient(patientId, req.userAccess)) {
      return res.status(403).json({ message: 'Patient inaccessible' });
    }
    const appointment = findAppointmentAtInstant(patientId, startsAt);
    return res.json({
      exists: Boolean(appointment),
      consultationId: findConsultationForAppointment(patientId, startsAt, appointment?.id)
    });
  });

  /**
   * Cabinet et agenda d'un nouveau rendez-vous (seul ou en série), avec les droits de la personne.
   * @param {any} req @param {any} data corps validé @param {boolean} isPrivateAppointment
   * @returns {{ refusal: { status: number, body: any }, officeId?: undefined, calendarId?: undefined } | { refusal?: undefined, officeId: number | null, calendarId: number }}
   */
  function resolveAppointmentPlace(req, { officeId, localCalendarId, patientId }, isPrivateAppointment) {
    const userOfficeIds = new Set(Array.isArray(req.userAccess?.officeIds) ? req.userAccess.officeIds : []);
    let effectiveOfficeId = Number.isInteger(Number(officeId)) && Number(officeId) > 0 ? Number(officeId) : null;
    // Aucun cabinet autorisé = aucun accès (seul le super administrateur global voit tout).
    if (!isApplicationSuperAdmin(req.userAccess)
      && (userOfficeIds.size === 0 || (effectiveOfficeId !== null && !userOfficeIds.has(effectiveOfficeId)))) {
      return { refusal: { status: 403, body: { error: 'Office access denied' } } };
    }

    let effectiveCalendarId = Number.isInteger(Number(localCalendarId)) && Number(localCalendarId) > 0 ? Number(localCalendarId) : null;

    if (effectiveCalendarId !== null) {
      const calendar = db
        .prepare('SELECT id, office_id FROM local_calendars WHERE id = ?')
        .get(effectiveCalendarId);
      if (!calendar) {
        return { refusal: { status: 404, body: { error: 'Calendar not found' } } };
      }

      const accessibleCalendarIds = new Set(getAccessibleCalendarIdsForUser(req.user.sub, effectiveOfficeId, routeOfficeScope(req.userAccess)));
      if (!accessibleCalendarIds.has(effectiveCalendarId)) {
        return { refusal: { status: 403, body: { error: 'Calendar access denied' } } };
      }

      const calendarOfficeId = calendar.office_id != null ? Number(calendar.office_id) : null;
      if (calendarOfficeId !== null) {
        effectiveOfficeId = calendarOfficeId;
      }
    } else {
      // Sans agenda choisi : le premier agenda du cabinet du rendez-vous (cabinet demandé, sinon celui
      // du patient choisi s'il est un cabinet de la personne), jamais celui d'un autre cabinet. Aucun
      // agenda : refus. (Patient d'un cabinet hors de portée : refusé plus bas, comme avant.)
      if (effectiveOfficeId === null && !isPrivateAppointment && Number.isInteger(Number(patientId)) && Number(patientId) > 0) {
        /** @type {any} */
        const patientOffice = db.prepare('SELECT office_id FROM patients WHERE id = ? AND is_deleted = 0').get(Number(patientId));
        const patientOfficeId = patientOffice?.office_id != null ? Number(patientOffice.office_id) : null;
        if (patientOfficeId !== null && (isApplicationSuperAdmin(req.userAccess) || userOfficeIds.has(patientOfficeId))) {
          effectiveOfficeId = patientOfficeId;
        }
      }
      const fallbackCalendar = getDefaultCalendarForUser(req.user.sub, effectiveOfficeId, routeOfficeScope(req.userAccess));
      if (!fallbackCalendar) {
        return {
          refusal: {
            status: 400,
            body: {
              error: 'No calendar for office',
              message: 'Aucun agenda disponible pour ce cabinet : créez un agenda (Paramètres, Agenda) ou choisissez-en un avant de prendre le rendez-vous.'
            }
          }
        };
      }
      effectiveCalendarId = fallbackCalendar.id;
      if (fallbackCalendar.officeId != null) {
        effectiveOfficeId = Number(fallbackCalendar.officeId);
      }
    }

    return { officeId: effectiveOfficeId, calendarId: effectiveCalendarId };
  }

  /**
   * Patient d'un nouveau rendez-vous : choisi, créé par son nom, ou fiche technique d'un créneau personnel.
   * Un nom déjà porté par une fiche que la personne peut voir est refusé avec ces fiches : c'est à la personne de dire si c'est le même patient.
   * @param {any} req @param {any} data corps validé @param {boolean} isPrivateAppointment @param {number | null} effectiveOfficeId
   * @returns {{ refusal: { status: number, body: any }, patientId?: undefined } | { refusal?: undefined, patientId: number }}
   */
  function resolveAppointmentPatient(req, { patientId, patientFirstName, patientLastName, createDespiteSameName }, isPrivateAppointment, effectiveOfficeId) {
    let effectivePatientId = null;
    if (isPrivateAppointment) {
      effectivePatientId = findOrCreatePrivatePlaceholderPatient(effectiveOfficeId);
    } else if (Number.isInteger(Number(patientId)) && Number(patientId) > 0) {
      const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(Number(patientId));
      if (!patient) {
        return { refusal: { status: 404, body: { error: 'Patient not found' } } };
      }
      effectivePatientId = Number(patientId);
    } else {
      const sameName = createDespiteSameName ? []
        : findPatientsBySameName(patientLastName, patientFirstName).filter((patient) => canUserAccessPatient(patient.id, req.userAccess));
      if (sameName.length > 0) {
        // Date de naissance et téléphone : seulement pour qui a le droit de consulter la liste des patients.
        const patientListAccess = restrictAccessToPermissions(req.userAccess, ['read-patient-list']);
        return {
          refusal: {
            status: 409,
            body: {
              code: 'SAME_NAME_PATIENT',
              message: 'Une fiche existe déjà à ce nom. Rien n\'a été créé : dites s\'il s\'agit de la même personne.',
              patients: sameName.map((patient) => canUserAccessPatient(patient.id, patientListAccess) ? patient : { ...patient, birthDate: '', phone: '' })
            }
          }
        };
      }
      const quickPatientId = createQuickPatientForAppointment(patientLastName, patientFirstName, effectiveOfficeId);
      if (!Number.isInteger(quickPatientId) || quickPatientId <= 0) {
        return { refusal: { status: 400, body: { error: 'Patient information required' } } };
      }
      effectivePatientId = quickPatientId;
    }

    // Un rendez-vous rattache le patient au cabinet de l'agenda : il ne se prend que pour un patient
    // que la personne a déjà le droit de voir (patient choisi, ou créé dans son cabinet).
    if (!isPrivateAppointment && !canUserAccessPatient(effectivePatientId, req.userAccess)) {
      return { refusal: { status: 403, body: { error: 'Patient access denied' } } };
    }

    return { patientId: effectivePatientId };
  }

  app.post('/api/appointments', authSessionOrToken, requirePermission('create-appointment'), (req, res) => {
    const parsed = createAppointmentSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid payload', details: parsed.error.flatten() });
    }

    const { isPrivate, privateReason, practitioner, startsAt, reason, status, consultationId } = parsed.data;

    const isPrivateAppointment = isPrivate === true || isPrivate === 1 || isPrivate === '1';
    const trimmedPrivateReason = String(privateReason ?? '').trim();
    if (isPrivateAppointment && !trimmedPrivateReason) {
      return res.status(400).json({ error: 'Invalid privateReason' });
    }

    const place = resolveAppointmentPlace(req, parsed.data, isPrivateAppointment);
    if (place.refusal) {
      return res.status(place.refusal.status).json(place.refusal.body);
    }

    // Avant l'enregistrement d'un éventuel nouveau patient : un refus n'écrit rien.
    if (parsed.data.onlyIfFree && !freeSlots.isFree(place.officeId, place.calendarId, startsAt)) {
      return res.status(409).json({ code: 'SLOT_TAKEN', message: 'Ce créneau vient d\'être pris. Rien n\'a été créé.' });
    }

    const effectiveConsultationId = Number.isInteger(Number(consultationId)) && Number(consultationId) > 0 ? Number(consultationId) : null;

    const patient = resolveAppointmentPatient(req, parsed.data, isPrivateAppointment, place.officeId);
    if (patient.refusal) {
      return res.status(patient.refusal.status).json(patient.refusal.body);
    }
    const effectivePatientId = patient.patientId;

    // Intégration (extension Doctolib) : un re-clic ne doit pas recréer le même RDV.
    // Limité au jeton pour ne rien changer au comportement de l'agenda.
    const doctolibRef = req.user.integration ? parsed.data.doctolibRef : undefined;
    if (req.user.integration) {
      if (findAppointmentAtInstant(effectivePatientId, startsAt)
        || (doctolibRef && doctolibSync.findLink(doctolibRef, [Number(place.officeId)]))) {
        return res.status(409).json({ error: 'Ce rendez-vous existe déjà dans OsteoSoft pour ce patient.' });
      }
    }

    if (effectiveConsultationId !== null) {
      if (isPrivateAppointment) {
        return res.status(400).json({ error: 'Private appointment cannot link consultation' });
      }

      const consultation = db
        .prepare('SELECT id, patient_id FROM consultations WHERE id = ?')
        .get(effectiveConsultationId);
      if (!consultation) {
        return res.status(404).json({ error: 'Consultation not found' });
      }
      if (Number(consultation.patient_id) !== Number(effectivePatientId)) {
        return res.status(400).json({ error: 'Consultation does not belong to patient' });
      }
    }

    try {
      const result = insertAppointment({
        patientId: effectivePatientId,
        startsAt,
        status,
        reason,
        practitioner: String(practitioner ?? '').trim().slice(0, 120),
        calendarId: place.calendarId,
        officeId: place.officeId,
        consultationId: effectiveConsultationId,
        privateReason: isPrivateAppointment ? trimmedPrivateReason : null
      });
      if (doctolibRef && !isPrivateAppointment && place.officeId !== null) {
        doctolibSync.recordLink(place.officeId, doctolibRef, Number(result.lastInsertRowid));
      }

      const newAppointment = db
        .prepare(
          `SELECT a.id, a.starts_at, a.reason_cipher, a.status, a.local_calendar_id, a.is_private,
                p.cipher_full_name
         FROM appointments a
         LEFT JOIN patients p ON p.id = a.patient_id
         WHERE a.id = ?`
        )
        .get(result.lastInsertRowid);

      res.status(201).json({
        appointment: {
          id: Number(newAppointment.id),
          time: new Intl.DateTimeFormat('fr-FR', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
          }).format(new Date(newAppointment.starts_at)),
          patient: Number(newAppointment.is_private) === 1 ? 'Prive' : decryptSensitiveField(newAppointment.cipher_full_name),
          reason: decryptSensitiveField(newAppointment.reason_cipher),
          status: newAppointment.status
        }
      });
    } catch (ex) {
      console.error('Failed to create appointment:', ex);
      return res.status(500).json({ error: 'Failed to create appointment' });
    }
  });

  // --- Créneaux personnels (server/lib/personal-absences.mjs) ---
  const personalAbsences = createPersonalAbsences(db, {
    appointmentSeries, insertAppointment, encrypt: encryptSensitiveField, decrypt: decryptSensitiveField
  });

  // Menu d'un rendez-vous Doctolib : même règle de reconnaissance que l'agenda. En POST, pour que le nom du
  // patient ne soit jamais dans une adresse. Mêmes informations que la recherche de patients déjà ouverte au jeton.
  app.post('/api/integrations/doctolib/match', authIntegrationToken, doctolibAgendaLimiter, requirePermission('read-patient-list'), (req, res) => {
    const parsed = doctolibMatchSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Ce rendez-vous Doctolib n\'a pas la forme attendue.' });
    }
    const { ref, startsAt, patient } = parsed.data;
    const link = ref ? doctolibSync.findLink(ref, routeOfficeScope(req.userAccess)) : undefined;
    const { patientId, check } = doctolibSync.matchPatient(patient, req.userAccess, link?.patient_id ?? null);
    if (patientId === null) {
      return res.json({ patientId, check, appointmentExists: false, consultationId: null, note: null });
    }
    const atInstant = findAppointmentAtInstant(patientId, startsAt);
    return res.json({
      patientId,
      check: null,
      appointmentExists: Boolean(atInstant || link),
      consultationId: findConsultationForAppointment(patientId, startsAt, atInstant?.id),
      note: atInstant || !link ? null
        : link.appointment_id === null ? 'RDV supprimé dans OsteoSoft : il n\'est pas recréé.'
          : link.patient_id !== patientId ? 'RDV déjà dans OsteoSoft, au nom d\'un autre patient : à vérifier dans l\'agenda.'
          : 'RDV déjà dans OsteoSoft, à une autre heure : mettez l\'agenda à jour depuis l\'agenda Doctolib.'
    });
  });

  /** Résumé ou application : mêmes contrôles, puis `action`. Aucun nom de patient dans les journaux. */
  const doctolibAgendaRoute = (action) => [
    authIntegrationToken, doctolibAgendaLimiter, requireAnyPermission(['create-appointment', 'edit-appointment']), parseDoctolibAgendaBody,
    (req, res) => {
      const accessibleIds = new Set(getAccessibleCalendarIdsForUser(req.user.sub, null, routeOfficeScope(req.userAccess)));
      const calendars = db.prepare(
        `SELECT c.id, c.name, c.office_id, o.name AS office_name FROM local_calendars c JOIN offices o ON o.id = c.office_id
       ORDER BY o.display_order ASC, o.id ASC, c.display_order ASC, c.id ASC`
      ).all().filter((row) => accessibleIds.has(Number(row.id)))
        .map((row) => ({ id: Number(row.id), name: String(row.name ?? '').trim(), officeId: Number(row.office_id), officeName: String(row.office_name ?? ''),
          // L'extension lit ce réglage avant d'envoyer la note d'une absence : masquée, elle ne part pas.
          hideAbsenceNotes: hidesDoctolibAbsenceNotes(Number(row.office_id)) }));
      const body = req.body ?? {};
      // Aucun agenda relié : l'extension demande la liste où choisir.
      if (action === 'preview' && Array.isArray(body.agendas) && body.agendas.length === 0) {
        return res.json({ calendars });
      }
      if (Array.isArray(body.appointments) && body.appointments.length > SYNC_MAX_APPOINTMENTS) {
        return res.status(400).json({
          code: 'TOO_MANY',
          message: `La période affichée contient ${body.appointments.length} rendez-vous : ${SYNC_MAX_APPOINTMENTS} au plus par mise à jour (et ${SYNC_MAX_DAYS} jours). Affichez une semaine.`
        });
      }
      const parsed = doctolibAgendaSchema.safeParse(body);
      if (!parsed.success || (action === 'apply' && typeof body.planId !== 'string')) {
        return res.status(400).json({ message: 'Les rendez-vous reçus n\'ont pas la forme attendue. Rien n\'a été écrit.' });
      }
      const user = {
        access: req.userAccess,
        userId: Number(req.user.sub),
        calendars,
        can: (permission, officeId) => isApplicationSuperAdmin(req.userAccess) || hasOfficePermission(req.userAccess, officeId, permission)
      };
      try {
        return res.json(action === 'preview' ? doctolibSync.preview(parsed.data, user) : doctolibSync.apply(parsed.data, user, body.planId));
      } catch (error) {
        if (error instanceof SyncRefusal) {
          return res.status(error.status).json(error.body);
        }
        console.error('Agenda Doctolib :', error instanceof Error ? error.message : error);
        return res.status(500).json({ message: 'La mise à jour n\'a pas pu être enregistrée. Rien n\'a été écrit.' });
      }
    }
  ];
  app.post('/api/integrations/doctolib/agenda/preview', ...doctolibAgendaRoute('preview'));
  app.post('/api/integrations/doctolib/agenda/apply', ...doctolibAgendaRoute('apply'));

  // --- Premier créneau disponible (server/lib/free-slots.mjs) ---
  const freeSlots = createFreeSlots(appointmentSeries);

  // Session seulement : le jeton de l'extension Doctolib n'y a pas accès. La réponse ne contient que des
  // dates et des agendas : ni patient, ni motif, ni intitulé de créneau personnel.
  app.get('/api/appointments/free-slots', authMiddleware, requirePermission('create-appointment'), (req, res) => {
    const parsed = freeSlotsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Recherche invalide : vérifiez le cabinet, la date et les filtres.' });
    }
    const { officeId, calendars: scope, ...search } = parsed.data;
    if (!isOfficeAccessible(req.userAccess, officeId)) {
      return res.status(403).json({ message: 'Accès refusé - cabinet non autorisé' });
    }
    if (usesDoctolib(officeId)) {
      return res.status(409).json({
        code: 'OFFICE_USES_DOCTOLIB',
        message: 'Ce cabinet prend ses rendez-vous sur Doctolib : cherchez le créneau dans Doctolib. OsteoSoft ne connaît pas tous ses rendez-vous.'
      });
    }

    const accessibleIds = new Set(getAccessibleCalendarIdsForUser(req.user.sub, officeId, routeOfficeScope(req.userAccess)));
    const calendars = db
      .prepare('SELECT id, name, is_visible_to_all, visible_user_ids FROM local_calendars WHERE office_id = ? ORDER BY display_order ASC, id ASC')
      .all(officeId)
      .filter((row) => accessibleIds.has(Number(row.id)));
    if (calendars.length === 0) {
      return res.status(409).json({ message: 'Aucun agenda visible dans ce cabinet.' });
    }
    // Un agenda n'a pas de propriétaire. « Le mien » : celui que je suis seul à voir, sinon le premier du
    // cabinet, comme dans la fenêtre « Nouveau rendez-vous ».
    const mine = calendars.find((row) => {
      const viewers = parseVisibleUserIds(row.visible_user_ids);
      return Number(row.is_visible_to_all) !== 1 && viewers.length === 1 && viewers[0] === Number(req.user.sub);
    }) ?? calendars[0];
    return res.json({
      myCalendarId: Number(mine.id),
      calendars: calendars.map((row) => ({ id: Number(row.id), name: String(row.name ?? '').trim() })),
      ...freeSlots.find({ officeId, calendarIds: (scope === 'all' ? calendars : [mine]).map((row) => Number(row.id)), ...search })
    });
  });

  /** @param {any} req @param {number | null} officeId */
  const seriesPlace = (req, officeId) => ({
    officeId, calendarIds: getAccessibleCalendarIdsForUser(req.user.sub, officeId, routeOfficeScope(req.userAccess))
  });

  /** Exécute une action sur une série ; un refus annule la transaction et devient la réponse. @param {any} res @param {() => any} action */
  function answerSeries(res, action) {
    try {
      return res.json(action());
    } catch (error) {
      if (error instanceof SeriesRefusal) {
        return res.status(error.status).json(error.body);
      }
      console.error('Série de rendez-vous :', error instanceof Error ? error.message : error);
      return res.status(500).json({ message: 'La série n\'a pas pu être enregistrée. Rien n\'a été modifié.' });
    }
  }

  /** Contrôles communs à l'aperçu et à la création. @param {any} req @param {any} data */
  function readNewSeries(req, data) {
    const isPrivateAppointment = [true, 1, '1'].includes(data.isPrivate);
    const place = resolveAppointmentPlace(req, data, isPrivateAppointment);
    if (place.refusal) throw new SeriesRefusal(place.refusal.status, place.refusal.body);
    // Patient choisi : droits vérifiés dès l'aperçu. Un nouveau patient n'est créé qu'à la validation.
    if (!isPrivateAppointment && data.patientId) {
      const patient = resolveAppointmentPatient(req, data, false, place.officeId);
      if (patient.refusal) throw new SeriesRefusal(patient.refusal.status, patient.refusal.body);
    }
    return { isPrivateAppointment, place, dates: buildSeriesDates(data) };
  }

  app.post('/api/appointments/series/preview', authMiddleware, requirePermission('create-appointment'), (req, res) => {
    const parsed = createSeriesSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Répétition invalide : vérifiez l\'intervalle et la fin de la série.' });
    }
    return answerSeries(res, () => {
      const { place, dates } = readNewSeries(req, parsed.data);
      return { occurrences: appointmentSeries.checkSlots(dates, seriesPlace(req, place.officeId)) };
    });
  });

  app.post('/api/appointments/series', authMiddleware, requirePermission('create-appointment'), (req, res) => {
    const parsed = createSeriesSchema.safeParse(req.body);
    const chosen = z.array(z.object({ startsAt: z.string().datetime({ offset: true }), ...seriesSlotSeenSchema })).max(SERIES_MAX_APPOINTMENTS)
      .safeParse(req.body?.occurrences);
    if (!parsed.success || !chosen.success) {
      return res.status(400).json({ message: 'Répétition invalide : vérifiez l\'intervalle et la fin de la série.' });
    }
    const data = parsed.data;
    const privateReason = String(data.privateReason ?? '').trim();
    return answerSeries(res, () => db.transaction(() => {
      const { isPrivateAppointment, place, dates } = readNewSeries(req, data);
      if (isPrivateAppointment && !privateReason) throw new SeriesRefusal(400, { message: 'Donnez un intitulé au créneau.' });
      const accepted = appointmentSeries.confirmCreation(dates, seriesPlace(req, place.officeId), chosen.data);
      const patient = resolveAppointmentPatient(req, data, isPrivateAppointment, place.officeId);
      if (patient.refusal) throw new SeriesRefusal(patient.refusal.status, patient.refusal.body);
      // Une seule date gardée : c'est un rendez-vous ordinaire.
      const seriesId = accepted.length > 1 ? crypto.randomUUID() : null;
      const absenceIds = isPrivateAppointment ? absenceIdsByDay(accepted) : [];
      const ids = accepted.map((startsAt, index) => Number(insertAppointment({
        patientId: patient.patientId,
        startsAt,
        status: data.status,
        reason: data.reason,
        practitioner: String(data.practitioner ?? '').trim(),
        calendarId: place.calendarId,
        officeId: place.officeId,
        privateReason: isPrivateAppointment ? privateReason : null,
        seriesId,
        absenceId: absenceIds[index] ?? null
      }).lastInsertRowid));
      writeAuditLog(req.user.sub, 'CREATE', 'appointments', String(ids[0]), {
        résumé: `Série de ${ids.length} rendez-vous créée, toutes les ${data.everyWeeks > 1 ? `${data.everyWeeks} ` : ''}semaines, du ${formatSeriesDate(accepted[0])} au ${formatSeriesDate(accepted[accepted.length - 1])}`,
        source: 'agenda-serie',
        seriesId
      });
      return { created: ids.length };
    }).immediate());
  });

  app.get('/api/appointments/:id/patient', authMiddleware, requirePermission('read-dashboard'), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: 'ID de rendez-vous invalide' });
    }

    const row = db.prepare('SELECT patient_id, office_id, is_private FROM appointments WHERE id = ?').get(id);
    if (!row) {
      return res.status(404).json({ message: 'Rendez-vous introuvable' });
    }

    if (Number(row.is_private) === 1) {
      return res.status(404).json({ message: 'Ce rendez-vous prive n\'est pas lie a une fiche patient.' });
    }

    if (!canUserAccessAppointment(row, req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé - rendez-vous d\'un autre cabinet' });
    }

    return res.json({ patientId: Number(row.patient_id) });
  });

  app.patch('/api/appointments/:id/consultation-meta', authMiddleware, requirePermission('create-consultation'), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: 'ID de rendez-vous invalide' });
    }

    const parsed = z
      .object({
        title: z.string().trim().max(255).optional(),
        practitioner: z.string().trim().max(255).optional(),
        linkStrategy: z.enum(['attach-existing', 'create-new']).optional()
      })
      .safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({ message: 'Payload invalide' });
    }

    const appointment = db
      .prepare('SELECT id, patient_id, starts_at, consultation_id, office_id FROM appointments WHERE id = ?')
      .get(id);

    if (!appointment) {
      return res.status(404).json({ message: 'Rendez-vous introuvable' });
    }

    if (!canUserAccessAppointment(appointment, req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé - rendez-vous d\'un autre cabinet' });
    }

    if (isPatientProcessingRestricted(appointment.patient_id)) {
      return res.status(409).json({ message: PROCESSING_RESTRICTED_MESSAGE, code: 'PROCESSING_RESTRICTED' });
    }

    const title = String(parsed.data.title ?? '').trim();
    const practitioner = String(parsed.data.practitioner ?? '').trim();
    const linkStrategy = parsed.data.linkStrategy;

    let existingConsultation = null;
    if (appointment.consultation_id != null) {
      existingConsultation = db
        .prepare('SELECT id, title, practitioner, user_id, started_at FROM consultations WHERE id = ?')
        .get(appointment.consultation_id);
    }

    if (!existingConsultation) {
      existingConsultation = db
        .prepare(
          `SELECT id, title, practitioner, user_id, started_at
         FROM consultations
         WHERE patient_id = ? AND date(started_at) = date(?)
         ORDER BY datetime(started_at) DESC, id DESC
         LIMIT 1`
        )
        .get(appointment.patient_id, appointment.starts_at);
    }

    if (existingConsultation && appointment.consultation_id == null && !linkStrategy) {
      return res.status(409).json({
        message: 'Une consultation existe deja sur ce creneau.',
        conflict: {
          existingConsultation: {
            id: Number(existingConsultation.id),
            title: safeDecryptField(String(existingConsultation.title ?? '')).trim(),
            practitioner: String(existingConsultation.practitioner ?? '').trim(),
            startedAt: String(existingConsultation.started_at ?? appointment.starts_at)
          }
        }
      });
    }

    let consultationId;
    let linkedToExisting = false;
    if (existingConsultation && (appointment.consultation_id != null || linkStrategy !== 'create-new')) {
      consultationId = Number(existingConsultation.id);
      const refusal = invoicedPractitionerRefusal(existingConsultation, practitioner);
      if (refusal) return res.status(409).json(refusal);
      db.prepare('UPDATE consultations SET title = ?, practitioner = ?, user_id = ? WHERE id = ?').run(
        encryptSensitiveField(title),
        practitioner,
        updatedPractitionerUserId(existingConsultation, practitioner),
        consultationId
      );
      linkedToExisting = true;
    } else {
      const created = db
        .prepare(
          `INSERT INTO consultations (
           patient_id, started_at, office_id, practitioner, user_id, title, important,
           eva_before, eva_after, profile
         ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 'Adulte')`
        )
        .run(appointment.patient_id, appointment.starts_at, appointment.office_id ?? null, practitioner, resolveUserIdFromPractitionerText(practitioner), encryptSensitiveField(title));
      consultationId = Number(created.lastInsertRowid);
    }

    db.prepare('UPDATE appointments SET consultation_id = ? WHERE id = ?').run(consultationId, id);

    writeAuditLog(req.user.sub, 'UPDATE', 'consultations', String(consultationId), {
      source: 'agenda-modal',
      appointmentId: id,
      practitioner
    });

    return res.json({
      consultation: {
        id: consultationId,
        title,
        practitioner,
        linkedToExisting
      }
    });
  });

  /**
   * Texte qui peut parler de santé (note de déplacement, motif d'annulation) : chiffré dans le journal, comme
   * l'avant et l'après d'une fiche. Le nom finit par « Cipher » : une sauvegarde le rechiffre (lib/backup-rekey.mjs).
   * @param {string} name @param {string | undefined} text
   */
  function auditSecret(name, text) {
    return text ? { [`${name}Cipher`]: encryptSensitiveField(text) } : {};
  }

  app.patch('/api/appointments/:id/reschedule', authMiddleware, requirePermission('edit-appointment'), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: 'ID de rendez-vous invalide' });
    }

    const parsed = z
      .object({
        startsAt: z.string().trim().min(1).max(64),
        note: z.string().trim().max(500).optional()
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Payload invalide' });
    }

    const parsedDate = new Date(parsed.data.startsAt);
    if (Number.isNaN(parsedDate.getTime())) {
      return res.status(400).json({ message: 'Date invalide' });
    }
    const startsAtIso = parsedDate.toISOString();

    const appointment = db
      .prepare('SELECT id, office_id, patient_id, starts_at FROM appointments WHERE id = ?')
      .get(id);
    if (!appointment) {
      return res.status(404).json({ message: 'Rendez-vous introuvable' });
    }

    if (!canUserAccessAppointment(appointment, req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé - rendez-vous d\'un autre cabinet' });
    }

    // Un créneau déplacé seul quitte son absence : il ne sera ni modifié ni supprimé avec elle.
    db.prepare('UPDATE appointments SET starts_at = ?, absence_id = NULL WHERE id = ?').run(startsAtIso, id);

    writeAuditLog(req.user.sub, 'UPDATE', 'appointments', String(id), {
      source: 'agenda-reschedule',
      previousStartsAt: String(appointment.starts_at ?? ''),
      newStartsAt: startsAtIso,
      ...auditSecret('note', parsed.data.note)
    });

    return res.json({ appointment: { id, startsAt: startsAtIso } });
  });

  /**
   * Note, corrige ou retire (null) la présence à un seul rendez-vous, même s'il fait partie d'une série.
   * @param {any} req @param {any} res @param {number} id @param {import('../attendance.mjs').Attendance | null} attendance
   */
  function noteAttendance(req, res, id, attendance) {
    /** @type {any} */
    const appointment = db
      .prepare('SELECT id, office_id, patient_id, starts_at, status, attendance_detail, is_private FROM appointments WHERE id = ?')
      .get(id);
    if (!appointment) {
      return res.status(404).json({ message: 'Rendez-vous introuvable' });
    }
    if (!canUserAccessAppointment(appointment, req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé - rendez-vous d\'un autre cabinet' });
    }

    const hasConsultation = findConsultationForAppointment(appointment.patient_id, appointment.starts_at, id) !== null;
    const plan = planAttendance(appointment, hasConsultation, attendance, new Date());
    if (plan.refusal) {
      return res.status(plan.refusal.status).json({ message: plan.refusal.message });
    }

    const { label, status, detail } = plan;
    if (status !== appointment.status || detail !== appointment.attendance_detail) {
      db.prepare('UPDATE appointments SET status = ?, attendance_detail = ? WHERE id = ?').run(status, detail, id);
      writeAuditLog(req.user.sub, 'UPDATE', 'appointments', String(id), {
        résumé: `Présence : ${label}`,
        source: 'agenda-presence',
        previousStatus: appointment.status,
        newStatus: status,
        previousDetail: appointment.attendance_detail,
        newDetail: detail
      });
    }
    return res.json({ appointment: { id, status, attendanceDetail: detail } });
  }

  app.patch('/api/appointments/:id/attendance', authMiddleware, requirePermission('edit-appointment'), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: 'ID de rendez-vous invalide' });
    }
    const parsed = z.object({ attendance: z.enum(ATTENDANCES).nullable() }).safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Payload invalide' });
    }
    return noteAttendance(req, res, id, parsed.data.attendance);
  });

  app.patch('/api/appointments/:id/cancel', authMiddleware, requirePermission('edit-appointment'), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: 'ID de rendez-vous invalide' });
    }

    const parsed = z
      .object({
        reason: z.string().trim().max(64).optional().default(''),
        notify: z.boolean().optional().default(false)
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Payload invalide' });
    }
    // Le motif « Absence (sans prévenir) » est la présence « Absent » : mêmes règles, même effet, même trace.
    if (parsed.data.reason === 'absence') {
      return noteAttendance(req, res, id, 'absent');
    }

    const appointment = db
      .prepare('SELECT id, office_id, patient_id, status FROM appointments WHERE id = ?')
      .get(id);
    if (!appointment) {
      return res.status(404).json({ message: 'Rendez-vous introuvable' });
    }

    if (!canUserAccessAppointment(appointment, req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé - rendez-vous d\'un autre cabinet' });
    }

    const newStatus = 'Annule';
    db.prepare('UPDATE appointments SET status = ?, attendance_detail = NULL WHERE id = ?').run(newStatus, id);

    writeAuditLog(req.user.sub, 'UPDATE', 'appointments', String(id), {
      source: 'agenda-cancel',
      previousStatus: String(appointment.status ?? ''),
      newStatus,
      ...auditSecret('reason', parsed.data.reason),
      notifyPatient: parsed.data.notify === true
    });

    return res.json({ appointment: { id, status: newStatus } });
  });

  /** Rendez-vous d'où part une action groupée, avec les droits de la personne. @param {any} req */
  function readAnchor(req) {
    /** @type {any} */
    const anchor = db.prepare(
      `SELECT a.id, a.office_id, a.patient_id, a.starts_at, a.status, a.series_id, a.absence_id, a.local_calendar_id, a.practitioner,
            a.is_private, a.private_label_cipher, a.reason_cipher, p.office_id AS patient_office_id
     FROM appointments a LEFT JOIN patients p ON p.id = a.patient_id WHERE a.id = ?`
    ).get(Number(req.params.id));
    if (!anchor) throw new SeriesRefusal(404, { message: 'Rendez-vous introuvable' });
    const place = seriesPlace(req, anchor.office_id);
    const calendarId = Number(resolveAppointmentCalendarId(anchor, firstCalendarIdByOffice()));
    if (!canUserAccessAppointment(anchor, req.userAccess) || !place.calendarIds.includes(calendarId)) {
      throw new SeriesRefusal(403, { message: 'Accès refusé - rendez-vous d\'un autre cabinet ou d\'un agenda non partagé' });
    }
    return { anchor, place, calendarId };
  }

  /** @param {any} req */
  function readSeriesAnchor(req) {
    const found = readAnchor(req);
    if (!found.anchor.series_id) throw new SeriesRefusal(400, { message: 'Ce rendez-vous ne fait pas partie d\'une série.' });
    return found;
  }

  /** Créneau personnel visé : un rendez-vous de patient est toujours refusé. @param {any} req */
  function readPersonalAnchor(req) {
    const found = readAnchor(req);
    if (Number(found.anchor.is_private) !== 1) {
      throw new SeriesRefusal(400, { message: 'Ce rendez-vous est celui d\'un patient : il s\'annule, il ne se supprime pas.' });
    }
    return found;
  }

  /** @param {'following' | 'upcoming'} scope @param {string} startsAt */
  const describeSeriesScope = (scope, startsAt) => scope === 'following' ? `à partir du ${formatSeriesDate(startsAt)}` : 'tous ceux à venir';

  app.post('/api/appointments/:id/series/preview', authMiddleware, requirePermission('edit-appointment'), (req, res) => {
    // Avec startsAt : aperçu d'un déplacement. Sans : nombre de rendez-vous qu'une annulation toucherait.
    const parsed = z.object({ scope: seriesScopeSchema, startsAt: z.string().datetime({ offset: true }).optional() }).safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Payload invalide' });
    }
    const { scope, startsAt } = parsed.data;
    return answerSeries(res, () => {
      const { anchor, place } = readSeriesAnchor(req);
      return startsAt
        ? appointmentSeries.planMove(anchor, scope, startsAt, place, new Date())
        : appointmentSeries.planCancel(anchor, scope, new Date());
    });
  });

  app.patch('/api/appointments/:id/series/reschedule', authMiddleware, requirePermission('edit-appointment'), (req, res) => {
    const parsed = z.object({
      scope: seriesScopeSchema,
      startsAt: z.string().datetime({ offset: true }),
      occurrences: z.array(z.object({ id: z.number().int().positive(), ...seriesSlotSeenSchema })).min(1).max(SERIES_MAX_APPOINTMENTS)
    }).safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Payload invalide' });
    }
    const { scope, startsAt, occurrences: chosen } = parsed.data;
    return answerSeries(res, () => db.transaction(() => {
      const { anchor, place } = readSeriesAnchor(req);
      const { occurrences, kept } = appointmentSeries.planMove(anchor, scope, startsAt, place, new Date(), chosen);
      const moved = occurrences.filter((slot) => slot.selected);
      const update = db.prepare('UPDATE appointments SET starts_at = ? WHERE id = ?');
      for (const slot of moved) update.run(slot.startsAt, slot.id);
      const left = kept + occurrences.length - moved.length;
      writeAuditLog(req.user.sub, 'UPDATE', 'appointments', String(anchor.id), {
        résumé: `Série : ${moved.length} rendez-vous déplacé(s) (${describeSeriesScope(scope, anchor.starts_at)}), ${left} laissé(s)`,
        source: 'agenda-serie-deplacement',
        seriesId: anchor.series_id,
        previousStartsAt: String(anchor.starts_at),
        newStartsAt: startsAt
      });
      return { moved: moved.length, kept: left };
    }).immediate());
  });

  app.patch('/api/appointments/:id/series/cancel', authMiddleware, requirePermission('edit-appointment'), (req, res) => {
    const parsed = z.object({
      scope: seriesScopeSchema,
      // « absence » ne vaut que pour un seul rendez-vous : on n'est pas absent d'avance à toute une série.
      reason: z.enum(['patient', 'reporte', 'autre']),
      ids: z.array(z.number().int().positive()).min(1).max(SERIES_MAX_APPOINTMENTS)
    }).safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Payload invalide' });
    }
    const { scope, reason } = parsed.data;
    return answerSeries(res, () => db.transaction(() => {
      const { anchor } = readSeriesAnchor(req);
      const { ids, kept } = appointmentSeries.planCancel(anchor, scope, new Date(), parsed.data.ids);
      const update = db.prepare("UPDATE appointments SET status = 'Annule' WHERE id = ?");
      for (const id of ids) update.run(id);
      writeAuditLog(req.user.sub, 'UPDATE', 'appointments', String(anchor.id), {
        résumé: `Série : ${ids.length} rendez-vous annulé(s) (${describeSeriesScope(scope, anchor.starts_at)}), ${kept} laissé(s)`,
        source: 'agenda-serie-annulation',
        ids,
        seriesId: anchor.series_id,
        ...auditSecret('reason', reason)
      });
      return { cancelled: ids.length, kept };
    }).immediate());
  });

  // Créneaux personnels : absence créée, lue, modifiée d'un bloc, ou supprimée pour de bon. Session seulement.
  app.post('/api/appointments/absence', authMiddleware, requirePermission('create-appointment'), (req, res) => {
    const parsed = createAbsenceSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Absence invalide : vérifiez l\'intitulé, la date et les heures.' });
    }
    const { starts, privateReason, practitioner, reason } = parsed.data;
    return answerSeries(res, () => db.transaction(() => {
      const place = resolveAppointmentPlace(req, parsed.data, true);
      if (place.refusal) throw new SeriesRefusal(place.refusal.status, place.refusal.body);
      const dates = [...new Set(starts.map((value) => new Date(value).toISOString()))].sort();
      if (new Set(dates.map(localDateKey)).size > 1) throw new SeriesRefusal(400, { message: 'Une absence tient dans une seule journée.' });
      const patientId = findOrCreatePrivatePlaceholderPatient(place.officeId);
      const absenceIds = absenceIdsByDay(dates);
      dates.forEach((startsAt, index) => insertAppointment({
        patientId,
        startsAt,
        status: 'A confirmer',
        reason,
        practitioner: String(practitioner ?? '').trim(),
        calendarId: place.calendarId,
        officeId: place.officeId,
        privateReason,
        absenceId: absenceIds[index]
      }));
      return { created: dates.length };
    }).immediate());
  });

  app.get('/api/appointments/:id/absence', authMiddleware, requireAnyPermission(['edit-appointment', 'delete-appointment']), (req, res) =>
    answerSeries(res, () => personalAbsences.describe(readPersonalAnchor(req).anchor)));

  app.post('/api/appointments/:id/absence/preview', authMiddleware, requirePermission('edit-appointment'), (req, res) => {
    const parsed = absenceRangeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Choisissez une date et des heures valides.' });
    }
    return answerSeries(res, () => {
      const { anchor, calendarId } = readPersonalAnchor(req);
      const { ids, count, conflicts } = personalAbsences.plan(anchor, calendarId, parsed.data.startsAt, parsed.data.endsAt);
      return { ids, count, conflicts };
    });
  });

  app.put('/api/appointments/:id/absence', authMiddleware, requirePermission('edit-appointment'), (req, res) => {
    const parsed = absenceRangeSchema.extend({
      label: z.string().trim().min(1).max(300), ids: appointmentIdsSchema, conflictIds: z.array(z.number().int().positive()).max(1000)
    }).safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Vérifiez l\'intitulé, la date et les heures.' });
    }
    return answerSeries(res, () => db.transaction(() => {
      const { anchor, calendarId } = readPersonalAnchor(req);
      const before = personalAbsences.describe(anchor);
      const saved = personalAbsences.apply(anchor, calendarId, parsed.data);
      writeAuditLog(req.user.sub, 'UPDATE', 'appointments', String(anchor.id), {
        résumé: `Créneau personnel modifié : ${saved.count} créneau(x) le ${formatSeriesDate(parsed.data.startsAt)}`,
        source: 'agenda-absence',
        previousStartsAt: before.startsAt,
        previousCount: before.ids.length,
        newStartsAt: parsed.data.startsAt,
        newCount: saved.count
      });
      return saved;
    }).immediate());
  });

  app.delete('/api/appointments/:id/personal', authMiddleware, requirePermission('delete-appointment'), (req, res) => {
    // « one » : ce créneau ; « absence » : ceux saisis avec lui ; les deux autres : la répétition, comme pour une annulation.
    const parsed = z.object({ scope: z.enum(['one', 'absence']).or(seriesScopeSchema), ids: appointmentIdsSchema.min(1) }).safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Payload invalide' });
    }
    const { scope, ids: seen } = parsed.data;
    return answerSeries(res, () => db.transaction(() => {
      const { anchor } = readPersonalAnchor(req);
      let ids = [Number(anchor.id)];
      if (scope === 'absence') ids = personalAbsences.members(anchor).map((slot) => slot.id);
      if (scope === 'following' || scope === 'upcoming') {
        if (!anchor.series_id) throw new SeriesRefusal(400, { message: 'Ce créneau ne se répète pas.' });
        ids = appointmentSeries.planCancel(anchor, scope, new Date()).ids;
      }
      personalAbsences.confirmIds(ids, seen);
      personalAbsences.remove(ids);
      writeAuditLog(req.user.sub, 'DELETE', 'appointments', String(anchor.id), {
        résumé: `Créneau personnel supprimé : ${ids.length} créneau(x), à partir du ${formatSeriesDate(anchor.starts_at)}`,
        source: 'agenda-creneau-personnel',
        startsAt: String(anchor.starts_at),
        scope,
        ids
      });
      return { deleted: ids.length };
    }).immediate());
  });
}
