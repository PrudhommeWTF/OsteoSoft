// Liens de parenté entre fiches patients, par numéro de fiche (et non plus par nom).
// Une ligne par sens : (A, B, « mère ») se lit « B est la mère de A ». Les deux sens sont tenus
// ensemble : lier A à B crée aussi B → A (sans lien saisi), retirer l'un retire l'autre.
// Un renommage ne touche donc plus rien, et deux homonymes ne se mélangent pas.

import { normalizePersonNameKey } from './patients.mjs';

/** @typedef {any} Db */

export const PATIENT_RELATIONS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS patient_relations (
    patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
    related_patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
    relation_cipher TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (patient_id, related_patient_id),
    CHECK (patient_id <> related_patient_id)
  );
  CREATE INDEX IF NOT EXISTS idx_patient_relations_related ON patient_relations(related_patient_id);
`;

/** Lien saisi librement (« mère », « conjoint »…), 60 caractères au plus ; null si vide. @param {unknown} value */
export function cleanRelation(value) {
  const clean = String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  return clean || null;
}

// Ancien format, en texte : « NOM Prénom » ou « NOM Prénom (lien) », séparés par une virgule.
// Il reste pour les proches sans fiche liée. Le nom seul sert de clé.
/** @param {unknown} entry */
export function relatedEntryName(entry) {
  return String(entry ?? '').replace(/\s*\([^()]*\)\s*$/, '').trim();
}

/** @param {unknown} entry */
export function relatedEntryRelation(entry) {
  return /\(([^()]*)\)\s*$/.exec(String(entry ?? ''))?.[1].trim() ?? '';
}

/** Proches écrits en texte, sans doublon de nom. @param {unknown} raw @returns {string[]} */
export function parseRelatedPeople(raw) {
  const seen = new Set();
  const names = [];
  for (const part of String(raw ?? '').split(',')) {
    const label = part.trim().replace(/\s+/g, ' ');
    const key = normalizePersonNameKey(relatedEntryName(label));
    if (!key || seen.has(key)) continue;
    seen.add(key);
    names.push(label);
  }
  return names;
}

/**
 * @param {Db} db
 * @param {{ encryptSensitiveField: (value: string) => string, decryptSensitiveField: (value: string) => string }} deps
 */
export function createPatientRelations(db, { encryptSensitiveField, decryptSensitiveField }) {
  db.exec(PATIENT_RELATIONS_TABLE_SQL);

  const encrypt = (/** @type {string | null} */ relation) => (relation ? encryptSensitiveField(relation) : null);
  const decrypt = (/** @type {string | null} */ cipher) => {
    if (!cipher) return '';
    try { return decryptSensitiveField(cipher); } catch { return ''; }
  };

  // Un lien déjà saisi n'est jamais écrasé par un lien venu d'ailleurs (import, reprise).
  const keepOrFill = db.prepare(
    `INSERT INTO patient_relations (patient_id, related_patient_id, relation_cipher) VALUES (?, ?, ?)
     ON CONFLICT(patient_id, related_patient_id) DO UPDATE SET relation_cipher = COALESCE(relation_cipher, excluded.relation_cipher)`
  );
  const overwrite = db.prepare(
    `INSERT INTO patient_relations (patient_id, related_patient_id, relation_cipher) VALUES (?, ?, ?)
     ON CONFLICT(patient_id, related_patient_id) DO UPDATE SET relation_cipher = excluded.relation_cipher`
  );
  const removePair = db.prepare(
    'DELETE FROM patient_relations WHERE (patient_id = ? AND related_patient_id = ?) OR (patient_id = ? AND related_patient_id = ?)'
  );

  /** Lie A à B (et B à A). Le lien n'est posé que là où aucun n'est déjà saisi. @param {number} a @param {number} b @param {unknown} [relation] */
  function link(a, b, relation) {
    if (!Number.isInteger(a) || !Number.isInteger(b) || a === b) return false;
    keepOrFill.run(a, b, encrypt(cleanRelation(relation)));
    keepOrFill.run(b, a, null);
    return true;
  }

  /**
   * Proches d'un patient, fiches supprimées exclues, triés par nom.
   * @param {number} patientId
   * @returns {Array<{ id: number, fullName: string, sex: 'Femme' | 'Homme' | 'Non renseigne', birthDate: string, relation: string }>}
   */
  function list(patientId) {
    const rows = db.prepare(
      `SELECT p.id, p.cipher_full_name, p.sex, p.birth_date, r.relation_cipher
       FROM patient_relations r JOIN patients p ON p.id = r.related_patient_id
       WHERE r.patient_id = ? AND p.is_deleted = 0`
    ).all(patientId);
    return rows
      .map((/** @type {any} */ row) => ({
        id: Number(row.id),
        fullName: decrypt(row.cipher_full_name),
        sex: /** @type {'Femme' | 'Homme' | 'Non renseigne'} */ (row.sex === 'F' ? 'Femme' : row.sex === 'M' ? 'Homme' : 'Non renseigne'),
        birthDate: String(row.birth_date ?? ''),
        relation: decrypt(row.relation_cipher)
      }))
      .sort((/** @type {{ fullName: string }} */ x, /** @type {{ fullName: string }} */ y) => x.fullName.localeCompare(y.fullName, 'fr'));
  }

  /**
   * Remplace les proches d'un patient par ceux donnés (numéro de fiche et lien). Les proches
   * retirés perdent aussi le lien en retour ; les nouveaux le reçoivent, sans lien saisi.
   * @param {number} patientId
   * @param {Array<{ id: number, relation?: string }>} entries
   */
  function replace(patientId, entries) {
    const wanted = new Map();
    for (const entry of entries) {
      const id = Number(entry?.id);
      if (Number.isInteger(id) && id > 0 && id !== patientId) wanted.set(id, cleanRelation(entry.relation));
    }
    const existingIds = new Set(
      db.prepare(`SELECT id FROM patients WHERE is_deleted = 0 AND id IN (SELECT value FROM json_each(?))`)
        .all(JSON.stringify([...wanted.keys()]))
        .map((/** @type {any} */ row) => Number(row.id))
    );
    const current = db.prepare('SELECT related_patient_id FROM patient_relations WHERE patient_id = ?').all(patientId);
    for (const { related_patient_id: id } of /** @type {any[]} */ (current)) {
      if (!wanted.has(Number(id))) removePair.run(patientId, id, id, patientId);
    }
    for (const [id, relation] of wanted) {
      if (!existingIds.has(id)) continue;
      overwrite.run(patientId, id, encrypt(relation));
      keepOrFill.run(id, patientId, null);
    }
  }

  /**
   * Reprise des liens écrits en texte (« NOM Prénom (lien) », ancien format) : chaque nom qui
   * désigne une seule fiche du même cabinet devient un vrai lien et quitte le texte. Les autres
   * (homonymes, personne sans fiche) restent écrits tels quels, à relier à la main.
   * @param {{ patientIds?: number[] }} [options] fiches à traiter (toutes par défaut)
   * @returns {{ linked: number, kept: number }}
   */
  function linkTextEntries(options = {}) {
    const patients = db.prepare('SELECT id, office_id, cipher_full_name, cipher_medical_notes FROM patients WHERE is_deleted = 0').all()
      .map((/** @type {any} */ row) => {
        let notes = null;
        try { notes = JSON.parse(decryptSensitiveField(row.cipher_medical_notes)) ?? {}; } catch { /* illisible : ignorée */ }
        return { id: Number(row.id), officeId: row.office_id ?? null, key: normalizePersonNameKey(decrypt(row.cipher_full_name)), notes };
      });
    /** @type {Map<string, number[]>} */
    const byOfficeAndName = new Map();
    for (const patient of patients) {
      if (!patient.key) continue;
      const key = `${patient.officeId}\u0000${patient.key}`;
      byOfficeAndName.set(key, [...(byOfficeAndName.get(key) ?? []), patient.id]);
    }
    const only = options.patientIds ? new Set(options.patientIds.map(Number)) : null;
    const updateNotes = db.prepare('UPDATE patients SET cipher_medical_notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
    let linked = 0;
    let kept = 0;
    for (const patient of patients) {
      if (only && !only.has(patient.id)) continue;
      const entries = parseRelatedPeople(patient.notes?.relatedPeople ?? '');
      if (entries.length === 0) continue;
      const remaining = [];
      for (const entry of entries) {
        const matches = (byOfficeAndName.get(`${patient.officeId}\u0000${normalizePersonNameKey(relatedEntryName(entry))}`) ?? [])
          .filter((id) => id !== patient.id);
        if (matches.length === 1 && link(patient.id, matches[0], relatedEntryRelation(entry))) {
          linked += 1;
        } else {
          remaining.push(entry);
          kept += 1;
        }
      }
      if (remaining.length !== entries.length) {
        updateNotes.run(encryptSensitiveField(JSON.stringify({ ...patient.notes, relatedPeople: remaining.join(', ') })), patient.id);
      }
    }
    return { linked, kept };
  }

  /** Retire tous les liens d'un patient (fiche anonymisée). @param {number} patientId */
  function removeAll(patientId) {
    db.prepare('DELETE FROM patient_relations WHERE patient_id = ? OR related_patient_id = ?').run(patientId, patientId);
  }

  return { link, list, replace, linkTextEntries, removeAll };
}
