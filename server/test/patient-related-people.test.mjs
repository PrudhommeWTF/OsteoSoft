// Liens de parenté par numéro de fiche : le lien saisi est gardé, la fiche du proche reçoit le
// lien en retour, un renommage ne casse rien et deux homonymes ne se mélangent pas. Les liens
// d'avant, écrits en texte, sont repris quand le nom désigne une seule fiche du cabinet.
// Données entièrement fictives.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestServer, setupCleanInstance } from './helpers/harness.mjs';
import { createPatientRelations } from '../lib/patient-relations.mjs';

let server;
let admin;
let officeId;

const detail = async (id) => {
  const body = (await admin.get(`/api/patients/${id}`)).body;
  return body.patient ?? body;
};
const links = async (id) => (await detail(id)).relatedPatients.map(({ id: relatedId, fullName, relation }) => ({ id: relatedId, fullName, relation }));
const create = async (lastName, firstName, extra = {}) => {
  const r = await admin.post('/api/patients', { sex: 'Femme', lastName, firstName, consentSigned: true, ...extra });
  assert.equal(r.status, 201, r.raw?.slice(0, 200));
  return r.body.patient.id;
};
const update = async (id, body) => assert.ok((await admin.put(`/api/patients/${id}`, body)).status < 300);

before(async () => {
  server = await startTestServer();
  ({ client: admin, officeId } = await setupCleanInstance(server.baseUrl));
});
after(async () => { await server?.stop(); });

test('reprise des liens écrits en texte : un nom, une seule fiche du cabinet', () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE patients (id INTEGER PRIMARY KEY, office_id INTEGER, cipher_full_name TEXT, cipher_medical_notes TEXT,
    sex TEXT, birth_date TEXT, is_deleted INTEGER NOT NULL DEFAULT 0, updated_at TEXT)`);
  const add = db.prepare('INSERT INTO patients (id, office_id, cipher_full_name, cipher_medical_notes) VALUES (?, ?, ?, ?)');
  add.run(1, 1, 'PARENTE Alice', JSON.stringify({ city: 'Nantes', relatedPeople: 'PARENTE Bruno (fils), INCONNU Zoé, DOUBLE Lou' }));
  add.run(2, 1, 'PARENTE Bruno', JSON.stringify({ relatedPeople: 'parente  alice (mère)' }));
  add.run(3, 1, 'DOUBLE Lou', '{}');
  add.run(4, 1, 'DOUBLE Lou', '{}');
  add.run(5, 2, 'PARENTE Bruno', '{}'); // homonyme dans un autre cabinet : ne gêne pas
  const identity = (/** @type {string} */ value) => value;
  const relations = createPatientRelations(db, { encryptSensitiveField: identity, decryptSensitiveField: identity });
  const notesOf = (id) => JSON.parse(db.prepare('SELECT cipher_medical_notes FROM patients WHERE id = ?').get(id).cipher_medical_notes);

  assert.deepEqual(relations.linkTextEntries(), { linked: 2, kept: 2 });
  assert.deepEqual(relations.list(1).map(({ id, relation }) => ({ id, relation })), [{ id: 2, relation: 'fils' }]);
  assert.deepEqual(relations.list(2).map(({ id, relation }) => ({ id, relation })), [{ id: 1, relation: 'mère' }]);
  // Personne sans fiche et homonymes : laissés en texte, le reste de la fiche intact.
  assert.deepEqual(notesOf(1), { city: 'Nantes', relatedPeople: 'INCONNU Zoé, DOUBLE Lou' });
  assert.equal(notesOf(2).relatedPeople, '');
  // Rejouée (restauration d'une sauvegarde), la reprise ne change plus rien.
  assert.deepEqual(relations.linkTextEntries(), { linked: 0, kept: 2 });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM patient_relations').get().n, 2);
});

test('lien par fiche : gardé, renvoyé au proche, insensible au renommage et aux homonymes', async () => {
  const mother = await create('PARENTE', 'Alice');
  const son = await create('PARENTE', 'Bruno', { relatedPatients: [{ id: mother, relation: 'mère' }] });
  assert.deepEqual(await links(son), [{ id: mother, fullName: 'PARENTE Alice', relation: 'mère' }]);
  assert.deepEqual(await links(mother), [{ id: son, fullName: 'PARENTE Bruno', relation: '' }], 'lien en retour, sans deviner « fils »');

  // Deux homonymes : seul celui choisi est lié.
  const lou1 = await create('HOMONYME', 'Lou');
  const lou2 = await create('HOMONYME', 'Lou');
  await update(son, { relatedPatients: [{ id: mother, relation: 'mère' }, { id: lou2, relation: 'cousine' }] });
  assert.deepEqual(await links(lou1), []);
  assert.deepEqual((await links(lou2)).map((person) => person.id), [son]);

  // Renommer la mère : son fils voit le nouveau nom, lien compris.
  await update(mother, { lastName: 'NOUVEAU', firstName: 'Alice' });
  assert.deepEqual((await links(son)).find((person) => person.id === mother), { id: mother, fullName: 'NOUVEAU Alice', relation: 'mère' });

  // Préciser le lien en retour ne touche pas l'autre sens.
  await update(mother, { relatedPatients: [{ id: son, relation: 'fils' }] });
  assert.equal((await links(mother))[0].relation, 'fils');
  assert.equal((await links(son)).find((person) => person.id === mother).relation, 'mère');

  // Retirer un proche retire aussi le lien en retour.
  await update(son, { relatedPatients: [] });
  assert.deepEqual(await links(mother), []);
  assert.deepEqual(await links(lou2), []);

  // Ancien client qui envoie encore du texte : relié s'il n'y a qu'une fiche, gardé en texte sinon.
  const sister = await create('PARENTE', 'Chloé', { relatedPeople: 'PARENTE Bruno (frère), HOMONYME Lou' });
  assert.deepEqual((await links(sister)).map(({ id, relation }) => ({ id, relation })), [{ id: son, relation: 'frère' }]);
  assert.equal((await detail(sister)).relatedPeople, 'HOMONYME Lou');
});

test('l import WebOsteo relie les fiches et reprend le commentaire du lien', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'weo-liens-'));
  const weo = new Database(join(dir, 'webosteo.sqlite'));
  weo.exec(`
    CREATE TABLE patient (id TEXT, nom TEXT, prenom TEXT, date_naissance TEXT, sexe TEXT);
    CREATE TABLE agenda (id TEXT, patient TEXT, start_rdv TEXT, libelle TEXT, statut TEXT, absent TEXT, createdby TEXT);
    CREATE TABLE lien_parente (patient1 TEXT, patient2 TEXT, comment TEXT);
    INSERT INTO patient VALUES ('A', 'x', 'Chloé', '19800101', 'f'), ('B', 'x', 'Denis', '20100101', 'm'), ('C', 'x', 'Emma', '19790101', 'f');
    INSERT INTO agenda VALUES ('1', 'A', '202401151000', 'WEOLIEN Chloé', '', '', 'Dr Test'),
      ('2', 'B', '202401161000', 'WEOLIEN Denis', '', '', 'Dr Test'), ('3', 'C', '202401171000', 'WEOAMIE Emma', '', '', 'Dr Test');
    INSERT INTO lien_parente VALUES ('A', 'B', 'fils, aîné'), ('A', 'C', NULL), ('A', 'A', 'soi'), ('A', 'Z', 'absent');
  `);
  weo.close();
  const contentBase64 = readFileSync(join(dir, 'webosteo.sqlite')).toString('base64');
  rmSync(dir, { recursive: true, force: true });

  const r = await admin.post('/api/data-management/webosteo-import', { officeId, contentBase64, fileName: 'webosteo.sqlite', confirmReplace: true });
  assert.equal(r.status, 200, r.raw?.slice(0, 200));
  const patients = (await admin.get('/api/patients?search=WEO')).body.patients;
  const idOf = (name) => patients.find((p) => p.fullName === name)?.id;
  const named = async (name) => (await links(idOf(name))).map(({ fullName, relation }) => ({ fullName, relation }));
  // Lien vers soi-même ou vers un patient absent : écartés.
  assert.deepEqual(await named('WEOLIEN Chloé'), [{ fullName: 'WEOAMIE Emma', relation: '' }, { fullName: 'WEOLIEN Denis', relation: 'fils, aîné' }]);
  assert.deepEqual(await named('WEOLIEN Denis'), [{ fullName: 'WEOLIEN Chloé', relation: 'fils, aîné' }]);
});
