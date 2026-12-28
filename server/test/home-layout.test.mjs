// Page d'accueil : chaque personne garde sa propre disposition de widgets ; le graphique mensuel compte
// les consultations faites, comme les statistiques.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer, setupCleanInstance, createClient, createUser, downloadBackup } from './helpers/harness.mjs';

test('disposition par personne, refusée si mal formée, gardée avec les préférences d\'agenda', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId } = await setupCleanInstance(server.baseUrl);
    const password = 'Motdepasse-Test-2026!';
    await createUser(admin, { username: 'alix', password, profileId: 'super-admin', officeIds: [officeId] });
    const alix = createClient(server.baseUrl);
    assert.equal((await alix.login('alix', password)).status, 200);
    const layoutOf = async (client) => (await client.get(`/api/dashboard?officeId=${officeId}`)).body.homeLayout;

    assert.equal(await layoutOf(alix), null, 'disposition d\'origine');
    const layout = { main: ['payments', 'chart:12'], side: ['agenda'] };
    assert.equal((await alix.put('/api/profile/home-layout', layout)).status, 204);
    assert.deepEqual(await layoutOf(alix), layout);
    assert.equal(await layoutOf(admin), null, 'celle des autres ne bouge pas');

    for (const wrong of [{ main: ['agenda'] }, { main: ['agenda', 'agenda'], side: [] }, { main: ['agenda'], side: ['agenda'] }, { main: ['<script>'], side: [] }, { main: [12], side: [] }]) {
      assert.equal((await alix.put('/api/profile/home-layout', wrong)).status, 400, JSON.stringify(wrong));
    }

    const { preferences } = (await alix.get('/api/profile/agenda-preferences')).body;
    assert.equal((await alix.put('/api/profile/agenda-preferences', preferences)).status, 200);
    assert.deepEqual(await layoutOf(alix), layout, 'enregistrer l\'agenda ne l\'efface pas');

    const backup = await downloadBackup(admin);
    assert.ok(backup.data.userPreferences.some((row) => row.home_layout_json === JSON.stringify(layout)), 'dans la sauvegarde');

    // Une consultation faite et un rendez-vous annulé ce mois-ci : une seule consultation.
    const patient = await admin.post('/api/patients', { lastName: 'Mois', firstName: 'Test', sex: 'Femme', consentSigned: true, officeId });
    const db = new Database(server.dbPath);
    const now = new Date().toISOString();
    db.prepare('INSERT INTO consultations (patient_id, started_at, office_id, practitioner) VALUES (?, ?, ?, ?)').run(patient.body.patient.id, now, officeId, '');
    const invoice = db.prepare(`INSERT INTO invoices (patient_id, invoice_number, amount_cents, status, issued_at, due_at, office_id, notes_cipher)
                                VALUES (?, ?, 6000, ?, '2026-03-01', '2026-03-31', ?, '')`);
    const partial = invoice.run(patient.body.patient.id, 'H-1', 'partiellement_payee', officeId).lastInsertRowid;
    invoice.run(patient.body.patient.id, 'H-2', 'annulee', officeId);
    db.prepare("INSERT INTO invoice_payments (invoice_id, paid_at, amount_cents, payment_method) VALUES (?, '2026-03-02', 2000, 'Espèces')").run(partial);
    const appointment = await admin.post('/api/appointments', { patientId: patient.body.patient.id, startsAt: now, status: 'A confirmer', reason: 'Suivi' });
    assert.equal(appointment.status, 201, appointment.raw);
    db.prepare("UPDATE appointments SET status = 'Annule'").run();
    db.close();
    const dashboard = await admin.get(`/api/dashboard?officeId=${officeId}`);
    assert.equal(dashboard.status, 200, dashboard.raw);
    assert.deepEqual(dashboard.body.pendingPayments.filter(({ invoiceNumber }) => invoiceNumber.startsWith('H-')).map(({ invoiceNumber, amountEur }) => [invoiceNumber, amountEur]),
      [['H-1', 40]], 'reste à payer ; la facture annulée n\'attend rien');
    const { monthlyConsultations } = dashboard.body;
    assert.equal(monthlyConsultations.at(-1).count, 1);
    assert.equal(monthlyConsultations.reduce((sum, { count }) => sum + count, 0), 1);
  } finally {
    await server.stop();
  }
});
