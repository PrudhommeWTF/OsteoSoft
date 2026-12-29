import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createPatientSearch, parsePatientSearchFilters } from '../lib/patient-search.mjs';

// Données fictives ; « chiffrement » identité pour le test.
function setup() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE invoices (id INTEGER PRIMARY KEY, patient_id INTEGER, invoice_number TEXT, status TEXT, consultation_id INTEGER);
    CREATE TABLE consultations (id INTEGER PRIMARY KEY, patient_id INTEGER, user_id INTEGER, started_at TEXT, title TEXT, not_billable INTEGER DEFAULT 0);
    CREATE TABLE consultation_reason_items (consultation_id INTEGER, label TEXT, value TEXT);
    CREATE TABLE appointments (patient_id INTEGER, status TEXT, office_id INTEGER, attendance_detail TEXT, starts_at TEXT, consultation_id INTEGER);
    CREATE TABLE patient_antecedents (patient_id INTEGER, category TEXT, description TEXT);
    INSERT INTO consultations VALUES (1, 1, 7, '2024-03-10T10:00:00Z', 'Lombalgie aiguë', 0), (2, 2, 8, '2025-01-05T10:00:00Z', 'Suivi', 1);
    INSERT INTO invoices VALUES (1, 1, '2024-000123', 'payee', 1);
    INSERT INTO consultation_reason_items VALUES (2, 'Cervicalgie', 'depuis une chute');
    INSERT INTO appointments VALUES (2, 'Absent', 1, NULL, '2025-02-01T10:00:00Z', NULL), (1, 'Absent', 1, 'excused', '2025-02-01T10:00:00Z', NULL);
    INSERT INTO patient_antecedents VALUES (1, 'Chirurgie', 'Appendicectomie');
  `);
  return { db, search: createPatientSearch(db, (v) => v) };
}

const camille = {
  id: 1, fullName: 'MARTIN Camille', phone: '06 12 34 56 78', sex: 'F', birthDate: '1990-05-04', age: 36, maritalStatus: 'Non renseigne',
  notes: { city: 'Saint-Étienne', postalCode: '42000', primaryDoctor: 'Dr Roux', occupationOrSchool: 'Infirmière', maritalStatus: 'Marie(e)', isDeceased: false }
};
const louis = {
  id: 2, fullName: 'DURAND Louis', phone: 'Non renseigne', sex: 'M', birthDate: null, age: null, maritalStatus: 'Celibataire',
  notes: { city: 'Lyon', mobilePhone: '07 00 00 00 01', isDeceased: true }
};
const run = (query, officeIds = null) => {
  const { search } = setup();
  const f = parsePatientSearchFilters(query);
  const ids = search.prefilter(f, officeIds);
  return [camille, louis].filter((p) => (!ids || ids.has(p.id)) && search.matches(f, p)).map((p) => p.id);
};

test('sans critère, ou avec les réglages par défaut, il n y a pas de recherche avancée', () => {
  assert.equal(parsePatientSearchFilters({}), null);
  assert.equal(parsePatientSearchFilters({ sexe: 'F,M,N', ageMin: '0', ageMax: '120', telephone: 'abc' }), null);
});

test('critères de la fiche : sexe, âge, naissance, nom, ville, médecin, téléphone, statut, décès', () => {
  assert.deepEqual(run({ sexe: 'F' }), [1]);
  assert.deepEqual(run({ sexe: 'M,N' }), [2]);
  assert.deepEqual(run({ ageMin: '30', ageMax: '40' }), [1], 'âge inconnu écarté');
  assert.deepEqual(run({ naissance: '1990-05-04' }), [1]);
  assert.deepEqual(run({ nom: 'martin' }), [1]);
  assert.deepEqual(run({ prenom: 'louis' }), [2]);
  assert.deepEqual(run({ ville: 'saint etienne' }), [1], 'sans accents');
  assert.deepEqual(run({ cp: '42' }), [1]);
  assert.deepEqual(run({ medecin: 'roux', profession: 'infirm' }), [1]);
  assert.deepEqual(run({ telephone: '0700' }), [2], 'portable des notes');
  assert.deepEqual(run({ statut: 'Marie(e)' }), [1], 'statut des notes avant la colonne');
  assert.deepEqual(run({ decede: '1' }), [2]);
});

test('critères des séances, factures et rendez-vous', () => {
  assert.deepEqual(run({ facture: '000123' }), [1]);
  assert.deepEqual(run({ facture: '%' }), [], 'joker échappé');
  assert.deepEqual(run({ praticien: '8' }), [2]);
  assert.deepEqual(run({ consultDu: '2024-01-01', consultAu: '2024-12-31' }), [1]);
  assert.deepEqual(run({ praticien: '7', consultDu: '2025-01-01' }), [], 'même séance pour les deux critères');
  assert.deepEqual(run({ absent: '1' }), [1, 2]);
  assert.deepEqual(run({ nonExcuse: '1' }), [2]);
  assert.deepEqual(run({ absent: '1' }, [2]), [], 'absences d\'un autre cabinet');
  assert.deepEqual(run({ impaye: '1' }), [], 'facture réglée, séance gratuite');
  assert.deepEqual(run({ antecedent: 'appendic' }), [1]);
  assert.deepEqual(run({ motif: 'lombalgie' }), [1], 'titre de séance');
  assert.deepEqual(run({ motif: 'chute' }), [2], 'précision du motif coché');
});
