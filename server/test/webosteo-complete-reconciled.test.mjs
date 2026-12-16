// Reprise « Compléter » d'une base importée avant que le numéro WebOsteo ne soit noté dans les fiches
// (avant la 0.4.1-rc.24) : une fiche nommée depuis, qui a un homonyme, ne doit pas revenir en
// « [Non dechiffre] » ni voir ses séances recopiées. Données fictives.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createCipheriv, createDecipheriv } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestServer, setupCleanInstance, openTestDb } from './helpers/harness.mjs';

// Faux champ chiffré WebOsteo : 2 octets par octet du clair.
const fakeCipher = (plain) => Buffer.alloc(Buffer.byteLength(plain, 'utf8') * 2, 0x2a).toString('base64');

function buildWeoBase64() {
  const dir = mkdtempSync(join(tmpdir(), 'weo-complete-'));
  const p = join(dir, 'webosteo.sqlite');
  const db = new Database(p);
  db.exec(`
    CREATE TABLE patient (id INTEGER, nom TEXT, prenom TEXT, date_naissance TEXT, sexe TEXT, telephone1 TEXT, created TEXT);
    CREATE TABLE consultation (id INTEGER, patient INTEGER, date_consult TEXT, titre TEXT, createdby TEXT, paiement_nom TEXT);
  `);
  // Deux Lou nées le même jour, noms illisibles : des homonymes.
  db.prepare('INSERT INTO patient VALUES (?,?,?,?,?,?,?)').run(101, fakeCipher('BERNARD'), 'Lou', '19800203', 'f', '', '');
  db.prepare('INSERT INTO patient VALUES (?,?,?,?,?,?,?)').run(103, fakeCipher('MARTIN'), 'Lou', '19800203', 'f', '', '');
  db.prepare('INSERT INTO consultation VALUES (?,?,?,?,?,?)').run(1, 101, '202401100900', 'Lombalgie', 'Dr Test', '');
  db.prepare('INSERT INTO consultation VALUES (?,?,?,?,?,?)').run(2, 101, '202402100900', 'Lombalgie', 'Dr Test', '');
  db.prepare('INSERT INTO consultation VALUES (?,?,?,?,?,?)').run(3, 103, '202403100900', 'Cervicalgie', 'Dr Test', '');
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

test('compléter : une fiche nommée sans numéro WebOsteo est retrouvée par ses séances', async () => {
  const contentBase64 = buildWeoBase64();
  const body = { officeId, contentBase64, fileName: 'webosteo.sqlite' };
  assert.equal((await admin.post('/api/data-management/webosteo-import', body)).status, 200);

  // Comme une reprise d'avant la 0.4.1-rc.24 : pas de numéro WebOsteo dans les fiches.
  const key = Buffer.from(server.dataKey, 'base64');
  const decrypt = (v) => {
    const b = Buffer.from(v, 'base64');
    const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  };
  const encrypt = (v) => {
    const iv = Buffer.alloc(12, 7);
    const c = createCipheriv('aes-256-gcm', key, iv);
    const x = Buffer.concat([c.update(v, 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), x]).toString('base64');
  };
  const db = new Database(server.dbPath);
  try {
    for (const row of db.prepare('SELECT id, cipher_medical_notes FROM patients').all()) {
      const notes = JSON.parse(decrypt(row.cipher_medical_notes));
      delete notes.webosteoId;
      db.prepare('UPDATE patients SET cipher_medical_notes = ? WHERE id = ?').run(encrypt(JSON.stringify(notes)), row.id);
    }
  } finally { db.close(); }

  // La Lou aux deux séances est nommée avec l'assistant.
  const toName = (await admin.get(`/api/data-management/webosteo-reconciliation?officeId=${officeId}`)).body.patients;
  const bernard = toName.find((p) => p.consultationCount === 2);
  assert.ok(bernard);
  assert.equal((await admin.post('/api/data-management/webosteo-reconciliation', { officeId, names: [{ patientId: bernard.id, lastName: 'BERNARD' }] })).status, 200);

  const snapshot = () => {
    const ro = openTestDb(server);
    try {
      return ro.prepare('SELECT p.id, COUNT(c.id) AS consultations FROM patients p LEFT JOIN consultations c ON c.patient_id = p.id WHERE p.is_deleted = 0 GROUP BY p.id ORDER BY p.id').all();
    } finally { ro.close(); }
  };
  const before = snapshot();
  for (let i = 0; i < 2; i += 1) {
    const again = await admin.post('/api/data-management/webosteo-import', { ...body, mode: 'complete' });
    assert.equal(again.status, 200, again.raw?.slice(0, 300));
    assert.equal(again.body.importedPatients, 0, 'aucune fiche recréée');
    assert.deepEqual(snapshot(), before, 'chaque séance reste sur sa fiche, sans copie');
  }
  const after = (await admin.get(`/api/data-management/webosteo-reconciliation?officeId=${officeId}`)).body.patients;
  assert.deepEqual(after.map((p) => p.consultationCount), [1], 'seule l autre Lou reste à nommer');
});
