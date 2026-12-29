// Médecins traitants → carnet d'adresses : le nom saisi dans la fiche d'un patient
// est ajouté au carnet de son cabinet s'il n'y figure pas déjà.

const TITLE = /^(?:dr|docteur|pr|professeur)\b\.?\s*/i;

/**
 * Clé de comparaison : sans accents, casse, titre (« Dr ») ni ordre des mots,
 * pour que « Dr Jean Dupont » et « DUPONT Jean » désignent le même médecin.
 * @param {unknown} value
 */
export function doctorNameKey(value) {
  const plain = String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
    .replace(TITLE, '');
  return plain.split(/[^a-z0-9]+/).filter(Boolean).sort().join(' ');
}

/**
 * @param {any} db
 * @param {{ writeAuditLog: (userId: number | null, action: string, entity: string, entityId: string, details: object) => void }} deps
 */
export function createPrimaryDoctorDirectory(db, { writeAuditLog }) {
  /**
   * Ajoute le médecin au carnet du cabinet s'il n'y est pas (contacts archivés compris).
   * Renvoie l'identifiant du contact créé, ou null.
   * @param {unknown} name
   * @param {unknown} officeId
   * @param {number | null} [userId]
   */
  function addPrimaryDoctorToDirectory(name, officeId, userId = null) {
    const label = String(name ?? '').trim().replace(/\s+/g, ' ');
    const key = doctorNameKey(label);
    const office = Number(officeId);
    if (!key || !Number.isInteger(office) || office <= 0) return null;

    const known = db
      .prepare('SELECT first_name, last_name, organization FROM directory_contacts WHERE office_id = ?')
      .all(office)
      .some((/** @type {any} */ row) =>
        doctorNameKey(`${row.last_name} ${row.first_name}`) === key || doctorNameKey(row.organization) === key);
    if (known) return null;

    const lastName = (label.replace(TITLE, '').trim() || label).slice(0, 120);
    const result = db
      .prepare(
        `INSERT INTO directory_contacts (office_id, kind, last_name, role, created_by, updated_by)
         VALUES (?, 'person', ?, 'Médecin traitant', ?, ?)`
      )
      .run(office, lastName, userId, userId);
    const id = Number(result.lastInsertRowid);
    writeAuditLog(userId, 'CREATE', 'directory_contacts', String(id), { officeId: office, kind: 'person', source: 'primary-doctor' });
    return id;
  }

  /**
   * Reprise : ajoute les médecins traitants de tous les patients. Renvoie le nombre de contacts créés.
   * @param {(cipher: string) => string} decrypt
   */
  function addAllPrimaryDoctorsToDirectory(decrypt) {
    const rows = db
      .prepare('SELECT office_id, cipher_medical_notes FROM patients WHERE is_deleted = 0 AND office_id IS NOT NULL')
      .all();
    let created = 0;
    for (const row of rows) {
      let doctor = '';
      try {
        doctor = String(JSON.parse(decrypt(row.cipher_medical_notes))?.primaryDoctor ?? '');
      } catch {
        continue; // dossier illisible : on passe, sans bloquer le démarrage
      }
      if (addPrimaryDoctorToDirectory(doctor, row.office_id)) created += 1;
    }
    return created;
  }

  /**
   * Contact du carnet qui correspond au médecin traitant, pour l'appeler ou lui écrire
   * depuis la fiche du patient. Un contact actif passe avant un contact archivé,
   * puis un contact joignable avant un doublon sans coordonnées (imports WebOsteo d'avant la rc.60).
   * @param {unknown} name
   * @param {unknown} officeId
   */
  function findPrimaryDoctorContact(name, officeId) {
    const key = doctorNameKey(name);
    if (!key) return null;
    const row = /** @type {any} */ (db
      .prepare(
        `SELECT id, first_name, last_name, organization, role, email, mobile_phone, landline_phone,
                address_line1, address_line2, postal_code, city, notes
         FROM directory_contacts WHERE office_id = ?
         ORDER BY is_active DESC, (email <> '' OR mobile_phone <> '' OR landline_phone <> '') DESC, id`
      )
      .all(Number(officeId))
      .find((/** @type {any} */ r) => doctorNameKey(`${r.last_name} ${r.first_name}`) === key || doctorNameKey(r.organization) === key));
    if (!row) return null;
    return {
      id: Number(row.id),
      fullName: `${row.last_name} ${row.first_name}`.trim() || row.organization,
      role: row.role,
      organization: row.organization,
      email: row.email,
      mobilePhone: row.mobile_phone,
      landlinePhone: row.landline_phone,
      address1: row.address_line1,
      address2: row.address_line2,
      postalCode: row.postal_code,
      city: row.city,
      notes: row.notes
    };
  }

  return { addPrimaryDoctorToDirectory, addAllPrimaryDoctorsToDirectory, findPrimaryDoctorContact };
}
