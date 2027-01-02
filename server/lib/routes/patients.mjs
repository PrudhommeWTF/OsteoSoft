// Fiches patients : lecture, écriture, documents, consultations, export et droits RGPD.
//
// Extrait de server/index.mjs sans changement de comportement. L'ordre des routes est celui
// d'avant ; ce qui sert aussi à d'autres domaines reste dans index.mjs et arrive par `deps`.

import crypto from 'node:crypto';
import { z } from 'zod';
import { freeNoteCipher, freeNoteFields, readFreeNote } from '../free-consultation.mjs';
import { attendanceDetailSql, cancellationOrigins, statusSql, summarizeAttendance } from '../attendance.mjs';
import { AUDIT_AUTHOR_SQL } from '../audit.mjs';
import { SUPER_ADMIN_PROFILE_ID, hasPermission, getAccessibleBillingOfficeIds } from '../access.mjs';
import { fold, parsePatientSearchFilters } from '../patient-search.mjs';
import { parseRelatedPeople } from '../patient-relations.mjs';
import {
  extractAntecedentCategories, normalizeConsultationReasonItems, buildEmptyConsultationSections, splitPatientName
} from '../patients.mjs';
import { parseOfficeAntecedentGroups } from '../office-settings.mjs';

/** @param {import('express').Express} app @param {Record<string, any>} deps */
export function registerPatientRoutes(app, deps) {
  const {
    accessiblePatientsCondition, addPrimaryDoctorToDirectory, adminOnlyMiddleware, anonymizePatientTx,
    authMiddleware, authSessionOrToken, buildConsultationReasonItemsMap, buildConsultationSectionsMap,
    buildPatientUpdateChanges, canUserAccessAppointment, canUserAccessPatient, createPatientConsultationSchema,
    createPatientSchema, CURRENT_CONSENT_FORM_VERSION, db, decryptSensitiveField, dropDraftsOfSavedConsultation,
    encryptSensitiveField, extendMinorRetention, findOverlappingAppointmentForOffice, findPrimaryDoctorContact,
    formatDateFr, formatRelatedPeople, getAgeFromBirthDate, getBase64DecodedByteLength, getConsultationSections,
    getScopedOfficeOptions, heavyOperationLimiter, insertConsultationFromNote, insertNormalizedDocuments,
    insertPatientFile, invoicedPractitionerRefusal, isOfficeAccessible, isPatientProcessingRestricted,
    MAX_PATIENT_DOCUMENT_BYTES, normalizeBase64Payload, normalizeConsultationDocumentsPayload,
    normalizeManualPreference, parseLargeBody, patientRelations, patientSearch, PROCESSING_RESTRICTED_MESSAGE,
    replaceConsultationReasonItems, replaceConsultationSections, replacePatientAntecedents, requireAnyPermission,
    requirePermission, resolveConsultationSchedulingContextFromRaw, resolveUserIdFromPractitionerText,
    safeDecryptField, storeAntecedentTypes, updateConsultationSchema, updatedPractitionerUserId,
    updatePatientRetentionFields, updatePatientSchema, validateDocumentMimeType, writeAuditLog
  } = deps;

  // Antécédents à cocher du cabinet en cours (à défaut le premier de la personne) ; `null` : liste d'origine.
  app.get('/api/antecedent-groups', authMiddleware, requireAnyPermission(['read-patient-record', 'create-patient-record']), (req, res) => {
    const offices = getScopedOfficeOptions(req.userAccess, req.userAccess?.role === 'admin');
    const officeId = (offices.find((/** @type {any} */ office) => Number(office.id) === Number(req.query.officeId)) ?? offices[0])?.id;
    const row = officeId && db.prepare('SELECT antecedent_groups_json AS json FROM offices WHERE id = ?').get(officeId);
    return res.json({ groups: parseOfficeAntecedentGroups(row?.json) });
  });

  app.get('/api/patients/referrals', authMiddleware, requirePermission('create-patient-record'), (req, res) => {
    const query = String(req.query.search ?? '').trim().toLowerCase();
    // Les suggestions viennent des fiches : seulement celles que la personne a le droit de voir.
    const visible = accessiblePatientsCondition(req.userAccess);
    const rows = db.prepare(`SELECT cipher_medical_notes FROM patients WHERE is_deleted = 0 AND ${visible.clause}`).all(...visible.params);

    const unique = new Set();
    const referrals = [];

    for (const row of rows) {
      let notes = {};
      try {
        notes = JSON.parse(decryptSensitiveField(row.cipher_medical_notes)) ?? {};
      } catch {
        notes = {};
      }

      const candidate = String(notes.referredBy ?? '').trim();
      if (!candidate) {
        continue;
      }

      if (query && !candidate.toLowerCase().includes(query)) {
        continue;
      }

      const key = candidate.toLowerCase();
      if (unique.has(key)) {
        continue;
      }

      unique.add(key);
      referrals.push(candidate);
    }

    referrals.sort((a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base' }));
    return res.json({ referrals: referrals.slice(0, 20) });
  });

  app.post('/api/patients', authSessionOrToken, requirePermission('create-patient-record'), async (req, res) => {
    const parsed = createPatientSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Payload invalide' });
    }

    const payload = parsed.data;

    // La consultation saisie avec la fiche peut nommer son cabinet : jamais un cabinet d'une autre personne.
    let noteOfficeId = null;
    try { noteOfficeId = Number(JSON.parse(String(payload.consultationNote ?? '')).officeId) || null; } catch { noteOfficeId = null; }
    const requestedOfficeId = payload.officeId ?? null;
    if (!isOfficeAccessible(req.userAccess, noteOfficeId) || !isOfficeAccessible(req.userAccess, requestedOfficeId)) {
      return res.status(403).json({ message: 'Accès refusé - cabinet non autorisé' });
    }
    // Une fiche sans cabinet n'appartiendrait à personne : aucune n'est créée ainsi.
    const homeOfficeId = requestedOfficeId ?? noteOfficeId ?? req.userAccess?.officeIds?.[0] ?? null;
    if (homeOfficeId === null || !db.prepare('SELECT 1 FROM offices WHERE id = ?').get(homeOfficeId)) {
      return res.status(403).json({ message: 'Votre compte n\'est rattaché à aucun cabinet : demandez à l\'administrateur de l\'y rattacher.', code: 'OFFICE_REQUIRED' });
    }

    let preValidatedDocuments = [];
    if (Array.isArray(payload.consultationDocuments) && payload.consultationDocuments.length > 0) {
      try {
        preValidatedDocuments = await normalizeConsultationDocumentsPayload(payload.consultationDocuments);
      } catch (err) {
        return res.status(415).json({ message: err.message || 'Type de fichier non autorisé' });
      }
    }

    const consultationScheduling = resolveConsultationSchedulingContextFromRaw(payload.consultationNote, {
      userId: req.user.sub,
      officeId: req.userAccess?.officeIds?.[0] ?? null,
      preferRequestedOffice: true
    });

    if (consultationScheduling && !payload.consultationLinkStrategy) {
      const overlappingAppointment = findOverlappingAppointmentForOffice(
        consultationScheduling.consultationOfficeId,
        consultationScheduling.localCalendarId,
        consultationScheduling.alignedStartIso,
        consultationScheduling.slotDurationMinutes
      );

      if (overlappingAppointment) {
        return res.status(409).json({
          message: 'Un rendez-vous existe deja sur ce creneau dans le cabinet actif.',
          conflict: {
            type: 'appointment-overlap',
            appointmentId: overlappingAppointment.id,
            startsAt: overlappingAppointment.startsAt,
            officeId: consultationScheduling.consultationOfficeId
          }
        });
      }
    }

    // Assign a home office so the patient is scoped by cabinet from creation
    // (cross-cabinet isolation). Prefer the office of the consultation being
    // created, else the requested office, else the creator's primary one. Never NULL.
    const patientOfficeId = consultationScheduling?.consultationOfficeId ?? homeOfficeId;
    const { patientId, fullName, primaryDoctor } = insertPatientFile(payload, patientOfficeId, req.user.sub);
    const antecedentCategories = extractAntecedentCategories(payload.medicalHistory);

    addPrimaryDoctorToDirectory(primaryDoctor, patientOfficeId, req.user.sub);

    storeAntecedentTypes(antecedentCategories);
    replacePatientAntecedents(patientId, payload.medicalHistory);
    const consultationCreation = insertConsultationFromNote(patientId, payload.consultationNote, {
      userId: req.user.sub,
      officeId: req.userAccess?.officeIds?.[0] ?? null,
      linkStrategy: payload.consultationLinkStrategy === 'create-new' ? 'create-new' : 'attach-existing'
    });

    const createdDocuments = insertNormalizedDocuments(
      patientId,
      consultationCreation?.consultationId ?? null,
      consultationCreation?.officeId ?? (req.userAccess?.officeIds?.[0] ?? null),
      req.user.sub,
      preValidatedDocuments
    );

    patientRelations.replace(
      patientId,
      (payload.relatedPatients ?? []).filter((entry) => canUserAccessPatient(entry.id, req.userAccess))
    );
    // Proches écrits en texte (brouillon d'avant les liens par fiche) : reliés s'ils désignent une seule fiche.
    patientRelations.linkTextEntries({ patientIds: [patientId] });

    db.prepare(
      `DELETE FROM draft
     WHERE user_id = ? AND flow_key = 'new_patient'`
    ).run(req.user.sub);

    return res.status(201).json({
      patient: {
        id: patientId,
        fullName
      },
      consultation: consultationCreation
        ? {
          id: consultationCreation.consultationId,
          officeId: consultationCreation.officeId,
          appointmentId: consultationCreation.appointmentId,
          linkedToExisting: consultationCreation.linkedToExisting
        }
        : null,
      documents: createdDocuments.map((doc) => ({
        ...doc,
        link: `/api/patient-documents/${encodeURIComponent(doc.documentRef)}`
      }))
    });
  });

  app.get('/api/patients/:id/documents', authMiddleware, requirePermission('read-patient-record'), (req, res) => {
    const patientId = Number(req.params.id);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      return res.status(400).json({ message: 'Identifiant patient invalide' });
    }

    const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(patientId);
    if (!patient) {
      return res.status(404).json({ message: 'Patient introuvable' });
    }

    if (!canUserAccessPatient(patientId, req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé' });
    }

    const rows = db.prepare(
      `SELECT id, document_ref, consultation_id, office_id, file_name, mime_type, size_bytes, title_cipher, comment_cipher, document_type, created_at
     FROM patient_documents
     WHERE patient_id = ?
     ORDER BY datetime(created_at) DESC, id DESC`
    ).all(patientId);

    const documents = rows.map((row) => ({
      id: Number(row.id),
      documentRef: row.document_ref,
      consultationId: row.consultation_id != null ? Number(row.consultation_id) : null,
      officeId: row.office_id != null ? Number(row.office_id) : null,
      fileName: row.file_name,
      mimeType: row.mime_type,
      sizeBytes: Number(row.size_bytes) || 0,
      title: row.title_cipher ? decryptSensitiveField(row.title_cipher) : '',
      comment: row.comment_cipher ? decryptSensitiveField(row.comment_cipher) : '',
      documentType: row.document_type ?? 'document',
      createdAt: row.created_at,
      link: `/api/patient-documents/${encodeURIComponent(row.document_ref)}`
    }));

    return res.json({ documents });
  });

  app.get('/api/patient-documents/:documentRef', authMiddleware, requirePermission('read-patient-record'), (req, res) => {
    const documentRef = String(req.params.documentRef ?? '').trim();
    if (!documentRef) {
      return res.status(400).json({ message: 'Reference document invalide' });
    }

    const row = db.prepare(
      `SELECT id, document_ref, patient_id, consultation_id, office_id, file_name, mime_type, size_bytes,
            title_cipher, comment_cipher, content_cipher, document_type, created_at
     FROM patient_documents
     WHERE document_ref = ?
     LIMIT 1`
    ).get(documentRef);

    if (!row) {
      return res.status(404).json({ message: 'Document introuvable' });
    }

    const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(Number(row.patient_id));
    if (!patient) {
      return res.status(404).json({ message: 'Patient introuvable' });
    }

    if (!canUserAccessPatient(Number(row.patient_id), req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé' });
    }

    return res.json({
      document: {
        id: Number(row.id),
        documentRef: row.document_ref,
        patientId: Number(row.patient_id),
        consultationId: row.consultation_id != null ? Number(row.consultation_id) : null,
        officeId: row.office_id != null ? Number(row.office_id) : null,
        fileName: row.file_name,
        mimeType: row.mime_type,
        sizeBytes: Number(row.size_bytes) || 0,
        title: row.title_cipher ? decryptSensitiveField(row.title_cipher) : '',
        comment: row.comment_cipher ? decryptSensitiveField(row.comment_cipher) : '',
        documentType: row.document_type ?? 'document',
        contentBase64: decryptSensitiveField(row.content_cipher),
        createdAt: row.created_at
      }
    });
  });

  app.post('/api/patients/:id/documents', authMiddleware, requirePermission('create-patient-record'), parseLargeBody, async (req, res) => {
    const patientId = Number(req.params.id);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      return res.status(400).json({ message: 'Identifiant patient invalide' });
    }

    const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(patientId);
    if (!patient) {
      return res.status(404).json({ message: 'Patient introuvable' });
    }

    if (!canUserAccessPatient(patientId, req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé' });
    }

    if (isPatientProcessingRestricted(patientId)) {
      return res.status(409).json({ message: PROCESSING_RESTRICTED_MESSAGE, code: 'PROCESSING_RESTRICTED' });
    }

    const fileName = String(req.body?.fileName ?? '').trim();
    const declaredSizeBytes = Math.max(0, Number(req.body?.sizeBytes) || 0);
    const title = String(req.body?.title ?? '').trim();
    const comment = String(req.body?.comment ?? '').trim();
    const contentBase64 = normalizeBase64Payload(req.body?.contentBase64);
    const officeIdRaw = Number(req.body?.officeId);
    const consultationIdRaw = Number(req.body?.consultationId);
    const requestedOfficeId = Number.isInteger(officeIdRaw) && officeIdRaw > 0 ? officeIdRaw : null;
    const consultationId = Number.isInteger(consultationIdRaw) && consultationIdRaw > 0 ? consultationIdRaw : null;
    const VALID_DOCUMENT_TYPES = ['document', 'invoice', 'letter'];
    const rawDocumentType = String(req.body?.documentType ?? '').trim();
    const documentType = VALID_DOCUMENT_TYPES.includes(rawDocumentType) ? rawDocumentType : 'document';

    if (!fileName || !contentBase64) {
      return res.status(400).json({ message: 'Fichier invalide' });
    }

    if (fileName.length > 255) {
      return res.status(400).json({ message: 'Nom de fichier invalide' });
    }

    const contentSizeBytes = getBase64DecodedByteLength(contentBase64);
    if (contentSizeBytes <= 0) {
      return res.status(400).json({ message: 'Contenu du fichier invalide' });
    }

    if (contentSizeBytes > MAX_PATIENT_DOCUMENT_BYTES) {
      return res.status(413).json({ message: `Fichier trop volumineux (max ${Math.floor(MAX_PATIENT_DOCUMENT_BYTES / (1024 * 1024))} Mo)` });
    }

    if (declaredSizeBytes > 0) {
      const delta = Math.abs(declaredSizeBytes - contentSizeBytes);
      if (delta > 2048) {
        return res.status(400).json({ message: 'Taille de fichier incoherente' });
      }
    }

    let mimeType;
    try {
      mimeType = await validateDocumentMimeType(contentBase64);
    } catch (err) {
      return res.status(415).json({ message: err.message || 'Type de fichier non autorisé' });
    }

    const isAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
    if (requestedOfficeId !== null) {
      const scopedOffices = getScopedOfficeOptions(req.userAccess, isAdmin);
      const allowedOfficeIds = scopedOffices.map((o) => Number(o.id));
      if (!allowedOfficeIds.includes(requestedOfficeId)) {
        return res.status(403).json({ message: 'Cabinet inaccessible' });
      }
    }
    const officeId = requestedOfficeId;

    if (consultationId !== null) {
      const consultation = db
        .prepare('SELECT id, patient_id FROM consultations WHERE id = ? LIMIT 1')
        .get(consultationId);

      if (!consultation || Number(consultation.patient_id) !== patientId) {
        return res.status(400).json({ message: 'Consultation invalide pour ce patient' });
      }
    }

    const documentRef = `doc-${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO patient_documents
      (document_ref, patient_id, consultation_id, office_id, created_by, file_name, mime_type, size_bytes, title_cipher, comment_cipher, content_cipher, document_type)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      documentRef,
      patientId,
      consultationId,
      officeId,
      req.user.sub,
      fileName,
      mimeType,
      contentSizeBytes,
      title ? encryptSensitiveField(title) : null,
      comment ? encryptSensitiveField(comment) : null,
      encryptSensitiveField(contentBase64),
      documentType
    );

    return res.status(201).json({
      document: {
        id: Number(db.prepare('SELECT id FROM patient_documents WHERE document_ref = ? LIMIT 1').get(documentRef)?.id ?? 0),
        documentRef,
        consultationId,
        officeId,
        fileName,
        mimeType,
        sizeBytes: contentSizeBytes,
        title,
        comment,
        documentType,
        createdAt: new Date().toISOString(),
        link: `/api/patient-documents/${encodeURIComponent(documentRef)}`
      }
    });
  });

  app.patch('/api/patient-documents/:documentRef', authMiddleware, requirePermission('create-patient-record'), (req, res) => {
    const documentRef = String(req.params.documentRef ?? '').trim();
    if (!documentRef) {
      return res.status(400).json({ message: 'Reference document invalide' });
    }

    const row = db.prepare(
      `SELECT id, document_ref, patient_id, consultation_id, office_id, file_name, mime_type, size_bytes, created_at
     FROM patient_documents
     WHERE document_ref = ?
     LIMIT 1`
    ).get(documentRef);

    if (!row) {
      return res.status(404).json({ message: 'Document introuvable' });
    }

    const patient = db.prepare('SELECT id, office_id FROM patients WHERE id = ? AND is_deleted = 0').get(Number(row.patient_id));
    if (!patient) {
      return res.status(404).json({ message: 'Patient introuvable' });
    }

    if (!canUserAccessPatient(Number(row.patient_id), req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé' });
    }

    const title = String(req.body?.title ?? '').trim();
    const comment = String(req.body?.comment ?? '').trim();

    db.prepare(
      `UPDATE patient_documents
     SET title_cipher = ?, comment_cipher = ?
     WHERE document_ref = ?`
    ).run(
      title ? encryptSensitiveField(title) : null,
      comment ? encryptSensitiveField(comment) : null,
      documentRef
    );

    return res.json({
      document: {
        id: Number(row.id),
        documentRef: row.document_ref,
        consultationId: row.consultation_id != null ? Number(row.consultation_id) : null,
        officeId: row.office_id != null ? Number(row.office_id) : null,
        fileName: row.file_name,
        mimeType: row.mime_type,
        sizeBytes: Number(row.size_bytes) || 0,
        title,
        comment,
        createdAt: row.created_at,
        link: `/api/patient-documents/${encodeURIComponent(row.document_ref)}`
      }
    });
  });

  app.delete('/api/patient-documents/:documentRef', authMiddleware, requirePermission('create-patient-record'), (req, res) => {
    const documentRef = String(req.params.documentRef ?? '').trim();
    if (!documentRef) {
      return res.status(400).json({ message: 'Reference document invalide' });
    }

    const existing = db
      .prepare('SELECT id, patient_id, office_id FROM patient_documents WHERE document_ref = ? LIMIT 1')
      .get(documentRef);
    if (!existing) {
      return res.status(404).json({ message: 'Document introuvable' });
    }

    const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(Number(existing.patient_id));
    if (!patient) {
      return res.status(404).json({ message: 'Patient introuvable' });
    }

    if (!canUserAccessPatient(Number(existing.patient_id), req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé' });
    }

    db.prepare('DELETE FROM patient_documents WHERE document_ref = ?').run(documentRef);
    return res.status(204).send();
  });

  app.get('/api/patients', authSessionOrToken, requireAnyPermission(['read-patient-list', 'manage-data-rgpd']), (req, res) => {
    // Même comparaison que la recherche avancée : « helene » trouve « Hélène ».
    const query = fold(req.query.search);
    // Recherche avancée (critères WebOsteo) : null si aucun critère n'est donné.
    const advanced = parsePatientSearchFilters(/** @type {Record<string, unknown>} */ (req.query));
    const requestedOfficeId = Number(req.query.officeId);

    const isAdmin = req.userAccess?.role === 'admin' || req.userAccess?.profileId === SUPER_ADMIN_PROFILE_ID;
    const accessibleOfficeIds = isAdmin ? null : getAccessibleBillingOfficeIds(req.userAccess);
    const advancedIds = advanced ? patientSearch.prefilter(advanced, accessibleOfficeIds) : null;
    const selectedOfficeId = Number.isInteger(requestedOfficeId)
      && requestedOfficeId > 0
      && (isAdmin || accessibleOfficeIds.includes(requestedOfficeId))
      ? requestedOfficeId
      : null;

    const scopedOfficeIds = selectedOfficeId !== null
      ? [selectedOfficeId]
      : (isAdmin ? null : accessibleOfficeIds);

    const activityCountByPatientId = new Map();
    // For non-admin users, tracks exactly which patient IDs are visible.
    // null means admin — all patients may be shown. No accessible office means an empty set: nothing.
    let visiblePatientIds = scopedOfficeIds === null ? null : new Set();

    if (scopedOfficeIds === null) {
      const rows = db
        .prepare(
          `SELECT patient_id, COUNT(*) AS consultation_count
         FROM appointments
         WHERE office_id IS NOT NULL
         GROUP BY patient_id`
        )
        .all();

      for (const row of rows) {
        const patientId = Number(row.patient_id);
        const appointmentCount = Number(row.consultation_count ?? 0);
        if (Number.isInteger(patientId) && patientId > 0 && appointmentCount > 0) {
          activityCountByPatientId.set(patientId, appointmentCount);
        }
      }
    } else if (scopedOfficeIds.length > 0) {
      const placeholders = scopedOfficeIds.map(() => '?').join(', ');

      // Count activity (appointments + consultations + patients.office_id) per
      // patient in accessible offices so we can both filter and display a count.
      const activityParams = [...scopedOfficeIds, ...scopedOfficeIds, ...scopedOfficeIds];
      const countRows = db
        .prepare(
          `SELECT patient_id, COUNT(*) AS activity_count
         FROM (
           SELECT patient_id FROM appointments WHERE office_id IN (${placeholders})
           UNION ALL
           SELECT patient_id FROM consultations WHERE office_id IN (${placeholders})
           UNION ALL
           SELECT id AS patient_id FROM patients WHERE office_id IN (${placeholders}) AND is_deleted = 0
         )
         GROUP BY patient_id`
        )
        .all(...activityParams);

      for (const row of countRows) {
        const patientId = Number(row.patient_id);
        const activityCount = Number(row.activity_count ?? 0);
        if (Number.isInteger(patientId) && patientId > 0) {
          activityCountByPatientId.set(patientId, activityCount);
          visiblePatientIds.add(patientId);
        }
      }

      // Backward compatibility: patients with no office affiliation anywhere
      // (legacy data before office tracking) remain visible to all practitioners.
      const legacyRows = db
        .prepare(
          `SELECT id FROM patients
         WHERE is_deleted = 0
           AND office_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM consultations WHERE patient_id = patients.id AND office_id IS NOT NULL)
           AND NOT EXISTS (SELECT 1 FROM appointments  WHERE patient_id = patients.id AND office_id IS NOT NULL)`
        )
        .all();

      for (const row of legacyRows) {
        visiblePatientIds.add(Number(row.id));
      }
    }

    const today = new Date().toISOString().slice(0, 10);
    const rows = db
      .prepare(
        `SELECT p.id,
              p.cipher_full_name,
              p.cipher_phone,
              p.cipher_medical_notes,
              p.last_visit,
              p.sex,
              p.birth_date,
              p.marital_status,
              (SELECT MIN(a.starts_at) FROM appointments a
               WHERE a.patient_id = p.id AND date(a.starts_at) >= ?
               AND a.status NOT IN ('Annule','Absent','Termine')) AS next_appointment
       FROM patients p
       WHERE p.is_deleted = 0`
      )
      .all(today);

    const patients = [];
    for (const row of rows) {
      // For admins (visiblePatientIds === null): every patient is listed, including a
      // file created a moment ago that has no appointment or consultation yet.
      // For practitioners: only show patients in their accessible offices.
      if (visiblePatientIds !== null && !visiblePatientIds.has(Number(row.id))) {
        continue;
      }

      if (advancedIds && !advancedIds.has(Number(row.id))) {
        continue;
      }

      const consultationCount = Number(activityCountByPatientId.get(Number(row.id)) ?? 0);
      const fullName = decryptSensitiveField(row.cipher_full_name);

      // Short-circuit before additional expensive decryptions/parsing when searching.
      if (query && !fold(fullName).includes(query)) {
        continue;
      }

      let notes = {};
      try {
        notes = JSON.parse(decryptSensitiveField(row.cipher_medical_notes)) ?? {};
      } catch {
        // Ignore malformed notes payloads and keep city empty.
      }
      const city = String(notes?.city ?? '').trim();
      const phone = decryptSensitiveField(row.cipher_phone);
      const age = getAgeFromBirthDate(row.birth_date);

      if (advanced && !patientSearch.matches(advanced, {
        id: Number(row.id), fullName, phone, sex: row.sex, birthDate: row.birth_date, age, maritalStatus: row.marital_status, notes
      })) {
        continue;
      }

      patients.push({
        id: row.id,
        fullName,
        phone,
        lastVisit: row.last_visit ? formatDateFr(row.last_visit) : '',
        nextAppointment: row.next_appointment ? row.next_appointment.slice(0, 10) : '',
        sex: row.sex === 'F' ? 'Femme' : row.sex === 'M' ? 'Homme' : 'Non renseigne',
        age,
        city,
        consultationCount
      });
    }

    writeAuditLog(req.user.sub, 'READ_LIST', 'patients', null, {
      count: patients.length,
      officeId: selectedOfficeId,
      advancedSearch: Boolean(advanced)
    });
    return res.json({ patients });
  });

  app.get('/api/patients/locations', authMiddleware, requirePermission('search-patient-list'), (req, res) => {
    const postalQuery = String(req.query.postalCode ?? '').trim().toLowerCase();
    const cityQuery = String(req.query.city ?? '').trim().toLowerCase();
    const requestedLimit = Number(req.query.limit ?? 100);
    const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(5000, Math.floor(requestedLimit))) : 100;

    const visible = accessiblePatientsCondition(req.userAccess);
    const rows = db
      .prepare(`SELECT cipher_medical_notes FROM patients WHERE is_deleted = 0 AND ${visible.clause}`)
      .all(...visible.params);

    const seen = new Set();
    const locations = [];

    for (const row of rows) {
      let notes;
      try {
        notes = JSON.parse(decryptSensitiveField(row.cipher_medical_notes));
      } catch {
        continue;
      }

      const postalCode = String(notes?.postalCode ?? '').trim();
      const city = String(notes?.city ?? '').trim();

      if (!postalCode || !city) {
        continue;
      }

      const postalNormalized = postalCode.toLowerCase();
      const cityNormalized = city.toLowerCase();

      if (postalQuery && !postalNormalized.includes(postalQuery)) {
        continue;
      }
      if (cityQuery && !cityNormalized.includes(cityQuery)) {
        continue;
      }

      const key = `${postalNormalized}|${cityNormalized}`;
      if (seen.has(key)) {
        continue;
      }

      seen.add(key);
      locations.push({ postalCode, city });
    }

    locations.sort((a, b) => {
      if (a.postalCode !== b.postalCode) {
        return a.postalCode.localeCompare(b.postalCode, 'fr');
      }
      return a.city.localeCompare(b.city, 'fr');
    });

    return res.json({ locations: locations.slice(0, limit) });
  });

  app.get('/api/patients/count', authMiddleware, requirePermission('read-patient-list'), (req, res) => {
    const visible = accessiblePatientsCondition(req.userAccess);
    const row = db
      .prepare(`SELECT COUNT(*) AS cnt FROM patients WHERE is_deleted = 0 AND ${visible.clause}`)
      .get(...visible.params);
    const count = Number(row?.cnt ?? 0);

    return res.json({ count });
  });

  /** Absences, retards et annulations d'un patient, dans les cabinets de la personne. @param {number} patientId @param {any} access */
  function readPatientAttendance(patientId, access) {
    const appointments = db
      .prepare(
        `SELECT a.id, a.patient_id, a.office_id, a.starts_at, ${statusSql('a')} AS status, ${attendanceDetailSql('a')} AS attendance_detail
       FROM appointments a WHERE a.patient_id = ? AND a.is_private = 0`
      )
      .all(patientId)
      .filter((/** @type {any} */ appointment) => canUserAccessAppointment(appointment, access));
    const logs = db
      .prepare(
        // Nom actuel de la personne ; compte supprimé : le nom gardé par le journal.
        `SELECT l.entity_id, l.metadata, trim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')) AS full_name, ${AUDIT_AUTHOR_SQL}
       FROM audit_logs l
       LEFT JOIN users u ON u.id = l.user_id
       WHERE l.entity = 'appointments' AND l.action = 'UPDATE' AND l.entity_id IN (SELECT value FROM json_each(?))
       ORDER BY l.id`
      )
      .all(JSON.stringify(appointments.map((/** @type {any} */ appointment) => String(appointment.id))))
      .map((/** @type {any} */ log) => ({ ...log, author: log.full_name || log.username }));
    return summarizeAttendance(appointments, cancellationOrigins(logs));
  }

  app.get('/api/patients/:id', authMiddleware, requirePermission('read-patient-record'), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ message: 'ID invalide' });

    const row = db
      .prepare(
        `SELECT p.id, p.cipher_full_name, p.cipher_phone, p.cipher_medical_notes,
              p.sex, p.birth_date, p.marital_status, p.children_count, p.last_visit, p.office_id,
              p.consent_signed, p.consent_signed_at, p.consent_form_version, p.consent_withdrawn_at,
              COALESCE(a.consultation_count, 0) AS consultation_count
       FROM patients p
       LEFT JOIN (
         SELECT patient_id, COUNT(*) AS consultation_count
         FROM appointments
         GROUP BY patient_id
       ) a ON a.patient_id = p.id
       WHERE p.id = ? AND p.is_deleted = 0`
      )
      .get(id);

    if (!row) return res.status(404).json({ message: 'Patient introuvable' });

    if (!canUserAccessPatient(id, req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé' });
    }

    const fullName = decryptSensitiveField(row.cipher_full_name);
    const phone = decryptSensitiveField(row.cipher_phone);
    let notes = {};
    try { notes = JSON.parse(decryptSensitiveField(row.cipher_medical_notes)) ?? {}; } catch { notes = {}; }

    const { lastName, firstName } = splitPatientName(fullName, notes);

    writeAuditLog(req.user.sub, 'READ_DETAIL', 'patients', String(id));

    return res.json({
      patient: {
        id: row.id,
        fullName,
        lastName,
        firstName,
        sex: row.sex === 'F' ? 'Femme' : row.sex === 'M' ? 'Homme' : 'Non renseigne',
        birthDate: row.birth_date ?? '',
        age: getAgeFromBirthDate(row.birth_date),
        lastVisit: row.last_visit ? formatDateFr(row.last_visit) : '',
        consultationCount: Number(row.consultation_count ?? 0),
        phone,
        mobilePhone: notes.mobilePhone ?? (phone !== 'Non renseigne' ? phone : ''),
        landlinePhone: notes.landlinePhone ?? '',
        email: notes.email ?? '',
        address1: notes.address1 ?? '',
        address2: notes.address2 ?? '',
        postalCode: notes.postalCode ?? '',
        city: notes.city ?? '',
        country: notes.country ?? 'France',
        maritalStatus: notes.maritalStatus ?? row.marital_status ?? 'Non renseigne',
        childrenCount: Number.isFinite(Number(notes.childrenCount))
          ? Math.max(0, Number(notes.childrenCount))
          : Math.max(0, Number(row.children_count ?? 0)),
        occupationOrSchool: notes.occupationOrSchool ?? '',
        hobbies: notes.hobbies ?? '',
        primaryDoctor: notes.primaryDoctor ?? '',
        // Fiche du médecin dans le carnet d'adresses (téléphone, e-mail), si l'utilisateur peut le consulter.
        primaryDoctorContact: hasPermission(req.userAccess?.rights, 'read-directory')
          ? findPrimaryDoctorContact(notes.primaryDoctor, row.office_id)
          : null,
        socialSecurityNumber: notes.socialSecurityNumber ?? '',
        insuranceNumber: notes.insuranceNumber ?? '',
        referredBy: notes.referredBy ?? '',
        manualPreference: normalizeManualPreference(notes.manualPreference),
        generalRemarks: notes.generalRemarks ?? '',
        antecedentRemarks: notes.antecedentRemarks ?? '',
        medicalHistory: notes.medicalHistory ?? '',
        relatedPeople: notes.relatedPeople ?? '',
        relatedPatients: patientRelations.list(row.id).map(({ birthDate, ...person }) => ({ ...person, age: getAgeFromBirthDate(birthDate) })),
        isDeceased: Boolean(notes.isDeceased),
        consentSigned: Boolean(row.consent_signed),
        consentSignedAt: row.consent_signed_at ?? null,
        consentFormVersion: row.consent_form_version ?? '1.0',
        consentOutdated: Boolean(
          row.consent_signed &&
          !row.consent_withdrawn_at &&
          (row.consent_form_version ?? '1.0') !== CURRENT_CONSENT_FORM_VERSION
        ),
        consentWithdrawnAt: row.consent_withdrawn_at ?? null,
        attendance: readPatientAttendance(id, req.userAccess)
      }
    });
  });

  app.get('/api/patients/:id/consultations', authMiddleware, requirePermission('read-consultation-detail'), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ message: 'ID invalide' });

    const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(id);
    if (!patient) return res.status(404).json({ message: 'Patient introuvable' });

    if (!canUserAccessPatient(id, req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé' });
    }

    let consultationRows = [];
    try {
      consultationRows = db
        .prepare(
          `SELECT c.id, c.started_at, c.practitioner, c.title, c.important, c.height_cm, c.weight_kg,
                eva_before, eva_after, profile, c.not_billable, c.free_note_cipher,
                (
                  SELECT i.id
                  FROM invoices i
                  WHERE i.consultation_id = c.id AND i.status <> 'annulee'
                  ORDER BY i.id DESC
                  LIMIT 1
                ) AS billing_invoice_id
         FROM consultations c
         WHERE c.patient_id = ?
         ORDER BY c.started_at DESC`
        )
        .all(id);
    } catch { consultationRows = []; }

    const appointmentRows = db
      .prepare('SELECT id, starts_at, reason_cipher, status FROM appointments WHERE patient_id = ? ORDER BY starts_at DESC')
      .all(id);
    const consultationReasonItemsById = buildConsultationReasonItemsMap(consultationRows);
    const consultationSectionsById = buildConsultationSectionsMap(consultationRows);

    const consultations = consultationRows.map((row) => {
      const sections = consultationSectionsById.get(Number(row.id)) ?? buildEmptyConsultationSections();

      return {
        reasonItems: consultationReasonItemsById.get(Number(row.id)) ?? [],
        id: row.id,
        type: 'consultation',
        startedAt: row.started_at,
        practitioner: row.practitioner ?? '',
        title: safeDecryptField(row.title ?? ''),
        important: Boolean(row.important),
        heightCm: row.height_cm ?? null,
        weightKg: row.weight_kg ?? null,
        evaBefore: row.eva_before ?? 0,
        evaAfter: row.eva_after ?? 0,
        profile: row.profile ?? 'Adulte',
        motifMainHtml: sections.motifMainHtml,
        testsHtml: sections.testsHtml,
        dysfunctionHtml: sections.dysfunctionHtml,
        schemaHtml: sections.schemaHtml,
        treatmentsHtml: sections.treatmentsHtml,
        remarksHtml: sections.remarksHtml,
        status: 'Termine',
        billingInvoiceId: row.billing_invoice_id != null ? Number(row.billing_invoice_id) : null,
        notBillable: Boolean(row.not_billable),
        ...readFreeNote(row.free_note_cipher, decryptSensitiveField)
      };
    });

    const consultationDates = new Set(consultations.map((c) => c.startedAt.slice(0, 10)));
    const appointments = appointmentRows
      .filter((row) => !consultationDates.has(row.starts_at.slice(0, 10)))
      .map((row) => ({
        reasonItems: [],
        id: row.id,
        type: 'appointment',
        startedAt: row.starts_at,
        practitioner: '',
        title: decryptSensitiveField(row.reason_cipher),
        important: false,
        heightCm: null,
        weightKg: null,
        evaBefore: 0,
        evaAfter: 0,
        profile: 'Adulte',
        motifMainHtml: '',
        testsHtml: '',
        dysfunctionHtml: '',
        schemaHtml: '',
        treatmentsHtml: '',
        remarksHtml: '',
        status: row.status,
        billingInvoiceId: null
      }));

    const all = [...consultations, ...appointments].sort(
      (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
    );

    return res.json({ consultations: all });
  });

  // Marque une consultation comme gratuite / non facturable (ou la remet à facturer).
  app.put('/api/consultations/:id/billable', authMiddleware, requirePermission('create-consultation'), (req, res) => {
    const consultationId = Number(req.params.id);
    const parsed = z.object({ notBillable: z.boolean(), ...freeNoteFields }).safeParse(req.body);
    if (!Number.isInteger(consultationId) || consultationId <= 0 || !parsed.success) {
      return res.status(400).json({ message: 'Payload invalide' });
    }
    const consultation = db.prepare('SELECT id, patient_id FROM consultations WHERE id = ? LIMIT 1').get(consultationId);
    if (!consultation) {
      return res.status(404).json({ message: 'Consultation introuvable' });
    }
    if (!canUserAccessPatient(Number(consultation.patient_id), req.userAccess)) {
      return res.status(403).json({ error: 'Access denied' });
    }
    const note = freeNoteCipher(parsed.data, encryptSensitiveField);
    if (note && isPatientProcessingRestricted(Number(consultation.patient_id))) {
      return res.status(409).json({ message: PROCESSING_RESTRICTED_MESSAGE, code: 'PROCESSING_RESTRICTED' });
    }
    db.prepare('UPDATE consultations SET not_billable = ?, free_note_cipher = COALESCE(?, free_note_cipher) WHERE id = ?')
      .run(parsed.data.notBillable ? 1 : 0, note ?? null, consultationId);
    // Le journal dit que la consultation est gratuite, jamais pourquoi (donnée de santé).
    writeAuditLog(req.user.sub, 'UPDATE_CONSULTATION_BILLABLE', 'consultation', consultationId, { notBillable: parsed.data.notBillable });
    return res.json({ notBillable: parsed.data.notBillable });
  });

  app.patch('/api/consultations/:id', authMiddleware, requirePermission('create-consultation'), (req, res) => {
    const consultationId = Number(req.params.id);
    if (!Number.isInteger(consultationId) || consultationId <= 0) {
      return res.status(400).json({ message: 'Identifiant consultation invalide' });
    }

    const parsed = updateConsultationSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Payload invalide' });
    }

    const consultation = db.prepare(
      `SELECT id, patient_id, practitioner, user_id
     FROM consultations
     WHERE id = ?
     LIMIT 1`
    ).get(consultationId);

    if (!consultation) {
      return res.status(404).json({ message: 'Consultation introuvable' });
    }

    if (!canUserAccessPatient(Number(consultation.patient_id), req.userAccess)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    if (isPatientProcessingRestricted(Number(consultation.patient_id))) {
      return res.status(409).json({ message: PROCESSING_RESTRICTED_MESSAGE, code: 'PROCESSING_RESTRICTED' });
    }

    const payload = parsed.data;
    const refusal = invoicedPractitionerRefusal(consultation, payload.practitioner);
    if (refusal) return res.status(409).json(refusal);
    const normalizedReasonItems = normalizeConsultationReasonItems(payload.reasonItems);

    db.prepare(
      `UPDATE consultations
     SET started_at = ?,
         practitioner = ?,
         user_id = ?,
         title = ?,
         important = ?,
         height_cm = ?,
         weight_kg = ?,
         eva_before = ?,
         eva_after = ?,
         profile = ?
     WHERE id = ?`
    ).run(
      payload.startedAt,
      payload.practitioner.trim(),
      updatedPractitionerUserId(consultation, payload.practitioner),
      encryptSensitiveField(payload.title.trim()),
      payload.important ? 1 : 0,
      payload.heightCm,
      payload.weightKg,
      payload.evaBefore,
      payload.evaAfter,
      payload.profile.trim() || 'Adulte',
      consultationId
    );
    replaceConsultationReasonItems(consultationId, normalizedReasonItems);
    replaceConsultationSections(consultationId, {
      motifMainHtml: payload.motifMainHtml,
      testsHtml: payload.testsHtml,
      dysfunctionHtml: payload.dysfunctionHtml,
      schemaHtml: payload.schemaHtml,
      treatmentsHtml: payload.treatmentsHtml,
      remarksHtml: payload.remarksHtml
    });
    dropDraftsOfSavedConsultation(consultationId);

    writeAuditLog(req.user.sub, 'UPDATE', 'consultations', String(consultationId), {
      patientId: Number(consultation.patient_id)
    });

    return res.json({
      consultation: {
        id: consultationId,
        type: 'consultation',
        startedAt: payload.startedAt,
        practitioner: payload.practitioner.trim(),
        title: payload.title.trim(),
        important: payload.important,
        heightCm: payload.heightCm,
        weightKg: payload.weightKg,
        evaBefore: payload.evaBefore,
        evaAfter: payload.evaAfter,
        profile: payload.profile.trim() || 'Adulte',
        reasonItems: normalizedReasonItems,
        motifMainHtml: payload.motifMainHtml,
        testsHtml: payload.testsHtml,
        dysfunctionHtml: payload.dysfunctionHtml ?? getConsultationSections(consultationId).dysfunctionHtml,
        schemaHtml: payload.schemaHtml,
        treatmentsHtml: payload.treatmentsHtml,
        remarksHtml: payload.remarksHtml,
        status: 'Termine',
        billingInvoiceId: null
      }
    });
  });

  app.post('/api/patients/:id/consultations', authMiddleware, requirePermission('create-consultation'), parseLargeBody, async (req, res) => {
    const patientId = Number(req.params.id);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      return res.status(400).json({ message: 'ID patient invalide' });
    }

    const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(patientId);
    if (!patient) {
      return res.status(404).json({ message: 'Patient introuvable' });
    }

    if (!canUserAccessPatient(patientId, req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé' });
    }

    if (isPatientProcessingRestricted(patientId)) {
      return res.status(409).json({ message: PROCESSING_RESTRICTED_MESSAGE, code: 'PROCESSING_RESTRICTED' });
    }

    const parsed = createPatientConsultationSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Payload invalide' });
    }

    const payload = parsed.data;

    let preValidatedDocuments = [];
    if (Array.isArray(payload.consultationDocuments) && payload.consultationDocuments.length > 0) {
      try {
        preValidatedDocuments = await normalizeConsultationDocumentsPayload(payload.consultationDocuments);
      } catch (err) {
        return res.status(415).json({ message: err.message || 'Type de fichier non autorisé' });
      }
    }

    const normalizedReasonItems = normalizeConsultationReasonItems(payload.reasonItems);

    const officeId = Number.isInteger(payload.officeId) && Number(payload.officeId) > 0
      ? Number(payload.officeId)
      : null;
    if (!isOfficeAccessible(req.userAccess, officeId)) {
      return res.status(403).json({ message: 'Accès refusé - cabinet non autorisé' });
    }

    // Tout ou rien : une séance n'est jamais écrite sans ses motifs, son texte et ses documents.
    const saved = db.transaction(() => {
      const existing = payload.creationKey
        ? db.prepare('SELECT id, practitioner, user_id FROM consultations WHERE patient_id = ? AND creation_key = ?').get(patientId, payload.creationKey)
        : undefined;
      const refusal = existing ? invoicedPractitionerRefusal(existing, payload.practitioner) : null;
      if (refusal) return { refusal };

      const values = [
        payload.startedAt,
        officeId,
        payload.practitioner.trim(),
        existing ? updatedPractitionerUserId(existing, payload.practitioner) : resolveUserIdFromPractitionerText(payload.practitioner),
        encryptSensitiveField(payload.title.trim()),
        payload.important ? 1 : 0,
        payload.heightCm,
        payload.weightKg,
        payload.evaBefore,
        payload.evaAfter,
        payload.profile.trim() || 'Adulte'
      ];
      // Même envoi reçu une seconde fois (réponse perdue) : la séance déjà créée prend la dernière saisie.
      if (existing) {
        db.prepare(
          `UPDATE consultations SET started_at = ?, office_id = ?, practitioner = ?, user_id = ?, title = ?, important = ?,
                height_cm = ?, weight_kg = ?, eva_before = ?, eva_after = ?, profile = ?
         WHERE id = ?`
        ).run(...values, existing.id);
      }
      const consultationId = existing ? Number(existing.id) : Number(db.prepare(
        `INSERT INTO consultations
        (started_at, office_id, practitioner, user_id, title, important,
         height_cm, weight_kg, eva_before, eva_after, profile, patient_id, creation_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(...values, patientId, payload.creationKey ?? null).lastInsertRowid);

      if (payload.notBillable !== undefined) {
        db.prepare('UPDATE consultations SET not_billable = ?, free_note_cipher = COALESCE(?, free_note_cipher) WHERE id = ?')
          .run(payload.notBillable ? 1 : 0, freeNoteCipher(payload, encryptSensitiveField) ?? null, consultationId);
      }

      replaceConsultationReasonItems(consultationId, normalizedReasonItems);
      replaceConsultationSections(consultationId, {
        motifMainHtml: payload.motifMainHtml,
        testsHtml: payload.testsHtml,
        dysfunctionHtml: payload.dysfunctionHtml,
        schemaHtml: payload.schemaHtml,
        treatmentsHtml: payload.treatmentsHtml,
        remarksHtml: payload.remarksHtml
      });

      updatePatientRetentionFields(patientId, payload.startedAt);

      const knownRefs = new Set(existing
        ? db.prepare('SELECT document_ref FROM patient_documents WHERE consultation_id = ?').all(consultationId).map((row) => row.document_ref)
        : []);
      insertNormalizedDocuments(
        patientId,
        consultationId,
        officeId,
        req.user.sub,
        preValidatedDocuments.filter((doc) => !knownRefs.has(doc.documentRef))
      );

      writeAuditLog(req.user.sub, existing ? 'UPDATE' : 'CREATE', 'consultations', String(consultationId), {
        patientId
      });
      return { consultationId };
    })();
    if (saved.refusal) return res.status(409).json(saved.refusal);
    const { consultationId } = saved;

    return res.status(201).json({
      consultation: {
        id: consultationId,
        type: 'consultation',
        startedAt: payload.startedAt,
        practitioner: payload.practitioner.trim(),
        title: payload.title.trim(),
        important: payload.important,
        heightCm: payload.heightCm,
        weightKg: payload.weightKg,
        evaBefore: payload.evaBefore,
        evaAfter: payload.evaAfter,
        profile: payload.profile.trim() || 'Adulte',
        reasonItems: normalizedReasonItems,
        motifMainHtml: payload.motifMainHtml,
        testsHtml: payload.testsHtml,
        dysfunctionHtml: payload.dysfunctionHtml ?? getConsultationSections(consultationId).dysfunctionHtml,
        schemaHtml: payload.schemaHtml,
        treatmentsHtml: payload.treatmentsHtml,
        remarksHtml: payload.remarksHtml,
        status: 'Termine'
      }
    });
  });

  app.get('/api/patients/:id/audit-logs', authMiddleware, requirePermission('read-patient-record'), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ message: 'ID invalide' });

    const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(id);
    if (!patient) return res.status(404).json({ message: 'Patient introuvable' });

    if (!canUserAccessPatient(id, req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé' });
    }

    const rows = db
      .prepare(
        `SELECT l.id, l.created_at, l.metadata, ${AUDIT_AUTHOR_SQL}
       FROM audit_logs l
       LEFT JOIN users u ON u.id = l.user_id
       WHERE l.entity = 'patients' AND l.entity_id = ? AND l.action = 'UPDATE'
       ORDER BY datetime(l.created_at) ASC, l.id ASC`
      )
      .all(String(id));

    const logs = rows
      .map((row) => {
        let metadata = {};
        try {
          metadata = row.metadata ? JSON.parse(row.metadata) : {};
        } catch {
          metadata = {};
        }

        const changes = Array.isArray(metadata.changes)
          ? metadata.changes
              .map((change) => ({
                field: String(change?.field ?? '').trim(),
                before: safeDecryptField(
                  String(change?.beforeCipher ?? change?.before ?? '')
                ),
                after: safeDecryptField(
                  String(change?.afterCipher ?? change?.after ?? '')
                )
              }))
              .filter((change) => change.field.length > 0)
          : [];

        return {
          id: row.id,
          createdAt: row.created_at,
          username: row.username ?? 'system',
          changes
        };
      })
      .filter((entry) => entry.changes.length > 0);

    return res.json({ logs });
  });

  app.put('/api/patients/:id', authMiddleware, requirePermission('create-patient-record'), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ message: 'ID invalide' });

    const parsed = updatePatientSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Payload invalide' });

    const existing = db
      .prepare('SELECT cipher_full_name, cipher_phone, cipher_medical_notes, sex, birth_date, marital_status, children_count, office_id FROM patients WHERE id = ? AND is_deleted = 0')
      .get(id);
    if (!existing) return res.status(404).json({ message: 'Patient introuvable' });

    if (!canUserAccessPatient(id, req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé' });
    }

    if (isPatientProcessingRestricted(id)) {
      return res.status(409).json({ message: PROCESSING_RESTRICTED_MESSAGE, code: 'PROCESSING_RESTRICTED' });
    }

    const existingFullName = decryptSensitiveField(existing.cipher_full_name);
    const existingPhone = decryptSensitiveField(existing.cipher_phone);
    let existingNotes = {};
    try { existingNotes = JSON.parse(decryptSensitiveField(existing.cipher_medical_notes)) ?? {}; } catch { existingNotes = {}; }

    const data = parsed.data;
    let fullName;
    /** @type {{ lastName: string, firstName: string } | null} */
    let nameParts = null;
    if (data.lastName !== undefined || data.firstName !== undefined) {
      const existingParts = splitPatientName(existingFullName, existingNotes);
      nameParts = {
        lastName: (data.lastName ?? existingParts.lastName).trim(),
        firstName: (data.firstName ?? existingParts.firstName).trim()
      };
      fullName = `${nameParts.lastName} ${nameParts.firstName}`.trim();
    } else {
      fullName = data.fullName !== undefined ? data.fullName.trim() : existingFullName;
    }

    const updatedNotes = {
      ...existingNotes,
      // Nom et prénom gardés séparément : un nom composé ne se recoupe pas au premier espace.
      ...(nameParts ?? {}),
      ...(data.mobilePhone !== undefined && { mobilePhone: data.mobilePhone.trim() }),
      ...(data.landlinePhone !== undefined && { landlinePhone: data.landlinePhone.trim() }),
      ...(data.email !== undefined && { email: data.email.trim() }),
      ...(data.address1 !== undefined && { address1: data.address1.trim() }),
      ...(data.address2 !== undefined && { address2: data.address2.trim() }),
      ...(data.postalCode !== undefined && { postalCode: data.postalCode.trim() }),
      ...(data.city !== undefined && { city: data.city.trim() }),
      ...(data.country !== undefined && { country: data.country.trim() }),
      ...(data.maritalStatus !== undefined && { maritalStatus: data.maritalStatus }),
      ...(data.childrenCount !== undefined && { childrenCount: data.childrenCount }),
      ...(data.occupationOrSchool !== undefined && { occupationOrSchool: data.occupationOrSchool.trim() }),
      ...(data.hobbies !== undefined && { hobbies: data.hobbies.trim() }),
      ...(data.primaryDoctor !== undefined && { primaryDoctor: data.primaryDoctor.trim() }),
      ...(data.socialSecurityNumber !== undefined && { socialSecurityNumber: data.socialSecurityNumber.trim() }),
      ...(data.insuranceNumber !== undefined && { insuranceNumber: data.insuranceNumber.trim() }),
      ...(data.referredBy !== undefined && { referredBy: data.referredBy.trim() }),
      ...(data.manualPreference !== undefined && { manualPreference: normalizeManualPreference(data.manualPreference) }),
      ...(data.generalRemarks !== undefined && { generalRemarks: data.generalRemarks.trim() }),
      ...(data.antecedentRemarks !== undefined && { antecedentRemarks: data.antecedentRemarks.trim() }),
      ...(data.relatedPeople !== undefined && { relatedPeople: formatRelatedPeople(parseRelatedPeople(data.relatedPeople)) }),
      ...(data.medicalHistory !== undefined && { medicalHistory: data.medicalHistory.trim() }),
      ...(data.isDeceased !== undefined && { isDeceased: data.isDeceased })
    };

    // Même repli que l'affichage de la fiche : le numéro principal ne sert de portable que si la fiche n'en a pas la case.
    const existingMobilePhone = String(existingNotes.mobilePhone ?? (existingPhone !== 'Non renseigne' ? existingPhone : '')).trim();
    const beforeSnapshot = {
      fullName: existingFullName,
      sex: existing.sex === 'F' ? 'Femme' : existing.sex === 'M' ? 'Homme' : 'Non renseigne',
      birthDate: existing.birth_date ?? '',
      mobilePhone: existingMobilePhone,
      landlinePhone: String(existingNotes.landlinePhone ?? '').trim(),
      email: existingNotes.email ?? '',
      address1: existingNotes.address1 ?? '',
      address2: existingNotes.address2 ?? '',
      postalCode: existingNotes.postalCode ?? '',
      city: existingNotes.city ?? '',
      country: existingNotes.country ?? '',
      maritalStatus: existingNotes.maritalStatus ?? existing.marital_status ?? 'Non renseigne',
      childrenCount: Number.isFinite(Number(existingNotes.childrenCount))
        ? Math.max(0, Number(existingNotes.childrenCount))
        : Math.max(0, Number(existing.children_count ?? 0)),
      occupationOrSchool: existingNotes.occupationOrSchool ?? '',
      hobbies: existingNotes.hobbies ?? '',
      primaryDoctor: existingNotes.primaryDoctor ?? '',
      socialSecurityNumber: existingNotes.socialSecurityNumber ?? '',
      insuranceNumber: existingNotes.insuranceNumber ?? '',
      referredBy: existingNotes.referredBy ?? '',
      manualPreference: normalizeManualPreference(existingNotes.manualPreference),
      generalRemarks: existingNotes.generalRemarks ?? '',
      antecedentRemarks: existingNotes.antecedentRemarks ?? '',
      relatedPeople: existingNotes.relatedPeople ?? '',
      medicalHistory: existingNotes.medicalHistory ?? '',
      isDeceased: existingNotes.isDeceased ? 'Oui' : 'Non'
    };

    const newSex =
      data.sex !== undefined
        ? data.sex === 'Femme' ? 'F' : data.sex === 'Homme' ? 'M' : 'Non renseigne'
        : existing.sex;

    const newBirthDate =
      data.birthDate !== undefined ? (data.birthDate.trim() || null) : existing.birth_date;

    const nextMobilePhone = data.mobilePhone !== undefined
      ? data.mobilePhone.trim()
      : existingMobilePhone;
    const nextLandlinePhone = data.landlinePhone !== undefined
      ? data.landlinePhone.trim()
      : String(existingNotes.landlinePhone ?? '').trim();
    // Les deux cases vidées : le numéro est effacé, il ne revient pas de l'ancienne valeur.
    const newMainPhone = data.mobilePhone === undefined && data.landlinePhone === undefined
      ? existingPhone
      : nextMobilePhone || nextLandlinePhone || 'Non renseigne';

    const afterSnapshot = {
      fullName,
      sex: newSex === 'F' ? 'Femme' : newSex === 'M' ? 'Homme' : 'Non renseigne',
      birthDate: newBirthDate ?? '',
      mobilePhone: nextMobilePhone,
      landlinePhone: nextLandlinePhone,
      email: updatedNotes.email ?? '',
      address1: updatedNotes.address1 ?? '',
      address2: updatedNotes.address2 ?? '',
      postalCode: updatedNotes.postalCode ?? '',
      city: updatedNotes.city ?? '',
      country: updatedNotes.country ?? '',
      maritalStatus: updatedNotes.maritalStatus ?? 'Non renseigne',
      childrenCount: Number.isFinite(Number(updatedNotes.childrenCount)) ? Math.max(0, Number(updatedNotes.childrenCount)) : 0,
      occupationOrSchool: updatedNotes.occupationOrSchool ?? '',
      hobbies: updatedNotes.hobbies ?? '',
      primaryDoctor: updatedNotes.primaryDoctor ?? '',
      socialSecurityNumber: updatedNotes.socialSecurityNumber ?? '',
      insuranceNumber: updatedNotes.insuranceNumber ?? '',
      referredBy: updatedNotes.referredBy ?? '',
      manualPreference: normalizeManualPreference(updatedNotes.manualPreference),
      generalRemarks: updatedNotes.generalRemarks ?? '',
      antecedentRemarks: updatedNotes.antecedentRemarks ?? '',
      relatedPeople: updatedNotes.relatedPeople ?? '',
      medicalHistory: updatedNotes.medicalHistory ?? '',
      isDeceased: updatedNotes.isDeceased ? 'Oui' : 'Non'
    };

    let changes = [];
    try {
      changes = buildPatientUpdateChanges(beforeSnapshot, afterSnapshot);
    } catch (error) {
      console.warn('Unable to build encrypted patient audit changes:', error instanceof Error ? error.message : error);
      changes = [];
    }

    db.prepare(
      `UPDATE patients SET
       cipher_full_name = ?,
       cipher_phone = ?,
       cipher_medical_notes = ?,
       sex = ?,
       birth_date = ?,
         marital_status = ?,
         children_count = ?,
       updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
    ).run(
      encryptSensitiveField(fullName),
      encryptSensitiveField(newMainPhone),
      encryptSensitiveField(JSON.stringify(updatedNotes)),
      newSex,
      newBirthDate,
        String(updatedNotes.maritalStatus ?? 'Non renseigne').trim() || 'Non renseigne',
        Number.isFinite(Number(updatedNotes.childrenCount)) ? Math.max(0, Number(updatedNotes.childrenCount)) : 0,
      id
    );
    if (newBirthDate !== existing.birth_date) extendMinorRetention(id);

    if (data.relatedPatients !== undefined) {
      // Un proche déjà lié reste gardé même hors des cabinets de l'utilisateur ; un nouveau doit lui être accessible.
      const linkedIds = new Set(patientRelations.list(id).map((person) => person.id));
      patientRelations.replace(id, data.relatedPatients.filter((entry) => linkedIds.has(entry.id) || canUserAccessPatient(entry.id, req.userAccess)));
    }

    if (data.medicalHistory !== undefined) {
      storeAntecedentTypes(extractAntecedentCategories(data.medicalHistory));
    }
    // Reconstruits seulement si la liste a changé : une fiche dont les antécédents n'existent qu'en
    // lignes (reprise WebOsteo) et dont le texte est vide les perdrait à chaque enregistrement.
    if (String(updatedNotes.medicalHistory ?? '') !== String(existingNotes.medicalHistory ?? '')) {
      replacePatientAntecedents(id, String(updatedNotes.medicalHistory ?? ''));
    }
    if (updatedNotes.primaryDoctor !== existingNotes.primaryDoctor) {
      addPrimaryDoctorToDirectory(updatedNotes.primaryDoctor, existing.office_id, req.user.sub);
    }

    try {
      writeAuditLog(req.user.sub, 'UPDATE', 'patients', String(id), {
        changedFieldCount: changes.length,
        changes,
        ...(data.relatedPatients !== undefined && { relatedPatientIds: patientRelations.list(id).map((person) => person.id) })
      });
    } catch (error) {
      console.warn('Unable to write patient update audit log:', error instanceof Error ? error.message : error);
    }
    return res.status(204).send();
  });

  app.get('/api/patients/:id/export', authMiddleware, requireAnyPermission(['export-patient-record', 'manage-data-rgpd']), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: 'ID invalide' });
    }

    const row = db
      .prepare(
        `SELECT id, cipher_full_name, cipher_phone, cipher_medical_notes,
              sex, birth_date, last_visit, consent_signed, consent_signed_at, consent_form_version, consent_withdrawn_at,
              retention_until, created_at, updated_at
       FROM patients WHERE id = ? AND is_deleted = 0`
      )
      .get(id);

    if (!row) {
      return res.status(404).json({ message: 'Patient introuvable' });
    }

    if (!canUserAccessPatient(id, req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé' });
    }

    const fullName = decryptSensitiveField(row.cipher_full_name);
    const phone = decryptSensitiveField(row.cipher_phone);

    let notes = {};
    try {
      notes = JSON.parse(decryptSensitiveField(row.cipher_medical_notes)) ?? {};
    } catch {
      notes = {};
    }

    let consultationRows = [];
    try {
      consultationRows = db
        .prepare(
          `SELECT id, started_at, practitioner, title, important, height_cm, weight_kg,
                eva_before, eva_after, profile, not_billable, free_note_cipher
         FROM consultations WHERE patient_id = ? ORDER BY started_at DESC`
        )
        .all(id);
    } catch {
      consultationRows = [];
    }

    const appointmentRows = db
      .prepare(
        `SELECT a.id, a.starts_at, a.reason_cipher, ${statusSql('a')} AS status, ${attendanceDetailSql('a')} AS attendance_detail, a.created_at
       FROM appointments a WHERE a.patient_id = ? ORDER BY a.starts_at DESC`
      )
      .all(id);

    const consultationSectionsById = buildConsultationSectionsMap(consultationRows);
    const consultationReasonItemsById = buildConsultationReasonItemsMap(consultationRows);

    const antecedentRows = db
      .prepare(
        `SELECT id, date_precision, date_display, category, description, important, sort_key
       FROM patient_antecedents
       WHERE patient_id = ?
       ORDER BY sort_key DESC, id DESC`
      )
      .all(id);

    const antecedents = antecedentRows.map((row) => ({
      id: row.id,
      datePrecision: String(row.date_precision ?? 'date').trim() || 'date',
      date: safeDecryptField(row.date_display).trim(),
      category: safeDecryptField(row.category ?? '').trim(),
      description: safeDecryptField(row.description).trim(),
      important: Boolean(row.important)
    }));

    const consultations = consultationRows.map((consultation) => {
      const sections = consultationSectionsById.get(Number(consultation.id)) ?? buildEmptyConsultationSections();
      const reasonItems = consultationReasonItemsById.get(Number(consultation.id)) ?? [];

      return {
        id: consultation.id,
        startedAt: consultation.started_at,
        practitioner: consultation.practitioner ?? '',
        title: safeDecryptField(consultation.title ?? ''),
        important: Boolean(consultation.important),
        heightCm: consultation.height_cm ?? null,
        weightKg: consultation.weight_kg ?? null,
        evaBefore: consultation.eva_before ?? 0,
        evaAfter: consultation.eva_after ?? 0,
        profile: consultation.profile ?? 'Adulte',
        notBillable: Boolean(consultation.not_billable),
        ...readFreeNote(consultation.free_note_cipher, decryptSensitiveField),
        reasonItems,
        motifMain: sections.motifMainHtml,
        tests: sections.testsHtml,
        dysfunction: sections.dysfunctionHtml,
        schema: sections.schemaHtml,
        treatments: sections.treatmentsHtml,
        remarks: sections.remarksHtml
      };
    });

    const appointments = appointmentRows.map((appointment) => ({
      id: appointment.id,
      startsAt: appointment.starts_at,
      reason: decryptSensitiveField(appointment.reason_cipher),
      status: appointment.status,
      attendanceDetail: appointment.attendance_detail,
      createdAt: appointment.created_at
    }));

    const auditRows = db
      .prepare(
        `SELECT l.id, l.created_at, l.action, l.metadata, ${AUDIT_AUTHOR_SQL}
       FROM audit_logs l
       LEFT JOIN users u ON u.id = l.user_id
       WHERE l.entity = 'patients' AND l.entity_id = ?
       ORDER BY datetime(l.created_at) ASC, l.id ASC`
      )
      .all(String(id));

    const auditTrail = auditRows.map((entry) => {
      let metadata = null;
      try {
        metadata = entry.metadata ? JSON.parse(entry.metadata) : null;
      } catch {
        metadata = null;
      }

      if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
        if (Object.prototype.hasOwnProperty.call(metadata, 'nameCipher')) {
          const { nameCipher, ...rest } = metadata;
          let fullName;
          try {
            fullName = decryptSensitiveField(String(nameCipher ?? ''));
          } catch {
            fullName = '[données non disponibles]';
          }
          metadata = { ...rest, fullName };
        }
      }

      return {
        id: entry.id,
        at: entry.created_at,
        action: entry.action,
        by: entry.username ?? 'system',
        metadata
      };
    });

    const paymentCreditRows = db
      .prepare(
        `SELECT id, paid_at, amount_cents, remaining_cents, currency, payment_method,
              bank_name_cipher, cheque_number, reference, notes, created_at
       FROM patient_payment_credits
       WHERE patient_id = ?
       ORDER BY paid_at ASC, id ASC`
      )
      .all(id);

    const paymentCredits = paymentCreditRows.map((credit) => ({
      id: credit.id,
      paidAt: credit.paid_at,
      amountCents: Number(credit.amount_cents ?? 0),
      remainingCents: Number(credit.remaining_cents ?? 0),
      currency: String(credit.currency ?? 'EUR').trim() || 'EUR',
      paymentMethod: String(credit.payment_method ?? '').trim(),
      bankName: safeDecryptField(credit.bank_name_cipher ?? '').trim(),
      chequeNumber: String(credit.cheque_number ?? '').trim(),
      reference: String(credit.reference ?? '').trim(),
      notes: String(credit.notes ?? '').trim(),
      createdAt: credit.created_at
    }));

    const invoiceRows = db
      // Toutes les factures du patient, annulées comprises (leur statut le dit) : la table n'a pas de
      // colonne is_deleted, dont l'ancien filtre faisait échouer tout l'export.
      .prepare('SELECT * FROM invoices WHERE patient_id = ?')
      .all(id);

    const invoices = invoiceRows.map((invoice) => {
      const lineItems = db
        .prepare('SELECT * FROM invoice_line_items WHERE invoice_id = ?')
        .all(invoice.id);
      const payments = db
        .prepare('SELECT * FROM invoice_payments WHERE invoice_id = ?')
        .all(invoice.id);
      let invoiceNotes = '';
      try {
        invoiceNotes = invoice.notes_cipher ? safeDecryptField(invoice.notes_cipher) : '';
      } catch {
        invoiceNotes = '';
      }
      const { notes_cipher: _nc, ...invoiceWithoutCipher } = invoice;
      return {
        ...invoiceWithoutCipher,
        notes: invoiceNotes,
        lineItems,
        payments
      };
    });

    // Colonnes réelles de patient_documents (titre et commentaire chiffrés) ; le contenu du fichier n'est pas exporté ici.
    const documentRows = db
      .prepare(
        `SELECT id, file_name, mime_type, size_bytes, title_cipher, comment_cipher, created_at
       FROM patient_documents
       WHERE patient_id = ?`
      )
      .all(id)
      .map((document) => ({
        id: document.id,
        title: safeDecryptField(document.title_cipher ?? ''),
        fileName: document.file_name,
        mimeType: document.mime_type,
        sizeBytes: document.size_bytes,
        comment: safeDecryptField(document.comment_cipher ?? ''),
        createdAt: document.created_at
      }));

    const rgpdPayload = {
      meta: {
        kind: 'rgpd-patient-export',
        exportedAt: new Date().toISOString(),
        patientId: row.id
      },
      patient: {
        id: row.id,
        fullName,
        sex: row.sex === 'F' ? 'Femme' : row.sex === 'M' ? 'Homme' : 'Non renseigne',
        birthDate: row.birth_date ?? '',
        phone,
        mobilePhone: notes.mobilePhone ?? (phone !== 'Non renseigne' ? phone : ''),
        landlinePhone: notes.landlinePhone ?? '',
        email: notes.email ?? '',
        address1: notes.address1 ?? '',
        address2: notes.address2 ?? '',
        postalCode: notes.postalCode ?? '',
        city: notes.city ?? '',
        country: notes.country ?? 'France',
        generalRemarks: notes.generalRemarks ?? '',
        antecedentRemarks: notes.antecedentRemarks ?? '',
        medicalHistory: notes.medicalHistory ?? '',
        consultationNote: notes.consultationNote ?? '',
        relatedPeople: notes.relatedPeople ?? '',
        relatedPatients: patientRelations.list(row.id).map(({ fullName, relation }) => ({ fullName, relation })),
        isDeceased: Boolean(notes.isDeceased),
        lastVisit: row.last_visit ? formatDateFr(row.last_visit) : '',
        consentSigned: Boolean(row.consent_signed),
        consentSignedAt: row.consent_signed_at ?? null,
        consentFormVersion: row.consent_form_version ?? '1.0',
        consentWithdrawnAt: row.consent_withdrawn_at ?? null,
        retentionUntil: row.retention_until ?? '',
        createdAt: row.created_at,
        updatedAt: row.updated_at
      },
      appointments,
      antecedents,
      consultations,
      paymentCredits,
      invoices,
      documents: documentRows,
      auditTrail
    };

    writeAuditLog(req.user.sub, 'EXPORT', 'patients', String(id), {
      exportType: 'rgpd'
    });

    const safeName = fullName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || `patient-${id}`;

    const fileName = `rgpd-export-${safeName}-${new Date().toISOString().slice(0, 10)}.json`;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    return res.status(200).send(JSON.stringify(rgpdPayload, null, 2));
  });

  app.post('/api/patients/:id/withdraw-consent', authMiddleware, requirePermission('read-patient-record'), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: 'ID invalide' });
    }

    const patient = db.prepare('SELECT id, consent_withdrawn_at FROM patients WHERE id = ? AND is_deleted = 0').get(id);
    if (!patient) {
      return res.status(404).json({ message: 'Patient introuvable' });
    }

    if (!canUserAccessPatient(id, req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé' });
    }

    if (patient.consent_withdrawn_at) {
      return res.status(409).json({ message: 'Le consentement a déjà été retiré' });
    }

    const withdrawnAt = new Date().toISOString();
    // RGPD Art. 17.3.c & Code de la santé publique: le droit à l'effacement ne
    // s'applique pas lorsque le traitement est nécessaire au respect d'une
    // obligation légale (conservation des dossiers médicaux, 10 ans minimum).
    // La bonne réponse est une restriction de traitement (RGPD Art. 18): les
    // données sont conservées mais leur traitement est limité jusqu'à
    // l'expiration de la période de rétention légale.
    db.prepare(
      'UPDATE patients SET consent_withdrawn_at = ?, processing_restricted = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
    ).run(withdrawnAt, id);

    writeAuditLog(req.user.sub, 'WITHDRAW_CONSENT', 'patients', String(id));

    return res.status(200).json({
      consentWithdrawnAt: withdrawnAt,
      processingRestricted: true,
      message: "Le traitement des données a été restreint conformément à l'Art. 18 RGPD. Les données seront anonymisées à l'expiration de la période de conservation légale."
    });
  });

  app.post('/api/patients/:id/update-consent', authMiddleware, requirePermission('read-patient-record'), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: 'ID invalide' });
    }

    const patient = db.prepare('SELECT id, consent_withdrawn_at FROM patients WHERE id = ? AND is_deleted = 0').get(id);
    if (!patient) {
      return res.status(404).json({ message: 'Patient introuvable' });
    }

    if (patient.consent_withdrawn_at) {
      return res.status(409).json({ message: 'Impossible de mettre à jour le consentement d\'un patient dont le consentement a été retiré' });
    }

    if (!canUserAccessPatient(id, req.userAccess)) {
      return res.status(403).json({ message: 'Accès refusé' });
    }

    const signedAt = new Date().toISOString();
    db.prepare(
      `UPDATE patients
     SET consent_signed = 1,
         consent_signed_at = ?,
         consent_form_version = ?,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
    ).run(signedAt, CURRENT_CONSENT_FORM_VERSION, id);

    writeAuditLog(req.user.sub, 'UPDATE_CONSENT', 'patients', String(id), {
      consentFormVersion: CURRENT_CONSENT_FORM_VERSION
    });

    return res.status(200).json({ consentSignedAt: signedAt, consentFormVersion: CURRENT_CONSENT_FORM_VERSION });
  });

  app.post('/api/patients/:id/anonymize', heavyOperationLimiter, authMiddleware, adminOnlyMiddleware, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: 'Identifiant patient invalide' });
    }

    const patient = db.prepare('SELECT id FROM patients WHERE id = ?').get(id);
    if (!patient) {
      return res.status(404).json({ message: 'Patient introuvable' });
    }

    anonymizePatientTx(id);

    writeAuditLog(req.user.sub, 'ANONYMIZE', 'patients', String(id));
    return res.status(204).send();
  });
}
