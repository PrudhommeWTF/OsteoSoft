#!/usr/bin/env node
// Générateur d'instance de démonstration : données entièrement inventées, sans aucun appel réseau.
//
//   OSTEOSOFT_DEMO=1 npm run seed:demo -- [--patients 300] [--seed demo] [--reset]
//
// Garde-fous (voir aussi prepareDemoSeed dans server/index.mjs) :
// - refuse de tourner sans OSTEOSOFT_DEMO=1 ;
// - auto-hébergé : seulement sur une base vide (elle devient une démo) ou une démo ;
// - hébergé : seulement sur une instance créée par provision-office.mjs --demo ;
// - --reset (vider puis régénérer) refusé sur toute instance sans marqueur de démonstration.
//
// À lancer avec le même environnement et le même dossier de données que le serveur
// (OSTEOSOFT_DATA_DIR, OSTEOSOFT_DATA_KEY). Le script charge le serveur sans écouter son port,
// puis passe par l'API de l'application, servie le temps de la génération sur 127.0.0.1 : mêmes
// contrôles et même chiffrement que dans l'interface, aucune écriture SQL dans une colonne chiffrée.
//
// Une graine donne toujours le même jeu (noms, dates, montants…), à date de génération égale :
// les dates sont placées par rapport au jour où le script tourne. Les mots de passe, eux, sont
// tirés au hasard à chaque fois et affichés une seule fois, à la fin, avec la clé TOTP du compte
// à double authentification. Rien de secret n'est écrit dans les journaux.

import crypto from 'node:crypto';
import { parseArgs } from 'node:util';
import * as OTPAuth from 'otpauth';

const usage = 'Usage : OSTEOSOFT_DEMO=1 npm run seed:demo -- [--patients 300] [--seed demo] [--reset]';

/** @param {string} message @returns {never} */
function fail(message) {
  console.error(`Erreur : ${message}`);
  process.exit(1);
}

let values;
try {
  ({ values } = parseArgs({
    options: {
      patients: { type: 'string', default: '300' },
      seed: { type: 'string', default: 'osteosoft-demo' },
      reset: { type: 'boolean', default: false }
    }
  }));
} catch (error) {
  fail(`${error instanceof Error ? error.message : error}\n${usage}`);
}
if (process.env.OSTEOSOFT_DEMO !== '1') {
  fail(`le générateur ne tourne qu'avec OSTEOSOFT_DEMO=1, pour ne jamais être lancé par erreur sur un vrai cabinet.\n${usage}`);
}
const PATIENT_COUNT = Number(values.patients);
if (!Number.isInteger(PATIENT_COUNT) || PATIENT_COUNT < 10 || PATIENT_COUNT > 5000) {
  fail(`--patients doit être un nombre entier entre 10 et 5000.\n${usage}`);
}

// ── Tirages reproductibles ─────────────────────────────────────────────────────────────────────
const seedBytes = crypto.createHash('sha256').update(String(values.seed)).digest();
let prngState = seedBytes.readUInt32LE(0);
/** mulberry32 : nombre pseudo-aléatoire dans [0, 1), déterminé par la graine. */
function random() {
  prngState = (prngState + 0x6d2b79f5) >>> 0;
  let t = prngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (/** @type {number} */ min, /** @type {number} */ max) => min + Math.floor(random() * (max - min + 1));
const chance = (/** @type {number} */ p) => random() < p;
/** @template T @param {T[]} list @returns {T} */
const pick = (list) => list[Math.floor(random() * list.length)];
const digits = (/** @type {number} */ n) => Array.from({ length: n }, () => int(0, 9)).join('');
const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');

// ── Listes locales (tout est inventé) ──────────────────────────────────────────────────────────
const FIRST_F = ['Camille', 'Léa', 'Chloé', 'Manon', 'Inès', 'Zoé', 'Hélène', 'Noémie', 'Anaïs', 'Maëlle', 'Juliette',
  'Clémence', 'Élise', 'Margaux', 'Océane', 'Louise', 'Amélie', 'Bérénice', 'Gaëlle', 'Solène', 'Marie-Claire',
  'Anne-Sophie', 'Marie-Hélène', 'Lou', 'Agathe', 'Yasmine', 'Sarah', 'Nadia', 'Léonie', 'Rose', 'Céline', 'Aurélie'];
const FIRST_M = ['Lucas', 'Hugo', 'Théo', 'Nathan', 'Raphaël', 'Gaël', 'Noé', 'Mathéo', 'Jérôme', 'Benoît', 'Clément',
  'Étienne', 'Loïc', 'Maël', 'Jean-Baptiste', 'Pierre-Louis', 'Jean-François', 'Adrien', 'Bastien', 'Karim', 'Yanis',
  'Sébastien', 'François', 'Aurélien', 'Timothée', 'Malo', 'Sacha', 'Joël', 'Antoine', 'Grégoire'];
const LAST = ['Martin', 'Lefèvre', 'Bénard', 'Guérin', 'Le Goff', 'Le Gall', 'Ménard', 'Rousseau', 'Gauthier', 'Chevalier',
  'Hervé', 'Péron', 'Jégou', 'Tessier', 'Brochard', 'Allard', 'Baudry', 'Charpentier', 'Morvan', 'Kerjean',
  'Lefèvre-Durand', 'Martin-Leroy', 'Bonnet-Ribaud', 'Le Bihan-Morel', 'de La Pérouse', 'de Kervéguen', "d'Aubigné",
  'du Plessis', 'Du Mesnil', 'Le Roux', 'Garnier', 'Poirier', 'Leclerc', 'Lebreton', 'Haddad', 'Nguyen', 'Da Silva',
  'Coutant', 'Riou', 'Bourdais', 'Fleury', 'Cadiou', 'Prigent', 'Lucas', 'Masson', 'Vasseur', 'Pasquier'];
const CITIES = [['Nantes', '44000'], ['Nantes', '44100'], ['Nantes', '44300'], ['Rezé', '44400'], ['Saint-Herblain', '44800'],
  ['Orvault', '44700'], ['Vertou', '44120'], ['Carquefou', '44470'], ['Bouguenais', '44340'], ['La Chapelle-sur-Erdre', '44240'],
  ['Saint-Sébastien-sur-Loire', '44230'], ['Couëron', '44220'], ['Sainte-Luce-sur-Loire', '44980'], ['Basse-Goulaine', '44115'],
  ["Haute-Goulaine", '44115'], ['Indre', '44610'], ['Clisson', '44190'], ['Ancenis-Saint-Géréon', '44150']];
const STREETS = ['rue des Lilas', 'rue de la Paix', 'avenue des Tilleuls', 'boulevard des Mouettes', 'impasse des Hortensias',
  'allée des Peupliers', 'rue du Moulin', 'place de l\'Église', 'chemin des Vignes', 'rue des Écoles', 'rue Pasteur',
  'quai de la Fosse', 'rue des Marronniers', 'allée des Coquelicots', 'rue du Port', 'route de la Garenne'];
const OCCUPATIONS = ['Infirmière', 'Développeur', 'Enseignante', 'Boulanger', 'Comptable', 'Étudiant', 'Retraitée', 'Artisan menuisier',
  'Agent administratif', 'Commerciale', 'Aide-soignante', 'Chauffeur livreur', 'Architecte', 'Agricultrice', 'Cadre bancaire',
  'Musicien', 'Coiffeuse', 'Électricien', 'Pharmacienne', 'Sans emploi'];
const HOBBIES = ['Course à pied', 'Natation', 'Yoga', 'Football', 'Tennis', 'Randonnée', 'Jardinage', 'Vélo', 'Danse', 'Escalade',
  'Lecture', 'Musique', 'Rugby', 'Équitation', 'Voile', ''];
const SPORTY = new Set(['Course à pied', 'Natation', 'Football', 'Tennis', 'Vélo', 'Escalade', 'Rugby', 'Équitation', 'Voile', 'Danse']);
const DOCTORS = [['Florence', 'Aubertin', 'Médecin généraliste'], ['Olivier', 'Kerhervé', 'Médecin généraliste'],
  ['Nathalie', 'Prévost', 'Médecin généraliste'], ['Thierry', 'Laouénan', 'Médecin généraliste'],
  ['Sylvie', 'Courtois', 'Pédiatre'], ['Marc', 'Delaunay', 'Médecin du sport']];
const BANKS = ['Banque Fictive de l\'Ouest', 'Crédit Imaginaire', 'Caisse d\'Épargne Fictive', 'Banque Populaire d\'Exemple'];

const ANTECEDENTS = [
  ['Chirurgical', 'Appendicectomie'], ['Chirurgical', 'Arthroscopie du genou droit'], ['Chirurgical', 'Césarienne'],
  ['Traumatique', 'Entorse de la cheville gauche'], ['Traumatique', 'Fracture du poignet droit'], ['Traumatique', 'Accident de voiture, coup du lapin'],
  ['Traumatique', 'Chute dans les escaliers'], ['Médical', 'Asthme'], ['Médical', 'Migraines'], ['Médical', 'Hypertension artérielle traitée'],
  ['Médical', 'Reflux gastro-œsophagien'], ['Familial', 'Arthrose (mère)'], ['Familial', 'Scoliose (père)'],
  ['Gynécologique', 'Accouchement par voie basse'], ['Dentaire', 'Port d\'un appareil dentaire'], ['Ophtalmologique', 'Port de lunettes']
];
const PROFILES = [
  { id: 'adulte', name: 'Adulte', serviceLabel: 'Consultation adulte', amount: 60,
    reasons: ['Lombalgie', 'Cervicalgie', 'Dorsalgie', 'Céphalées de tension', 'Sciatalgie', 'Douleur d\'épaule', 'Bilan de prévention'] },
  { id: 'enfant', name: 'Enfant', serviceLabel: 'Consultation enfant', amount: 50,
    reasons: ['Suivi de croissance', 'Troubles du sommeil', 'Chute', 'Douleurs de croissance', 'Posture'] },
  { id: 'nourrisson', name: 'Nourrisson', serviceLabel: 'Consultation nourrisson', amount: 50,
    reasons: ['Torticolis', 'Coliques', 'Plagiocéphalie', 'Difficultés de succion', 'Bilan après la naissance'] },
  { id: 'sportif', name: 'Sportif', serviceLabel: 'Consultation sportif', amount: 65,
    reasons: ['Préparation de compétition', 'Récupération', 'Tendinopathie', 'Entorse', 'Douleur au genou'] },
  { id: 'grossesse', name: 'Femme enceinte', serviceLabel: 'Consultation adulte', amount: 60,
    reasons: ['Lombalgie de grossesse', 'Préparation à l\'accouchement', 'Reflux', 'Douleurs pubiennes'] }
];
const SECTIONS = {
  tests: ['Tests de mobilité rachidienne : restriction en flexion.', 'Palpation : tension des fascias thoraco-lombaires.',
    'Test de Lasègue négatif.', 'Mobilité cervicale limitée en rotation droite.', 'Bilan postural : bascule du bassin.'],
  treatments: ['Techniques myofasciales sur la chaîne postérieure.', 'Mobilisation douce des sacro-iliaques.',
    'Normalisation des cervicales hautes.', 'Travail diaphragmatique.', 'Techniques crâniennes douces.'],
  remarks: ['Conseils posturaux remis.', 'Revoir dans 6 semaines si besoin.', 'Exercices d\'étirement à faire chaque matin.',
    'Bonne évolution depuis la dernière séance.', 'Orienter vers le médecin traitant si la douleur persiste.']
};

// Numéros visiblement fictifs : plages réservées par l'Arcep aux œuvres de fiction, identifiants
// professionnels faits de zéros qui échouent à la clé de contrôle, IBAN à clé « 00 » (toujours invalide).
const fictionMobile = () => `06 39 98 ${pad(int(0, 99))} ${pad(int(0, 99))}`;
const fictionLandline = () => `02 61 91 ${pad(int(0, 99))} ${pad(int(0, 99))}`;
const fakeRpps = (/** @type {number} */ n) => `0000000000${n % 10 || 1}`;
const fakeAdeli = (/** @type {number} */ n) => `00000000${n % 10 || 1}`;
const fakeSiret = (/** @type {number} */ n) => `0000000000000${n % 10 || 1}`;
const fakeIban = (/** @type {number} */ n) => `FR00 0000 0000 0000 0000 0000 00${n % 10}`;
/** Adresse e-mail @example.com à partir d'un nom (sans accents ni espaces). */
const exampleEmail = (/** @type {string} */ ...parts) => `${parts.join('.')}`
  .normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9.]+/g, '') + '@example.com';
const strongPassword = () => `${crypto.randomBytes(12).toString('base64url')}-Aa1!`;

// Jour de génération : toutes les dates partent de là (minuit, heure locale).
const TODAY = new Date();
TODAY.setHours(0, 0, 0, 0);
const dayOffset = (/** @type {number} */ days) => { const d = new Date(TODAY); d.setDate(d.getDate() + days); return d; };
const isoDay = (/** @type {Date} */ d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const frDay = (/** @type {Date} */ d) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
const SLOT_HOURS = [9, 10, 11, 14, 15, 16, 17]; // 18 h : séries hebdomadaires

// ── Chargement du serveur et contrôles ─────────────────────────────────────────────────────────
process.env.OSTEOSOFT_SCRIPT_MODE = '1';
/** @type {any} */
let server;
let prepared;
try {
  server = await import('../index.mjs');
  prepared = await server.prepareDemoSeed({ reset: values.reset === true });
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
const http = await server.listenForScript();
const baseUrl = `http://127.0.0.1:${http.address().port}`;

/** Client de l'API (cookie de session et jeton CSRF), une instance par compte connecté. */
function createClient() {
  /** @type {Map<string, string>} */
  const jar = new Map();
  /** @param {string} method @param {string} path @param {any} [body] */
  async function call(method, path, body) {
    /** @type {Record<string, string>} */
    const headers = {};
    if (jar.size) headers.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (method !== 'GET' && jar.has('os_csrf')) headers['x-csrf-token'] = /** @type {string} */ (jar.get('os_csrf'));
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const index = pair.indexOf('=');
      if (index > 0) jar.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
    }
    const text = await response.text();
    /** @type {any} */
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (!response.ok) {
      // Seul le message de l'API est repris : jamais le corps envoyé (il peut contenir un mot de passe).
      throw new Error(`${method} ${path} → ${response.status} ${json?.message ?? json?.error ?? ''}`.trim());
    }
    return json;
  }
  return {
    get: (/** @type {string} */ path) => call('GET', path),
    post: (/** @type {string} */ path, /** @type {any} */ body) => call('POST', path, body),
    put: (/** @type {string} */ path, /** @type {any} */ body) => call('PUT', path, body),
    patch: (/** @type {string} */ path, /** @type {any} */ body) => call('PATCH', path, body),
    del: (/** @type {string} */ path) => call('DELETE', path)
  };
}

const counts = {
  users: 0, patients: 0, homonyms: 0, duplicates: 0, deceased: 0, familyLinks: 0, antecedents: 0, consultations: 0,
  appointments: 0, recurring: 0, cancelled: 0, absent: 0, invoices: 0, unpaid: 0, cancelledInvoices: 0, payments: 0,
  deposits: 0, contacts: 0, documents: 0
};
const step = (/** @type {string} */ label) => console.log(`… ${label}`);

try {
  const admin = createClient();
  await admin.post('/api/auth/login', { username: prepared.username, password: prepared.password });
  const officeId = prepared.officeId;

  // ── Comptes ────────────────────────────────────────────────────────────────────────────────
  step('comptes de démonstration');
  const PEOPLE = [
    { key: 'claire', firstName: 'Claire', lastName: 'Fontaine', role: 'practitioner', profileId: 'cabinet-member', delegation: 'super-admin', label: 'Ostéopathe (double authentification)', colorHex: '#3a68a8', totp: true },
    { key: 'hugo', firstName: 'Hugo', lastName: 'Lemaire', role: 'practitioner', profileId: 'cabinet-member', delegation: 'super-admin', label: 'Ostéopathe', colorHex: '#5d8f5a' },
    { key: 'ines', firstName: 'Inès', lastName: 'Benali', role: 'practitioner', profileId: 'cabinet-member', delegation: 'super-admin', label: 'Ostéopathe', colorHex: '#b0605a' },
    { key: 'sophie', firstName: 'Sophie', lastName: 'Morel', role: 'secretary', profileId: 'secretariat', label: 'Secrétariat' },
    { key: 'marc', firstName: 'Marc', lastName: 'Dubois', role: 'accountant', profileId: 'comptabilite', label: 'Comptabilité' },
    { key: 'lina', firstName: 'Lina', lastName: 'Perrot', role: 'assistant', profileId: 'assistant', label: 'Assistante' }
  ];
  /** @type {Array<{ label: string, username: string, password: string, totpSecret?: string }>} */
  const credentials = [{ label: 'Administration (super administrateur)', username: prepared.username, password: prepared.password }];
  /** @type {Record<string, { id: number, name: string, username: string, password: string }>} */
  const users = {};
  for (const [index, person] of PEOPLE.entries()) {
    const username = exampleEmail(person.firstName, person.lastName);
    const password = strongPassword();
    const practitioner = person.role === 'practitioner';
    const created = await admin.post('/api/users', {
      username, password, profileId: person.profileId, role: person.role, officeIds: [officeId],
      firstName: person.firstName, lastName: person.lastName, email: username, mobilePhone: fictionMobile(),
      colorHex: person.colorHex ?? '#7c8ba0',
      ...(practitioner ? {
        nameSuffixText: 'Ostéopathe D.O.', rppsCode: fakeRpps(index + 1), adeliCode: fakeAdeli(index + 1), siret: fakeSiret(index + 1),
        bankName: pick(BANKS), iban: fakeIban(index + 1)
      } : {})
    });
    users[person.key] = { id: Number(created.user.id), name: `${person.firstName} ${person.lastName}`, username, password };
    credentials.push({ label: person.label, username, password });
    counts.users += 1;
  }
  const practitioners = ['claire', 'hugo', 'ines'].map((key) => users[key]);

  // ── Cabinet : coordonnées, horaires, profils de consultation, tarifs, moyens de paiement ──────
  step('réglages du cabinet');
  const offices = await admin.get('/api/offices');
  const office = (offices.offices ?? offices).find((/** @type {any} */ o) => Number(o.id) === officeId);
  // Grille de l'agenda : séances d'une heure, aux heures pleines (mêmes créneaux que slot()).
  const weekday = [{ start: '09:00', end: '12:00' }, { start: '14:00', end: '19:00' }];
  await admin.put(`/api/offices/${officeId}`, {
    ...office,
    name: office.name,
    isActive: true,
    defaultSessionDurationMinutes: 60,
    addressLine1: '12 avenue des Tilleuls', addressLine2: 'Bâtiment B', postalCode: '44000', city: 'Nantes',
    phoneLandline: fictionLandline(), phoneMobile: fictionMobile(), email: 'contact@example.com', website: 'https://www.example.com',
    openingHours: { monday: weekday, tuesday: weekday, wednesday: weekday, thursday: weekday, friday: weekday,
      saturday: [{ start: '09:00', end: '12:30' }], sunday: [] },
    consultationProfiles: PROFILES.map(({ id, name, reasons, serviceLabel }) => ({ id, name, reasons, serviceLabel })),
    serviceTypes: [
      { label: 'Consultation adulte', amountHt: 60, vatRate: 0, isChild: false },
      { label: 'Consultation enfant', amountHt: 50, vatRate: 0, isChild: true },
      { label: 'Consultation nourrisson', amountHt: 50, vatRate: 0, isChild: true },
      { label: 'Consultation sportif', amountHt: 65, vatRate: 0, isChild: false }
    ],
    paymentMethods: [...(office.paymentMethods ?? []).map((/** @type {any} */ m) => ({ id: m.id, label: m.label, isActive: true })),
      { label: 'Virement', isActive: true }],
    officeUserDelegations: PEOPLE.filter((p) => p.delegation).map((p) => ({ userId: users[p.key].id, profileId: p.delegation }))
  });
  const context = await admin.get(`/api/consultation-context?officeId=${officeId}`);
  /** @type {string[]} */
  const methodLabels = (context.paymentMethods ?? []).map((/** @type {any} */ m) => String(m.label ?? m));
  const methodFor = (/** @type {RegExp} */ pattern) => methodLabels.find((label) => pattern.test(label.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase())) ?? methodLabels[0];
  const METHODS = { card: methodFor(/cb|carte/), cheque: methodFor(/cheq/), cash: methodFor(/espece/), transfer: methodFor(/virement/) };
  const agenda = await admin.get('/api/settings/agenda');
  const calendarId = (agenda.localCalendars ?? agenda.settings?.localCalendars ?? [])[0]?.id ?? null;

  // ── Répertoire ─────────────────────────────────────────────────────────────────────────────
  step('répertoire');
  const contactPeople = [...DOCTORS,
    ['Julien', 'Marchand', 'Kinésithérapeute'], ['Élodie', 'Rivière', 'Kinésithérapeute'], ['Pauline', 'Le Floch', 'Sage-femme'],
    ['Romain', 'Texier', 'Podologue'], ['Agnès', 'Valette', 'Chirurgienne-dentiste'], ['Cyril', 'Boisseau', 'Orthoptiste'],
    ['Mélanie', 'Quéré', 'Psychologue'], ['Denis', 'Arnoux', 'Rhumatologue']];
  for (const [firstName, lastName, role] of contactPeople) {
    const [city, postalCode] = pick(CITIES);
    await admin.post('/api/directory/contacts', {
      officeId, kind: 'person', firstName, lastName, role, email: exampleEmail(firstName, lastName),
      landlinePhone: fictionLandline(), mobilePhone: chance(0.5) ? fictionMobile() : '',
      address1: `${int(1, 90)} ${pick(STREETS)}`, postalCode, city, country: 'France'
    });
    counts.contacts += 1;
  }
  for (const [organization, role] of [['Centre d\'imagerie des Tilleuls', 'Radiologie'], ['Laboratoire d\'analyses de l\'Erdre', 'Biologie'],
    ['Clinique du Parc (fictive)', 'Clinique'], ['Mutuelle Exemple Santé', 'Complémentaire santé'], ['Club de rugby des Mouettes', 'Club sportif']]) {
    await admin.post('/api/directory/contacts', { officeId, kind: 'company', organization, role, email: exampleEmail(organization.split(' ')[0], 'contact'), landlinePhone: fictionLandline(), city: 'Nantes', postalCode: '44000', country: 'France' });
    counts.contacts += 1;
  }

  // ── Patients ───────────────────────────────────────────────────────────────────────────────
  step(`${PATIENT_COUNT} patients`);
  /** @type {Array<any>} */
  const patients = [];
  const birthFor = (/** @type {number} */ age) => { const d = dayOffset(-Math.round(age * 365.25) - int(0, 364)); return isoDay(d); };
  const adultAge = () => int(18, 88);
  for (let i = 0; i < PATIENT_COUNT; i += 1) {
    const roll = random();
    const adults = patients.filter((p) => !p.child && !p.deceased && p.age >= 25 && p.age <= 55);
    /** @type {any} */
    let p;
    if (roll < 0.1 && adults.length > 3) {
      // Enfant d'un patient du cabinet : même nom, lien de parenté.
      const parent = pick(adults);
      const sex = chance(0.5) ? 'Femme' : 'Homme';
      const age = chance(0.3) ? int(0, 1) : int(2, 16);
      p = { sex, firstName: pick(sex === 'Femme' ? FIRST_F : FIRST_M), lastName: parent.lastName, age, child: true, parent,
        city: parent.city, postalCode: parent.postalCode, address1: parent.address1 };
    } else if (roll < 0.12 && patients.length > 20) {
      // Homonyme : même prénom et même nom qu'un autre patient, autre date de naissance.
      const other = pick(patients.filter((x) => !x.child));
      p = { ...pickPerson(other.sex), firstName: other.firstName, lastName: other.lastName, sex: other.sex, homonym: true };
      counts.homonyms += 1;
    } else if (roll < 0.135 && patients.length > 20) {
      // Vrai doublon : même personne saisie deux fois, avec une variante d'écriture du nom.
      const other = pick(patients.filter((x) => !x.child && !x.duplicateOf && !x.deceased));
      const variant = other.lastName.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase() === other.lastName.toUpperCase()
        ? `${other.lastName}e` : other.lastName.normalize('NFD').replace(/[̀-ͯ]/g, '');
      p = { ...other, lastName: variant, birthDate: other.birthDate, duplicateOf: other, mobilePhone: fictionMobile(), id: undefined, consultations: undefined };
      counts.duplicates += 1;
    } else {
      p = pickPerson(chance(0.55) ? 'Femme' : 'Homme');
    }
    p.birthDate ??= birthFor(p.age);
    p.deceased = !p.child && !p.duplicateOf && p.age >= 60 && chance(0.06);
    if (p.deceased) counts.deceased += 1;
    const antecedents = Array.from({ length: p.child ? int(0, 1) : int(0, 4) }, () => {
      const [category, description] = pick(ANTECEDENTS);
      const year = TODAY.getFullYear() - int(1, Math.max(2, p.age));
      const precise = chance(0.4);
      return { category, description, date: precise ? `${pad(int(1, 28))}/${pad(int(1, 12))}/${year}` : String(year),
        datePrecision: precise ? 'date' : 'year', important: chance(0.15) };
    });
    counts.antecedents += antecedents.length;
    const doctor = p.child && chance(0.6) ? DOCTORS[4] : pick(DOCTORS.slice(0, 4));
    const created = await admin.post('/api/patients', {
      sex: p.sex, firstName: p.firstName, lastName: p.lastName, birthDate: p.birthDate, consentSigned: chance(0.96),
      mobilePhone: p.child ? '' : (p.mobilePhone ?? fictionMobile()), landlinePhone: chance(0.2) ? fictionLandline() : '',
      email: p.child ? '' : exampleEmail(p.firstName, p.lastName, String(i)),
      address1: p.city ? p.address1 : '', postalCode: p.city ? p.postalCode : '', city: p.city ?? '', country: 'France',
      maritalStatus: p.child ? 'Celibataire' : pick(['Celibataire', 'Marie(e)', 'Pacse(e)', 'Divorce(e)', 'Veuf(ve)', 'Non renseigne']),
      childrenCount: p.child ? 0 : int(0, 4), occupationOrSchool: p.child ? (p.age >= 3 ? 'École' : 'Crèche') : pick(OCCUPATIONS),
      hobbies: p.hobby, manualPreference: chance(0.1) ? 'Gaucher' : 'Droitier', primaryDoctor: `Dr ${doctor[0]} ${doctor[1]}`,
      referredBy: chance(0.2) ? pick(['Bouche-à-oreille', 'Médecin traitant', 'Internet', 'Club sportif']) : '',
      generalRemarks: chance(0.15) ? 'Préfère les rendez-vous en fin de journée.' : '',
      isDeceased: p.deceased,
      medicalHistory: antecedents.length ? JSON.stringify(antecedents) : '',
      relatedPatients: p.child ? [{ id: p.parent.id, relation: p.parent.sex === 'Femme' ? 'Mère' : 'Père' }] : []
    });
    p.id = Number(created.patient.id);
    p.practitioner = p.duplicateOf?.practitioner ?? pick(practitioners);
    if (p.child) counts.familyLinks += 1;
    patients.push(p);
    counts.patients += 1;
  }

  /** @param {string} sex */
  function pickPerson(sex) {
    const [city, postalCode] = chance(0.04) ? [null, null] : pick(CITIES);
    const hobby = pick(HOBBIES);
    return { sex, firstName: pick(sex === 'Femme' ? FIRST_F : FIRST_M), lastName: pick(LAST), age: adultAge(), hobby,
      city, postalCode, address1: `${int(1, 120)}${chance(0.1) ? ' bis' : ''} ${pick(STREETS)}` };
  }

  // ── Séances, rendez-vous, factures sur trois ans ───────────────────────────────────────────
  step('consultations, rendez-vous et factures');
  /** @type {Set<string>} */
  const busy = new Set();
  /** Créneau libre du praticien : jour ouvré (samedi matin compris), heure pleine. */
  function slot(/** @type {any} */ practitioner, /** @type {number} */ fromDay, /** @type {number} */ toDay) {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const day = dayOffset(int(fromDay, toDay));
      const dow = day.getDay();
      if (dow === 0) continue;
      const hour = dow === 6 ? pick([9, 10, 11]) : pick(SLOT_HOURS);
      const key = `${practitioner.id}|${isoDay(day)}|${hour}`;
      if (busy.has(key)) continue;
      busy.add(key);
      day.setHours(hour, 0, 0, 0);
      return day;
    }
    return null;
  }
  /** @type {Array<{ id: number, method: string, paidAt: string }>} */
  const paidInvoices = [];
  const html = (/** @type {string[]} */ lines) => `<p>${pick(lines)} ${pick(lines)}</p>`;

  for (const p of patients) {
    const count = p.duplicateOf ? 1 : (p.homonym ? int(1, 2) : int(1, chance(0.2) ? 9 : 4));
    // Un patient décédé n'a de séances que dans les deux premières années.
    const lastDay = p.deceased ? -400 : -1;
    // Jamais avant la naissance : un nourrisson n'a de séances que depuis ses premiers jours.
    const bornDaysAgo = Math.floor((TODAY.getTime() - new Date(`${p.birthDate}T00:00:00`).getTime()) / 86400000);
    const firstDay = Math.min(lastDay, Math.max(-1095, 10 - bornDaysAgo));
    for (let c = 0; c < count; c += 1) {
      const at = slot(p.practitioner, firstDay, lastDay);
      if (!at) continue;
      const ageAt = p.age - Math.max(0, Math.round((TODAY.getTime() - at.getTime()) / 31557600000));
      const profile = ageAt < 2 ? PROFILES[2] : ageAt < 16 ? PROFILES[1]
        : (SPORTY.has(p.hobby) && chance(0.6)) ? PROFILES[3]
          : (p.sex === 'Femme' && ageAt >= 22 && ageAt <= 40 && chance(0.08)) ? PROFILES[4] : PROFILES[0];
      const reason = pick(profile.reasons);
      const consultation = await admin.post(`/api/patients/${p.id}/consultations`, {
        startedAt: at.toISOString(), practitioner: p.practitioner.name, officeId, profile: profile.name,
        title: c === 0 ? `Premier bilan : ${reason.toLowerCase()}` : `Suivi : ${reason.toLowerCase()}`,
        important: chance(0.05), evaBefore: int(3, 8), evaAfter: int(0, 4),
        heightCm: ageAt < 16 ? null : (chance(0.3) ? int(150, 195) : null), weightKg: ageAt < 16 ? null : (chance(0.3) ? int(48, 105) : null),
        reasonItems: [{ label: reason, value: `Depuis ${int(2, 30)} jours, ${pick(['après un effort', 'au réveil', 'sans cause identifiée', 'après une longue route'])}.`, important: false }],
        motifMainHtml: `<p>${reason}.</p>`, testsHtml: html(SECTIONS.tests), treatmentsHtml: html(SECTIONS.treatments), remarksHtml: html(SECTIONS.remarks)
      });
      const consultationId = Number(consultation.consultation.id);
      counts.consultations += 1;
      await admin.post('/api/appointments', {
        patientId: p.id, practitioner: p.practitioner.name, startsAt: at.toISOString(), reason, status: 'Termine',
        consultationId, localCalendarId: calendarId, officeId
      });
      counts.appointments += 1;

      // Facturation : la plupart réglées, quelques impayées, quelques séances offertes ou pas encore facturées.
      const daysAgo = Math.round((TODAY.getTime() - at.getTime()) / 86400000);
      if (chance(0.04)) {
        await admin.put(`/api/consultations/${consultationId}/billable`, { notBillable: true });
        continue;
      }
      if (daysAgo < 10 && chance(0.4)) continue;
      const amountCents = profile.amount * 100;
      const lineItems = [{ label: profile.serviceLabel, quantity: 1, unitAmountHtCents: amountCents, vatRate: 0, displayOrder: 0 }];
      if (chance(0.012)) {
        // Facture annulée (erreur de tarif) puis refaite : le logiciel n'a pas d'avoir à part.
        const wrong = await admin.post('/api/billing/invoices', { patientId: p.id, consultationId, officeId, amountCents: amountCents + 1000,
          issuedAt: at.toISOString(), currency: 'EUR', lineItems: [{ ...lineItems[0], unitAmountHtCents: amountCents + 1000 }], payments: [] });
        await admin.del(`/api/billing/invoices/${wrong.invoiceId}`);
        counts.invoices += 1;
        counts.cancelledInvoices += 1;
      }
      const unpaid = chance(daysAgo < 60 ? 0.12 : 0.015);
      const partial = !unpaid && chance(0.01);
      const kind = pick(['card', 'card', 'card', 'cheque', 'cheque', 'cash', 'transfer']);
      const method = METHODS[/** @type {'card'} */ (kind)];
      const paidAt = new Date(at.getTime() + (kind === 'transfer' ? int(1, 5) * 86400000 : 0)).toISOString();
      const payment = { amountCents: partial ? amountCents / 2 : amountCents, paidAt, currency: 'EUR', paymentMethod: method,
        ...(kind === 'cheque' ? { bankName: pick(BANKS), chequeNumber: digits(7) } : {}) };
      const invoice = await admin.post('/api/billing/invoices', {
        patientId: p.id, consultationId, officeId, amountCents, issuedAt: at.toISOString(), currency: 'EUR', lineItems,
        ...(unpaid ? { payments: [] } : { paymentMethod: method, payments: [payment] })
      });
      counts.invoices += 1;
      if (unpaid) counts.unpaid += 1;
      else {
        counts.payments += 1;
        if (!partial && (kind === 'cheque' || kind === 'cash')) paidInvoices.push({ id: Number(invoice.invoiceId), method: kind, paidAt });
      }
    }
  }

  // Rendez-vous annulés, absences, rendez-vous à venir.
  step('rendez-vous à venir, annulés et absences');
  const alive = patients.filter((p) => !p.deceased && !p.duplicateOf);
  const appointment = async (/** @type {any} */ p, /** @type {Date} */ at, /** @type {string} */ reason, /** @type {string} */ status) => {
    const created = await admin.post('/api/appointments', {
      patientId: p.id, practitioner: p.practitioner.name, startsAt: at.toISOString(), reason, status, localCalendarId: calendarId, officeId
    });
    counts.appointments += 1;
    return Number(created.appointment.id);
  };
  for (let i = 0; i < Math.round(PATIENT_COUNT * 0.08); i += 1) {
    const p = pick(alive);
    const at = slot(p.practitioner, -700, -1);
    if (!at) continue;
    const id = await appointment(p, at, 'Suivi', 'A confirmer');
    const absent = chance(0.45);
    await admin.patch(`/api/appointments/${id}/cancel`, { reason: absent ? 'absence' : pick(['patient', 'praticien', 'maladie']) });
    if (absent) counts.absent += 1; else counts.cancelled += 1;
  }
  // La journée en cours est remplie : c'est le premier écran montré.
  for (const practitioner of practitioners) {
    for (let i = 0; i < 4; i += 1) {
      const p = pick(alive.filter((x) => x.practitioner === practitioner));
      const at = p && slot(practitioner, 0, 0);
      if (at) await appointment(p, at, pick(PROFILES[0].reasons), 'A confirmer');
    }
  }
  for (let i = 0; i < Math.round(PATIENT_COUNT * 0.35); i += 1) {
    const p = pick(alive);
    const at = slot(p.practitioner, 1, 56);
    if (!at) continue;
    const id = await appointment(p, at, pick(PROFILES[0].reasons), chance(0.7) ? 'A confirmer' : 'En attente');
    if (chance(0.06)) {
      await admin.patch(`/api/appointments/${id}/cancel`, { reason: 'patient' });
      counts.cancelled += 1;
    }
  }
  // Séries hebdomadaires (l'agenda n'a pas de récurrence automatique : une série = un rendez-vous par semaine).
  for (const p of alive.filter((x) => !x.child).slice(0, 3)) {
    const start = int(-14, -7);
    for (let week = 0; week < 6; week += 1) {
      const day = dayOffset(start + week * 7);
      if (day.getDay() === 0) day.setDate(day.getDate() + 1);
      day.setHours(18, 0, 0, 0);
      busy.add(`${p.practitioner.id}|${isoDay(day)}|18`);
      await appointment(p, day, `Rééducation, série hebdomadaire (${week + 1}/6)`, day < TODAY ? 'Termine' : 'A confirmer');
      counts.recurring += 1;
    }
  }

  // ── Remises en banque : chèques et espèces de chaque mois écoulé ─────────────────────────────
  step('remises en banque');
  /** @type {Map<string, number[]>} */
  const byMonth = new Map();
  const currentMonth = isoDay(TODAY).slice(0, 7);
  for (const invoice of paidInvoices) {
    const month = invoice.paidAt.slice(0, 7);
    if (month >= currentMonth) continue;
    const key = `${invoice.method}|${month}`;
    byMonth.set(key, [...(byMonth.get(key) ?? []), invoice.id]);
  }
  for (const [key, ids] of [...byMonth].sort(([a], [b]) => a.localeCompare(b))) {
    const [method, month] = key.split('|');
    const [year, monthNumber] = month.split('-').map(Number);
    const occurredAt = new Date(Math.min(new Date(year, monthNumber, 3, 12).getTime(), Date.now())).toISOString();
    await admin.post('/api/billing/deposits', {
      type: method === 'cheque' ? 'cheque' : 'especes', officeId, occurredAt, ownerUserId: users.claire.id, currency: 'EUR',
      operationIds: ids.map((id) => `invoice:${id}`)
    });
    counts.deposits += 1;
  }

  // ── Documents patients (petits fichiers) ───────────────────────────────────────────────────
  step('documents');
  const pdf = (/** @type {string} */ title) => Buffer.from(
    `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n`
    + `3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n`
    + `4 0 obj<</Length ${title.length + 34}>>stream\nBT /F1 10 Tf 10 50 Td (${title}) Tj ET\nendstream endobj\n`
    + `5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n`);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  for (const p of alive.filter(() => chance(0.1))) {
    const asImage = chance(0.3);
    const content = asImage ? png : pdf('Compte rendu fictif - donnees de demonstration');
    await admin.post(`/api/patients/${p.id}/documents`, {
      fileName: asImage ? 'photo-posture.png' : 'compte-rendu-imagerie.pdf', contentBase64: content.toString('base64'),
      sizeBytes: content.length, title: asImage ? 'Photo de posture (fictive)' : 'Compte rendu d\'imagerie (fictif)',
      comment: 'Document de démonstration', officeId, documentType: 'document'
    });
    counts.documents += 1;
  }

  // ── Double authentification d'un compte ────────────────────────────────────────────────────
  step('double authentification');
  const claire = createClient();
  await claire.post('/api/auth/login', { username: users.claire.username, password: users.claire.password });
  const enrollment = await claire.post('/api/profile/mfa/totp/start', { password: users.claire.password });
  const totp = new OTPAuth.TOTP({ algorithm: 'SHA1', digits: 6, period: 30, secret: OTPAuth.Secret.fromBase32(enrollment.secret) });
  await claire.post('/api/profile/mfa/totp/confirm', { code: totp.generate() });
  const claireCredentials = credentials.find((c) => c.username === users.claire.username);
  if (claireCredentials) claireCredentials.totpSecret = enrollment.secret;

  // ── Compte rendu : une seule fois, sur la sortie standard ───────────────────────────────────
  const fingerprint = crypto.createHash('sha256')
    .update(JSON.stringify(patients.map((p) => [p.firstName, p.lastName, p.birthDate, p.city ?? '', p.deceased])))
    .update(JSON.stringify(counts)).digest('hex').slice(0, 16);
  console.log('');
  console.log(`Instance de démonstration prête (graine « ${values.seed} », empreinte ${fingerprint}).`);
  console.log('');
  console.log('Comptes de démonstration (mots de passe affichés une seule fois, notez-les maintenant) :');
  for (const entry of credentials) {
    console.log(`  - ${entry.label}`);
    console.log(`      identifiant : ${entry.username}`);
    console.log(`      mot de passe : ${entry.password}`);
    if (entry.totpSecret) console.log(`      clé TOTP (à saisir dans une application d'authentification) : ${entry.totpSecret}`);
  }
  console.log('');
  console.log('Volumes créés :');
  console.log(`  ${counts.users + 1} comptes, ${counts.patients} patients (dont ${counts.homonyms} homonymes, ${counts.duplicates} doublons à fusionner, `
    + `${counts.deceased} décédés, ${counts.familyLinks} liens de parenté), ${counts.antecedents} antécédents`);
  console.log(`  ${counts.consultations} consultations, ${counts.appointments} rendez-vous (dont ${counts.recurring} en séries hebdomadaires, `
    + `${counts.cancelled} annulés, ${counts.absent} absences)`);
  console.log(`  ${counts.invoices} factures (dont ${counts.unpaid} impayées, ${counts.cancelledInvoices} annulées et refaites), `
    + `${counts.payments} règlements, ${counts.deposits} remises en banque`);
  console.log(`  ${counts.contacts} contacts au répertoire, ${counts.documents} documents patients`);
  console.log('');
  console.log('Aucun e-mail ne part d\'une instance de démonstration : les envois sont simulés et journalisés.');
} catch (error) {
  http.close();
  fail(`${error instanceof Error ? error.message : String(error)}\nLa génération s'est arrêtée en cours : relancez avec --reset pour repartir de zéro.`);
}
http.close();
process.exit(0);
