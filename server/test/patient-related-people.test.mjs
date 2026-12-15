// Liens de parenté : « NOM Prénom (lien) ». Le lien saisi est gardé, la fiche du proche reçoit le
// lien en retour (sans le préciser), un renommage le conserve, et l'import WebOsteo reprend le
// commentaire du lien. Données entièrement fictives.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestServer, setupCleanInstance } from './helpers/harness.mjs';

let server;
let admin;
let officeId;

const related = async (id) => {
  const body = (await admin.get(`/api/patients/${id}`)).body;
  return (body.patient ?? body).relatedPeople;
};
const create = async (lastName, firstName, relatedPeople = '') => {
  const r = await admin.post('/api/patients', { sex: 'Femme', lastName, firstName, consentSigned: true, relatedPeople });
  assert.equal(r.status, 201, r.raw?.slice(0, 200));
  return r.body.patient.id;
};

before(async () => {
  server = await startTestServer();
  ({ client: admin, officeId } = await setupCleanInstance(server.baseUrl));
});
after(async () => { await server?.stop(); });

test('le lien saisi est gardé, renvoyé sur la fiche du proche et suit son renommage', async () => {
  const mother = await create('PARENTE', 'Alice');
  const son = await create('PARENTE', 'Bruno', 'PARENTE Alice (mère)');
  assert.equal(await related(son), 'PARENTE Alice (mère)');
  assert.equal(await related(mother), 'PARENTE Bruno', 'lien en retour, sans deviner « fils »');

  // Préciser le lien en retour ne crée pas de doublon chez le proche.
  assert.ok((await admin.put(`/api/patients/${mother}`, { relatedPeople: 'PARENTE Bruno (fils)' })).status < 300);
  assert.equal(await related(mother), 'PARENTE Bruno (fils)');
  assert.equal(await related(son), 'PARENTE Alice (mère)');

  // Renommer la mère met à jour le nom chez son fils, lien compris.
  assert.ok((await admin.put(`/api/patients/${mother}`, { lastName: 'NOUVEAU', firstName: 'Alice' })).status < 300);
  assert.equal(await related(son), 'NOUVEAU Alice (mère)');

  // Retirer le lien chez le fils le retire chez la mère.
  assert.ok((await admin.put(`/api/patients/${son}`, { relatedPeople: '' })).status < 300);
  assert.equal(await related(mother), '');
});

test('l import WebOsteo reprend le commentaire du lien de parenté', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'weo-liens-'));
  const weo = new Database(join(dir, 'webosteo.sqlite'));
  weo.exec(`
    CREATE TABLE patient (id TEXT, nom TEXT, prenom TEXT, date_naissance TEXT, sexe TEXT);
    CREATE TABLE agenda (id TEXT, patient TEXT, start_rdv TEXT, libelle TEXT, statut TEXT, absent TEXT, createdby TEXT);
    CREATE TABLE lien_parente (patient1 TEXT, patient2 TEXT, comment TEXT);
    INSERT INTO patient VALUES ('A', 'x', 'Chloé', '19800101', 'f'), ('B', 'x', 'Denis', '20100101', 'm'), ('C', 'x', 'Emma', '19790101', 'f');
    INSERT INTO agenda VALUES ('1', 'A', '202401151000', 'WEOLIEN Chloé', '', '', 'Dr Test'),
      ('2', 'B', '202401161000', 'WEOLIEN Denis', '', '', 'Dr Test'), ('3', 'C', '202401171000', 'WEOAMIE Emma', '', '', 'Dr Test');
    INSERT INTO lien_parente VALUES ('A', 'B', 'fils, aîné'), ('A', 'C', NULL);
  `);
  weo.close();
  const contentBase64 = readFileSync(join(dir, 'webosteo.sqlite')).toString('base64');
  rmSync(dir, { recursive: true, force: true });

  const r = await admin.post('/api/data-management/webosteo-import', { officeId, contentBase64, fileName: 'webosteo.sqlite', confirmReplace: true });
  assert.equal(r.status, 200, r.raw?.slice(0, 200));
  const patients = (await admin.get('/api/patients?search=WEO')).body.patients;
  const idOf = (name) => patients.find((p) => p.fullName === name)?.id;
  // La virgule du commentaire séparerait deux proches : elle est retirée.
  assert.equal(await related(idOf('WEOLIEN Chloé')), 'WEOLIEN Denis (fils aîné), WEOAMIE Emma');
  assert.equal(await related(idOf('WEOLIEN Denis')), 'WEOLIEN Chloé (fils aîné)');
});
