import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, setupCleanInstance, openTestDb, decryptField } from './helpers/harness.mjs';
import {
  PATIENT_IMPORT_COLUMNS,
  detectCsvDelimiter,
  normalizeImportedDate,
  normalizeImportedMaritalStatusValue,
  parseImportedAntecedents
} from '../lib/patient-csv-import.mjs';

test('lecture des valeurs saisies à la française', () => {
  assert.equal(normalizeImportedDate('14/05/1990'), '1990-05-14');
  assert.equal(normalizeImportedDate('1990-05-14'), '1990-05-14');
  assert.equal(normalizeImportedDate(''), '');
  assert.equal(normalizeImportedDate('31/02/1990'), null);
  assert.equal(normalizeImportedMaritalStatusValue('Marié'), 'Marie(e)');
  assert.equal(normalizeImportedMaritalStatusValue('PACSÉE'), 'Pacse(e)');
  assert.equal(detectCsvDelimiter('Nom;Prénom;Ville, pays\nx;y;z'), ';');
  assert.equal(detectCsvDelimiter('Nom,Prénom\nx,y'), ',');

  const { medicalHistory, unparsed } = parseImportedAntecedents('2019, Chirurgical, Appendicectomie, sans suite\n3/2023, Traumatique, Entorse\nAllergie aux pollens');
  assert.deepEqual(JSON.parse(medicalHistory).map((a) => [a.date, a.datePrecision, a.category, a.description]), [
    ['2019', 'year', 'Chirurgical', 'Appendicectomie, sans suite'],
    ['03/2023', 'month', 'Traumatique', 'Entorse']
  ]);
  assert.deepEqual(unparsed, ['Allergie aux pollens']);
});

let server;
let client;
let officeId;

before(async () => {
  server = await startTestServer();
  const s = await setupCleanInstance(server.baseUrl);
  client = s.client;
  officeId = s.officeId;
});

after(async () => {
  await server?.stop();
});

test('modèle CSV patients : tous les champs de la fiche, puis import du modèle rempli', async () => {
  const template = await client.getBinary('/api/data-management/import-template?format=csv&dataset=patients');
  assert.equal(template.status, 200);
  const headerLine = template.buffer.toString('utf8').replace(/^﻿/, '').split('\n')[0];
  assert.deepEqual(headerLine.split(';'), PATIENT_IMPORT_COLUMNS.map((c) => c.label));

  const values = {
    Nom: 'Martin', 'Prénom': 'Camille', Sexe: 'F', 'Date de naissance': '14/05/1990',
    'Téléphone portable': '0611223344', 'Adresse e-mail': 'camille.martin@example.com', Ville: 'Nantes',
    'Statut marital': 'pacsée', "Nombre d'enfants": '2', Mutuelle: 'Mutuelle des Lilas',
    'Médecin traitant': 'Dr Paul Leroy', 'Préférence manuelle': 'gaucher',
    'Antécédents': '"2019, Chirurgical, Appendicectomie\nAllergie aux pollens"',
    'Décédé': 'non', 'Consentement RGPD signé': 'oui'
  };
  const second = { Nom: 'Durand', 'Prénom': 'Louis', 'Date de naissance': '' };
  const late = { Nom: 'Petit', 'Prénom': 'Jules', 'Date de naissance': '32/01/2000' };
  const line = (/** @type {Record<string,string>} */ row) => PATIENT_IMPORT_COLUMNS.map((c) => row[c.label] ?? '').join(';');
  const csv = `${headerLine}\n${line(values)}\n${line(second)}\n${line(late)}\n`;

  const imported = await client.post('/api/data-management/import', {
    officeId, format: 'csv', dataset: 'patients', fileName: 'patients.csv',
    contentBase64: Buffer.from(csv, 'utf8').toString('base64')
  });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  assert.equal(imported.body.importedPatients, 2);
  assert.match(imported.body.errors[0].message, /Date de naissance illisible/);

  const db = openTestDb(server);
  const rows = db.prepare('SELECT id, cipher_full_name, consent_signed FROM patients').all();
  db.close();
  const byName = (/** @type {string} */ name) => rows.find((r) => decryptField(server.dataKey, r.cipher_full_name).startsWith(name));
  assert.equal(byName('Durand').consent_signed, 0, 'consentement jamais supposé');

  const { body } = await client.get(`/api/patients/${byName('Martin').id}`);
  const p = body.patient;
  assert.equal(p.sex, 'Femme');
  assert.equal(p.birthDate, '1990-05-14');
  assert.equal(p.maritalStatus, 'Pacse(e)');
  assert.equal(p.childrenCount, 2);
  assert.equal(p.insuranceNumber, 'Mutuelle des Lilas');
  assert.equal(p.manualPreference, 'Gaucher');
  assert.equal(p.consentSigned, true);
  assert.equal(JSON.parse(p.medicalHistory)[0].category, 'Chirurgical');
  assert.match(p.generalRemarks, /Antécédents : Allergie aux pollens/);
});
