// Date d'un antécédent WebOsteo : complète, réduite au mois ou à l'année, ou illisible. Rien n'est
// perdu, ni à la première reprise ni en mode « Compléter ». Données entièrement fictives.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestServer, setupCleanInstance, openTestDb } from './helpers/harness.mjs';
import { parseWeoAntecedentDate } from '../lib/webosteo-import.mjs';

test('lecture : précision gardée, inconnue à 00, texte illisible signalé', () => {
  const read = (raw) => { const { precision, display, unread } = parseWeoAntecedentDate(raw); return [precision, display, unread]; };
  for (const raw of ['20170214', '2017-02-14', '14/02/2017', '201702140930', '2017-02-14 09:30:00']) assert.deepEqual(read(raw), ['date', '14/02/2017', ''], raw);
  for (const raw of ['201702', '2017-02', '20170200', '02/2017']) assert.deepEqual(read(raw), ['month', '02/2017', ''], raw);
  for (const raw of ['2017', 2017, '20170000']) assert.deepEqual(read(raw), ['year', '2017', ''], String(raw));
  for (const raw of ['', null, undefined, '00000000', '0000-00-00']) assert.deepEqual(read(raw), ['date', '', ''], String(raw));
  for (const raw of ['enfance', '20171345']) assert.deepEqual(read(raw), ['date', '', raw]);
});

function buildWeoBase64(column) {
  const dir = mkdtempSync(join(tmpdir(), 'weo-antecedent-'));
  const p = join(dir, 'webosteo.sqlite');
  const db = new Database(p);
  db.exec(`
    CREATE TABLE patient (id INTEGER, nom TEXT, prenom TEXT, date_naissance TEXT, sexe TEXT);
    CREATE TABLE consultation (id INTEGER, patient INTEGER, date_consult TEXT, titre TEXT, createdby TEXT);
    CREATE TABLE antecedent (id INTEGER, nom TEXT, type TEXT, ordre INTEGER);
    CREATE TABLE antecedent_patient (patient INTEGER, antecedent INTEGER, comment TEXT, important INTEGER, ${column} TEXT);
    INSERT INTO patient VALUES (1, 'EXEMPLE', 'Alix', '19800203', 'f');
    INSERT INTO consultation VALUES (1, 1, '202401100900', 'Lombalgie', 'Dr Test');
    INSERT INTO antecedent VALUES (1, 'Chirurgie', 'x', 3), (2, 'Traumatologie', 'x', 4), (3, 'Allergie', 'x', 5);
    INSERT INTO antecedent_patient VALUES (1, 1, 'Appendicectomie', 0, '2017'), (1, 2, 'Entorse', 1, '201802'), (1, 3, 'Pollen', 'oui', 'enfance');
  `);
  db.close();
  const b64 = readFileSync(p).toString('base64');
  rmSync(dir, { recursive: true, force: true });
  return b64;
}

let server, admin, officeId;
before(async () => {
  server = await startTestServer();
  ({ client: admin, officeId } = await setupCleanInstance(server.baseUrl));
});
after(async () => { await server?.stop(); });

test('reprise puis « Compléter » : dates partielles gardées, sans doublon', async () => {
  const run = (column, extra) => admin.post('/api/data-management/webosteo-import', { officeId, contentBase64: buildWeoBase64(column), fileName: 'webosteo.sqlite', ...extra });
  const ro = openTestDb(server);
  const patientId = () => ro.prepare('SELECT id FROM patients WHERE is_deleted = 0').get().id;
  const read = async () => (await admin.get(`/api/patients/${patientId()}/antecedents`)).body.antecedents
    .map(({ datePrecision, date, description }) => [datePrecision, date, description]);
  const expected = [
    ['month', '02/2018', 'Entorse'],
    ['year', '2017', 'Appendicectomie'],
    ['date', '', 'Pollen (date WebOsteo : enfance)']
  ];
  try {
    // Colonne inconnue : les antécédents arrivent sans date, comme avec les versions précédentes.
    assert.equal((await run('autre')).status, 200);
    assert.deepEqual((await read()).map(([, date]) => date), ['', '', '']);
    // La marque « important » est reprise, écrite 1 ou « oui ».
    const imported = (await admin.get(`/api/patients/${patientId()}/antecedents`)).body.antecedents;
    assert.deepEqual(imported.filter((item) => item.important).map((item) => item.description).sort(), ['Entorse', 'Pollen']);

    // « Compléter » avec les dates : les lignes existantes les reçoivent ; une seconde fois ne change rien.
    for (let i = 0; i < 2; i += 1) {
      assert.equal((await run('date_debut', { mode: 'complete' })).status, 200);
      assert.deepEqual(await read(), expected);
    }

    // Une fiche réenregistrée depuis l'écran garde ses dates partielles.
    const items = (await admin.get(`/api/patients/${patientId()}/antecedents`)).body.antecedents;
    assert.equal((await admin.put(`/api/patients/${patientId()}`, { medicalHistory: JSON.stringify(items) })).status, 204);
    assert.deepEqual(await read(), expected);
  } finally { ro.close(); }
});

test('une longue liste d’antécédents s’enregistre', async () => {
  const id = (await admin.post('/api/patients', { sex: 'Femme', lastName: 'Longue', firstName: 'Liste', consentSigned: true })).body.patient.id;
  const list = Array.from({ length: 60 }, (_, i) => ({ datePrecision: 'year', date: String(1960 + i), category: 'Chirurgie', description: `Opération fictive ${i} ${'x'.repeat(100)}` }));
  assert.equal((await admin.put(`/api/patients/${id}`, { medicalHistory: JSON.stringify(list) })).status, 204);
  assert.equal((await admin.get(`/api/patients/${id}/antecedents`)).body.antecedents.length, 60);
});
