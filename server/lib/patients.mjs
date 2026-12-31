// Patients et consultations : fonctions pures du domaine central.
//
// Normalisation et lecture des données patient/consultation qui ne dépendent ni
// de la base ni du chiffrement : profils de consultation d'un cabinet, modèles de
// courrier, antécédents (catégories, tri, extraction), items de motif et sections
// de consultation, libellé de sexe, date de rétention, type de consultation, clé
// de rapprochement à l'import.
//
// Extraction pure depuis server/index.mjs, comportement inchangé. Les opérations
// liées à la base et au chiffrement (insertion de consultation, remplacement des
// antécédents, cartes déchiffrées, anonymisation, rétention effective) restent
// dans index.mjs, notamment parce qu'elles sont injectées dans d'autres modules
// et que leur ordre d'initialisation y est contraint.

// Clés des sections d'une consultation (contenu chiffré par section).
export const CONSULTATION_SECTION_KEYS = ['motifMainHtml', 'testsHtml', 'dysfunctionHtml', 'schemaHtml', 'treatmentsHtml', 'remarksHtml'];

export function normalizeOfficeConsultationProfiles(/** @type {any} */ rawProfiles) {
  if (!Array.isArray(rawProfiles)) {
    return [];
  }

  return rawProfiles
    .map((profile, index) => {
      if (!profile || typeof profile !== 'object') {
        return null;
      }

      const id = String(profile.id ?? '').trim() || `profile-${index + 1}`;
      const name = String(profile.name ?? '').trim() || `Profil ${index + 1}`;
      const reasons = Array.isArray(profile.reasons)
        ? profile.reasons
          .map((/** @type {any} */ reason) => String(reason ?? '').trim())
          .filter((/** @type {any} */ reason) => reason.length > 0)
        : [];

      return {
        id,
        name,
        reasons,
        // Prestation liée, désignée par son libellé (clé des prestations côté facturation) ; '' = aucune.
        serviceLabel: String(profile.serviceLabel ?? '').trim().slice(0, 200),
        displayOrder: index + 1
      };
    })
    .filter(Boolean);
}

export function parseOfficeConsultationProfiles(/** @type {any} */ rawJson) {
  if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
    return [];
  }

  try {
    return normalizeOfficeConsultationProfiles(JSON.parse(rawJson));
  } catch {
    return [];
  }
}

export function normalizePatientLetterTemplates(/** @type {any} */ rawValue) {
  let arr;
  try {
    arr = typeof rawValue === 'string' ? JSON.parse(rawValue) : rawValue;
  } catch {
    arr = [];
  }
  if (!Array.isArray(arr)) return [];
  return arr.map((item) => ({
    title: String(item?.title ?? '').trim().slice(0, 200),
    content: String(item?.content ?? '').trim().slice(0, 20000)
  }));
}

export function extractAntecedentCategories(/** @type {any} */ medicalHistoryRaw) {
  const raw = String(medicalHistoryRaw ?? '').trim();
  if (!raw) {
    return [];
  }

  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .map((item) => (typeof item?.category === 'string' ? item.category.trim() : ''))
      .filter((category) => category.length > 0)
      .slice(0, 200);
  } catch {
    return [];
  }
}

export function buildAntecedentSortKey(/** @type {any} */ precision, /** @type {any} */ display) {
  if (precision === 'year') {
    const year = Number(display);
    if (!Number.isInteger(year) || year < 1800 || year > 2999) {
      return null;
    }
    return year * 10000 + 1231;
  }

  if (precision === 'month') {
    const [monthStr, yearStr] = String(display).split('/');
    const month = Number(monthStr);
    const year = Number(yearStr);
    if (!Number.isInteger(month) || !Number.isInteger(year) || month < 1 || month > 12 || year < 1800 || year > 2999) {
      return null;
    }
    return year * 10000 + month * 100 + 31;
  }

  const [dayStr, monthStr, yearStr] = String(display).split('/');
  const day = Number(dayStr);
  const month = Number(monthStr);
  const year = Number(yearStr);
  if (
    !Number.isInteger(day) ||
    !Number.isInteger(month) ||
    !Number.isInteger(year) ||
    day < 1 ||
    day > 31 ||
    month < 1 ||
    month > 12 ||
    year < 1800 ||
    year > 2999
  ) {
    return null;
  }
  return year * 10000 + month * 100 + day;
}

/**
 * Date d'antécédent au format d'OsteoSoft : une date complète AAAA-MM-JJ (reprise WebOsteo)
 * devient JJ/MM/AAAA ; tout autre texte est gardé tel quel.
 * @param {unknown} display
 */
export function normalizeAntecedentDate(display) {
  const value = String(display ?? '').trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return iso ? `${iso[3]}/${iso[2]}/${iso[1]}` : value;
}

/**
 * Clé de tri d'un antécédent ; sans date lisible, 0 (en fin de liste) plutôt que de l'écarter.
 * @param {unknown} precision
 * @param {string} display date déjà normalisée
 */
export function antecedentSortKeyOrZero(precision, display) {
  return display ? buildAntecedentSortKey(precision, display) ?? 0 : 0;
}

/**
 * Antécédents repris de WebOsteo datés AAAA-MM-JJ remis au format d'OsteoSoft : date JJ/MM/AAAA et
 * tri par date. Les autres lignes (sans date : ordre WebOsteo gardé) ne sont pas touchées, une date
 * illisible reste telle quelle, rien n'est supprimé.
 * @param {any} db
 * @param {{ encryptSensitiveField: (v: string) => string, decryptSensitiveField: (v: string) => string }} crypto
 */
export function normalizeImportedAntecedentDates(db, { encryptSensitiveField, decryptSensitiveField }) {
  const update = db.prepare('UPDATE patient_antecedents SET date_display = ?, sort_key = ? WHERE id = ?');
  let converted = 0;
  let unreadable = 0;
  for (const row of db.prepare('SELECT id, date_precision, date_display, sort_key FROM patient_antecedents').all()) {
    let display;
    try { display = decryptSensitiveField(row.date_display); } catch { unreadable += 1; continue; }
    const normalized = normalizeAntecedentDate(display);
    if (normalized === display) continue;
    update.run(encryptSensitiveField(normalized), antecedentSortKeyOrZero(row.date_precision, normalized), row.id);
    converted += 1;
  }
  return { converted, unreadable };
}

export function parsePatientAntecedentsFromMedicalHistory(/** @type {any} */ medicalHistoryRaw) {
  const raw = String(medicalHistoryRaw ?? '').trim();
  if (!raw) {
    return [];
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }

  if (!Array.isArray(parsed)) {
    return [];
  }

  return parsed
    .map((item) => {
      const precision = item?.datePrecision === 'year' || item?.datePrecision === 'month' || item?.datePrecision === 'date'
        ? item.datePrecision
        : 'date';
      const dateDisplay = normalizeAntecedentDate(item?.date);
      const description = String(item?.description ?? '').trim();
      // Un antécédent sans date ou à la date illisible (reprise WebOsteo) est gardé, jamais écarté ;
      // sans date, il garde sa place (ordre WebOsteo) plutôt que de passer à 0.
      const category = String(item?.category ?? '').trim() || (description ? 'Antécédent' : '');
      const givenKey = Number(item?.sortKey);
      const sortKey = dateDisplay
        ? antecedentSortKeyOrZero(precision, dateDisplay)
        : (Number.isInteger(givenKey) && givenKey >= 0 && givenKey < 10000 ? givenKey : 0);
      if (!category) {
        return null;
      }

      return {
        datePrecision: precision,
        dateDisplay,
        category,
        description,
        important: Boolean(item?.important),
        sortKey
      };
    })
    .filter(Boolean)
    .slice(0, 400);
}

export function normalizeConsultationReasonItems(/** @type {any} */ rawItems) {
  return Array.isArray(rawItems)
    ? rawItems
      .map((item) => ({
        label: String(item?.label ?? '').trim(),
        value: String(item?.value ?? '').trim(),
        important: Boolean(item?.important)
      }))
      .filter((item, index, all) => item.label && all.findIndex((candidate) => candidate.label === item.label) === index)
    : [];
}

export function buildEmptyConsultationSections() {
  return {
    motifMainHtml: '',
    testsHtml: '',
    dysfunctionHtml: '',
    schemaHtml: '',
    treatmentsHtml: '',
    remarksHtml: ''
  };
}

export function normalizeConsultationSectionsPayload(/** @type {any} */ rawSections) {
  const source = rawSections && typeof rawSections === 'object' ? rawSections : {};
  const normalized = /** @type {Record<string, any>} */ (buildEmptyConsultationSections());

  for (const key of CONSULTATION_SECTION_KEYS) {
    normalized[key] = String(source[key] ?? '');
  }

  return placeDysfunctionText(normalized);
}

/**
 * « Schéma dysfonctionnel » de WebOsteo : jusqu'à la rc.59, l'import rangeait ce texte avec le schéma corporel.
 * Le remet dans son champ, à la lecture comme à l'écriture. Un dessin (ancien schéma à main levée, image,
 * contenu JSON inconnu) reste où il est : le champ de texte ne saurait pas le montrer.
 */
export function placeDysfunctionText(/** @type {Record<string, any>} */ sections) {
  const stored = String(sections.schemaHtml ?? '');
  const chart = parseJsonObject(stored);
  const text = chart ? (chart.v === 2 && typeof chart.previous === 'string' ? chart.previous : '') : stored;
  if (!text.trim() || parseJsonObject(text) || /<(img|svg|canvas|object|embed)\b|data:image\//i.test(text)) return sections;

  let schemaHtml = '';
  if (chart) {
    const { previous: _previous, ...zones } = chart;
    schemaHtml = JSON.stringify(zones);
  }
  const current = String(sections.dysfunctionHtml ?? '');
  const isBlank = !stripTags(text).replaceAll('&nbsp;', '').trim();
  const dysfunctionHtml = isBlank || current.includes(text) ? current : current.trim() ? `${current}<br>${text}` : text;
  return { ...sections, schemaHtml, dysfunctionHtml };
}

/**
 * Retire les balises d'un texte. Après le dernier « > », il n'y en a plus : le reste est rendu tel quel,
 * sans y chercher la fin d'une balise.
 * @param {string} html @param {string} [replacement]
 */
export function stripTags(html, replacement = '') {
  const end = html.lastIndexOf('>') + 1;
  return html.slice(0, end).replace(/<[^>]*>/g, replacement) + html.slice(end);
}

function parseJsonObject(/** @type {string} */ value) {
  if (!value.trimStart().startsWith('{')) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function hasConsultationSectionsContent(/** @type {any} */ sections) {
  return CONSULTATION_SECTION_KEYS.some((key) => String(sections?.[key] ?? '').trim().length > 0);
}

export function buildDataImportPatientKey(/** @type {any} */ lastName, /** @type {any} */ firstName, /** @type {any} */ birthDate) {
  return [
    String(lastName ?? '').trim().toLowerCase(),
    String(firstName ?? '').trim().toLowerCase(),
    String(birthDate ?? '').trim()
  ].join('|');
}

export function normalizePatientSexLabel(/** @type {any} */ rawSex) {
  if (rawSex === 'F') {
    return 'Femme';
  }
  if (rawSex === 'M') {
    return 'Homme';
  }
  return 'Non renseigne';
}

/**
 * Calcule la date d'echeance de retention (a partir de laquelle un dossier est
 * eligible a l'anonymisation). Duree parametrable ; les defauts (10 ans, mineurs
 * jusqu'a 28 ans) preservent le comportement historique.
 * @param {any} [birthDateIso]
 * @param {{ years?: number, minorUntilAge?: number }} [options]
 * @returns {string}
 */
export function computePatientRetentionDateIso(birthDateIso = null, options = {}) {
  const rawYears = Number(options.years);
  const rawMinor = Number(options.minorUntilAge);
  const years = Number.isInteger(rawYears) && rawYears > 0 ? rawYears : 10;
  const minorUntilAge = Number.isInteger(rawMinor) && rawMinor > 0 ? rawMinor : 28;

  // Regle de base : N annees a compter d'aujourd'hui (utilisee quand aucune date
  // de consultation n'est connue).
  const baseThreshold = new Date();
  baseThreshold.setFullYear(baseThreshold.getFullYear() + years);

  // RGPD / Code de la sante publique : les dossiers de mineurs sont conserves au
  // moins jusqu'a l'age configure (par defaut 28 ans, soit 10 ans apres 18 ans).
  if (birthDateIso) {
    const minorThreshold = new Date(birthDateIso);
    minorThreshold.setFullYear(minorThreshold.getFullYear() + minorUntilAge);
    if (minorThreshold > baseThreshold) {
      return minorThreshold.toISOString().slice(0, 10);
    }
  }

  return baseThreshold.toISOString().slice(0, 10);
}

export function buildDefaultPatientNotes() {
  return {
    generalRemarks: '',
    antecedentRemarks: '',
    medicalHistory: '',
    consultationNote: '',
    relatedPeople: '',
    mobilePhone: '',
    landlinePhone: '',
    email: '',
    address1: '',
    address2: '',
    postalCode: '',
    city: '',
    country: 'France',
    maritalStatus: 'Non renseigne',
    childrenCount: 0,
    occupationOrSchool: '',
    hobbies: '',
    primaryDoctor: '',
    socialSecurityNumber: '',
    insuranceNumber: '',
    referredBy: '',
    manualPreference: 'Non renseigne',
    isDeceased: false
  };
}

export function inferConsultationType(/** @type {any} */ reason) {
  const normalized = String(reason ?? '').toLowerCase();
  if (normalized.includes('urgence') || normalized.includes('aigu')) {
    return 'Urgence';
  }
  if (normalized.includes('bilan') || normalized.includes('premier')) {
    return 'Bilan';
  }
  if (normalized.includes('suivi') || normalized.includes('controle')) {
    return 'Suivi';
  }
  return 'Consultation';
}

/** Clé de comparaison d'un nom : espaces réduits, minuscules. @param {unknown} name */
export function normalizePersonNameKey(name) {
  return String(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Nom posé par la reprise WebOsteo quand le nom de famille n'a pu être lu (chiffré dans la sauvegarde). */
export const UNDECIPHERED_NAME = '[Non dechiffre]';

/** Fiche où la reprise WebOsteo range ce qui appartenait à un patient supprimé dans WebOsteo. */
export const DELETED_PATIENTS_HOLDER_NAME = '[Patients supprimés dans WebOsteo]';

/**
 * Nom et prénom d'un patient. Le nom complet est rangé « NOM Prénom » ; un nom composé
 * (« DE LA FONTAINE ») ne se laisse pas recouper au premier espace, d'où les deux parties
 * gardées dans les notes. Elles ne servent que si elles redonnent bien le nom complet
 * (sinon : fiche plus ancienne, ou nom modifié ailleurs), auquel cas on coupe au premier espace.
 */
export function splitPatientName(/** @type {any} */ fullName, /** @type {any} */ notes) {
  const full = String(fullName ?? '').trim();
  const last = typeof notes?.lastName === 'string' ? notes.lastName.trim() : '';
  const first = typeof notes?.firstName === 'string' ? notes.firstName.trim() : '';
  if (last && `${last} ${first}`.trim() === full) return { lastName: last, firstName: first };
  // Le nom de remplacement de la reprise WebOsteo contient lui-même un espace.
  if (full === UNDECIPHERED_NAME || full.startsWith(`${UNDECIPHERED_NAME} `)) {
    return { lastName: UNDECIPHERED_NAME, firstName: full.slice(UNDECIPHERED_NAME.length).trim() };
  }
  if (full === DELETED_PATIENTS_HOLDER_NAME) return { lastName: full, firstName: '' };
  // Fiche sans les deux parties (plus ancienne) : les premiers mots en majuscules forment le nom
  // (« MOUSSET NOYER Manon », « FASSEUR - FUZEAU Sandrine ») ; sinon, coupure au premier espace.
  const words = full.split(' ');
  const upperWords = words.findIndex((word) => !/^[\p{Lu}'’-]+$/u.test(word) || !/\p{Lu}|-/u.test(word));
  if (upperWords > 1) return { lastName: words.slice(0, upperWords).join(' '), firstName: words.slice(upperWords).join(' ') };
  const space = full.indexOf(' ');
  return space >= 0
    ? { lastName: full.slice(0, space), firstName: full.slice(space + 1) }
    : { lastName: full, firstName: '' };
}
