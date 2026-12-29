// Suites de l'audit du 29 décembre 2026 : une facture annulée laisse la trace de son règlement
// et rend sa séance à facturer ; le titre d'une séance n'est jamais en clair dans le journal ; une
// date de naissance saisie après coup prolonge la conservation du dossier. Données fictives.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { ADMIN_USERNAME, createClient, startTestServer, setupCleanInstance, downloadBackup, openTestDb } from './helpers/harness.mjs';
import { computeBackupDataSha256 } from '../lib/backup.mjs';
import { auditIntegrityHash } from '../lib/audit.mjs';

const TITLE = 'Lombalgie fictive';
const childBirthYear = new Date().getFullYear() - 12;
const birthDate = `${childBirthYear}-03-01`;
const minorDeadline = `${childBirthYear + 28}-03-01`;

const newPatient = async (client, lastName, extra = {}) => {
  const created = await client.post('/api/patients', { sex: 'Femme', lastName, firstName: 'Anne', consentSigned: true, ...extra });
  assert.equal(created.status, 201, created.raw);
  return created.body.patient.id;
};
const newConsultation = async (client, patientId, officeId, startedAt = new Date().toISOString()) => {
  const created = await client.post(`/api/patients/${patientId}/consultations`, { startedAt, practitioner: 'Praticien', title: TITLE, reasonItems: [], officeId });
  assert.equal(created.status, 201, created.raw);
  return created.body.consultation.id;
};
const read = (server, sql, ...params) => {
  const db = openTestDb(server);
  try { return db.prepare(sql).all(...params); } finally { db.close(); }
};

test('facture annulée : règlement gardé dans le journal, séance de nouveau à facturer', async () => {
  const server = await startTestServer();
  try {
    const { client, officeId } = await setupCleanInstance(server.baseUrl);
    const patientId = await newPatient(client, 'Reglee');
    const consultationId = await newConsultation(client, patientId, officeId);
    const bill = (payments) => client.post('/api/billing/invoices', {
      patientId, consultationId, officeId, amountCents: 6000, status: payments.length ? 'payee' : 'impayee', issuedAt: new Date().toISOString(), currency: 'EUR', payments,
      lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: 6000, vatRate: 0, displayOrder: 0 }]
    });
    const pending = async () => (await client.get('/api/dashboard')).body.pendingPayments.map((p) => p.invoiceNumber);
    const unpaidPatients = async () => (await client.get('/api/patients?impaye=1')).body.patients.map((p) => p.id);
    const lastCancel = () => JSON.parse(read(server, "SELECT metadata FROM audit_logs WHERE action = 'CANCEL' ORDER BY id DESC LIMIT 1")[0].metadata);

    const invoice = await bill([
      { paidAt: '2026-12-10T12:00:00.000Z', amountCents: 4000, currency: 'EUR', paymentMethod: 'Chèque', bankName: 'Banque Fictive', chequeNumber: '7654321' },
      { paidAt: '2026-12-11T12:00:00.000Z', amountCents: 2000, currency: 'EUR', paymentMethod: 'Espèces' }
    ]);
    assert.equal(invoice.status, 201, invoice.raw);
    const { invoiceId: id, invoiceNumber } = invoice.body;
    assert.ok(!(await pending()).includes(`CONS-${consultationId}`), 'séance facturée : pas à facturer');
    assert.ok(!(await unpaidPatients()).includes(patientId));

    assert.equal((await client.del(`/api/billing/invoices/${id}`)).status, 200);
    const trace = lastCancel();
    assert.equal(trace['résumé'], `Facture ${invoiceNumber} annulée, règlement retiré : 40,00 € Chèque n° 7654321 le 10/12/2026 ; 20,00 € Espèces le 11/12/2026`);
    assert.deepEqual(trace.payments.map((p) => [p.amountCents, p.paymentMethod, p.chequeNumber]), [[4000, 'Chèque', '7654321'], [2000, 'Espèces', '']]);
    assert.ok(!JSON.stringify(trace).includes('Banque Fictive'), 'la banque, chiffrée dans la facture, n\'est pas écrite en clair');
    assert.equal(read(server, 'SELECT 1 FROM invoice_payments WHERE invoice_id = ?', id).length, 0, 'recettes : le règlement est bien retiré');

    assert.ok((await pending()).includes(`CONS-${consultationId}`), 'accueil : la séance revient à facturer');
    assert.ok((await unpaidPatients()).includes(patientId), 'recherche « impayé » : même définition');

    const replacement = await bill([]);
    assert.equal(replacement.status, 201, replacement.raw);
    assert.ok(!(await pending()).includes(`CONS-${consultationId}`), 'refacturée : elle ressort de la liste');
    assert.equal((await client.del(`/api/billing/invoices/${replacement.body.invoiceId}`)).status, 200);
    assert.match(lastCancel()['résumé'], /annulée, sans règlement$/);
  } finally {
    await server.stop();
  }
});

test('titre de séance : jamais en clair dans le journal, retiré des anciennes lignes, sceau intact', async () => {
  const source = await startTestServer();
  let updated;
  let restored;
  try {
    const { client, officeId, adminPassword } = await setupCleanInstance(source.baseUrl);
    const patientId = await newPatient(client, 'Journal');
    const consultationId = await newConsultation(client, patientId, officeId);
    const appointment = await client.post('/api/appointments', { patientId, officeId, startsAt: '2026-06-01T09:00:00.000Z', reason: '', status: 'A confirmer' });
    assert.equal(appointment.status, 201, appointment.raw);
    const meta = await client.patch(`/api/appointments/${appointment.body.appointment.id}/consultation-meta`, { title: TITLE, practitioner: 'Praticien' });
    assert.equal(meta.status, 200, meta.raw);
    const withTitle = (server) => read(server, 'SELECT 1 FROM audit_logs WHERE metadata LIKE ?', `%${TITLE}%`).length;
    assert.ok(read(source, "SELECT 1 FROM audit_logs WHERE entity = 'consultations'").length >= 2, 'les deux actions sont journalisées');
    assert.equal(withTitle(source), 0);

    // Base d'avant la correction : titres en clair, migrations 9 et 10 pas encore jouées, échéance trop
    // courte pour un enfant dont la naissance a été saisie après coup.
    const dir = mkdtempSync(join(tmpdir(), 'osteosoft-e2e-'));
    mkdirSync(join(dir, 'server', 'data'), { recursive: true });
    const target = join(dir, 'server', 'data', 'osteo.db');
    const db = openTestDb(source);
    db.prepare('VACUUM INTO ?').run(target);
    db.close();
    const old = new Database(target);
    old.prepare("UPDATE audit_logs SET metadata = json_set(metadata, '$.title', ?) WHERE entity = 'consultations'").run(TITLE);
    old.prepare("UPDATE audit_logs SET metadata = 'illisible' WHERE id = (SELECT MIN(id) FROM audit_logs)").run();
    old.prepare('UPDATE patients SET birth_date = ?, retention_until = ? WHERE id = ?').run(birthDate, `${childBirthYear + 22}-01-01`, patientId);
    old.exec('DELETE FROM schema_migrations WHERE version IN (9, 10)');
    // Lignes d'avant la 0.4.1-rc.58 : signées sans leur détail (« v2: »).
    let previous = '';
    for (const row of old.prepare('SELECT * FROM audit_logs ORDER BY id').all()) {
      previous = auditIntegrityHash(Buffer.from(source.dataKey, 'base64'), previous, row.action, row.entity, row.entity_id, row.created_at, row.actor_name);
      old.prepare('UPDATE audit_logs SET integrity_hash = ? WHERE id = ?').run(previous, row.id);
    }
    old.close();
    updated = await startTestServer({ dir, dataKey: source.dataKey });
    assert.equal(withTitle(updated), 0, 'anciennes lignes nettoyées');
    const line = read(updated, "SELECT metadata FROM audit_logs WHERE action = 'CREATE' AND entity = 'consultations' AND entity_id = ?", String(consultationId))[0];
    assert.deepEqual(JSON.parse(line.metadata), { patientId }, 'le reste de la ligne est gardé');
    assert.equal(read(updated, "SELECT 1 FROM audit_logs WHERE metadata = 'illisible'").length, 1, 'ligne non lisible laissée telle quelle');
    assert.equal(read(updated, 'SELECT retention_until r FROM patients WHERE id = ?', patientId)[0].r, minorDeadline, 'échéance du mineur corrigée');
    const admin = createClient(updated.baseUrl);
    assert.equal((await admin.login(ADMIN_USERNAME, adminPassword)).status, 200);
    const integrity = await admin.get('/api/audit-logs/integrity');
    assert.equal(integrity.body.intact, true, integrity.raw);

    // Ancienne sauvegarde restaurée après la mise à jour : même nettoyage.
    const backup = await downloadBackup(client);
    assert.ok([9, 10].every((version) => backup.manifest.appliedMigrations.includes(version)));
    const data = {
      ...backup.data,
      auditLogs: backup.data.auditLogs.map((row) => (row.entity === 'consultations' ? { ...row, metadata: JSON.stringify({ ...JSON.parse(row.metadata), title: TITLE }) } : row)),
      patients: backup.data.patients.map((row) => (row.id === patientId ? { ...row, birth_date: birthDate, retention_until: `${childBirthYear + 22}-01-01` } : row))
    };
    const manifest = { ...backup.manifest, appliedMigrations: [1, 2, 3, 4, 5, 6, 7, 8], dataSha256: computeBackupDataSha256(data) };
    restored = await startTestServer({ dataKey: source.dataKey });
    const { client: owner } = await setupCleanInstance(restored.baseUrl);
    const restore = await owner.post('/api/data-management/restore', { ...backup, data, manifest });
    assert.equal(restore.status, 200, restore.raw);
    assert.ok(read(restored, "SELECT 1 FROM audit_logs WHERE entity = 'consultations'").length >= 2, 'journal restauré');
    assert.equal(withTitle(restored), 0);
    assert.equal(read(restored, 'SELECT retention_until r FROM patients WHERE id = ?', patientId)[0].r, minorDeadline);
  } finally {
    await source.stop();
    await updated?.stop();
    await restored?.stop();
  }
});

test('conservation : une naissance de mineur saisie après coup prolonge l\'échéance, jamais l\'inverse', async () => {
  const server = await startTestServer();
  try {
    const { client } = await setupCleanInstance(server.baseUrl);
    const id = await newPatient(client, 'Enfant');
    const deadline = () => read(server, 'SELECT retention_until r FROM patients WHERE id = ?', id)[0].r;
    const initial = deadline();
    assert.equal(Number(initial.slice(0, 4)), new Date().getFullYear() + 10);

    const save = async (body) => { const r = await client.put(`/api/patients/${id}`, body); assert.equal(r.status, 204, r.raw); };
    await save({ birthDate: '1980-05-05' });
    assert.equal(deadline(), initial, 'adulte : rien ne change');
    await save({ birthDate });
    assert.equal(deadline(), minorDeadline, 'mineur : jusqu\'à ses 28 ans');
    await save({ birthDate: '1980-05-05' });
    assert.equal(deadline(), minorDeadline, 'une date corrigée ne raccourcit pas l\'échéance');
  } finally {
    await server.stop();
  }
});
