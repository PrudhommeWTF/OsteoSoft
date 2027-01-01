// Numéro de facture en double entre cabinets. Chaque cabinet numérote de son côté : la première
// facture de l'année est 2026-000001 dans A comme dans B. La colonne était UNIQUE sur toute
// l'installation, donc la facture de B échouait en erreur 500. Le numéro est unique par cabinet,
// et une base existante est migrée au démarrage sans perdre ses factures.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { startTestServer, openTestDb, createClient, createOffice, createUser, prepareDemoInstance, DEMO_ADMIN_USERNAME } from './helpers/harness.mjs';
import { twoOffices, PASSWORD_B } from './helpers/two-offices.mjs';
import { installDemoMarkerGuards } from '../lib/demo-instance.mjs';
import { buildAccessRightsForPermissions } from '../lib/access.mjs';
import { createAuditLog } from '../lib/audit.mjs';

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

/**
 * Copie la base arrêtée et lui remet l'ancien schéma : numéro UNIQUE sur toute l'installation.
 * Les doublons, impossibles dans l'ancien schéma, sont retirés ; avec renumber, ils sont gardés sous un
 * numéro préfixé, comme un second cabinet qui aurait eu son propre format de numéro.
 */
async function copyWithLegacySchema(server, { renumber = false } = {}) {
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
      if (renumber) {
        db.prepare("UPDATE invoices SET invoice_number = 'B-' || invoice_number WHERE id = ?").run(id);
        continue;
      }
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

// ── Migration sur des bases de démonstration (générateur seed-demo, jamais une vraie base) ─────────

/** Génère une démo dans la base de test du serveur, comme `npm run seed:demo`. */
async function seedDemo(server) {
  await prepareDemoInstance(server);
  const run = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'seed-demo.mjs'), '--patients', '12'], {
    cwd: server.dir,
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'development', OSTEOSOFT_DATA_KEY: server.dataKey, OSTEOSOFT_DEMO: '1', ...server.modeEnv }
  });
  assert.equal(run.status, 0, run.stderr);
  const [, username, password] = /identifiant : (\S+)\n\s+mot de passe : (\S+)/.exec(run.stdout) ?? [];
  assert.equal(username, DEMO_ADMIN_USERNAME);
  return password;
}

/** Factures, lignes, règlements et journal d'audit (et sa vérification), tels qu'ils sont en base. */
async function invoiceSnapshot(dbPath, dataKey) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return {
      auditCheck: await createAuditLog(db, () => Buffer.from(dataKey, 'base64')).verifyAuditLogChain(),
      invoices: db.prepare(`SELECT id, invoice_number, office_id, patient_id, consultation_id, amount_cents, status, issued_at
                            FROM invoices ORDER BY id`).all(),
      lines: db.prepare('SELECT * FROM invoice_line_items ORDER BY id').all(),
      payments: db.prepare('SELECT * FROM invoice_payments ORDER BY id').all(),
      audit: db.prepare('SELECT id, action, entity, entity_id, created_at, integrity_hash FROM audit_logs ORDER BY id').all()
    };
  } finally {
    db.close();
  }
}

/** Démarre sur la copie à l'ancien schéma et vérifie que la migration n'a rien perdu ni changé. */
async function migrateAndCompare(legacyDir, dataKey, adminPassword) {
  const legacyPath = join(legacyDir, 'server', 'data', 'osteo.db');
  const before = await invoiceSnapshot(legacyPath, dataKey);
  assert.ok(before.invoices.length > 0, 'la démo contient des factures');
  const server = await startTestServer({ dir: legacyDir, dataKey });
  try {
    const after = await invoiceSnapshot(server.dbPath, dataKey);
    assert.equal(after.invoices.length, before.invoices.length, 'même nombre de factures');
    assert.deepEqual(after.invoices, before.invoices, 'mêmes numéros, mêmes montants, mêmes liens');
    assert.deepEqual(after.lines, before.lines, 'lignes de facture intactes');
    assert.deepEqual(after.payments, before.payments, 'règlements intacts');
    assert.deepEqual(after.audit.slice(0, before.audit.length), before.audit, 'journal d\'audit inchangé');
    const db = openTestDb(server);
    try {
      assert.doesNotMatch(String(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'invoices'").get().sql), /UNIQUE/);
      assert.deepEqual(db.pragma('foreign_key_check'), [], 'aucun lien cassé');
    } finally {
      db.close();
    }
    const admin = createClient(server.baseUrl);
    assert.equal((await admin.login(DEMO_ADMIN_USERNAME, adminPassword)).status, 200);
    // La migration ne touche pas au journal : sa vérification donne le même résultat qu'avant. (Dans
    // une démo, des maillons peuvent déjà être rompus : le générateur écrit pendant que le serveur tourne.)
    const integrity = await admin.get('/api/audit-logs/integrity');
    assert.equal(integrity.status, 200, integrity.raw);
    assert.deepEqual(integrity.body.brokenLinks, before.auditCheck.brokenLinks, 'intégrité du journal identique avant et après');
  } finally {
    await server.stop();
  }
}

test('migration des factures : démo à 1 cabinet, rien ne change', async () => {
  const server = await startTestServer();
  const password = await seedDemo(server);
  const legacy = await copyWithLegacySchema(server);
  assert.equal(legacy.removed, 0, 'un seul cabinet : aucun doublon');
  await migrateAndCompare(legacy.dir, server.dataKey, password);
});

test('migration des factures : démo à 2 cabinets, factures des deux cabinets gardées', async () => {
  const server = await startTestServer();
  const password = await seedDemo(server);
  const admin = createClient(server.baseUrl);
  assert.equal((await admin.login(DEMO_ADMIN_USERNAME, password)).status, 200);
  // Second cabinet et sa responsable, qui y facture : son numéro reprend celui du premier cabinet.
  const officeB = await createOffice(admin, 'Cabinet B (démo)');
  const profile = await admin.post('/api/access-profiles', { label: 'Facturation B' });
  assert.equal(profile.status, 201, profile.raw);
  const profileId = profile.body.profile.id;
  assert.equal((await admin.put(`/api/access-profiles/${profileId}/rights`, { rights: buildAccessRightsForPermissions(RIGHTS) })).status, 204);
  await createUser(admin, { username: 'resp-b', password: PASSWORD_B, profileId, officeIds: [officeB] });
  const b = createClient(server.baseUrl);
  assert.equal((await b.login('resp-b', PASSWORD_B)).status, 200);
  await invoiceForNewPatient(server, b, officeB, 'Patiente-B1');
  await invoiceForNewPatient(server, b, officeB, 'Patiente-B2');

  // L'ancien schéma ne pouvait pas garder deux fois le même numéro : B avait son propre préfixe.
  const legacy = await copyWithLegacySchema(server, { renumber: true });
  const db = new Database(join(legacy.dir, 'server', 'data', 'osteo.db'), { readonly: true });
  try {
    assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices WHERE office_id = ?').get(officeB).n, 2, 'les factures de B sont gardées');
    assert.equal(db.prepare('SELECT COUNT(DISTINCT office_id) n FROM invoices').get().n, 2);
  } finally {
    db.close();
  }
  await migrateAndCompare(legacy.dir, server.dataKey, password);
});
