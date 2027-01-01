// Statistiques : un seul moteur pour les graphiques proposés d'office et ceux que chacun se crée.
//
// Un graphique est une définition { measure, dimension, split, display, compare } prise dans le catalogue
// ci-dessous : ce que l'on compte, et selon quoi on le répartit. Il ne contient aucune donnée : il est
// recalculé à chaque affichage, avec les droits de la personne qui le regarde, même s'il est partagé.
//
// Règles de comptage :
// - recettes encaissées : règlements datés de leur paiement, comme le livre des recettes (accounting.mjs) ;
// - facturé : factures émises, sans les factures annulées ;
// - rendez-vous manqués : notés « Absent » sans excuse, jamais un rendez-vous annulé ou sans présence notée.
//
// db est typé de façon lâche (any) : better-sqlite3 n'expose pas de types.

import { attendanceDetailSql, statusSql } from './attendance.mjs';
import { stripTags } from './patients.mjs';
import { SUPER_ADMIN_PROFILE_ID, getAccessibleBillingOfficeIds, hasOfficePermission } from './access.mjs';

/** @typedef {any} Db */
/** @typedef {{ measure: string, dimension: string, split?: string | null, display: string, compare?: boolean }} ChartDefinition */
/** @typedef {{ at: Date, userId: number | null, officeId: number, patientId: number | null, value: number, row: any }} StatRecord */

const UNKNOWN = 'Non renseigné';
const DAY_MS = 86_400_000;
const MAX_ROWS = 10;
const MAX_SPLITS = 6;
const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const WEEKDAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
const AGE_RANGES = /** @type {[number, string][]} */ ([
  [2, 'Moins de 2 ans'], [12, '2 à 11 ans'], [18, '12 à 17 ans'], [40, '18 à 39 ans'], [60, '40 à 59 ans'], [Infinity, '60 ans et plus']
]);

const PAST_KNOWN = (/** @type {StatRecord} */ record) => ['Termine', 'Absent'].includes(record.row.status);
const UNEXCUSED = (/** @type {StatRecord} */ record) => record.row.status === 'Absent' && record.row.attendance_detail !== 'excused';
const CANCELLED = (/** @type {StatRecord} */ record) => ['Annule', 'Annulé'].includes(record.row.status);

/**
 * Ce que l'on peut compter. mode : count (nombre de lignes), distinct (patients différents), sum, mean.
 * @type {Record<string, { label: string, help: string, group: string, unit: 'count' | 'euros' | 'percent', source: string, mode: 'count' | 'distinct' | 'sum' | 'mean', keep?: (record: StatRecord) => boolean, value?: (record: StatRecord) => number }>}
 */
const MEASURES = {
  consultations: { label: 'Consultations', help: 'Nombre de consultations réalisées.', group: 'Activité', unit: 'count', source: 'consultation', mode: 'count' },
  patients: { label: 'Patients reçus', help: 'Nombre de patients différents : une personne venue trois fois compte une fois.', group: 'Activité', unit: 'count', source: 'consultation', mode: 'distinct' },
  newPatients: { label: 'Nouveaux patients', help: 'Patients dont c’est la toute première consultation au cabinet.', group: 'Activité', unit: 'count', source: 'consultation', mode: 'count', keep: (record) => record.row.isFirst },
  appointments: { label: 'Rendez-vous pris', help: 'Tous les rendez-vous de la période, y compris manqués ou annulés.', group: 'Rendez-vous', unit: 'count', source: 'appointment', mode: 'count' },
  missed: { label: 'Rendez-vous manqués', help: 'Rendez-vous où le patient est noté « Absent », sans excuse.', group: 'Rendez-vous', unit: 'count', source: 'appointment', mode: 'count', keep: UNEXCUSED },
  missedRate: { label: 'Taux de rendez-vous manqués', help: 'Part des rendez-vous manqués sans excuse, parmi ceux dont la présence est connue.', group: 'Rendez-vous', unit: 'percent', source: 'appointment', mode: 'mean', keep: PAST_KNOWN, value: (record) => (UNEXCUSED(record) ? 1 : 0) },
  cancelled: { label: 'Rendez-vous annulés', help: 'Rendez-vous annulés, par le patient ou par le cabinet.', group: 'Rendez-vous', unit: 'count', source: 'appointment', mode: 'count', keep: CANCELLED },
  collected: { label: 'Recettes encaissées', help: 'Sommes réellement reçues, à la date du paiement, comme dans le livre des recettes.', group: 'Argent', unit: 'euros', source: 'payment', mode: 'sum' },
  billed: { label: 'Montant facturé', help: 'Total des factures émises, payées ou non, sans les factures annulées.', group: 'Argent', unit: 'euros', source: 'invoice', mode: 'sum' },
  averageInvoice: { label: 'Montant moyen d’une facture', help: 'Total facturé divisé par le nombre de factures.', group: 'Argent', unit: 'euros', source: 'invoice', mode: 'mean' },
  expenses: { label: 'Dépenses', help: 'Dépenses enregistrées dans la comptabilité.', group: 'Argent', unit: 'euros', source: 'expense', mode: 'sum' },
  profit: { label: 'Bénéfice', help: 'Ce qu’il reste : recettes encaissées moins dépenses enregistrées.', group: 'Argent', unit: 'euros', source: 'cash', mode: 'sum' }
};

const ALL_SOURCES = ['consultation', 'appointment', 'payment', 'invoice', 'expense', 'cash'];
const VISITS = ['consultation', 'appointment'];
const WITH_PATIENT = [...VISITS, 'payment', 'invoice'];

/**
 * Selon quoi on répartit. by complète le titre proposé (« Consultations par motif »). ordered : l'ordre
 * naturel est gardé (temps, âge) ; sinon le plus grand d'abord. multi : une ligne peut compter dans
 * plusieurs catégories, donc pas de part du total.
 * @type {Record<string, { label: string, by: string, sources: string[], measures?: string[], ordered?: boolean, multi?: boolean, split?: boolean }>}
 */
const DIMENSIONS = {
  time: { label: 'Évolution dans le temps', by: 'au fil du temps', sources: ALL_SOURCES, ordered: true },
  year: { label: 'Année par année', by: 'par année', sources: ALL_SOURCES, ordered: true },
  weekday: { label: 'Jour de la semaine', by: 'par jour de la semaine', sources: VISITS, ordered: true },
  hour: { label: 'Heure de la journée', by: 'par heure', sources: VISITS, ordered: true },
  age: { label: 'Âge des patients', by: 'par âge', sources: WITH_PATIENT, ordered: true },
  sex: { label: 'Femmes et hommes', by: 'femmes et hommes', sources: WITH_PATIENT, split: true },
  visitType: { label: 'Première visite ou suivi', by: 'première visite ou suivi', sources: ['consultation'], measures: ['consultations'], split: true },
  reason: { label: 'Motif de consultation', by: 'par motif', sources: ['consultation'], multi: true },
  profile: { label: 'Type de patient', by: 'par type de patient', sources: ['consultation'], split: true },
  antecedent: { label: 'Antécédent', by: 'par antécédent', sources: ['consultation'], multi: true },
  referral: { label: 'Comment le patient vous a connu', by: 'selon comment ils vous ont connu', sources: WITH_PATIENT },
  city: { label: 'Ville', by: 'par ville', sources: WITH_PATIENT },
  patient: { label: 'Patient', by: 'par patient', sources: WITH_PATIENT },
  attendance: { label: 'Venu, absent ou annulé', by: 'venus, absents, annulés', sources: ['appointment'], measures: ['appointments'], split: true },
  paymentMethod: { label: 'Moyen de paiement', by: 'par moyen de paiement', sources: ['payment'], split: true },
  practitioner: { label: 'Praticien', by: 'par praticien', sources: ALL_SOURCES, split: true },
  office: { label: 'Cabinet', by: 'par cabinet', sources: ALL_SOURCES, split: true }
};

/** @param {string} measureId */
function dimensionsFor(measureId) {
  const { source } = MEASURES[measureId];
  return Object.entries(DIMENSIONS)
    .filter(([, dimension]) => dimension.sources.includes(source) && (dimension.measures?.includes(measureId) ?? true))
    .map(([id]) => id);
}

/** Second découpage : seulement si les parts s'additionnent. @param {string} measureId @param {string} dimensionId */
function splitsFor(measureId, dimensionId) {
  const { mode } = MEASURES[measureId];
  if (!DIMENSIONS[dimensionId].ordered || mode === 'mean' || measureId === 'profit') return [];
  return dimensionsFor(measureId).filter((id) => DIMENSIONS[id].split && (mode !== 'distinct' || id === 'sex'));
}

/** @param {string} measureId @param {string} dimensionId */
function displaysFor(measureId, dimensionId) {
  if (DIMENSIONS[dimensionId].ordered) return ['bar', 'line'];
  const additive = ['count', 'sum'].includes(MEASURES[measureId].mode) && measureId !== 'profit' && !DIMENSIONS[dimensionId].multi;
  return additive && dimensionId !== 'patient' ? ['list', 'donut'] : ['list'];
}

/** Catalogue envoyé à l'écran : l'assistant ne propose que ce que le serveur sait calculer. */
export const STATISTICS_CATALOG = {
  measures: Object.entries(MEASURES).map(([id, { label, help, group, unit, mode }]) => ({
    id, label, help, group, unit, additive: mode === 'count' || mode === 'sum',
    dimensions: dimensionsFor(id).map((dimension) => ({ id: dimension, splits: splitsFor(id, dimension), displays: displaysFor(id, dimension) }))
  })),
  dimensions: Object.entries(DIMENSIONS).map(([id, { label, by, ordered, multi }]) => ({ id, label, by, ordered: Boolean(ordered), multi: Boolean(multi) }))
};

/** @param {any} definition @returns {definition is ChartDefinition} */
export function isValidChartDefinition(definition) {
  const measure = STATISTICS_CATALOG.measures.find((item) => item.id === definition?.measure);
  const dimension = measure?.dimensions.find((item) => item.id === definition.dimension);
  return Boolean(dimension)
    && /** @type {any} */ (dimension).displays.includes(definition.display)
    && (definition.split == null || /** @type {any} */ (dimension).splits.includes(definition.split))
    && (!definition.compare || (definition.dimension === 'time' && definition.split == null));
}

export function normalizeStatisticsText(/** @type {any} */ value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

export function stripStatisticsHtml(/** @type {any} */ rawValue) {
  return normalizeStatisticsText(stripTags(String(rawValue ?? ''), ' '));
}

export function parseStatisticsAntecedents(/** @type {any} */ medicalHistoryRaw) {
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
      .map((entry) => {
        const record = entry && typeof entry === 'object' ? entry : {};
        return {
          category: normalizeStatisticsText(record.category ?? 'Antécédent') || 'Antécédent',
          label: normalizeStatisticsText(record.description ?? record.label ?? '') || 'Détail non renseigné'
        };
      })
      .filter((item) => item.label.length > 0);
  } catch {
    return [{ category: 'Antécédent', label: normalizeStatisticsText(raw) }].filter((item) => item.label.length > 0);
  }
}

/** Jour « AAAA-MM-JJ » lu à l'heure du cabinet (fuseau du serveur). @param {string} day */
const localDay = (day) => new Date(`${day}T00:00:00`);

/**
 * La période demandée (jours compris) et celle qui la précède, décalée d'années entières : mêmes saisons, même durée.
 * @param {string} from @param {string} to
 */
export function statisticsPeriods(from, to) {
  const start = localDay(from);
  const end = localDay(to);
  end.setDate(end.getDate() + 1);
  const days = Math.round((end.getTime() - start.getTime()) / DAY_MS);
  const years = Math.max(1, Math.ceil(days / 366));
  const shift = (/** @type {Date} */ date) => {
    const shifted = new Date(date);
    shifted.setFullYear(date.getFullYear() - years);
    return shifted;
  };
  return { start, end, days, years, previousStart: shift(start), previousEnd: shift(end) };
}

/** @param {number} days @returns {'day' | 'week' | 'month' | 'quarter' | 'year'} */
export function timeStepFor(days) {
  if (days <= 31) return 'day';
  if (days <= 100) return 'week';
  if (days <= 800) return 'month';
  if (days <= 2200) return 'quarter';
  return 'year';
}

/** @param {Date} date @param {string} step */
function stepStart(date, step) {
  const [year, month, day] = [date.getFullYear(), date.getMonth(), date.getDate()];
  if (step === 'day') return new Date(year, month, day);
  if (step === 'week') return new Date(year, month, day - ((date.getDay() + 6) % 7));
  if (step === 'month') return new Date(year, month, 1);
  if (step === 'quarter') return new Date(year, month - (month % 3), 1);
  return new Date(year, 0, 1);
}

/** @param {Date} date @param {string} step */
function nextStep(date, step) {
  const [year, month, day] = [date.getFullYear(), date.getMonth(), date.getDate()];
  if (step === 'day') return new Date(year, month, day + 1);
  if (step === 'week') return new Date(year, month, day + 7);
  if (step === 'month') return new Date(year, month + 1, 1);
  if (step === 'quarter') return new Date(year, month + 3, 1);
  return new Date(year + 1, 0, 1);
}

/** @param {Date} date @param {string} step */
function stepLabel(date, step) {
  if (step === 'day') return `${date.getDate()} ${MONTHS[date.getMonth()]}`;
  if (step === 'week') return `Sem. du ${date.getDate()} ${MONTHS[date.getMonth()]}`;
  if (step === 'month') return `${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
  if (step === 'quarter') return `T${date.getMonth() / 3 + 1} ${date.getFullYear()}`;
  return String(date.getFullYear());
}

/** @param {Date} start @param {Date} end @param {string} step */
function timeBuckets(start, end, step) {
  const buckets = [];
  for (let at = stepStart(start, step); at < end; at = nextStep(at, step)) buckets.push(at);
  return buckets;
}

/** Âge à une date donnée. @param {any} birthDate @param {Date} at */
function ageRangeAt(birthDate, at) {
  const birth = birthDate ? new Date(birthDate) : null;
  if (!birth || Number.isNaN(birth.getTime()) || birth > at) return UNKNOWN;
  const hadBirthday = at.getMonth() > birth.getMonth() || (at.getMonth() === birth.getMonth() && at.getDate() >= birth.getDate());
  const age = at.getFullYear() - birth.getFullYear() - (hadBirthday ? 0 : 1);
  return /** @type {[number, string]} */ (AGE_RANGES.find(([limit]) => age < limit))[1];
}

/** @param {any} row */
function attendanceLabel(row) {
  if (CANCELLED(/** @type {any} */ ({ row }))) return 'Annulé';
  if (row.status === 'Absent') return row.attendance_detail === 'excused' ? 'Absent excusé' : 'Absent';
  if (row.status === 'Termine') return row.attendance_detail === 'late' ? 'Venu en retard' : 'Venu';
  return 'Présence non notée';
}

/** @param {StatRecord[]} records @param {string} measureId @returns {number | null} */
function aggregate(records, measureId) {
  const { mode, value } = MEASURES[measureId];
  if (mode === 'count') return records.length;
  if (mode === 'distinct') return new Set(records.map((record) => record.patientId)).size;
  const sum = records.reduce((acc, record) => acc + (value ? value(record) : record.value), 0);
  if (mode === 'sum') return sum;
  return records.length > 0 ? sum / records.length : null;
}

/** @template T @param {Map<string, T[]>} map @param {string} key @param {T} item */
function pushTo(map, key, item) {
  const items = map.get(key);
  if (items) items.push(item);
  else map.set(key, [item]);
}

/**
 * @param {Db} db
 * @param {{
 *   decryptSensitiveField: (v: any) => any,
 *   normalizePersonNameKey: (v: any) => string,
 *   parsePatientNotesFromCipher: (v: any) => any,
 *   normalizePatientSexLabel: (v: any) => string,
 *   getBillingOfficeOptions: (officeIds: any) => any[],
 *   buildPatientAntecedentsMap: (rows: any) => Map<number, any>,
 *   buildConsultationSectionsMap: (rows: any) => Map<number, any>,
 *   buildConsultationReasonItemsMap: (rows: any) => Map<number, any>
 * }} deps
 */
export function createStatisticsService(db, {
  decryptSensitiveField, normalizePersonNameKey, parsePatientNotesFromCipher, normalizePatientSexLabel,
  getBillingOfficeOptions, buildPatientAntecedentsMap, buildConsultationSectionsMap, buildConsultationReasonItemsMap
}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS statistics_charts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      office_id INTEGER,
      shared INTEGER NOT NULL DEFAULT 0,
      title TEXT NOT NULL,
      definition_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY(office_id) REFERENCES offices(id) ON DELETE SET NULL
    )
  `);

  /**
   * Cabinets regardés et ce que la personne peut y voir. officeId null : tous les siens.
   * @param {any} access @param {number | null} officeId
   */
  function resolveScope(access, officeId) {
    const available = getAccessibleBillingOfficeIds(access);
    const officeIds = officeId == null ? available : available.filter((id) => id === officeId);
    const admin = access.role === 'admin' || access.profileId === SUPER_ADMIN_PROFILE_ID;
    const can = (/** @type {string} */ permission) => admin || (officeIds.length > 0 && officeIds.every((id) => hasOfficePermission(access, id, permission)));
    return { available, officeIds, admin, canViewPeers: can('read-peer-statistics'), canListPatients: can('read-patient-list') };
  }

  function loadUsers() {
    return db.prepare('SELECT id, username, first_name, last_name FROM users').all().map((/** @type {any} */ row) => {
      const name = normalizeStatisticsText(`${row.first_name ?? ''} ${row.last_name ?? ''}`) || normalizeStatisticsText(row.username);
      return {
        id: Number(row.id), name,
        keys: [row.username, name, `${row.last_name ?? ''} ${row.first_name ?? ''}`].map(normalizePersonNameKey).filter(Boolean)
      };
    });
  }

  /**
   * Calcule plusieurs graphiques d'un coup : la base n'est lue qu'une fois.
   * @param {{ userId: number, access: any, officeId: number | null, practitionerId: number | null, from: string, to: string, charts: ChartDefinition[] }} params
   */
  function computeStatistics({ userId, access, officeId, practitionerId, from, to, charts }) {
    const scope = resolveScope(access, officeId);
    const { start, end, days, years, previousStart, previousEnd } = statisticsPeriods(from, to);
    const step = timeStepFor(days);
    const marks = scope.officeIds.map(() => '?').join(', ');
    const all = (/** @type {string} */ sql) => (scope.officeIds.length > 0 ? db.prepare(sql.replace('$OFFICES', marks)).all(...scope.officeIds) : []);

    const users = loadUsers();
    const userById = new Map(users.map((/** @type {any} */ user) => [user.id, user]));
    const userByKey = new Map(users.flatMap((/** @type {any} */ user) => user.keys.map((/** @type {string} */ key) => [key, user.id])));
    // Une consultation reprise d'un autre logiciel peut ne porter que le nom du praticien, sans compte relié.
    const ownerOf = (/** @type {any} */ row) => (row.user_id != null ? Number(row.user_id) : userByKey.get(normalizePersonNameKey(row.practitioner)) ?? null);
    /** @param {any} row @param {string} at @param {number} value @returns {StatRecord} */
    const record = (row, at, value = 1) => ({
      at: new Date(at), userId: ownerOf(row), officeId: Number(row.office_id), patientId: row.patient_id != null ? Number(row.patient_id) : null, value, row
    });
    const dated = (/** @type {StatRecord} */ item) => !Number.isNaN(item.at.getTime());

    const consultation = all('SELECT id, patient_id, started_at, office_id, practitioner, user_id, profile FROM consultations WHERE office_id IN ($OFFICES)')
      .map((/** @type {any} */ row) => record(row, row.started_at)).filter(dated)
      .sort((/** @type {StatRecord} */ a, /** @type {StatRecord} */ b) => a.at.getTime() - b.at.getTime() || a.row.id - b.row.id);
    const seen = new Set();
    for (const item of consultation) {
      item.row.isFirst = !seen.has(item.patientId);
      seen.add(item.patientId);
    }
    const appointment = all(`SELECT a.patient_id, a.starts_at, ${statusSql('a')} AS status, ${attendanceDetailSql('a')} AS attendance_detail, a.office_id, a.practitioner, a.user_id
                             FROM appointments a WHERE a.is_private = 0 AND a.office_id IN ($OFFICES)`)
      .map((/** @type {any} */ row) => record(row, row.starts_at)).filter(dated);
    // Une facture appartient au praticien choisi en comptabilité, à défaut à celui de la consultation.
    const invoiceOwner = `COALESCE(m.owner_user_id, c.user_id) AS user_id, COALESCE(c.practitioner, '') AS practitioner`;
    const invoiceJoins = `LEFT JOIN accounting_operation_meta m ON m.source_type = 'invoice' AND m.source_id = i.id
                          LEFT JOIN consultations c ON c.id = i.consultation_id`;
    const invoice = all(`SELECT i.patient_id, i.issued_at, i.amount_cents, i.office_id, ${invoiceOwner}
                         FROM invoices i ${invoiceJoins} WHERE i.status <> 'annulee' AND i.office_id IN ($OFFICES)`)
      .map((/** @type {any} */ row) => record(row, row.issued_at, Number(row.amount_cents))).filter(dated);
    const payment = all(`SELECT i.patient_id, ip.paid_at, ip.amount_cents, ip.payment_method, i.office_id, ${invoiceOwner}
                         FROM invoice_payments ip INNER JOIN invoices i ON i.id = ip.invoice_id ${invoiceJoins} WHERE i.office_id IN ($OFFICES)`)
      .map((/** @type {any} */ row) => record(row, row.paid_at, Number(row.amount_cents))).filter(dated);
    const expense = all('SELECT occurred_at, amount_cents, office_id, owner_user_id AS user_id FROM accounting_expenses WHERE is_deleted = 0 AND office_id IN ($OFFICES)')
      .map((/** @type {any} */ row) => record(row, row.occurred_at, Number(row.amount_cents))).filter(dated);
    /** @type {Record<string, StatRecord[]>} */
    const sources = {
      consultation, appointment, invoice, payment, expense,
      cash: [...payment, ...expense.map((/** @type {StatRecord} */ item) => ({ ...item, value: -item.value }))]
    };

    const practitioners = [...new Set([...consultation, ...appointment].map((item) => item.userId))]
      .filter((id) => id != null && userById.has(id) && (scope.canViewPeers || id === userId))
      .map((id) => ({ id: Number(id), name: /** @type {any} */ (userById.get(id)).name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));
    const selectedPractitionerId = practitioners.some(({ id }) => id === practitionerId) ? practitionerId : null;

    const offices = getBillingOfficeOptions(scope.available).map((office) => ({ id: Number(office.id), name: String(office.name) }));
    const officeNames = new Map(offices.map((office) => [office.id, office.name]));

    // Données de patient et motifs : déchiffrés seulement si un graphique les demande.
    /** @type {Map<number, any> | null} */
    let patients = null;
    const patientRow = (/** @type {number | null} */ id) => {
      patients ??= new Map(db.prepare('SELECT id, sex, birth_date, cipher_full_name, cipher_medical_notes FROM patients WHERE is_deleted = 0').all()
        .map((/** @type {any} */ row) => [Number(row.id), row]));
      return id != null ? patients.get(id) : undefined;
    };
    const notesById = new Map();
    const notesOf = (/** @type {number | null} */ id) => {
      const row = patientRow(id);
      if (!row) return {};
      if (!notesById.has(id)) notesById.set(id, parsePatientNotesFromCipher(row.cipher_medical_notes));
      return notesById.get(id);
    };
    const inPeriod = (/** @type {StatRecord} */ item) => item.at >= start && item.at < end;
    const visible = consultation.filter(inPeriod);
    /** @type {Map<number, any> | null} */
    let reasonItems = null;
    /** @type {Map<number, any> | null} */
    let reasonSections = null;
    /** @type {Map<number, any> | null} */
    let antecedents = null;

    /** Catégories d'une ligne. @type {Record<string, (item: StatRecord) => string[]>} */
    const categories = {
      year: (item) => [String(item.at.getFullYear())],
      weekday: (item) => [WEEKDAYS[(item.at.getDay() + 6) % 7]],
      hour: (item) => [`${item.at.getHours()} h`],
      // Âge à la fin de la période : un patient ne compte que dans une tranche.
      age: (item) => [ageRangeAt(patientRow(item.patientId)?.birth_date, new Date(Math.min(end.getTime() - 1, Date.now())))],
      sex: (item) => {
        const label = normalizePatientSexLabel(patientRow(item.patientId)?.sex);
        return [label === 'Non renseigne' ? UNKNOWN : label];
      },
      visitType: (item) => [item.row.isFirst ? 'Première visite' : 'Suivi'],
      profile: (item) => [normalizeStatisticsText(item.row.profile) || UNKNOWN],
      reason: (item) => {
        reasonItems ??= buildConsultationReasonItemsMap(visible.map((/** @type {StatRecord} */ item_) => item_.row));
        const labels = (reasonItems.get(item.row.id) ?? [])
          // Le motif seul : sa precision libre (« depuis 3 jours... ») rendrait chaque consultation unique.
          .map((/** @type {any} */ reason) => normalizeStatisticsText(reason.label) || normalizeStatisticsText(reason.value)).filter(Boolean);
        if (labels.length > 0) return labels;
        reasonSections ??= buildConsultationSectionsMap(visible.map((/** @type {StatRecord} */ item_) => item_.row));
        return [stripStatisticsHtml(reasonSections.get(item.row.id)?.motifMainHtml) || UNKNOWN];
      },
      antecedent: (item) => {
        antecedents ??= buildPatientAntecedentsMap([...new Set(visible.map((/** @type {StatRecord} */ item_) => item_.patientId))].map(patientRow).filter(Boolean));
        const items = antecedents.get(Number(item.patientId)) ?? parseStatisticsAntecedents(notesOf(item.patientId).medicalHistory);
        return items.length > 0 ? items.map((/** @type {any} */ entry) => normalizeStatisticsText(entry.label) || UNKNOWN) : [UNKNOWN];
      },
      referral: (item) => [normalizeStatisticsText(notesOf(item.patientId).referredBy) || UNKNOWN],
      city: (item) => {
        const notes = notesOf(item.patientId);
        return [normalizeStatisticsText(`${notes.city ?? ''}${notes.postalCode ? ` (${notes.postalCode})` : ''}`) || UNKNOWN];
      },
      patient: (item) => [item.patientId != null && patientRow(item.patientId) ? `#${item.patientId}` : UNKNOWN],
      attendance: (item) => [attendanceLabel(item.row)],
      paymentMethod: (item) => [normalizeStatisticsText(item.row.payment_method) || UNKNOWN],
      // Sans le droit de voir les chiffres des autres : les siens, et le reste sans nom.
      practitioner: (item) => [
        !scope.canViewPeers && item.userId !== userId ? 'Autres praticiens' : userById.get(item.userId)?.name ?? (normalizeStatisticsText(item.row.practitioner) || UNKNOWN)
      ],
      office: (item) => [officeNames.get(item.officeId) ?? UNKNOWN]
    };

    /** Regroupe sans tenir compte des majuscules ni des accents, en gardant la première écriture. */
    const group = (/** @type {StatRecord[]} */ records, /** @type {string} */ dimension) => {
      const spelling = new Map();
      /** @type {Map<string, StatRecord[]>} */
      const groups = new Map();
      for (const item of records) {
        const names = new Map(categories[dimension](item).map((name) => [normalizePersonNameKey(name) || name, name]));
        for (const [key, name] of names) {
          if (!spelling.has(key)) spelling.set(key, name);
          pushTo(groups, spelling.get(key), item);
        }
      }
      return groups;
    };

    /** @param {ChartDefinition} chart */
    function computeChart(chart) {
      const { measure, dimension } = chart;
      if (dimension === 'patient' && !scope.canListPatients) return { denied: true };
      const { source, keep } = MEASURES[measure];
      const kept = sources[source].filter((item) => (!keep || keep(item)) && (selectedPractitionerId == null || item.userId === selectedPractitionerId));
      const current = kept.filter(inPeriod);
      const previous = kept.filter((item) => item.at >= previousStart && item.at < previousEnd);
      const totals = { total: aggregate(current, measure), previousTotal: aggregate(previous, measure), previousCount: previous.length, count: current.length };
      const { ordered } = DIMENSIONS[dimension];
      const bySplit = (/** @type {StatRecord[]} */ records) => {
        if (!chart.split) return [{ name: MEASURES[measure].label, records }];
        const ranked = [...group(records, chart.split)].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'fr'));
        const rest = ranked.slice(MAX_SPLITS).flatMap(([, items]) => items);
        return [...ranked.slice(0, MAX_SPLITS).map(([name, records_]) => ({ name, records: records_ })), ...(rest.length > 0 ? [{ name: 'Autres', records: rest }] : [])];
      };

      if (dimension === 'time') {
        const buckets = timeBuckets(start, end, step);
        const fill = (/** @type {StatRecord[]} */ records, /** @type {Date[]} */ dates) => {
          /** @type {Map<string, StatRecord[]>} */
          const byDate = new Map();
          for (const item of records) pushTo(byDate, String(stepStart(item.at, step).getTime()), item);
          return dates.map((date) => aggregate(byDate.get(String(date.getTime())) ?? [], measure));
        };
        return {
          ...totals,
          labels: buckets.map((date) => stepLabel(date, step)),
          series: bySplit(current).map(({ name, records }) => ({ name, values: fill(records, buckets) })),
          previous: chart.compare ? fill(previous, timeBuckets(previousStart, previousEnd, step)).slice(0, buckets.length) : null,
          // Mois ou semaine en cours : la dernière valeur va encore monter.
          unfinished: nextStep(buckets[buckets.length - 1], step) > new Date()
        };
      }

      const groups = group(current, dimension);
      const value = (/** @type {string} */ name) => aggregate(groups.get(name) ?? [], measure);
      /** @type {string[]} */
      let labels;
      if (dimension === 'year') {
        labels = timeBuckets(start, end, 'year').map((date) => String(date.getFullYear()));
      } else if (dimension === 'weekday') {
        // Samedi et dimanche seulement s'il s'y passe quelque chose.
        labels = WEEKDAYS.filter((name, index) => index < 5 || groups.has(name));
      } else if (dimension === 'hour') {
        const hours = [...groups.keys()].map((name) => parseInt(name, 10));
        labels = hours.length === 0 ? [] : Array.from({ length: Math.max(...hours) - Math.min(...hours) + 1 }, (_, index) => `${Math.min(...hours) + index} h`);
      } else if (dimension === 'age') {
        labels = [...AGE_RANGES.map(([, name]) => name), ...(groups.has(UNKNOWN) ? [UNKNOWN] : [])];
      } else {
        labels = [...groups.keys()].filter((name) => name !== UNKNOWN)
          .sort((a, b) => (value(b) ?? 0) - (value(a) ?? 0) || a.localeCompare(b, 'fr', { sensitivity: 'base' }));
      }
      const categoryCount = labels.length;
      // « Non renseigné » reste visible, mais toujours après le classement.
      if (!ordered) labels = [...labels.slice(0, MAX_ROWS), ...(groups.has(UNKNOWN) ? [UNKNOWN] : [])];
      const patientIds = dimension === 'patient' ? labels.map((name) => (name === UNKNOWN ? null : Number(name.slice(1)))) : null;
      return {
        ...totals,
        labels: patientIds ? patientIds.map((id) => (id == null ? UNKNOWN : normalizeStatisticsText(decryptSensitiveField(patientRow(id).cipher_full_name)))) : labels,
        series: bySplit(current).map(({ name, records }) => {
          const parts = chart.split ? group(records, dimension) : groups;
          return { name, values: labels.map((label) => aggregate(parts.get(label) ?? [], measure)) };
        }),
        previous: null,
        unfinished: false,
        categoryCount,
        patientIds
      };
    }

    return {
      catalog: STATISTICS_CATALOG,
      scope: { offices, officeId: scope.officeIds.length === 1 ? scope.officeIds[0] : null, practitioners, practitionerId: selectedPractitionerId, canListPatients: scope.canListPatients },
      comparedYears: years,
      charts: charts.map(computeChart)
    };
  }

  /** Ses graphiques, puis ceux que ses collègues ont partagés dans les cabinets regardés. @param {number} userId @param {any} access @param {number | null} officeId */
  function listCharts(userId, access, officeId) {
    const { officeIds, admin, canListPatients } = resolveScope(access, officeId);
    const names = new Map(loadUsers().map((/** @type {any} */ user) => [user.id, user.name]));
    return db.prepare('SELECT * FROM statistics_charts ORDER BY id ASC').all()
      .map((/** @type {any} */ row) => ({
        id: Number(row.id), title: String(row.title), shared: Boolean(row.shared), officeId: row.office_id != null ? Number(row.office_id) : null,
        mine: Number(row.user_id) === userId, author: names.get(Number(row.user_id)) ?? '', definition: JSON.parse(row.definition_json)
      }))
      .filter((/** @type {any} */ chart) => (chart.mine || (chart.shared && officeIds.includes(chart.officeId)))
        && isValidChartDefinition(chart.definition) && (chart.definition.dimension !== 'patient' || canListPatients))
      .sort((/** @type {any} */ a, /** @type {any} */ b) => Number(b.mine) - Number(a.mine))
      .map((/** @type {any} */ chart) => ({ ...chart, canDelete: chart.mine || admin }));
  }

  /**
   * Crée (id null) ou modifie un graphique à soi. Partagé : visible des collègues du cabinet officeId.
   * @param {number} userId @param {number | null} id @param {{ title: string, shared: boolean, officeId: number | null, definition: ChartDefinition }} chart
   * @returns {number | null} null si le graphique n'existe pas ou appartient à quelqu'un d'autre
   */
  function saveChart(userId, id, { title, shared, officeId, definition }) {
    const { measure, dimension, split, display, compare } = definition;
    const json = JSON.stringify({ measure, dimension, split: split ?? null, display, compare: Boolean(compare) });
    const now = new Date().toISOString();
    if (id == null) {
      return Number(db.prepare(`INSERT INTO statistics_charts (user_id, office_id, shared, title, definition_json, created_at, updated_at)
                                VALUES (?, ?, ?, ?, ?, ?, ?)`).run(userId, officeId, shared ? 1 : 0, title, json, now, now).lastInsertRowid);
    }
    return db.prepare('UPDATE statistics_charts SET office_id = ?, shared = ?, title = ?, definition_json = ?, updated_at = ? WHERE id = ? AND user_id = ?')
      .run(officeId, shared ? 1 : 0, title, json, now, id, userId).changes > 0 ? id : null;
  }

  /** Retire un graphique à soi ; un administrateur retire aussi un graphique partagé dans un de ses cabinets. @param {number} userId @param {any} access @param {number} id */
  function deleteChart(userId, access, id) {
    const target = listCharts(userId, access, null).find((/** @type {any} */ chart) => chart.id === id);
    return Boolean(target?.canDelete) && db.prepare('DELETE FROM statistics_charts WHERE id = ?').run(id).changes > 0;
  }

  return { computeStatistics, listCharts, saveChart, deleteChart };
}
