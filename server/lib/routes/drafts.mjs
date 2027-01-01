// Brouillons : nouvelle fiche, nouveau cabinet, nouvelle consultation.
//
// Extrait de server/index.mjs sans changement de comportement. L'ordre des routes est celui
// d'avant ; ce qui sert aussi à d'autres domaines reste dans index.mjs et arrive par `deps`.

/** @param {import('express').Express} app @param {Record<string, any>} deps */
export function registerDraftRoutes(app, deps) {
  const {
    adminOnlyMiddleware, authMiddleware, canUserAccessPatient, db, encryptSensitiveField, newConsultationDraftSchema,
    officeDraftSchema, parseLargeBody, patientDraftSchema, requirePermission, safeDecryptField
  } = deps;

  app.get('/api/patient-drafts/new-patient', authMiddleware, (req, res) => {
    const row = db
      .prepare(
        `SELECT step, draft_json, updated_at
       FROM draft
       WHERE user_id = ? AND flow_key = 'new_patient'`
      )
      .get(req.user.sub);

    if (!row) {
      return res.json({ draft: null });
    }

    let payload = null;
    try {
      payload = JSON.parse(safeDecryptField(row.draft_json));
    } catch {
      payload = null;
    }

    if (!payload) {
      return res.json({ draft: null });
    }

    return res.json({
      draft: {
        step: row.step,
        payload,
        updatedAt: row.updated_at
      }
    });
  });

  app.put('/api/patient-drafts/new-patient', authMiddleware, (req, res) => {
    const parsed = patientDraftSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Payload invalide' });
    }

    db.prepare(
      `INSERT INTO draft (user_id, flow_key, draft_json, step, updated_at)
     VALUES (?, 'new_patient', ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id, flow_key)
     DO UPDATE SET draft_json = excluded.draft_json,
                   step = excluded.step,
                   updated_at = CURRENT_TIMESTAMP`
    ).run(req.user.sub, encryptSensitiveField(JSON.stringify(parsed.data.payload)), parsed.data.step);

    return res.status(204).send();
  });

  app.delete('/api/patient-drafts/new-patient', authMiddleware, (req, res) => {
    db.prepare(
      `DELETE FROM draft
     WHERE user_id = ? AND flow_key = 'new_patient'`
    ).run(req.user.sub);

    return res.status(204).send();
  });

  app.get('/api/office-drafts/new-office', authMiddleware, adminOnlyMiddleware, (req, res) => {
    const row = db
      .prepare(
        `SELECT step, draft_json, updated_at
       FROM draft
       WHERE user_id = ? AND flow_key = 'new_office'`
      )
      .get(req.user.sub);

    if (!row) {
      return res.json({ draft: null });
    }

    let payload = null;
    try {
      payload = JSON.parse(safeDecryptField(row.draft_json));
    } catch {
      payload = null;
    }

    if (!payload || typeof payload !== 'object') {
      return res.json({ draft: null });
    }

    return res.json({
      draft: {
        step: row.step,
        payload,
        updatedAt: row.updated_at
      }
    });
  });

  app.put('/api/office-drafts/new-office', authMiddleware, adminOnlyMiddleware, (req, res) => {
    const parsed = officeDraftSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Payload invalide' });
    }

    db.prepare(
      `INSERT INTO draft (user_id, flow_key, draft_json, step, updated_at)
     VALUES (?, 'new_office', ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id, flow_key)
     DO UPDATE SET draft_json = excluded.draft_json,
                   step = excluded.step,
                   updated_at = CURRENT_TIMESTAMP`
    ).run(req.user.sub, encryptSensitiveField(JSON.stringify(parsed.data.payload)), parsed.data.step);

    return res.status(204).send();
  });

  app.delete('/api/office-drafts/new-office', authMiddleware, adminOnlyMiddleware, (req, res) => {
    db.prepare(
      `DELETE FROM draft
     WHERE user_id = ? AND flow_key = 'new_office'`
    ).run(req.user.sub);

    return res.status(204).send();
  });

  app.get('/api/patients/:id/consultation-drafts/new-consultation', authMiddleware, requirePermission('create-consultation'), (req, res) => {
    const patientId = Number(req.params.id);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      return res.status(400).json({ message: 'ID patient invalide' });
    }

    const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(patientId);
    if (!patient) {
      return res.status(404).json({ message: 'Patient introuvable' });
    }

    if (!canUserAccessPatient(patient.id, req.userAccess)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const flowKey = `new_consultation_patient_${patientId}`;
    const row = db
      .prepare(
        `SELECT step, draft_json, updated_at
       FROM draft
       WHERE user_id = ? AND flow_key = ?`
      )
      .get(req.user.sub, flowKey);

    if (!row) {
      return res.json({ draft: null });
    }

    let payload = null;
    try {
      payload = JSON.parse(safeDecryptField(row.draft_json));
    } catch {
      payload = null;
    }

    if (!payload || typeof payload !== 'object') {
      return res.json({ draft: null });
    }

    // Séance déjà enregistrée depuis ce brouillon (réponse perdue) : l'écran le dit, et la complétera.
    const saved = payload.creationKey
      ? db.prepare('SELECT id FROM consultations WHERE patient_id = ? AND creation_key = ?').get(patientId, payload.creationKey)
      : undefined;

    return res.json({
      draft: {
        step: row.step,
        payload,
        updatedAt: row.updated_at,
        savedConsultationId: saved ? Number(saved.id) : null
      }
    });
  });

  app.put('/api/patients/:id/consultation-drafts/new-consultation', authMiddleware, requirePermission('create-consultation'), parseLargeBody, (req, res) => {
    const patientId = Number(req.params.id);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      return res.status(400).json({ message: 'ID patient invalide' });
    }

    const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(patientId);
    if (!patient) {
      return res.status(404).json({ message: 'Patient introuvable' });
    }

    if (!canUserAccessPatient(patient.id, req.userAccess)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const parsed = newConsultationDraftSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: 'Payload invalide' });
    }

    const flowKey = `new_consultation_patient_${patientId}`;
    db.prepare(
      `INSERT INTO draft (user_id, flow_key, draft_json, step, updated_at)
     VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id, flow_key)
     DO UPDATE SET draft_json = excluded.draft_json,
                   step = excluded.step,
                   updated_at = CURRENT_TIMESTAMP`
    ).run(req.user.sub, flowKey, encryptSensitiveField(JSON.stringify(parsed.data.payload)), parsed.data.step);

    return res.status(204).send();
  });

  app.delete('/api/patients/:id/consultation-drafts/new-consultation', authMiddleware, requirePermission('create-consultation'), (req, res) => {
    const patientId = Number(req.params.id);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      return res.status(400).json({ message: 'ID patient invalide' });
    }

    const patient = db.prepare('SELECT id FROM patients WHERE id = ? AND is_deleted = 0').get(patientId);
    if (!patient) {
      return res.status(404).json({ message: 'Patient introuvable' });
    }

    if (!canUserAccessPatient(patient.id, req.userAccess)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const flowKey = `new_consultation_patient_${patientId}`;
    db.prepare(
      `DELETE FROM draft
     WHERE user_id = ? AND flow_key = ?`
    ).run(req.user.sub, flowKey);

    return res.status(204).send();
  });
}
