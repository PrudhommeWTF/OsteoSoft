// Import WebOsteo en mode « remplacer » : un patient du cabinet également vu dans un autre cabinet
// (séance, rendez-vous ou facture tenus là-bas) faisait échouer tout l'import. L'autre cabinet
// garde ses données et leur fiche patient. Données entièrement fictives.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestServer, setupCleanInstance, openTestDb, createOffice } from './helpers/harness.mjs';

let server;
let admin;
let officeId;

function buildBase64() {
  const dir = mkdtempSync(join(tmpdir(), 'weo-partage-'));
  const db = new Database(join(dir, 'webosteo.sqlite'));
  db.exec(`
    CREATE TABLE patient (id TEXT, nom TEXT, prenom TEXT, date_naissance TEXT, sexe TEXT);
    CREATE TABLE consultation (id TEXT, patient TEXT, date_consult TEXT, titre TEXT, createdby TEXT);
    INSERT INTO patient VALUES ('A', 'illisible-a', 'Lou', '19800101', 'f'), ('B', 'illisible-b', 'Noé', '19850505', 'm');
    INSERT INTO consultation VALUES ('1', 'A', '201609071000', 'Séance A', 'Dr Test'), ('2', 'B', '201306191100', 'Séance B', 'Dr Test');
  `);
  db.close();
  const base64 = readFileSync(join(dir, 'webosteo.sqlite')).toString('base64');
  rmSync(dir, { recursive: true, force: true });
  return base64;
}

before(async () => {
  server = await startTestServer();
  ({ client: admin, officeId } = await setupCleanInstance(server.baseUrl));
});
after(async () => { await server?.stop(); });

test('remplacer : un patient vu aussi dans un autre cabinet ne bloque pas l import, l autre cabinet garde tout', async () => {
  const contentBase64 = buildBase64();
  const importWebosteo = (mode) => admin.post('/api/data-management/webosteo-import', { officeId, contentBase64, fileName: 'webosteo.sqlite', confirmReplace: true, mode });
  const first = await importWebosteo('replace');
  assert.equal(first.status, 200, first.raw?.slice(0, 300));

  const officeB = await createOffice(admin, 'Cabinet voisin');
  const dbw = new Database(server.dbPath);
  const patientId = dbw.prepare("SELECT p.id FROM patients p JOIN consultations c ON c.patient_id = p.id WHERE p.office_id = ? AND c.started_at = '2016-09-07T08:00:00.000Z'").get(officeId).id;
  // Séance, rendez-vous et facture tenus dans le cabinet voisin, pour ce patient du cabinet.
  const consultationB = Number(dbw.prepare("INSERT INTO consultations (patient_id, started_at, office_id, title) VALUES (?, '2026-11-02T09:00:00.000Z', ?, '')")
    .run(patientId, officeB).lastInsertRowid);
  dbw.prepare("INSERT INTO appointments (patient_id, starts_at, reason_cipher, status, office_id) VALUES (?, '2026-11-09T09:00:00.000Z', '', 'Confirme', ?)").run(patientId, officeB);
  dbw.prepare(`INSERT INTO invoices (patient_id, consultation_id, office_id, invoice_number, amount_cents, status, issued_at, due_at, notes_cipher)
    VALUES (?, ?, ?, 'VOISIN-0001', 5000, 'payee', '2026-11-02T09:00:00.000Z', '2026-11-02T09:00:00.000Z', '')`).run(patientId, consultationB, officeB);
  dbw.close();

  // Renommée dans OsteoSoft depuis la reprise : retrouvée par son numéro WebOsteo, pas par son nom.
  const renamed = await admin.put(`/api/patients/${patientId}`, { lastName: 'RENOMMÉE', firstName: 'Louise' });
  assert.ok(renamed.status < 300, renamed.raw);

  const replaced = await importWebosteo('replace');
  assert.equal(replaced.status, 200, replaced.raw?.slice(0, 300));
  assert.equal(replaced.body.errorCount, 0, JSON.stringify(replaced.body.errors));

  const db = openTestDb(server);
  try {
    const inB = (table) => db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE office_id = ?`).get(officeB).n;
    assert.deepEqual([inB('consultations'), inB('appointments'), inB('invoices')], [1, 1, 1], 'rien n est effacé dans le cabinet voisin');
    assert.equal(db.prepare('SELECT patient_id FROM consultations WHERE id = ?').get(consultationB).patient_id, patientId, 'la séance voisine garde sa fiche');
    // Dans ce cabinet : la séance WebOsteo de ce patient est rattachée à sa fiche, sans doublon de fiche ni de séance.
    const sessions = db.prepare("SELECT patient_id FROM consultations WHERE office_id = ?").all(officeId);
    assert.equal(sessions.length, 2);
    assert.ok(sessions.some((row) => row.patient_id === patientId), 'la séance WebOsteo revient sur la fiche gardée');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM patients WHERE office_id = ? AND is_deleted = 0 AND consent_signed = 1').get(officeId).n, 2, 'pas de fiche en double');
  } finally {
    db.close();
  }
});
