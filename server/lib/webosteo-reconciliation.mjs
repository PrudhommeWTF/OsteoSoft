// Assistant de réconciliation après une reprise WebOsteo.
//
// 1. Patients au nom de famille illisible (« [Non dechiffre] ») : on propose les homonymes de
//    l'export « liste patients » gardés par la reprise (nom, téléphone, ville), ou une saisie libre.
// 2. et 3. Éléments d'un patient supprimé dans WebOsteo (séances, rendez-vous, factures,
//    documents), rangés sur la fiche « [Patients supprimés dans WebOsteo] » et regroupés par
//    numéro WebOsteo : on propose une fiche quand un indice concorde, puis on les y rattache.

import { UNDECIPHERED_NAME, DELETED_PATIENTS_HOLDER_NAME, splitPatientName } from './patients.mjs';

/** Comparaison de noms sans accents, casse ni ponctuation. */
export function normalizeName(/** @type {any} */ value) {
  return String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
}

const isEmpty = (/** @type {any} */ v) => v === undefined || v === null || v === '' || v === 'Non renseigne';

/**
 * @param {{
 *   db: any,
 *   encryptSensitiveField: (value: string) => string,
 *   decryptSensitiveField: (value: any) => string,
 *   updatePatientRetentionFields: (patientId: number, dateIso: string) => void
 * }} deps
 */
export function createWebosteoReconciliation({ db, encryptSensitiveField, decryptSensitiveField, updatePatientRetentionFields }) {
  const readNotes = (/** @type {any} */ cipher) => {
    try { return JSON.parse(decryptSensitiveField(cipher)) ?? {}; } catch { return {}; }
  };
  const saveNotes = (/** @type {number} */ id, /** @type {any} */ notes) => db
    .prepare('UPDATE patients SET cipher_medical_notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .run(encryptSensitiveField(JSON.stringify(notes)), id);

  /** Fiches du cabinet, déchiffrées. */
  function loadPatients(/** @type {number} */ officeId) {
    return /** @type {any[]} */ (db.prepare(
      'SELECT id, cipher_full_name, cipher_medical_notes, birth_date, sex, consent_signed FROM patients WHERE office_id = ? AND is_deleted = 0'
    ).all(officeId)).map((row) => {
      let fullName = '';
      try { fullName = decryptSensitiveField(row.cipher_full_name).trim(); } catch { /* illisible */ }
      const notes = readNotes(row.cipher_medical_notes);
      return { id: Number(row.id), fullName, notes, birthDate: row.birth_date ?? '', sex: row.sex ?? '', consentSigned: row.consent_signed, ...splitPatientName(fullName, notes) };
    });
  }

  const holderOf = (/** @type {any[]} */ patients) => patients.find((p) => p.fullName === DELETED_PATIENTS_HOLDER_NAME && !p.consentSigned) ?? null;

  /** Ce que l'assistant affiche, pour un cabinet. */
  function list(/** @type {number} */ officeId) {
    const patients = loadPatients(officeId);
    const holder = holderOf(patients);
    const named = patients.filter((p) => p !== holder && p.lastName !== UNDECIPHERED_NAME && p.fullName);
    const usedKeys = new Set(named.map((p) => `${normalizeName(p.fullName)}|${p.birthDate}`));

    const stats = new Map(/** @type {any[]} */ (db.prepare(
      'SELECT patient_id, COUNT(*) AS n, MAX(started_at) AS last FROM consultations WHERE office_id = ? GROUP BY patient_id'
    ).all(officeId)).map((r) => [Number(r.patient_id), r]));
    const lastTitle = db.prepare('SELECT title FROM consultations WHERE patient_id = ? ORDER BY started_at DESC LIMIT 1');

    const toName = patients.filter((p) => p !== holder && p.lastName === UNDECIPHERED_NAME).map((p) => {
      const stat = stats.get(p.id);
      let reason = '';
      if (stat) { try { reason = decryptSensitiveField(/** @type {any} */ (lastTitle.get(p.id))?.title); } catch { /* illisible */ } }
      const candidates = Array.isArray(p.notes.webosteoListingCandidates) ? p.notes.webosteoListingCandidates : [];
      return {
        id: p.id,
        firstName: p.firstName,
        sex: p.sex,
        birthDate: p.birthDate,
        occupation: String(p.notes.occupationOrSchool ?? ''),
        consultationCount: Number(stat?.n ?? 0),
        lastConsultationAt: stat?.last ?? null,
        lastConsultationTitle: reason,
        candidates: candidates.map((/** @type {any} */ c, /** @type {number} */ index) => ({
          index,
          lastName: String(c.nom ?? ''),
          phone: String(c.telephone1 || c.telephone2 || ''),
          city: String(c.ville ?? ''),
          nameLengthMatch: Boolean(c.nameLengthMatch),
          used: usedKeys.has(`${normalizeName(`${c.nom} ${p.firstName}`)}|${p.birthDate}`)
        }))
      };
    }).sort((a, b) => a.firstName.localeCompare(b.firstName, 'fr') || String(a.birthDate).localeCompare(String(b.birthDate)));

    /** @type {any[]} */
    const groups = [];
    const orphans = holder?.notes.webosteoOrphans && typeof holder.notes.webosteoOrphans === 'object' ? holder.notes.webosteoOrphans : {};
    const byFullName = new Map();
    for (const p of named) {
      for (const key of [normalizeName(`${p.lastName} ${p.firstName}`), normalizeName(`${p.firstName} ${p.lastName}`)]) {
        byFullName.set(key, [...(byFullName.get(key) ?? []), p]);
      }
    }
    for (const [key, group] of Object.entries(orphans)) {
      const ids = (/** @type {string} */ k) => JSON.stringify(Array.isArray(group?.[k]) ? group[k].map(Number) : []);
      const consultations = /** @type {any[]} */ (db.prepare(
        'SELECT id, started_at, title FROM consultations WHERE patient_id = ? AND id IN (SELECT value FROM json_each(?)) ORDER BY started_at'
      ).all(holder.id, ids('consultations'))).map((c) => {
        let title = '';
        try { title = decryptSensitiveField(c.title); } catch { /* illisible */ }
        return { id: Number(c.id), date: c.started_at, title };
      });
      const appointmentCount = Number(/** @type {any} */ (db.prepare(
        'SELECT COUNT(*) AS n FROM appointments WHERE patient_id = ? AND id IN (SELECT value FROM json_each(?))'
      ).get(holder.id, ids('appointments'))).n);
      const invoices = /** @type {any[]} */ (db.prepare(
        'SELECT id, invoice_number, amount_cents, status, issued_at FROM invoices WHERE patient_id = ? AND id IN (SELECT value FROM json_each(?)) ORDER BY issued_at'
      ).all(holder.id, ids('invoices'))).map((i) => ({ id: Number(i.id), number: i.invoice_number, amountCents: i.amount_cents, status: i.status, date: i.issued_at }));
      const documents = /** @type {any[]} */ (db.prepare(
        'SELECT id, file_name, created_at FROM patient_documents WHERE patient_id = ? AND id IN (SELECT value FROM json_each(?)) ORDER BY created_at'
      ).all(holder.id, ids('documents'))).map((d) => ({ id: Number(d.id), fileName: d.file_name, date: d.created_at }));
      if (!consultations.length && !appointmentCount && !invoices.length && !documents.length) continue;

      const clues = Array.isArray(group.clues) ? group.clues.map(String) : [];
      const firstName = String(group.firstName ?? '');
      const birthDate = String(group.birthDate ?? '');
      /** @type {any} */
      let suggestion = null;
      for (const clue of clues) {
        const found = byFullName.get(normalizeName(clue)) ?? [];
        if (found.length === 1) {
          suggestion = { patientId: found[0].id, name: found[0].fullName, birthDate: found[0].birthDate, strength: 'forte', reason: `Nom noté dans WebOsteo : « ${clue} ».` };
          break;
        }
      }
      if (!suggestion && firstName && birthDate) {
        const found = named.filter((p) => normalizeName(p.firstName) === normalizeName(firstName) && p.birthDate === birthDate);
        if (found.length === 1) {
          suggestion = { patientId: found[0].id, name: found[0].fullName, birthDate: found[0].birthDate, strength: 'probable', reason: 'Même prénom et même date de naissance que le client des factures.' };
        }
      }
      groups.push({ key, consultations, appointmentCount, invoices, documents, clues, firstName, birthDate, suggestion });
    }
    groups.sort((a, b) => String(a.consultations[0]?.date ?? a.invoices[0]?.date ?? '').localeCompare(String(b.consultations[0]?.date ?? b.invoices[0]?.date ?? '')));

    return { patients: toName, groups };
  }

  /**
   * Applique les choix de l'assistant, en une transaction.
   * @param {number} officeId
   * @param {{ names?: Array<{ patientId: number, lastName: string, candidateIndex?: number | null }>, attach?: Array<{ key: string, patientId: number }> }} payload
   */
  function apply(officeId, payload) {
    const result = { named: 0, attached: 0, consultations: 0, appointments: 0, invoices: 0, documents: 0 };
    db.transaction(() => {
      const patients = loadPatients(officeId);
      const byId = new Map(patients.map((p) => [p.id, p]));

      for (const entry of payload.names ?? []) {
        const patient = byId.get(Number(entry.patientId));
        const lastName = String(entry.lastName ?? '').trim().slice(0, 100);
        if (!patient || !lastName || patient.lastName !== UNDECIPHERED_NAME) continue;
        const notes = { ...patient.notes };
        const candidates = Array.isArray(notes.webosteoListingCandidates) ? notes.webosteoListingCandidates : [];
        const chosen = Number.isInteger(entry.candidateIndex) ? candidates[Number(entry.candidateIndex)] : null;
        let phoneUpdate = null;
        if (chosen) {
          // Coordonnées de la ligne choisie, seulement dans les champs encore vides.
          const fill = { mobilePhone: chosen.telephone1, landlinePhone: chosen.telephone2, address1: chosen.adresse1, address2: chosen.adresse2,
            postalCode: chosen.code_postal, city: chosen.ville, email: chosen.email, socialSecurityNumber: String(chosen.secu ?? '').slice(0, 32) };
          for (const [key, value] of Object.entries(fill)) {
            if (!isEmpty(value) && isEmpty(notes[key])) notes[key] = String(value);
          }
          const phone = String(chosen.telephone1 || chosen.telephone2 || '');
          const row = /** @type {any} */ (db.prepare('SELECT cipher_phone FROM patients WHERE id = ?').get(patient.id));
          let current = '';
          try { current = decryptSensitiveField(row.cipher_phone); } catch { /* illisible */ }
          if (phone && isEmpty(current)) phoneUpdate = phone;
        }
        delete notes.webosteoListingCandidates;
        notes.lastName = lastName;
        notes.firstName = patient.firstName;
        db.prepare(
          `UPDATE patients SET cipher_full_name = ?, cipher_medical_notes = ?, cipher_phone = COALESCE(?, cipher_phone), updated_at = CURRENT_TIMESTAMP WHERE id = ?`
        ).run(
          encryptSensitiveField(`${lastName} ${patient.firstName}`.trim()),
          encryptSensitiveField(JSON.stringify(notes)),
          phoneUpdate === null ? null : encryptSensitiveField(phoneUpdate),
          patient.id
        );
        result.named += 1;
      }

      const holder = holderOf(patients);
      if (!holder || !(payload.attach ?? []).length) return;
      const holderNotes = readNotes(/** @type {any} */ (db.prepare('SELECT cipher_medical_notes FROM patients WHERE id = ?').get(holder.id)).cipher_medical_notes);
      const orphans = holderNotes.webosteoOrphans && typeof holderNotes.webosteoOrphans === 'object' ? holderNotes.webosteoOrphans : {};
      for (const entry of payload.attach ?? []) {
        const key = String(entry.key ?? '');
        const group = Object.prototype.hasOwnProperty.call(orphans, key) ? orphans[key] : null;
        const target = byId.get(Number(entry.patientId));
        if (!group || !target || target.id === holder.id) continue;
        const ids = (/** @type {string} */ k) => JSON.stringify(Array.isArray(group[k]) ? group[k].map(Number) : []);
        const consultations = ids('consultations');
        const inList = 'IN (SELECT value FROM json_each(?))';
        const last = /** @type {any} */ (db.prepare(`SELECT MAX(started_at) AS last FROM consultations WHERE patient_id = ? AND id ${inList}`).get(holder.id, consultations)).last;
        result.consultations += db.prepare(`UPDATE consultations SET patient_id = ? WHERE patient_id = ? AND id ${inList}`).run(target.id, holder.id, consultations).changes;
        // Rendez-vous, factures et documents suivent aussi les séances déplacées.
        result.appointments += db.prepare(`UPDATE appointments SET patient_id = ? WHERE patient_id = ? AND (id ${inList} OR consultation_id ${inList})`).run(target.id, holder.id, ids('appointments'), consultations).changes;
        result.invoices += db.prepare(`UPDATE invoices SET patient_id = ? WHERE patient_id = ? AND (id ${inList} OR consultation_id ${inList})`).run(target.id, holder.id, ids('invoices'), consultations).changes;
        result.documents += db.prepare(`UPDATE patient_documents SET patient_id = ? WHERE patient_id = ? AND (id ${inList} OR consultation_id ${inList})`).run(target.id, holder.id, ids('documents'), consultations).changes;
        if (last) updatePatientRetentionFields(target.id, last);
        // Une prochaine reprise « Compléter » range directement ce patient WebOsteo sur cette fiche.
        const targetNotes = readNotes(/** @type {any} */ (db.prepare('SELECT cipher_medical_notes FROM patients WHERE id = ?').get(target.id)).cipher_medical_notes);
        targetNotes.webosteoAliases = [...new Set([...(Array.isArray(targetNotes.webosteoAliases) ? targetNotes.webosteoAliases : []), key])];
        saveNotes(target.id, targetNotes);
        delete orphans[key];
        result.attached += 1;
      }
      holderNotes.webosteoOrphans = orphans;
      saveNotes(holder.id, holderNotes);
    })();
    return result;
  }

  return { list, apply };
}
