// Assistant de réconciliation après reprise WebOsteo : homonymes de l'export proposés avec
// téléphone, éléments de patients supprimés regroupés puis rattachés. Données fictives.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestServer, setupCleanInstance, openTestDb } from './helpers/harness.mjs';

const require = createRequire(import.meta.url);
const ExcelJS = require('exceljs');

// Faux champ chiffré WebOsteo : 2 octets par octet du clair.
const fakeCipher = (plain) => Buffer.alloc(Buffer.byteLength(plain, 'utf8') * 2, 0x2a).toString('base64');

function buildWeoBase64() {
  const dir = mkdtempSync(join(tmpdir(), 'weo-reco-'));
  const p = join(dir, 'webosteo.sqlite');
  const db = new Database(p);
  db.exec(`
    CREATE TABLE patient (id INTEGER, nom TEXT, prenom TEXT, date_naissance TEXT, sexe TEXT, telephone1 TEXT, created TEXT);
    CREATE TABLE consultation (id INTEGER, patient INTEGER, date_consult TEXT, titre TEXT, createdby TEXT, paiement_nom TEXT);
    CREATE TABLE agenda (id INTEGER, patient INTEGER, start_rdv TEXT, libelle TEXT, statut TEXT, absent TEXT, createdby TEXT);
    CREATE TABLE personne (id INTEGER, type_entite TEXT, id_entite INTEGER, prenom TEXT, date_naissance TEXT);
    CREATE TABLE facture (id INTEGER, personne_client INTEGER, date_facture TEXT, montant_ttc REAL, etat_paiement TEXT, numero_formatte TEXT, devise TEXT, id_consultation INTEGER);
  `);
  // Lou : deux homonymes dans l'export. Jean : reconnu par l'export.
  db.prepare('INSERT INTO patient VALUES (?,?,?,?,?,?,?)').run(101, fakeCipher('BERNARD'), 'Lou', '19800203', 'f', '', '');
  db.prepare('INSERT INTO patient VALUES (?,?,?,?,?,?,?)').run(102, fakeCipher('DURAND'), 'Jean', '19700101', 'm', '', '');
  db.prepare('INSERT INTO consultation VALUES (?,?,?,?,?,?)').run(1, 101, '202401100900', 'Lombalgie', 'Dr Test', '');
  // Patients 999 et 998 supprimés dans WebOsteo.
  db.prepare('INSERT INTO consultation VALUES (?,?,?,?,?,?)').run(2, 999, '201602020900', 'Cervicalgie', 'Dr Test', 'DURAND Jean');
  db.prepare('INSERT INTO agenda VALUES (?,?,?,?,?,?,?)').run(5, 999, '201602020900', 'DURAND Jean', '', '', 'Dr Test');
  db.prepare('INSERT INTO consultation VALUES (?,?,?,?,?,?)').run(3, 998, '201603030900', '', 'Dr Test', '');
  db.prepare('INSERT INTO personne VALUES (?,?,?,?,?)').run(7, 'patient', 998, 'Zoé', '19900909');
  db.prepare('INSERT INTO facture VALUES (?,?,?,?,?,?,?,?)').run(8, 7, '20160303', 55, 'payee', 'F-0008', 'EUR', 3);
  db.close();
  const b64 = readFileSync(p).toString('base64');
  rmSync(dir, { recursive: true, force: true });
  return b64;
}

async function buildListingBase64() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Listing patient');
  ws.addRow(['Listing patient généré au : 25/09/2026']);
  ws.addRow(['Nom', 'Prénom', 'Sexe', 'Date de naissance', 'Téléphone portable', 'Téléphone fixe', 'Adresse email', 'Adresse 1', 'Adresse 2', 'Code postal', 'Ville', 'Numéro Sécurité Sociale', 'Créé le']);
  ws.addRow(['BERNARD', 'Lou', 'f', '03/02/1980', '06 11 11 11 11', '', 'lou@example.test', '', '', '35000', 'Rennes', '', '']);
  ws.addRow(['BERNARD-LEROY', 'Lou', 'f', '03/02/1980', '06 22 22 22 22', '', '', '', '', '35510', 'Cesson-Sévigné', '', '']);
  ws.addRow(['DURAND', 'Jean', 'm', '01/01/1970', '02 99 00 00 00', '', '', '', '', '35500', 'Vitré', '', '']);
  return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
}

let server, admin, officeId, contentBase64, listingBase64;
before(async () => {
  server = await startTestServer();
  ({ client: admin, officeId } = await setupCleanInstance(server.baseUrl));
  contentBase64 = buildWeoBase64();
  listingBase64 = await buildListingBase64();
});
after(async () => { await server?.stop(); });

const counts = () => {
  const db = openTestDb(server);
  try {
    return Object.fromEntries(['patients', 'consultations', 'invoices'].map((t) => [t, db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]));
  } finally { db.close(); }
};

test('réconciliation : homonymes avec téléphone, éléments orphelins regroupés puis rattachés', async () => {
  const imported = await admin.post('/api/data-management/webosteo-import', { officeId, contentBase64, fileName: 'webosteo.sqlite', listingBase64, listingFileName: 'listing.xlsx' });
  assert.equal(imported.status, 200, imported.raw?.slice(0, 300));
  assert.equal(imported.body.importedConsultations, 3, 'les séances de patients supprimés sont gardées');
  const db = openTestDb(server);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM consultations WHERE not_billable = 1').get().n, 2, 'pas « à facturer »');
  db.close();

  const zoe = await admin.post('/api/patients', { sex: 'Femme', lastName: 'PETIT', firstName: 'Zoé', birthDate: '1990-09-09' });
  assert.equal(zoe.status, 201, JSON.stringify(zoe.body));

  let list = await admin.get(`/api/data-management/webosteo-reconciliation?officeId=${officeId}`);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  const [lou] = list.body.patients;
  assert.equal(list.body.patients.length, 1);
  assert.deepEqual([lou.firstName, lou.birthDate, lou.consultationCount, lou.lastConsultationTitle], ['Lou', '1980-02-03', 1, 'Lombalgie']);
  assert.deepEqual(lou.candidates.map((c) => [c.lastName, c.phone, c.city, c.nameLengthMatch, c.used]), [
    ['BERNARD', '06 11 11 11 11', 'Rennes', true, false],
    ['BERNARD-LEROY', '06 22 22 22 22', 'Cesson-Sévigné', false, false]
  ]);

  const byKey = Object.fromEntries(list.body.groups.map((g) => [g.key, g]));
  assert.deepEqual(Object.keys(byKey).sort(), ['998', '999']);
  assert.equal(byKey['999'].suggestion.strength, 'forte');
  assert.equal(byKey['999'].suggestion.name, 'DURAND Jean');
  assert.equal(byKey['999'].appointmentCount, 1);
  assert.equal(byKey['998'].suggestion.strength, 'probable');
  assert.equal(byKey['998'].suggestion.patientId, zoe.body.patient.id);
  assert.deepEqual(byKey['998'].invoices.map((i) => i.number), ['F-0008']);

  const applied = await admin.post('/api/data-management/webosteo-reconciliation', {
    officeId,
    names: [{ patientId: lou.id, lastName: 'BERNARD', candidateIndex: 0 }],
    attach: [{ key: '999', patientId: byKey['999'].suggestion.patientId }, { key: '998', patientId: zoe.body.patient.id }]
  });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.deepEqual([applied.body.named, applied.body.attached, applied.body.consultations, applied.body.invoices], [1, 2, 2, 1]);
  assert.ok(applied.body.appointments >= 1);

  const louDetail = (await admin.get(`/api/patients/${lou.id}`)).body.patient;
  assert.deepEqual([louDetail.lastName, louDetail.firstName, louDetail.city, louDetail.email], ['BERNARD', 'Lou', 'Rennes', 'lou@example.test']);
  assert.match(JSON.stringify(louDetail), /06 11 11 11 11/);

  list = await admin.get(`/api/data-management/webosteo-reconciliation?officeId=${officeId}`);
  assert.deepEqual([list.body.patients, list.body.groups], [[], []]);

  // Reprise « Compléter » du même fichier : rien n'est recréé en double.
  const before = counts();
  const again = await admin.post('/api/data-management/webosteo-import', { officeId, contentBase64, fileName: 'webosteo.sqlite', listingBase64, listingFileName: 'listing.xlsx', mode: 'complete' });
  assert.equal(again.status, 200, again.raw?.slice(0, 300));
  assert.deepEqual(counts(), before);
  list = await admin.get(`/api/data-management/webosteo-reconciliation?officeId=${officeId}`);
  assert.deepEqual([list.body.patients, list.body.groups], [[], []]);
});

test('réconciliation : cabinet invalide ou choix mal formés refusés', async () => {
  assert.equal((await admin.get('/api/data-management/webosteo-reconciliation?officeId=abc')).status, 400);
  assert.equal((await admin.post('/api/data-management/webosteo-reconciliation', { officeId, names: [{ patientId: 'x' }] })).status, 400);
});
