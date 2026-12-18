// Numéro de facture en double entre cabinets. Chaque cabinet numérote de son côté : la première
// facture de l'année est 2026-000001 dans A comme dans B. La colonne était UNIQUE sur toute
// l'installation, donc la facture de B échouait en erreur 500. Le numéro est unique par cabinet,
// et une base existante est migrée au démarrage sans perdre ses factures.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { startTestServer, openTestDb, createClient } from './helpers/harness.mjs';
import { twoOffices, PASSWORD_B } from './helpers/two-offices.mjs';
import { installDemoMarkerGuards } from '../lib/demo-instance.mjs';

const RIGHTS = ['read-patient-record', 'create-patient-record', 'invoice-consultation', 'read-billing-kpis', 'read-patient-list'];

/** @param {any} _server @param {any} client @param {number} officeId @param {string} lastName */
async function invoiceForNewPatient(_server, client, officeId, lastName) {
  const created = await client.post('/api/patients', { sex: 'Femme', lastName, firstName: 'Test', consentSigned: true });
  assert.equal(created.status, 201, created.raw);
  const patientId = created.body.patient?.id ?? created.body.id;
  const invoice = await client.post('/api/billing/invoices', {
    patientId, officeId, amountCents: 5000, status: 'impayee',
    issuedAt: new Date().toISOString(), currency: 'EUR', payments: [],
    lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: 5000, vatRate: 0, displayOrder: 0 }]
  });
  assert.equal(invoice.status, 201, invoice.raw);
  return String(invoice.body.invoiceNumber);
}

/** Copie la base arrêtée et lui remet l'ancien schéma : numéro UNIQUE sur toute l'installation. */
async function copyWithLegacySchema(server) {
  const dir = mkdtempSync(join(tmpdir(), 'osteosoft-e2e-'));
  mkdirSync(join(dir, 'server', 'data'), { recursive: true });
  const target = join(dir, 'server', 'data', 'osteo.db');
  const source = new Database(server.dbPath, { readonly: true });
  try { await source.backup(target); } finally { source.close(); }
  await server.stop();
  let removed = 0;
  const db = new Database(target);
  try {
    db.pragma('foreign_keys = OFF');
    // L'ancien schéma ne peut pas contenir de doublon : on retire la facture en double de B.
    // Avant le correctif, sa création échouait et annulait aussi l'avance du compteur de B.
    const duplicates = db.prepare('SELECT id, office_id FROM invoices WHERE id NOT IN (SELECT min(id) FROM invoices GROUP BY invoice_number)').all();
    removed = duplicates.length;
    for (const { id, office_id: officeId } of duplicates) {
      db.prepare('DELETE FROM invoice_line_items WHERE invoice_id = ?').run(id);
      db.prepare('DELETE FROM invoices WHERE id = ?').run(id);
      db.prepare('DELETE FROM invoice_number_sequences WHERE office_id = ?').run(officeId);
    }
    const sql = String(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'invoices'").get().sql);
    db.exec('DROP INDEX idx_invoices_office_number; DROP TRIGGER demo_marker_only_on_empty_instance');
    db.exec(sql.replace(/invoice_number TEXT NOT NULL/, 'invoice_number TEXT NOT NULL UNIQUE').replace(/CREATE TABLE\s+(IF NOT EXISTS\s+)?"?invoices"?/, 'CREATE TABLE invoices_old'));
    db.exec('INSERT INTO invoices_old SELECT * FROM invoices; DROP TABLE invoices; ALTER TABLE invoices_old RENAME TO invoices;');
    installDemoMarkerGuards(db);
  } finally {
    db.close();
  }
  return { dir, removed };
}

test('numéro de facture : unique par cabinet, deux cabinets ont chacun leur 000001', async () => {
  let server = await startTestServer();
  try {
    const { a, b, officeA, officeB } = await twoOffices(server, RIGHTS);
    const firstA = await invoiceForNewPatient(server, a, officeA, 'Patiente-A');
    const firstB = await invoiceForNewPatient(server, b, officeB, 'Patiente-B');
    assert.equal(firstB, firstA, 'chaque cabinet commence sa propre numérotation');
    const secondA = await invoiceForNewPatient(server, a, officeA, 'Patiente-A2');
    assert.notEqual(secondA, firstA, 'dans un même cabinet, les numéros restent distincts');

    // Base d'une version précédente : la migration garde les factures et retire l'unicité globale.
    const legacy = await copyWithLegacySchema(server);
    assert.equal(legacy.removed, 1);
    const db = new Database(join(legacy.dir, 'server', 'data', 'osteo.db'), { readonly: true });
    const before = {
      invoices: db.prepare('SELECT id, invoice_number, office_id FROM invoices ORDER BY id').all(),
      lines: db.prepare('SELECT COUNT(*) n FROM invoice_line_items').get().n
    };
    db.close();
    server = await startTestServer({ dir: legacy.dir, dataKey: server.dataKey });
    const migrated = openTestDb(server);
    try {
      assert.doesNotMatch(String(migrated.prepare("SELECT sql FROM sqlite_master WHERE name = 'invoices'").get().sql), /UNIQUE/);
      assert.deepEqual(migrated.prepare('SELECT id, invoice_number, office_id FROM invoices ORDER BY id').all(), before.invoices);
      assert.equal(migrated.prepare('SELECT COUNT(*) n FROM invoice_line_items').get().n, before.lines);
      // Le garde-fou de l'instance de démonstration est toujours en place.
      assert.ok(migrated.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'demo_marker_only_on_empty_instance'").get());
    } finally {
      migrated.close();
    }

    const b2 = createClient(server.baseUrl);
    assert.equal((await b2.login('resp-b', PASSWORD_B)).status, 200);
    assert.equal(await invoiceForNewPatient(server, b2, officeB, 'Patiente-B2'), firstA, 'après migration, B reprend sa propre numérotation');
  } finally {
    await server.stop();
  }
});
