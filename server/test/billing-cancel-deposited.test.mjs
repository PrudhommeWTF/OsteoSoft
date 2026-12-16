// Annuler une facture efface ses règlements : si l'un d'eux est dans une remise en banque, le
// bordereau garderait son montant sans la ligne du chèque. L'annulation est donc refusée tant
// que le règlement n'a pas été retiré de la remise.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

test('annulation refusée tant qu\'un règlement de la facture est dans une remise en banque', async () => {
  const server = await startTestServer();
  try {
    const { admin, officeA } = await twoOffices(server, ['read-billing-kpis']);
    const patient = await admin.post('/api/patients', { sex: 'Homme', lastName: 'Bordereau', firstName: 'Paul', consentSigned: true, officeId: officeA });
    const patientId = patient.body.patient?.id ?? patient.body.id;
    const paidAt = new Date().toISOString();
    const created = await admin.post('/api/billing/invoices', {
      patientId, officeId: officeA, amountCents: 5000, status: 'payee', issuedAt: paidAt, currency: 'EUR',
      lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: 5000, vatRate: 0, displayOrder: 0 }],
      payments: [{ amountCents: 5000, paidAt, currency: 'EUR', paymentMethod: 'Chèque', bankName: 'Banque test', chequeNumber: '1112223' }]
    });
    assert.equal(created.status, 201, created.raw);
    const invoiceId = created.body.invoice?.id ?? created.body.invoiceId ?? created.body.id;
    const [cheque] = (await admin.get(`/api/billing/deposit-candidates?type=cheque&officeId=${officeA}`)).body.candidates;
    const deposit = await admin.post('/api/billing/deposits', { type: 'cheque', officeId: officeA, operationIds: [cheque.operationId], occurredAt: paidAt });
    assert.equal(deposit.status, 201, deposit.raw);
    const depositId = deposit.body.depositId;

    const refused = await admin.del(`/api/billing/invoices/${invoiceId}`);
    assert.equal(refused.status, 409, refused.raw);
    assert.match(refused.body.message, /retirez d'abord ce règlement de la remise/);
    const slip = await admin.get(`/api/billing/deposits/${depositId}/detail`);
    assert.deepEqual(slip.body.detail.items.map((item) => item.amountCents), [5000], 'le chèque reste sur le bordereau');

    // Une fois la remise supprimée, l'annulation passe.
    const removed = await admin.del(`/api/billing/deposits/${depositId}`);
    assert.ok(removed.status < 300, removed.raw);
    const cancelled = await admin.del(`/api/billing/invoices/${invoiceId}`);
    assert.equal(cancelled.status, 200, cancelled.raw);
  } finally {
    await server.stop();
  }
});
