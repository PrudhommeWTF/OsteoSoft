// Médecins traitants à l'import WebOsteo : au répertoire une seule fois, avec leurs coordonnées,
// et reliés à la fiche du patient. Données fictives.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestServer, setupCleanInstance, openTestDb } from './helpers/harness.mjs';

function buildWeoBase64() {
  const dir = mkdtempSync(join(tmpdir(), 'weo-doctor-'));
  const p = join(dir, 'webosteo.sqlite');
  const db = new Database(p);
  db.exec(`
    CREATE TABLE patient (id INTEGER, nom TEXT, prenom TEXT, date_naissance TEXT, sexe TEXT, medecin TEXT);
    CREATE TABLE agenda (id INTEGER, patient INTEGER, start_rdv TEXT, libelle TEXT);
    CREATE TABLE contact (id INTEGER, nom TEXT, prenom TEXT, profession TEXT, telephone1 TEXT, email TEXT, ville TEXT);
    INSERT INTO patient VALUES (1, 'x', 'Lou', '19800203', 'f', 'Dr Camille Martin'), (2, 'x', 'Max', '19810203', 'h', 'LEMOINE Paul'), (3, 'x', 'Zoé', '19820203', 'f', '');
    INSERT INTO agenda VALUES (1, 1, '202401100900', 'BERNARD Lou'), (2, 2, '202401101000', 'DURAND Max'), (3, 3, '202401101100', 'PETIT Zoé');
    INSERT INTO contact VALUES (12, 'MARTIN', 'Camille', 'Médecin', '0600000000', 'camille.martin@exemple.test', 'Lyon');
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

const importWeo = async (extra = {}) => {
  const r = await admin.post('/api/data-management/webosteo-import', { officeId, contentBase64: buildWeoBase64(), fileName: 'webosteo.sqlite', ...extra });
  assert.equal(r.status, 200, r.raw?.slice(0, 300));
  assert.equal(r.body.errorCount, 0, JSON.stringify(r.body.errors));
};
const query = (sql) => {
  const db = openTestDb(server);
  try { return db.prepare(sql).all(); } finally { db.close(); }
};
const directory = () => query("SELECT trim(last_name || ' ' || first_name) AS name, mobile_phone AS phone FROM directory_contacts ORDER BY name");
const doctorOf = async (index) => {
  const { body } = await admin.get(`/api/patients/${query('SELECT id FROM patients ORDER BY id')[index].id}`);
  return (body.patient ?? body).primaryDoctorContact;
};
const EXPECTED = [{ name: 'LEMOINE Paul', phone: '' }, { name: 'MARTIN Camille', phone: '0600000000' }];

test('import : le médecin déjà dans les contacts WebOsteo n est pas doublé, et la fiche ouvre ses coordonnées', async () => {
  await importWeo();
  assert.deepEqual(directory(), EXPECTED);
  const contact = await doctorOf(0);
  assert.deepEqual([contact?.mobilePhone, contact?.email, contact?.city], ['0600000000', 'camille.martin@exemple.test', 'Lyon']);
  assert.equal((await doctorOf(1))?.fullName, 'LEMOINE Paul');
});

test('compléter : un médecin absent du répertoire y revient même si la fiche du patient n a pas changé', async () => {
  const db = new Database(server.dbPath);
  db.prepare('DELETE FROM directory_contacts').run();
  db.close();
  for (let i = 0; i < 2; i += 1) {
    await importWeo({ mode: 'complete' });
    assert.deepEqual(directory(), EXPECTED);
  }
});
