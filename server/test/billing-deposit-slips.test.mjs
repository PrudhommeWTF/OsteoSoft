// Bordereaux de remise en banque : une ligne par règlement, à son montant et à son mode (une
// facture de 60 € réglée 40 € par chèque et 20 € en espèces donne un chèque de 40 €), et un
// règlement déjà remis ne peut pas l'être une seconde fois.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

test('remise en banque : règlement mixte = chèque de 40 €, et un chèque ne se remet qu\'une fois', async () => {
  const server = await startTestServer();
  try {
    const { admin, officeA } = await twoOffices(server, ['read-billing-kpis']);
    const patient = await admin.post('/api/patients', { sex: 'Femme', lastName: 'Remise', firstName: 'Anne', consentSigned: true, officeId: officeA });
    const patientId = patient.body.patient?.id ?? patient.body.id;
    const paidAt = new Date().toISOString();
    const created = await admin.post('/api/billing/invoices', {
      patientId, officeId: officeA, amountCents: 6000, status: 'payee', issuedAt: paidAt, currency: 'EUR',
      lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: 6000, vatRate: 0, displayOrder: 0 }],
      payments: [
        { amountCents: 4000, paidAt, currency: 'EUR', paymentMethod: 'Chèque', bankName: 'Banque test', chequeNumber: '7654321', notes: 'Chèque de Mme Payeuse, sa mère' },
        { amountCents: 2000, paidAt, currency: 'EUR', paymentMethod: 'Espèces' }
      ]
    });
    assert.equal(created.status, 201, created.raw);
    const invoiceId = created.body.invoice?.id ?? created.body.invoiceId ?? created.body.id;
    const candidates = async (type) => (await admin.get(`/api/billing/deposit-candidates?type=${type}&officeId=${officeA}`)).body.candidates;

    const cheques = await candidates('cheque');
    assert.equal(cheques.length, 1, 'une ligne pour le seul chèque');
    assert.equal(cheques[0].amountCents, 4000, 'montant du chèque, pas de la facture');
    assert.equal(cheques[0].paymentMethod, 'Chèque');
    assert.equal(cheques[0].comment, 'Chèque de Mme Payeuse, sa mère');
    const cash = await candidates('especes');
    assert.deepEqual(cash.map((row) => row.amountCents), [2000]);

    const deposit = (operationIds) => admin.post('/api/billing/deposits', { type: 'cheque', officeId: officeA, operationIds, occurredAt: paidAt });
    const first = await deposit([cheques[0].operationId]);
    assert.equal(first.status, 201, first.raw);
    const slip = await admin.get(`/api/billing/deposits/${first.body.depositId}/detail`);
    assert.equal(slip.body.detail.deposit.amountCents, 4000, 'bordereau de chèques : 40 €');
    assert.deepEqual(slip.body.detail.items.map((item) => item.amountCents), [4000]);

    // Second onglet ouvert avant la première remise : le même chèque est refusé.
    const second = await deposit([cheques[0].operationId]);
    assert.equal(second.status, 409, second.raw);
    assert.deepEqual(await candidates('cheque'), [], 'le chèque remis n\'est plus proposé');

    // Ni en modifiant une autre remise.
    const other = await admin.post('/api/billing/deposits', { type: 'especes', officeId: officeA, operationIds: [cash[0].operationId], occurredAt: paidAt });
    assert.equal(other.status, 201, other.raw);
    const patch = await admin.patch(`/api/billing/deposits/${other.body.depositId}`, { amount: 60, operationIds: [cash[0].operationId, cheques[0].operationId] });
    assert.ok([400, 409].includes(patch.status), patch.raw);

    // Remplacer les règlements d'une facture remise en banque est refusé (ils seraient recréés).
    const replace = await admin.put(`/api/billing/invoices/${invoiceId}/payments`, { payments: [{ amountCents: 6000, paymentMethod: 'Espèces', paidAt }] });
    assert.equal(replace.status, 409, replace.raw);
  } finally {
    await server.stop();
  }
});
