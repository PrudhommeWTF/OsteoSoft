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
import { startTestServer, createClient, setupCleanInstance, createOffice, createUser } from './helpers/harness.mjs';

const RIGHTS = ['read-patient-record', 'create-patient-record', 'create-consultation', 'read-patient-list', 'read-billing-kpis', 'invoice-consultation', 'mark-payment', 'export-billing'];
const PASSWORD = 'Praticienne-2026!x';

test('opérations groupées et livre des recettes : chacune les siennes', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId } = await setupCleanInstance(server.baseUrl);
    const otherOffice = await createOffice(admin, 'Cabinet B');
    const { profile } = (await admin.post('/api/access-profiles', { label: 'Praticienne' })).body;
    assert.equal((await admin.put(`/api/access-profiles/${profile.id}/rights`, { rights: buildAccessRightsForPermissions(RIGHTS) })).status, 204);
    const person = async (username, office) => {
      const id = await createUser(admin, { username, password: PASSWORD, profileId: profile.id, officeIds: [office] });
      const client = createClient(server.baseUrl);
      assert.equal((await client.login(username, PASSWORD)).status, 200);
      return { id, client, username };
    };
    const camille = await person('camille', officeId);
    const sophie = await person('sophie', officeId);
    const stranger = await person('ailleurs', otherOffice);

    const at = new Date(Date.now() - 60_000).toISOString();
    const day = at.slice(0, 10);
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
      return `invoice:${created.body.invoiceId}`;
    };
    const hers = await invoice(camille, 'Roux', 6000);
    const mine = await invoice(sophie, 'Petit', 6500);
    const period = `from=${day}&to=${day}&officeId=${officeId}`;
    const credit = async (client, query = '') => (await client.get(`/api/billing/operations?${period}${query}`)).body.stats.creditCents;
    const bulk = async (client, operationIds, body) => (await client.patch('/api/billing/operations/bulk', { operationIds, ...body })).status;

    // Sophie : rien sur la facture de Camille, même glissée parmi les siennes, et rien d'attribué à une autre.
    assert.equal(await bulk(sophie.client, [hers], { ownerUserId: sophie.id }), 403);
    assert.equal(await bulk(sophie.client, [mine, hers], { retrocessionPercent: 50 }), 403);
    assert.equal(await bulk(sophie.client, [mine], { ownerUserId: camille.id }), 403);
    assert.equal(await bulk(sophie.client, [mine], { retrocessionPercent: 10 }), 204);
    assert.deepEqual([await credit(camille.client), await credit(sophie.client)], [6000, 6500]);

    // Dépense d'une collègue : ni supprimée, ni reprise.
    const expense = await camille.client.post('/api/billing/expenses', { officeId, title: 'Loyer', amount: 10, occurredAt: at, currency: 'EUR', paymentMethod: 'Carte' });
    assert.equal(expense.status, 201, expense.raw);
    const expenseId = (await camille.client.get(`/api/billing/operations?${period}`)).body.operations.find((row) => row.sourceType === 'expense').id;
    assert.equal(await bulk(sophie.client, [expenseId], { delete: true }), 403);
    assert.equal(await bulk(camille.client, [expenseId], { delete: true }), 204);

    // Valeurs refusées, même pour la responsable ; elle garde le droit de réattribuer dans le cabinet.
    for (const body of [{ ownerUserId: stranger.id }, { ownerUserId: 99999 }, { ownerUserId: 'x' }, { retrocessionPercent: 150 }, { retrocessionPercent: -1 }]) {
      assert.equal(await bulk(admin, [hers], body), 400, JSON.stringify(body));
    }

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

    assert.equal(await bulk(admin, [hers], { ownerUserId: sophie.id }), 204);
    assert.deepEqual([await credit(camille.client), await credit(sophie.client)], [0, 12500]);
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
