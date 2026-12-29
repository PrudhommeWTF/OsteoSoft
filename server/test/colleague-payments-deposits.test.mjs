// Règlements, annulations et remises en banque entre praticiens d'un même cabinet : chacune agit sur les
// siens, la responsable et le secrétariat (qui ne consulte pas) sur ceux de tous.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { buildAccessRightsForPermissions } from '../lib/access.mjs';
import { startTestServer, createClient, setupCleanInstance, createUser } from './helpers/harness.mjs';

const BILLING = ['read-patient-record', 'read-patient-list', 'read-billing-kpis', 'invoice-consultation', 'mark-payment', 'cancel-invoice', 'export-billing'];
const PASSWORD = 'Praticienne-2026!x';

test('règlements, annulations et remises en banque : chacune les siens', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId } = await setupCleanInstance(server.baseUrl);
    const profile = async (label, rights) => {
      const { id } = (await admin.post('/api/access-profiles', { label })).body.profile;
      assert.equal((await admin.put(`/api/access-profiles/${id}/rights`, { rights: buildAccessRightsForPermissions(rights) })).status, 204);
      return id;
    };
    const practitioner = await profile('Praticienne', [...BILLING, 'create-patient-record', 'create-consultation']);
    const office = await profile('Accueil', BILLING);
    const manager = await profile('Responsable', [...BILLING, 'create-consultation', 'update-office-settings']);
    const person = async (username, profileId) => {
      const id = await createUser(admin, { username, password: PASSWORD, profileId, officeIds: [officeId] });
      const client = createClient(server.baseUrl);
      assert.equal((await client.login(username, PASSWORD)).status, 200);
      return { id, client, username };
    };
    const camille = await person('camille', practitioner);
    const sophie = await person('sophie', practitioner);
    const secretary = await person('accueil', office);
    const nadia = await person('nadia', manager);
    const read = (sql, ...values) => {
      const db = new Database(server.dbPath, { readonly: true });
      try { return db.prepare(sql).get(...values); } finally { db.close(); }
    };

    const at = new Date(Date.now() - 60_000).toISOString();
    const cheque = { amountCents: 6000, paidAt: at, currency: 'EUR', paymentMethod: 'Chèque', bankName: 'Banque test', chequeNumber: '1234567' };
    const session = async ({ client, username }, lastName) => {
      const patientId = (await client.post('/api/patients', { sex: 'Femme', lastName, firstName: 'Test', consentSigned: true, officeId })).body.patient.id;
      assert.equal((await client.post(`/api/patients/${patientId}/consultations`, { startedAt: at, practitioner: username, title: 'Séance', reasonItems: [], officeId })).status, 201);
      return { patientId, consultationId: read('SELECT MAX(id) id FROM consultations').id };
    };
    const bill = (client, { patientId, consultationId }, payments) => client.post('/api/billing/invoices', {
      patientId, consultationId, officeId, amountCents: 6000, status: payments.length ? 'payee' : 'impayee', issuedAt: at, currency: 'EUR', payments,
      lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: 6000, vatRate: 0, displayOrder: 0 }]
    });
    const invoice = async (who, lastName, payments = [cheque]) => {
      const created = await bill(who.client, await session(who, lastName), payments);
      assert.equal(created.status, 201, created.raw);
      return created.body.invoiceId;
    };
    const paid = (id) => read('SELECT COALESCE(SUM(amount_cents), 0) total FROM invoice_payments WHERE invoice_id = ?', id).total;
    const candidates = async ({ client }, query = '') => (await client.get(`/api/billing/deposit-candidates?type=cheque&officeId=${officeId}${query}`)).body.candidates;
    const slips = async ({ client }, query = '') => (await client.get(`/api/billing/deposits?type=cheque&officeId=${officeId}${query}`)).body.deposits.map((item) => item.id);
    const deposit = ({ client }, operationIds, extra = {}) => client.post('/api/billing/deposits', { type: 'cheque', officeId, operationIds, occurredAt: at, ...extra });

    const hers = await invoice(camille, 'Roux');
    const mine = await invoice(sophie, 'Petit');

    // Règlement et annulation : Sophie ne touche pas à la facture de Camille, ni n'en crée à sa place.
    const pay = (client, id, payments) => client.put(`/api/billing/invoices/${id}/payments`, { payments });
    const group = (client, invoiceIds) => client.post('/api/billing/invoice-payments/grouped', { invoiceIds, payment: { ...cheque, amountCents: 100 } });
    const toBill = await session(camille, 'Afacturer');
    assert.equal((await pay(sophie.client, hers, [])).status, 403);
    assert.equal((await group(sophie.client, [mine, hers])).status, 403);
    assert.equal((await sophie.client.del(`/api/billing/invoices/${hers}`)).status, 403);
    assert.equal((await bill(sophie.client, toBill, [cheque])).status, 403);
    assert.equal(paid(hers), 6000);
    assert.equal(read('SELECT status FROM invoices WHERE id = ?', hers).status, 'payee');
    assert.equal((await sophie.client.post('/api/billing/expenses', { officeId, ownerUserId: camille.id, title: 'Loyer', amount: 10, occurredAt: at })).status, 403);
    assert.equal((await sophie.client.post('/api/billing/expenses', { officeId, ownerUserId: sophie.id, title: 'Loyer', amount: 10, occurredAt: at })).status, 201);
    assert.equal((await pay(sophie.client, mine, [cheque])).status, 200);

    // Le secrétariat encaisse, facture et annule pour toutes.
    assert.equal((await bill(secretary.client, toBill, [])).status, 201);
    const unpaid = await invoice(camille, 'Impayee', []);
    assert.equal((await pay(secretary.client, unpaid, [{ ...cheque, paymentMethod: 'Carte' }])).status, 200);
    assert.equal(paid(unpaid), 6000);
    const wrong = await invoice(camille, 'Erreur', []);
    assert.equal((await group(secretary.client, [wrong])).status, 201);
    assert.equal((await secretary.client.del(`/api/billing/invoices/${wrong}`)).status, 200);

    // Chèques à déposer : les siens, ceux de toutes pour le secrétariat et la responsable.
    const names = async (who, query) => (await candidates(who, query)).map((row) => row.patientName.replace(/ .*/, '').toLowerCase()).sort();
    assert.equal((await names(sophie)).length, 1);
    assert.equal((await names(camille)).length, 1);
    assert.equal((await names(secretary)).length, 2);
    assert.equal((await names(nadia, '&userId=all')).length, 2);
    assert.equal((await names(nadia, `&userId=${camille.id}`)).length, 1);
    assert.equal((await sophie.client.get(`/api/billing/deposit-candidates?type=cheque&officeId=${officeId}&userId=all`)).status, 403);
    assert.equal((await sophie.client.get(`/api/billing/deposits?type=cheque&officeId=${officeId}&userId=${camille.id}`)).status, 403);

    // Remises : créer, voir, ouvrir, modifier, supprimer.
    const [herCheque] = await candidates(camille);
    const [myCheque] = await candidates(sophie);
    assert.equal((await deposit(sophie, [herCheque.operationId])).status, 403);
    assert.equal((await deposit(sophie, [myCheque.operationId], { ownerUserId: camille.id })).status, 403);
    const herSlip = (await deposit(secretary, [herCheque.operationId])).body.depositId;
    const mySlip = (await deposit(sophie, [myCheque.operationId])).body.depositId;
    assert.deepEqual(await slips(camille), [herSlip], 'remise faite par le secrétariat : à Camille');
    assert.deepEqual(await slips(sophie), [mySlip]);
    assert.equal((await slips(secretary)).length, 2);
    assert.equal((await slips(nadia, '&userId=all')).length, 2);
    const url = `/api/billing/deposits/${herSlip}`;
    assert.equal((await sophie.client.get(`${url}/detail`)).status, 403);
    assert.equal((await sophie.client.patch(url, { amount: 1 })).status, 403);
    assert.equal((await sophie.client.del(url)).status, 403);
    assert.equal((await sophie.client.get(`/api/billing/deposit-candidates?type=cheque&officeId=${officeId}&currentDepositId=${herSlip}`)).status, 403);
    assert.equal((await sophie.client.patch(`/api/billing/deposits/${mySlip}`, { amount: 120, operationIds: [myCheque.operationId, herCheque.operationId] })).status, 403);
    assert.equal((await camille.client.get(`${url}/detail`)).status, 200);
    assert.equal((await nadia.client.get(`${url}/detail`)).status, 200);

    // Ancienne remise mélangée : sa propriétaire peut toujours la corriger.
    const mixedCheque = (await candidates(sophie, `&currentDepositId=${mySlip}`)).map((row) => row.operationId);
    assert.deepEqual(mixedCheque, [myCheque.operationId]);
    assert.equal((await nadia.client.del(url)).status, 204);
    assert.equal((await nadia.client.patch(`/api/billing/deposits/${mySlip}`, { amount: 120, operationIds: [myCheque.operationId, herCheque.operationId] })).status, 204);
    assert.equal((await candidates(sophie, `&currentDepositId=${mySlip}`)).length, 2);
    assert.equal((await sophie.client.patch(`/api/billing/deposits/${mySlip}`, { amount: 60, operationIds: [myCheque.operationId, herCheque.operationId] })).status, 204);
    assert.equal((await sophie.client.del(`/api/billing/deposits/${mySlip}`)).status, 204);
  } finally {
    await server.stop();
  }
});
