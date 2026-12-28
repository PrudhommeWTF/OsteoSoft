// Importer deux fois le même fichier (double clic, import relancé) ne doit rien créer la seconde fois :
// ni patient (même nom, même date de naissance dans le cabinet), ni consultation, ni contact.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { startTestServer, setupCleanInstance, openTestDb } from './helpers/harness.mjs';

const counts = (server) => {
  const db = openTestDb(server);
  try {
    const n = (/** @type {string} */ table) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
    return { patients: n('patients'), consultations: n('consultations'), contacts: n('directory_contacts') };
  } finally {
    db.close();
  }
};

test('double import du modèle Excel (patients, consultations, contacts) : aucun doublon', async () => {
  const server = await startTestServer();
  try {
    const { client, officeId } = await setupCleanInstance(server.baseUrl);
    const template = await client.getBinary('/api/data-management/import-template?format=xlsx&dataset=mixed');
    assert.equal(template.status, 200);
    // Le modèle donne une consultation d'exemple pour une autre personne que le patient d'exemple :
    // elle est rattachée ici au patient du modèle, pour importer aussi une consultation.
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(template.buffer);
    const cell = (/** @type {string} */ sheet, /** @type {string} */ header) => {
      const ws = workbook.getWorksheet(sheet);
      const col = /** @type {any[]} */ (ws.getRow(1).values).indexOf(header);
      assert.ok(col > 0, `colonne ${header} attendue dans ${sheet}`);
      return ws.getRow(2).getCell(col);
    };
    const patientSheet = workbook.getWorksheet('Patients');
    const patientHeaders = /** @type {any[]} */ (patientSheet.getRow(1).values);
    const find = (/** @type {RegExp} */ re) => String(patientSheet.getRow(2).getCell(patientHeaders.findIndex((h) => re.test(String(h ?? '')))).value ?? '');
    cell('Consultations', 'patientLastName').value = find(/^(lastName|Nom)$/);
    cell('Consultations', 'patientFirstName').value = find(/^(firstName|Prénom)$/);
    cell('Consultations', 'patientBirthDate').value = find(/^(birthDate|Date de naissance)$/);
    const file = Buffer.from(await workbook.xlsx.writeBuffer());
    const importFile = () => client.post('/api/data-management/import', {
      officeId, format: 'xlsx', dataset: 'mixed', fileName: 'modele.xlsx',
      contentBase64: file.toString('base64')
    });

    const first = await importFile();
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.ok(first.body.importedPatients >= 1, JSON.stringify(first.body));
    assert.ok(first.body.importedConsultations >= 1, JSON.stringify(first.body));
    assert.ok(first.body.importedContacts >= 1, JSON.stringify(first.body));
    const afterFirst = counts(server);

    const second = await importFile();
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.importedPatients, 0);
    assert.equal(second.body.importedConsultations, 0);
    assert.equal(second.body.importedContacts, 0);
    assert.equal(second.body.existingPatients, first.body.importedPatients);
    assert.equal(second.body.existingContacts, first.body.importedContacts);
    assert.deepEqual(counts(server), afterFirst, 'la base n\'a rien gagné au second import');
  } finally {
    await server.stop();
  }
});

test('double import d\'un CSV de patients : aucun doublon, un homonyme né un autre jour est créé', async () => {
  const server = await startTestServer();
  try {
    const { client, officeId } = await setupCleanInstance(server.baseUrl);
    const template = await client.getBinary('/api/data-management/import-template?format=csv&dataset=patients');
    const header = template.buffer.toString('utf8').replace(/^﻿/, '').split('\n')[0];
    const columns = header.split(';');
    const line = (/** @type {Record<string, string>} */ row) => columns.map((c) => row[c] ?? '').join(';');
    const rows = [
      { Nom: 'Lefèvre', 'Prénom': 'Hélène', Sexe: 'F', 'Date de naissance': '02/03/1975' },
      { Nom: 'Durand', 'Prénom': 'Louis', Sexe: 'M', 'Date de naissance': '' }
    ];
    const importCsv = (/** @type {Record<string, string>[]} */ list) => client.post('/api/data-management/import', {
      officeId, format: 'csv', dataset: 'patients', fileName: 'patients.csv',
      contentBase64: Buffer.from(`${header}\n${list.map(line).join('\n')}\n`, 'utf8').toString('base64')
    });

    assert.equal((await importCsv(rows)).body.importedPatients, 2);
    const again = await importCsv(rows);
    assert.equal(again.body.importedPatients, 0);
    assert.equal(again.body.existingPatients, 2);
    assert.equal(counts(server).patients, 2);

    // Même nom, autre date de naissance : une autre personne, bien créée.
    const homonym = await importCsv([{ Nom: 'Lefèvre', 'Prénom': 'Hélène', Sexe: 'F', 'Date de naissance': '15/09/2001' }]);
    assert.equal(homonym.body.importedPatients, 1);
    assert.equal(counts(server).patients, 3);
  } finally {
    await server.stop();
  }
});
