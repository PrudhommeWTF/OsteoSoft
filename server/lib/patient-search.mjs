// Recherche avancée de la liste des patients (critères repris de WebOsteo).
// La plupart des champs sont chiffrés en base : le filtrage se fait ici, sur les
// fiches déchiffrées, après un tri par SQL des critères en clair (facture, séances…).

import { statusSql } from './attendance.mjs';
import { splitPatientName } from './patients.mjs';

const TEXT_FIELDS = /** @type {const} */ ({
  nom: 'lastName',
  prenom: 'firstName',
  ville: 'city',
  cp: 'postalCode',
  envoyePar: 'referredBy',
  medecin: 'primaryDoctor',
  profession: 'occupationOrSchool',
  loisirs: 'hobbies'
});

/** Sans accents, majuscules ni ponctuation (« Saint-Étienne » = « saint etienne »), pour comparer du texte saisi. */
export const fold = (/** @type {unknown} */ value) => String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ').trim();
const digits = (/** @type {unknown} */ value) => String(value ?? '').replace(/\D/g, '');
const isoDay = (/** @type {unknown} */ value) => (/^\d{4}-\d{2}-\d{2}$/.test(String(value ?? '')) ? String(value) : '');
const bounded = (/** @type {unknown} */ value, /** @type {number} */ max) => {
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isInteger(n) && n >= 0 && n <= max ? n : null;
};

/**
 * Critères lus dans les paramètres de la requête. Renvoie null si aucun n'est donné.
 * @param {Record<string, unknown>} query
 */
export function parsePatientSearchFilters(query) {
  const text = (/** @type {string} */ key) => String(query[key] ?? '').trim().slice(0, 120);
  const sexes = String(query.sexe ?? '').split(',').filter((s) => ['F', 'M', 'N'].includes(s));
  /** @type {Record<string, string>} */
  const texts = {};
  for (const key of Object.keys(TEXT_FIELDS)) if (text(key)) texts[key] = text(key);
  const filters = {
    // Les trois cases cochées reviennent à ne pas filtrer.
    sexes: sexes.length > 0 && sexes.length < 3 ? sexes : [],
    ageMin: bounded(query.ageMin, 120),
    ageMax: bounded(query.ageMax, 120),
    birthDate: isoDay(query.naissance),
    texts,
    phone: digits(query.telephone).slice(0, 20),
    maritalStatus: text('statut'),
    antecedent: text('antecedent'),
    reason: text('motif'),
    invoiceNumber: text('facture'),
    practitionerId: bounded(query.praticien, Number.MAX_SAFE_INTEGER),
    consultedFrom: isoDay(query.consultDu),
    consultedTo: isoDay(query.consultAu),
    deceased: query.decede === '1',
    missedAppointment: query.absent === '1',
    unexcusedAbsence: query.nonExcuse === '1',
    pendingPayment: query.impaye === '1'
  };
  if (filters.ageMin === 0) filters.ageMin = null;
  if (filters.ageMax === 120) filters.ageMax = null;
  const active = filters.sexes.length || filters.ageMin !== null || filters.ageMax !== null || filters.birthDate
    || Object.keys(texts).length || filters.phone || filters.maritalStatus || filters.antecedent || filters.reason
    || filters.invoiceNumber || filters.practitionerId !== null || filters.consultedFrom || filters.consultedTo
    || filters.deceased || filters.missedAppointment || filters.unexcusedAbsence || filters.pendingPayment;
  return active ? filters : null;
}

/**
 * @param {any} db
 * @param {(cipher: string) => string} decrypt
 */
export function createPatientSearch(db, decrypt) {
  /** @param {string} sql @param {unknown[]} params */
  const idSet = (sql, params = []) => new Set(db.prepare(sql).all(...params).map((/** @type {any} */ r) => Number(r.id)));

  /**
   * Patients retenus par les critères en clair (SQL), ou null si aucun ne s'applique.
   * Les ensembles se croisent : chaque critère restreint le précédent.
   * @param {NonNullable<ReturnType<typeof parsePatientSearchFilters>>} f
   * @param {number[] | null} officeIds cabinets dont la personne peut voir les absences (null : tous)
   */
  function prefilter(f, officeIds) {
    /** @type {Set<number>[]} */
    const sets = [];
    if (f.invoiceNumber) {
      sets.push(idSet("SELECT DISTINCT patient_id AS id FROM invoices WHERE invoice_number LIKE ? ESCAPE '\\'",
        [`%${f.invoiceNumber.replace(/[\\%_]/g, '\\$&')}%`]));
    }
    // « Ayant une consultation avec … » et « Période de consultation » : la même séance remplit les deux.
    if (f.practitionerId !== null || f.consultedFrom || f.consultedTo) {
      const where = ['1 = 1'];
      const params = [];
      if (f.practitionerId !== null) { where.push('user_id = ?'); params.push(f.practitionerId); }
      if (f.consultedFrom) { where.push('date(started_at) >= ?'); params.push(f.consultedFrom); }
      if (f.consultedTo) { where.push('date(started_at) <= ?'); params.push(f.consultedTo); }
      sets.push(idSet(`SELECT DISTINCT patient_id AS id FROM consultations WHERE ${where.join(' AND ')}`, params));
    }
    if (f.missedAppointment || f.unexcusedAbsence) {
      sets.push(idSet(
        `SELECT DISTINCT a.patient_id AS id FROM appointments a
         WHERE ${statusSql('a')} = 'Absent' ${f.unexcusedAbsence ? "AND a.attendance_detail IS NOT 'excused'" : ''}
           AND (? IS NULL OR a.office_id IS NULL OR a.office_id IN (SELECT value FROM json_each(?)))`,
        [officeIds && 1, JSON.stringify(officeIds ?? [])]
      ));
    }
    // Même définition que l'accueil : facture impayée, ou séance facturable encore sans facture.
    if (f.pendingPayment) {
      sets.push(idSet(
        `SELECT patient_id AS id FROM invoices WHERE status = 'impayee'
         UNION SELECT c.patient_id FROM consultations c
         WHERE c.not_billable = 0 AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.consultation_id = c.id AND i.status <> 'annulee')`
      ));
    }
    if (sets.length === 0) return null;
    return sets.reduce((acc, set) => new Set([...acc].filter((id) => set.has(id))));
  }

  /** @param {number} patientId @param {string} term */
  function hasAntecedent(patientId, term) {
    return db.prepare('SELECT category, description FROM patient_antecedents WHERE patient_id = ?').all(patientId)
      .some((/** @type {any} */ a) => fold(`${decrypt(a.category)} ${decrypt(a.description)}`).includes(term));
  }

  /** Motif : titre des séances et motifs cochés (libellé et précision). @param {number} patientId @param {string} term */
  function hasReason(patientId, term) {
    const consultations = db.prepare('SELECT id, title FROM consultations WHERE patient_id = ?').all(patientId);
    if (consultations.some((/** @type {any} */ c) => fold(decrypt(c.title)).includes(term))) return true;
    return db.prepare(
      'SELECT r.label, r.value FROM consultation_reason_items r JOIN consultations c ON c.id = r.consultation_id WHERE c.patient_id = ?'
    ).all(patientId).some((/** @type {any} */ r) => fold(`${r.label} ${decrypt(r.value)}`).includes(term));
  }

  /**
   * La fiche passe-t-elle les critères portant sur ses champs (déchiffrés) ?
   * @param {NonNullable<ReturnType<typeof parsePatientSearchFilters>>} f
   * @param {{ id: number, fullName: string, phone: string, sex: string, birthDate: string | null, age: number | null, maritalStatus: string, notes: any }} p
   */
  function matches(f, p) {
    const sex = p.sex === 'F' || p.sex === 'M' ? p.sex : 'N';
    if (f.sexes.length && !f.sexes.includes(sex)) return false;
    if (f.ageMin !== null && (p.age === null || p.age < f.ageMin)) return false;
    if (f.ageMax !== null && (p.age === null || p.age > f.ageMax)) return false;
    if (f.birthDate && p.birthDate !== f.birthDate) return false;
    if (f.deceased && !p.notes.isDeceased) return false;
    if (f.maritalStatus && (p.notes.maritalStatus ?? p.maritalStatus) !== f.maritalStatus) return false;
    if (f.phone && ![p.phone, p.notes.mobilePhone, p.notes.landlinePhone].some((v) => digits(v).includes(f.phone))) return false;
    // Nom et prénom découpés comme sur la fiche (noms composés compris).
    const values = { ...p.notes, ...splitPatientName(p.fullName, p.notes) };
    for (const [key, term] of Object.entries(f.texts)) {
      if (!fold(values[TEXT_FIELDS[/** @type {keyof typeof TEXT_FIELDS} */ (key)]]).includes(fold(term))) return false;
    }
    // Les plus coûteux en dernier : ils déchiffrent les antécédents et les séances.
    if (f.antecedent && !hasAntecedent(p.id, fold(f.antecedent))) return false;
    if (f.reason && !hasReason(p.id, fold(f.reason))) return false;
    return true;
  }

  return { prefilter, matches };
}
