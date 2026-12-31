// Accueil : rendez-vous, chiffres et paiements en attente.
//
// Extrait de server/index.mjs sans changement de comportement. L'ordre des routes est celui
// d'avant ; ce qui sert aussi à d'autres domaines reste dans index.mjs et arrive par `deps`.

import { attendanceDetailSql, statusSql } from '../attendance.mjs';
import { isApplicationSuperAdmin, getAccessibleBillingOfficeIds } from '../access.mjs';
import { normalizePatientSexLabel, inferConsultationType } from '../patients.mjs';
import { parseOfficeOpeningHours } from '../office-settings.mjs';

/** @param {import('express').Express} app @param {Record<string, any>} deps */
export function registerDashboardRoutes(app, deps) {
  const {
    accessiblePatientsCondition, authMiddleware, db, decryptSensitiveField, firstCalendarIdByOffice, formatDateFr,
    getAccessibleCalendarIdsForUser, getAgeRangeFromBirthDate, getConfigValue, isOfficeAccessible, normalizeColorHex,
    parsePatientNotesFromCipher, readAgendaSettings, readAppointmentPeriod, readHomeLayout, requirePermission,
    resolveAppointmentCalendarId, routeOfficeScope, safeDecryptField, visibleLocalCalendars, writeAuditLog
  } = deps;

  app.get('/api/dashboard', authMiddleware, requirePermission('read-dashboard'), (req, res) => {
    const period = readAppointmentPeriod(req.query);
    if (!period) return res.status(400).json({ message: 'Période invalide' });
    const requestedOfficeId = Number(req.query.officeId);
    const officeIdFilter = Number.isInteger(requestedOfficeId) && requestedOfficeId > 0 ? requestedOfficeId : null;
    // Cloisonnement : seulement les cabinets de la personne, et rien du tout sans cabinet.
    const isSuperAdmin = isApplicationSuperAdmin(req.userAccess);
    const accessibleOfficeIds = getAccessibleBillingOfficeIds(req.userAccess);
    if (!isSuperAdmin && accessibleOfficeIds.length === 0) {
      return res.status(403).json({ message: 'Vous n\'êtes rattaché à aucun cabinet.' });
    }
    if (!isOfficeAccessible(req.userAccess, officeIdFilter)) {
      return res.status(403).json({ message: 'Accès refusé - cabinet non autorisé' });
    }
    const agendaConfig = readAgendaSettings(req.user.sub, officeIdFilter);
    const accessibleCalendarIds = new Set(getAccessibleCalendarIdsForUser(req.user.sub, officeIdFilter, routeOfficeScope(req.userAccess)));

    const officeIds = Array.from(
      new Set(
        agendaConfig.localCalendars
          .map((calendar) => (calendar?.officeId != null ? Number(calendar.officeId) : null))
          .filter((officeId) => Number.isInteger(officeId) && officeId > 0)
      )
    );

    const officeOpeningHoursById = {};
    if (officeIds.length > 0) {
      const placeholders = officeIds.map(() => '?').join(', ');
      const officeRows = db
        .prepare(`SELECT id, opening_hours_json FROM offices WHERE id IN (${placeholders})`)
        .all(...officeIds);

      for (const row of officeRows) {
        const officeId = Number(row.id);
        if (!Number.isInteger(officeId) || officeId <= 0) {
          continue;
        }
        officeOpeningHoursById[officeId] = parseOfficeOpeningHours(row.opening_hours_json);
      }
    }

    const appointmentRows = db
      .prepare(
        // Un RDV « À confirmer » qui a sa consultation (liée, ou du même jour) est affiché « Terminé ».
        `SELECT a.id, a.starts_at, a.reason_cipher, a.local_calendar_id, a.office_id, p.office_id AS patient_office_id,
              CASE WHEN c.id IS NOT NULL AND a.status = 'A confirmer' THEN 'Termine' ELSE ${statusSql('a')} END AS status,
              a.is_private, a.private_label_cipher, a.practitioner, a.series_id, ${attendanceDetailSql('a')} AS attendance_detail,
              a.patient_id,
              p.cipher_full_name, p.cipher_phone, p.cipher_medical_notes, p.sex,
              c.id AS consultation_id, c.title AS consultation_title, c.practitioner AS consultation_practitioner,
              NOT EXISTS (
                SELECT 1 FROM appointments f
                WHERE f.patient_id = a.patient_id AND f.is_private = 0
                  AND (f.starts_at < a.starts_at OR (f.starts_at = a.starts_at AND f.id < a.id))
              ) AS is_first
       FROM appointments a
       LEFT JOIN patients p ON p.id = a.patient_id
       LEFT JOIN consultations c ON c.id = COALESCE(
         a.consultation_id,
         (
           SELECT c2.id
           FROM consultations c2
           WHERE c2.patient_id = a.patient_id AND date(c2.started_at) = date(a.starts_at)
           ORDER BY datetime(c2.started_at) DESC, c2.id DESC
           LIMIT 1
         )
       )
       WHERE (a.is_private = 1 OR (p.id IS NOT NULL AND p.is_deleted = 0))
         AND a.starts_at >= ? AND a.starts_at < ?
       ORDER BY a.starts_at ASC, a.id ASC`
      )
      .all(period.from, period.to);

    const currentUser = db.prepare('SELECT id, color_hex FROM users WHERE id = ?').get(req.user.sub);
    const practitionerColor = normalizeColorHex(currentUser?.color_hex, '#4d92d1');
    const calendarById = new Map(agendaConfig.localCalendars.map((calendar) => [Number(calendar.id), calendar]));
    const firstCalendarByOffice = firstCalendarIdByOffice();
    const filteredAppointmentRows = appointmentRows.filter((row) => {
      const effectiveCalendarId = resolveAppointmentCalendarId(row, firstCalendarByOffice);
      if (effectiveCalendarId == null) {
        return false;
      }
      return accessibleCalendarIds.has(effectiveCalendarId);
    });

    const events = filteredAppointmentRows
      .map((row) => {
        const isPrivate = Number(row.is_private) === 1;
        const reason = decryptSensitiveField(row.reason_cipher);
        const privateReason = isPrivate ? decryptSensitiveField(row.private_label_cipher) : '';
        const patient = isPrivate ? 'Prive' : decryptSensitiveField(row.cipher_full_name);
        const patientPhone = !isPrivate && row.cipher_phone ? decryptSensitiveField(row.cipher_phone) : '';
        const notes = !isPrivate ? parsePatientNotesFromCipher(row.cipher_medical_notes) : {};
        const patientSex = isPrivate ? 'Non renseigne' : normalizePatientSexLabel(row.sex);
        const patientMobilePhone = String(notes.mobilePhone ?? patientPhone ?? '').trim();
        const patientLandlinePhone = String(notes.landlinePhone ?? '').trim();
        const patientRemarks = String(notes.generalRemarks ?? '').trim();
        const consultationType = agendaConfig.settings.autoConsultationType ? inferConsultationType(reason) : '';
        const effectiveCalendarId = resolveAppointmentCalendarId(row, firstCalendarByOffice);
        const calendar = effectiveCalendarId != null ? (calendarById.get(effectiveCalendarId) ?? null) : null;
        const patientId = Number(row.patient_id);
        const isNewPatient = !isPrivate
          && Number.isInteger(patientId)
          && patientId > 0
          && Number(row.is_first) === 1;

        return {
          id: Number(row.id),
          patientId,
          title: reason,
          start: row.starts_at,
          patient,
          isNewPatient,
          isPrivate,
          privateReason,
          reason,
          status: row.status,
          attendanceDetail: row.attendance_detail,
          calendarId: effectiveCalendarId,
          calendarColor: calendar?.colorHex ?? null,
          practitionerColor,
          patientSex,
          patientMobilePhone,
          patientLandlinePhone,
          appointmentComment: isPrivate ? privateReason : reason,
          patientRemarks,
          consultationType,
          isRecurring: row.series_id != null,
          consultationId: row.consultation_id != null ? Number(row.consultation_id) : null,
          consultationTitle: safeDecryptField(row.consultation_title ?? '').trim(),
          consultationPractitioner: String(row.consultation_practitioner ?? '').trim() || String(row.practitioner ?? '').trim()
        };
      });

    const monthFormatter = new Intl.DateTimeFormat('fr-FR', { month: 'short', year: '2-digit' });
    const monthSlots = [];
    const monthlyCounters = new Map();

    for (let offset = 11; offset >= 0; offset -= 1) {
      const slotDate = new Date();
      slotDate.setDate(1);
      slotDate.setHours(0, 0, 0, 0);
      slotDate.setMonth(slotDate.getMonth() - offset);
      const key = `${slotDate.getFullYear()}-${String(slotDate.getMonth() + 1).padStart(2, '0')}`;
      monthSlots.push({
        key,
        label: monthFormatter.format(slotDate).replace('.', '')
      });
      monthlyCounters.set(key, 0);
    }

    const visiblePatients = accessiblePatientsCondition(req.userAccess);
    const patientRows = db
      .prepare(
        `SELECT id, cipher_full_name, cipher_phone, sex, birth_date, last_visit
       FROM patients
       WHERE is_deleted = 0 AND ${visiblePatients.clause}`
      )
      .all(...visiblePatients.params);
    const visiblePatientIds = new Set(patientRows.map((row) => Number(row.id)));
    // Une facture ou une consultation est montrée si son cabinet est accessible (celui demandé, s'il y en a
    // un) ; sans cabinet, si son patient est visible.
    /** @param {{ office_id: any, patient_id: any }} row */
    const isRowVisible = (row) => {
      if (isSuperAdmin) return true;
      const rowOfficeId = row.office_id != null ? Number(row.office_id) : null;
      if (officeIdFilter !== null) return rowOfficeId === officeIdFilter;
      return rowOfficeId === null ? visiblePatientIds.has(Number(row.patient_id)) : accessibleOfficeIds.includes(rowOfficeId);
    };

    // Les consultations faites, comme dans les statistiques : ni les rendez-vous annules, ni ceux a venir.
    for (const row of db.prepare('SELECT started_at, office_id, patient_id FROM consultations').all()) {
      const date = new Date(row.started_at);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      if (monthlyCounters.has(key) && isRowVisible(row)) {
        monthlyCounters.set(key, Number(monthlyCounters.get(key)) + 1);
      }
    }
    const monthlyConsultations = monthSlots.map((slot) => ({
      month: slot.label,
      count: Number(monthlyCounters.get(slot.key) ?? 0)
    }));

    const sexMap = new Map([
      ['Femme', 0],
      ['Homme', 0],
      ['Non renseigne', 0]
    ]);
    const ageRanges = ['0-17', '18-29', '30-44', '45-59', '60+', 'Non renseigne'];
    const ageMap = new Map(ageRanges.map((label) => [label, 0]));
    const ageSexMap = new Map(
      ageRanges.map((label) => [
        label,
        {
          femaleCount: 0,
          maleCount: 0,
          unknownCount: 0
        }
      ])
    );

    for (const row of patientRows) {
      const normalizedSex = row.sex === 'F' ? 'Femme' : row.sex === 'M' ? 'Homme' : 'Non renseigne';
      sexMap.set(normalizedSex, Number(sexMap.get(normalizedSex)) + 1);

      const ageRange = getAgeRangeFromBirthDate(row.birth_date);
      ageMap.set(ageRange, Number(ageMap.get(ageRange)) + 1);

      const rangeEntry = ageSexMap.get(ageRange);
      if (rangeEntry) {
        if (normalizedSex === 'Femme') {
          rangeEntry.femaleCount += 1;
        } else if (normalizedSex === 'Homme') {
          rangeEntry.maleCount += 1;
        } else {
          rangeEntry.unknownCount += 1;
        }
      }
    }

    const patientsBySex = Array.from(sexMap.entries()).map(([label, count]) => ({ label, count }));
    const patientsByAgeRange = Array.from(ageMap.entries()).map(([label, count]) => ({ label, count }));
    const patientsByAgeRangeAndSex = ageRanges.map((label) => {
      const counts = ageSexMap.get(label) ?? { femaleCount: 0, maleCount: 0, unknownCount: 0 };
      return {
        label,
        femaleCount: counts.femaleCount,
        maleCount: counts.maleCount,
        unknownCount: counts.unknownCount,
        totalCount: counts.femaleCount + counts.maleCount + counts.unknownCount
      };
    });

    const recentPatients = patientRows
      .filter((row) => Boolean(row.last_visit))
      .sort((a, b) => b.last_visit.localeCompare(a.last_visit))
      .slice(0, 10)
      .map((row) => ({
        id: row.id,
        fullName: decryptSensitiveField(row.cipher_full_name),
        phone: decryptSensitiveField(row.cipher_phone),
        lastVisit: formatDateFr(row.last_visit)
      }));

    const pendingPayments = db
      .prepare(
        // Reste a payer, regle en partie ou non ; une facture annulee n'attend plus rien.
        `SELECT i.invoice_number, i.due_at, i.status, i.office_id, i.patient_id, i.consultation_id, p.cipher_full_name,
              MAX(0, i.amount_cents - COALESCE((SELECT SUM(ip.amount_cents) FROM invoice_payments ip WHERE ip.invoice_id = i.id), 0)) AS amount_cents
       FROM invoices i
       INNER JOIN patients p ON p.id = i.patient_id
       WHERE p.is_deleted = 0 AND i.status NOT IN ('payee', 'annulee')
       ORDER BY i.due_at ASC`
      )
      .all()
      .filter(isRowVisible)
      .map((row) => ({
        invoiceNumber: row.invoice_number,
        patientId: Number(row.patient_id),
        consultationId: row.consultation_id != null ? Number(row.consultation_id) : null,
        patientName: decryptSensitiveField(row.cipher_full_name),
        amountEur: Number((row.amount_cents / 100).toFixed(2)),
        dueAt: formatDateFr(row.due_at),
        sortAt: String(row.due_at ?? ''),
        status: row.status
      }));

    const pendingConsultationsWithoutInvoice = db
      .prepare(
        `SELECT c.id AS consultation_id, c.started_at, c.office_id, p.id AS patient_id, p.cipher_full_name
       FROM consultations c
       INNER JOIN patients p ON p.id = c.patient_id
       WHERE p.is_deleted = 0
         AND c.not_billable = 0
         AND NOT EXISTS (
           SELECT 1
           FROM invoices i
           WHERE i.consultation_id = c.id AND i.status <> 'annulee'
         )
       ORDER BY datetime(c.started_at) DESC`
      )
      .all()
      .filter(isRowVisible)
      .map((row) => ({
        invoiceNumber: `CONS-${Number(row.consultation_id)}`,
        patientId: Number(row.patient_id),
        consultationId: Number(row.consultation_id),
        patientName: decryptSensitiveField(row.cipher_full_name),
        amountEur: 0,
        dueAt: formatDateFr(row.started_at),
        sortAt: String(row.started_at ?? ''),
        status: 'impayee'
      }));

    const allPendingPayments = [...pendingPayments, ...pendingConsultationsWithoutInvoice]
      .sort((left, right) => left.sortAt.localeCompare(right.sortAt))
      .map(({ sortAt, ...item }) => item);

    writeAuditLog(req.user.sub, 'READ_DASHBOARD', 'dashboard', null, {
      events: events.length,
      recentPatients: recentPatients.length,
      pendingPayments: allPendingPayments.length
    });

    return res.json({
      events,
      monthlyConsultations,
      patientsBySex,
      patientsByAgeRange,
      patientsByAgeRangeAndSex,
      recentPatients,
      homeLayout: readHomeLayout(req.user.sub),
      pendingPayments: allPendingPayments,
      agendaSettings: agendaConfig.settings,
      localCalendars: visibleLocalCalendars(req.userAccess, agendaConfig.localCalendars),
      officeOpeningHoursById,
      lastBackupAt: getConfigValue('settings_last_backup_at', '') || null,
      backupReminderFrequency: getConfigValue('settings_backup_reminder_frequency', 'Tous les mois')
    });
  });
}
