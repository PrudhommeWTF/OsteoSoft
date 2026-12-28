// Import de patients depuis un tableur (CSV ou Excel) : colonnes du modèle et lecture des valeurs
// telles qu'un praticien les saisit (dates françaises, « Marié », « oui »…).

/**
 * Colonnes du modèle, dans l'ordre de la fiche patient. Le libellé est l'en-tête du modèle ;
 * les alias gardent lisibles les fichiers faits avec les anciens en-têtes (lastName, nom…).
 * @type {Array<{ field: string, label: string, aliases: string[], sample: string }>}
 */
export const PATIENT_IMPORT_COLUMNS = [
  { field: 'lastName', label: 'Nom', aliases: ['lastName', 'lastname', 'nom'], sample: 'Martin' },
  { field: 'firstName', label: 'Prénom', aliases: ['firstName', 'firstname', 'prenom'], sample: 'Camille' },
  { field: 'sex', label: 'Sexe', aliases: ['sex', 'sexe'], sample: 'Femme' },
  { field: 'birthDate', label: 'Date de naissance', aliases: ['birthDate', 'dateNaissance'], sample: '14/05/1990' },
  { field: 'mobilePhone', label: 'Téléphone portable', aliases: ['mobilePhone', 'portable'], sample: '06 11 22 33 44' },
  { field: 'landlinePhone', label: 'Téléphone fixe', aliases: ['landlinePhone', 'fixe'], sample: '' },
  { field: 'email', label: 'Adresse e-mail', aliases: ['email', 'e-mail', 'mail'], sample: 'camille.martin@example.com' },
  { field: 'address1', label: 'Adresse', aliases: ['address1', 'adresse1'], sample: '12 rue des Lilas' },
  { field: 'address2', label: "Complément d'adresse", aliases: ['address2', 'adresse2'], sample: '' },
  { field: 'postalCode', label: 'Code postal', aliases: ['postalCode', 'cp'], sample: '44000' },
  { field: 'city', label: 'Ville', aliases: ['city'], sample: 'Nantes' },
  { field: 'country', label: 'Pays', aliases: ['country'], sample: 'France' },
  { field: 'maritalStatus', label: 'Statut marital', aliases: ['maritalStatus', 'situationMatrimoniale', 'situationFamiliale'], sample: 'Marié(e)' },
  { field: 'childrenCount', label: "Nombre d'enfants", aliases: ['childrenCount', 'nombreEnfants', "Nombre d'enfant(s)"], sample: '2' },
  { field: 'occupationOrSchool', label: 'Profession / Scolarité', aliases: ['occupationOrSchool', 'profession'], sample: 'Enseignante' },
  { field: 'hobbies', label: 'Loisirs', aliases: ['hobbies'], sample: 'Yoga, randonnée' },
  { field: 'primaryDoctor', label: 'Médecin traitant', aliases: ['primaryDoctor', 'medecin'], sample: 'Dr Paul Leroy' },
  { field: 'socialSecurityNumber', label: 'Numéro de sécurité sociale', aliases: ['socialSecurityNumber', 'securiteSociale'], sample: '' },
  { field: 'insuranceNumber', label: 'Mutuelle', aliases: ['insuranceNumber'], sample: 'Mutuelle des Lilas' },
  { field: 'referredBy', label: 'Envoyé par', aliases: ['referredBy', 'adressePar', 'orientePar'], sample: 'Doctolib' },
  { field: 'manualPreference', label: 'Préférence manuelle', aliases: ['manualPreference', 'lateralite'], sample: 'Droitier' },
  { field: 'medicalHistory', label: 'Antécédents', aliases: ['medicalHistory', 'antecedentsDuPatient'], sample: '2019, Chirurgical, Appendicectomie\n03/2023, Traumatique, Entorse cheville droite' },
  { field: 'generalRemarks', label: 'Remarques', aliases: ['generalRemarks', 'remarquesGenerales'], sample: '' },
  { field: 'relatedPeople', label: 'Personnes liées', aliases: ['relatedPeople', 'liensDeParente'], sample: '' },
  { field: 'isDeceased', label: 'Décédé', aliases: ['isDeceased', 'decede', 'decedee'], sample: 'non' },
  { field: 'consentSigned', label: 'Consentement RGPD signé', aliases: ['consentSigned', 'consentement'], sample: 'oui' }
];

/** Minuscules, sans accents ni ponctuation : « Date de naissance » et « dateNaissance » se valent. */
export function foldImportKey(/** @type {unknown} */ value) {
  return String(value ?? '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '');
}

/** Valeur d'un champ patient dans une ligne, quel que soit l'en-tête utilisé (libellé ou alias). */
export function readPatientImportField(/** @type {Record<string, unknown>} */ row, /** @type {string} */ field) {
  const column = PATIENT_IMPORT_COLUMNS.find((c) => c.field === field);
  const keys = new Set([column?.label, field, ...(column?.aliases ?? [])].map(foldImportKey));
  for (const [header, value] of Object.entries(row ?? {})) {
    if (keys.has(foldImportKey(header))) return String(value ?? '').trim();
  }
  return '';
}

/** Excel en français enregistre ses CSV avec « ; » : on prend le séparateur le plus présent sur la ligne d'en-tête. */
export function detectCsvDelimiter(/** @type {string} */ text) {
  const header = String(text ?? '').split(/\r?\n/, 1)[0] ?? '';
  const count = (/** @type {string} */ c) => header.split(c).length - 1;
  return count(';') > count(',') ? ';' : count('\t') > count(',') ? '\t' : ',';
}

/** JJ/MM/AAAA (ou avec - ou .) et AAAA-MM-JJ vers AAAA-MM-JJ. '' si vide, null si illisible. */
export function normalizeImportedDate(/** @type {unknown} */ raw) {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  let y; let m; let d;
  const fr = value.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  const iso = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:T.*)?$/);
  if (fr) [, d, m, y] = fr;
  else if (iso) [, y, m, d] = iso;
  else return null;
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (date.getUTCFullYear() !== Number(y) || date.getUTCMonth() !== Number(m) - 1 || date.getUTCDate() !== Number(d)) return null;
  return date.toISOString().slice(0, 10);
}

export function normalizeImportedBooleanValue(/** @type {unknown} */ raw) {
  return ['true', '1', 'oui', 'o', 'yes', 'y', 'x', 'vrai'].includes(foldImportKey(raw));
}

export function normalizeImportedSexValue(/** @type {unknown} */ raw) {
  const value = foldImportKey(raw);
  if (['f', 'femme', 'female', 'feminin'].includes(value)) return 'Femme';
  if (['m', 'h', 'homme', 'male', 'masculin'].includes(value)) return 'Homme';
  return 'Non renseigne';
}

export function normalizeImportedMaritalStatusValue(/** @type {unknown} */ raw) {
  const value = foldImportKey(raw);
  if (value.startsWith('celib')) return 'Celibataire';
  if (value.startsWith('mari')) return 'Marie(e)';
  if (value.startsWith('pacs')) return 'Pacse(e)';
  if (value.startsWith('divor')) return 'Divorce(e)';
  if (value.startsWith('veu')) return 'Veuf(ve)';
  return 'Non renseigne';
}

export function normalizeImportedManualPreferenceValue(/** @type {unknown} */ raw) {
  const value = foldImportKey(raw);
  if (value.startsWith('droit')) return 'Droitier';
  if (value.startsWith('gauch')) return 'Gaucher';
  return 'Non renseigne';
}

/**
 * Antécédents saisis en clair : une ligne par antécédent, « date, type, description »
 * (date AAAA, MM/AAAA ou JJ/MM/AAAA). Renvoie la liste structurée de la fiche, et les lignes
 * qui ne suivent pas ce format, à garder en remarque plutôt qu'à perdre. Un JSON déjà
 * structuré (export OsteoSoft) passe tel quel.
 */
export function parseImportedAntecedents(/** @type {unknown} */ raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { medicalHistory: '', unparsed: [] };
  if (text.startsWith('[')) {
    try {
      if (Array.isArray(JSON.parse(text))) return { medicalHistory: text, unparsed: [] };
    } catch { /* texte libre */ }
  }
  /** @type {Array<{ date: string, datePrecision: string, category: string, description: string, important: boolean }>} */
  const items = [];
  /** @type {string[]} */
  const unparsed = [];
  for (const line of text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    const [rawDate, rawCategory, ...rest] = line.split(',').map((part) => part.trim());
    const date = String(rawDate ?? '');
    const datePrecision = /^\d{4}$/.test(date) ? 'year' : /^\d{1,2}\/\d{4}$/.test(date) ? 'month' : /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(date) ? 'date' : '';
    if (!datePrecision || !rawCategory) {
      unparsed.push(line);
      continue;
    }
    const pad = date.split('/').map((part, i, all) => (i < all.length - 1 ? part.padStart(2, '0') : part)).join('/');
    items.push({ date: pad, datePrecision, category: rawCategory, description: rest.join(', '), important: false });
  }
  return { medicalHistory: items.length ? JSON.stringify(items) : '', unparsed };
}
