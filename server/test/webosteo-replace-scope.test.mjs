// Import WebOsteo en mode « remplacer » : il ne touche que le cabinet choisi. Une fiche du cabinet B
// qui porte un document ou un avoir du cabinet A était effacée, et ce document ou cet avoir de A
// partait avec elle (suppression en cascade). Données fictives.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestServer } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

function emptyWebosteo() {
  const dir = mkdtempSync(join(tmpdir(), 'weo-vide-'));
  const db = new Database(join(dir, 'webosteo.sqlite'));
  db.exec('CREATE TABLE patient (id TEXT); CREATE TABLE utilisateur (login TEXT, nom TEXT, prenom TEXT);');
  db.close();
  const base64 = readFileSync(join(dir, 'webosteo.sqlite')).toString('base64');
  rmSync(dir, { recursive: true, force: true });
  return base64;
}

test('import « remplacer » dans B : les documents et avoirs du cabinet A restent', async () => {
  const server = await startTestServer();
  try {
    const { admin, b, officeA, officeB } = await twoOffices(server, ['manage-data-import']);
    const create = async (/** @type {string} */ lastName) => {
      const r = await admin.post('/api/patients', { sex: 'Femme', lastName, firstName: 'Berthe', consentSigned: true, officeId: officeB });
      assert.equal(r.status, 201, r.raw?.slice(0, 200));
      return Number(r.body.patient?.id ?? r.body.id);
    };
    const withDocA = await create('Document');
    const withCreditA = await create('Avoir');
    const onlyB = await create('Seulement');

    const db = new Database(server.dbPath);
    try {
      db.prepare("INSERT INTO patient_documents (document_ref, patient_id, office_id, file_name, content_cipher) VALUES ('doc-a', ?, ?, 'a.pdf', '')").run(withDocA, officeA);
      db.prepare("INSERT INTO patient_payment_credits (patient_id, office_id, paid_at, amount_cents, remaining_cents) VALUES (?, ?, '2026-12-01', 5000, 5000)").run(withCreditA, officeA);
    } finally {
      db.close();
    }

    const imported = await b.post('/api/data-management/webosteo-import', {
      officeId: officeB, contentBase64: emptyWebosteo(), fileName: 'webosteo.sqlite', confirmReplace: true, mode: 'replace'
    });
    assert.equal(imported.status, 200, imported.raw?.slice(0, 300));

    const check = new Database(server.dbPath, { readonly: true });
    try {
      const exists = (/** @type {number} */ id) => Boolean(check.prepare('SELECT 1 FROM patients WHERE id = ?').get(id));
      assert.equal(check.prepare("SELECT COUNT(*) AS n FROM patient_documents WHERE document_ref = 'doc-a'").get().n, 1, 'document de A gardé');
      assert.equal(check.prepare('SELECT COUNT(*) AS n FROM patient_payment_credits WHERE office_id = ?').get(officeA).n, 1, 'avoir de A gardé');
      assert.ok(exists(withDocA) && exists(withCreditA), 'fiches qui portent des données de A gardées');
      assert.equal(exists(onlyB), false, 'la fiche qui n\'appartient qu\'à B est bien remplacée');
    } finally {
      check.close();
    }
  } finally {
    await server.stop();
  }
});
