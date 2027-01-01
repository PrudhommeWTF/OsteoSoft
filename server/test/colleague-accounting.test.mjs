// Comptabilité entre praticiens d'un même cabinet, et réglages qui doivent tenir : une praticienne n'agit
// que sur ses opérations, le livre des recettes ne montre que les siennes, la responsable garde la main ;
// les droits modifiés d'un profil fourni survivent à un redémarrage.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { buildAccessRightsForPermissions, hasPermission } from '../lib/access.mjs';
import { startTestServer, createClient, setupCleanInstance, createUser } from './helpers/harness.mjs';

const RIGHTS = ['read-patient-record', 'create-patient-record', 'create-consultation', 'read-patient-list', 'read-billing-kpis', 'invoice-consultation', 'mark-payment', 'export-billing'];
const PASSWORD = 'Praticienne-2026!x';

test('comptabilité et livre des recettes : chacune les siennes', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId } = await setupCleanInstance(server.baseUrl);
    const { profile } = (await admin.post('/api/access-profiles', { label: 'Praticienne' })).body;
    assert.equal((await admin.put(`/api/access-profiles/${profile.id}/rights`, { rights: buildAccessRightsForPermissions(RIGHTS) })).status, 204);
    const person = async (username) => {
      const id = await createUser(admin, { username, password: PASSWORD, profileId: profile.id, officeIds: [officeId] });
      const client = createClient(server.baseUrl);
      assert.equal((await client.login(username, PASSWORD)).status, 200);
      return { id, client, username };
    };
    const camille = await person('camille');
    const sophie = await person('sophie');

    const at = new Date(Date.now() - 60_000).toISOString();
    // Jour à l'heure de Paris, comme le serveur : entre minuit et 1 h ou 2 h, le jour UTC est encore la veille.
    const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris' }).format(new Date(at));
    const invoice = async ({ client, username }, lastName, amountCents) => {
      const patientId = (await client.post('/api/patients', { sex: 'Femme', lastName, firstName: 'Test', consentSigned: true, officeId })).body.patient.id;
      assert.equal((await client.post(`/api/patients/${patientId}/consultations`, { startedAt: at, practitioner: username, title: 'Séance', reasonItems: [], officeId })).status, 201);
      const db = new Database(server.dbPath, { readonly: true });
      const consultationId = db.prepare('SELECT MAX(id) id FROM consultations').get().id;
      db.close();
      const created = await client.post('/api/billing/invoices', {
        patientId, consultationId, officeId, amountCents, status: 'payee', issuedAt: at, currency: 'EUR',
        payments: [{ amountCents, paidAt: at, paymentMethod: 'Carte' }],
        lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: amountCents, vatRate: 0, displayOrder: 0 }]
      });
      assert.equal(created.status, 201, created.raw);
    };
    await invoice(camille, 'Roux', 6000);
    await invoice(sophie, 'Petit', 6500);
    const period = `from=${day}&to=${day}&officeId=${officeId}`;
    const credit = async (client) => (await client.get(`/api/billing/operations?${period}`)).body.stats.creditCents;
    assert.deepEqual([await credit(camille.client), await credit(sophie.client)], [6000, 6500]);

    // Séances sans facture : chacune les siennes, hors totaux, selon les réglages du compte.
    const visit = async ({ client, username }, lastName, free) => {
      const patientId = (await client.post('/api/patients', { sex: 'Femme', lastName, firstName: 'Test', consentSigned: true, officeId })).body.patient.id;
      const { consultation } = (await client.post(`/api/patients/${patientId}/consultations`, { startedAt: at, practitioner: username, title: 'Séance', reasonItems: [], officeId })).body;
      if (free) assert.equal((await client.put(`/api/consultations/${consultation.id}/billable`, { notBillable: true })).status, 200);
    };
    await visit(camille, 'Gratien', true);
    await visit(camille, 'Nouvel', false);
    await visit(sophie, 'Durand', false);
    const display = async (client) => {
      const { body } = await client.get(`/api/billing/operations?${period}`);
      return [body.showConsultationHour, body.operations.length, ...body.unbilledConsultations.map((row) => `${row.title.split(' ').pop()} ${row.isFree}`).sort()];
    };
    const names = (await camille.client.get(`/api/billing/operations?${period}`)).body.unbilledConsultations.map((row) => row.title).join();
    assert.match(names, /Gratien/i);
    assert.match(names, /Nouvel/i);
    assert.doesNotMatch(names, /Durand/i);
    assert.equal((await display(camille.client)).length, 4);
    assert.equal((await display(sophie.client)).length, 3);
    assert.deepEqual([await credit(camille.client), await credit(sophie.client)], [6000, 6500]);
    const settings = new Database(server.dbPath);
    settings.prepare('UPDATE users SET include_free_consultations = 0, show_consultation_hour = 0 WHERE id = ?').run(camille.id);
    settings.close();
    const [hour, billed, ...unbilled] = await display(camille.client);
    assert.deepEqual([hour, billed, unbilled.length], [false, 1, 1]);
    assert.match(unbilled[0], /false$/);

    // Livre des recettes, à l'écran et en fichier.
    for (const format of ['json', 'csv']) {
      const own = await sophie.client.get(`/api/billing/recettes?${period}&format=${format}`);
      assert.equal(own.status, 200);
      assert.match(own.raw, /Petit/i);
      assert.doesNotMatch(own.raw, /Roux/i);
    }
    assert.equal((await sophie.client.get(`/api/billing/recettes?${period}&userId=all`)).status, 403);
    assert.equal((await sophie.client.get(`/api/billing/recettes?${period}&userId=${camille.id}`)).status, 403);
    assert.equal((await admin.get(`/api/billing/recettes?${period}&userId=all`)).body.totalCents, 12500);
    assert.equal((await admin.get(`/api/billing/recettes?${period}&userId=${camille.id}`)).body.totalCents, 6000);
  } finally {
    await server.stop();
  }
});

test('les droits modifiés d\'un profil fourni survivent au redémarrage', async () => {
  const server = await startTestServer();
  let restarted;
  try {
    const { client: admin, adminUsername, adminPassword } = await setupCleanInstance(server.baseUrl);
    const rightsOf = async (client, id) => (await client.get('/api/access-profiles')).body.profiles.find((item) => item.id === id).rights;
    const removed = await rightsOf(admin, 'secretariat');
    assert.equal(hasPermission(removed, 'export-patient-list'), true);
    removed['patients-list']['export-patient-list'] = false;
    assert.equal((await admin.put('/api/access-profiles/secretariat/rights', { rights: removed })).status, 204);
    const untouched = await rightsOf(admin, 'assistant');

    const db = new Database(server.dbPath);
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    const dir = mkdtempSync(join(tmpdir(), 'osteosoft-profils-'));
    cpSync(server.dir, dir, { recursive: true });
    restarted = await startTestServer({ dir, dataKey: server.dataKey });
    const again = createClient(restarted.baseUrl);
    assert.equal((await again.login(adminUsername, adminPassword)).status, 200);
    assert.deepEqual(await rightsOf(again, 'secretariat'), removed);
    assert.deepEqual(await rightsOf(again, 'assistant'), untouched);
  } finally {
    await server.stop();
    await restarted?.stop();
  }
});
