// Factures annulées dans WebOsteo après avoir été réglées : elles y restent « payee ». Elles ne comptent
// ni dans la comptabilité, ni dans le livre des recettes. Données entièrement fictives.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer, setupCleanInstance, openTestDb } from './helpers/harness.mjs';

function buildBase64() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE utilisateur (login TEXT, nom TEXT, prenom TEXT);
    CREATE TABLE patient (id INTEGER, nom TEXT, prenom TEXT, date_naissance TEXT, sexe TEXT);
    CREATE TABLE consultation (id INTEGER, patient INTEGER, date_consult TEXT, titre TEXT, motif TEXT, traitement TEXT, createdby TEXT);
    CREATE TABLE personne (id INTEGER, type_entite TEXT, id_entite INTEGER);
    CREATE TABLE facture (id INTEGER, personne_client INTEGER, date_facture TEXT, montant_ttc REAL, etat_paiement TEXT,
      numero_formatte TEXT, id_consultation INTEGER, etat TEXT, famille TEXT, id_facture_origine INTEGER);
    CREATE TABLE facture_ligne (id_facture INTEGER);
    CREATE TABLE paiement (id INTEGER, date_paiement TEXT, montant REAL, moyen_paiement TEXT, id_remise_cheque INTEGER);
    CREATE TABLE paiement_facture (id_facture INTEGER, id_paiement INTEGER);
    CREATE TABLE remise_cheque (id INTEGER, date_remise TEXT, montant_cheques REAL);
    CREATE TABLE remise_especes (id INTEGER);
    INSERT INTO utilisateur VALUES ('camille', 'Exemple', 'Camille');
    INSERT INTO patient VALUES (1, 'Testpatient', 'Fictif', '19900101', 'f');
    INSERT INTO personne VALUES (1, 'patient', 1);
    INSERT INTO consultation VALUES (1, 1, '202403041000', 'Séance', '', '', 'camille');
    INSERT INTO paiement VALUES (1, '20240304', 50, 'cheque', 1), (2, '20240601', 70, 'cb', NULL), (3, '20240701', -10, 'cb', NULL);
    INSERT INTO remise_cheque VALUES (1, '20240310', 50);
    -- Le même chèque est rattaché à la facture annulée et à celle qui la remplace.
    INSERT INTO paiement_facture VALUES (1, 1), (3, 1), (8, 2), (9, 3);
    INSERT INTO facture VALUES
      (1, 1, '20240304', 50, 'payee', 'REGLEE-ANNULEE', 1, 'annulee', 'factures', NULL),
      (2, 1, '20240502', -50, '', 'AVOIR-1', 1, 'finalisee', 'avoirs', 1),
      (3, 1, '20240502', 50, 'payee', 'REFAITE', 1, 'finalisee', 'factures', NULL),
      (4, 1, '20240305', 45, 'payee', 'SANS-REGLEMENT-ANNULEE', NULL, 'annulee', 'factures', NULL),
      (5, 1, '20240305', -45, 'payee', 'AVOIR-REMBOURSE', NULL, 'finalisee', 'avoirs', 4),
      (6, 1, '20240306', 60, 'attente', 'IMPAYEE-ANNULEE', NULL, 'annulee', 'factures', NULL),
      (8, 1, '20240601', 70, 'payee', 'NORMALE', NULL, 'finalisee', 'factures', NULL),
      (9, 1, '20240701', -10, 'payee', 'AVOIR-PARTIEL', NULL, 'finalisee', 'avoirs', 8);`);
  const base64 = db.serialize().toString('base64');
  db.close();
  return base64;
}

test('facture WebOsteo annulée après règlement : hors comptabilité et hors livre des recettes', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId } = await setupCleanInstance(server.baseUrl);
    const run = async (mode) => {
      const r = await admin.post('/api/data-management/webosteo-import', {
        officeId, contentBase64: buildBase64(), fileName: 'webosteo.sqlite', confirmReplace: true, mode
      });
      assert.equal(r.status, 200, r.raw?.slice(0, 200));
      assert.deepEqual(r.body.errors ?? [], []);
    };
    const read = (sql) => { const db = openTestDb(server); try { return db.prepare(sql).all(); } finally { db.close(); } };
    const statuses = () => Object.fromEntries(read('SELECT invoice_number n, status s FROM invoices').map((i) => [i.n, i.s]));
    const query = `from=2024-01-01&to=2024-12-31&officeId=${officeId}&userId=all`;
    const check = async () => {
      assert.deepEqual(statuses(), {
        'REGLEE-ANNULEE': 'annulee', 'AVOIR-1': 'annulee', REFAITE: 'payee',
        'SANS-REGLEMENT-ANNULEE': 'annulee', 'AVOIR-REMBOURSE': 'annulee', 'IMPAYEE-ANNULEE': 'annulee',
        NORMALE: 'payee', 'AVOIR-PARTIEL': 'payee' // avoir partiel remboursé : la facture reste due, il en est déduit
      });
      // 50 + 70 - 10
      assert.equal((await admin.get(`/api/billing/operations?${query}`)).body.stats.creditCents, 11000);
      const journal = (await admin.get(`/api/billing/recettes?${query}`)).body;
      assert.equal(journal.totalCents, 11000);
      assert.deepEqual(journal.entries.map((e) => [e.invoiceNumber, e.paidAt.slice(0, 10)]),
        [['REFAITE', '2024-03-04'], ['NORMALE', '2024-06-01'], ['AVOIR-PARTIEL', '2024-07-01']]);
    };
    const depositedInvoices = () => read(`SELECT i.invoice_number n FROM accounting_deposit_items d
      LEFT JOIN invoice_payments p ON p.id = d.source_id LEFT JOIN invoices i ON i.id = p.invoice_id`).map((row) => row.n);

    await run('replace');
    await check();
    assert.deepEqual(depositedInvoices(), ['REFAITE'], 'le chèque remis en banque suit la facture refaite');
    await run('complete');
    await check();

    // « Compléter » répare une reprise faite par une version antérieure : facture « payée », avec son règlement remis en banque.
    const db = new Database(server.dbPath);
    const id = db.prepare("SELECT id FROM invoices WHERE invoice_number = 'REGLEE-ANNULEE'").get().id;
    db.prepare("UPDATE invoices SET status = 'payee' WHERE id = ?").run(id);
    const payment = db.prepare("INSERT INTO invoice_payments (invoice_id, paid_at, amount_cents, currency, payment_method) VALUES (?, '2024-03-04', 5000, 'EUR', 'cheque')").run(id);
    db.prepare("INSERT INTO accounting_deposit_items (deposit_id, source_type, source_id) SELECT id, 'payment', ? FROM accounting_deposits").run(payment.lastInsertRowid);
    // Annulée dans OsteoSoft après l'import : son règlement WebOsteo ne revient pas.
    db.prepare("UPDATE invoices SET status = 'annulee' WHERE invoice_number = 'NORMALE'").run();
    db.prepare("DELETE FROM invoice_payments WHERE invoice_id = (SELECT id FROM invoices WHERE invoice_number = 'NORMALE')").run();
    db.close();
    await run('complete');
    assert.equal(statuses()['REGLEE-ANNULEE'], 'annulee');
    assert.equal(statuses().NORMALE, 'annulee');
    assert.deepEqual(depositedInvoices(), ['REFAITE']);
    assert.equal((await admin.get(`/api/billing/recettes?${query}`)).body.totalCents, 4000);
  } finally {
    await server.stop();
  }
});
