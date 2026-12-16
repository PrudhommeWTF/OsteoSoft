// Facture annulée : aucun règlement possible (route d'une facture et règlement groupé), elle ne
// redevient jamais « payée », et elle sort des factures à régler (retards du tableau de bord).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';
import { computeInvoiceStatusFromPayments } from '../lib/billing.mjs';

test('statut : un règlement ne fait jamais redevenir « payée » une facture annulée', () => {
  assert.equal(computeInvoiceStatusFromPayments(6000, [{ amountCents: 6000 }], 'annulee'), 'annulee');
});

test('facture annulée : règlements refusés, statut inchangé, hors des factures à régler', async () => {
  const server = await startTestServer();
  try {
    const { admin, officeA } = await twoOffices(server, ['read-billing-kpis']);
    const patient = await admin.post('/api/patients', { sex: 'Femme', lastName: 'Annulee', firstName: 'Anne', consentSigned: true, officeId: officeA });
    const patientId = patient.body.patient?.id ?? patient.body.id;
    const issuedAt = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();
    const created = await admin.post('/api/billing/invoices', {
      patientId, officeId: officeA, amountCents: 6000, status: 'impayee', issuedAt, currency: 'EUR',
      lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: 6000, vatRate: 0, displayOrder: 0 }], payments: []
    });
    assert.equal(created.status, 201, created.raw);
    const invoiceId = created.body.invoice?.id ?? created.body.invoiceId ?? created.body.id;
    assert.equal((await admin.del(`/api/billing/invoices/${invoiceId}`)).status, 200);

    const single = await admin.put(`/api/billing/invoices/${invoiceId}/payments`, {
      payments: [{ amountCents: 6000, paymentMethod: 'Espèces', paidAt: new Date().toISOString() }]
    });
    assert.equal(single.status, 409, single.raw);
    const grouped = await admin.post('/api/billing/invoice-payments/grouped', {
      invoiceIds: [invoiceId], payment: { amountCents: 6000, paymentMethod: 'Espèces' }
    });
    assert.equal(grouped.status, 409, grouped.raw);

    const detail = await admin.get(`/api/billing/invoices/${invoiceId}`);
    assert.equal(detail.body.invoice.status, 'annulee');
    assert.equal(detail.body.invoice.paidAmountCents, 0);
    assert.equal(detail.body.invoice.remainingAmountCents, 0);

    const insights = await admin.get(`/api/billing/insights?officeId=${officeA}`);
    assert.equal(insights.status, 200, insights.raw);
    assert.ok(!JSON.stringify(insights.body).includes('Annulee'), 'pas dans les retards de paiement');
  } finally {
    await server.stop();
  }
});
