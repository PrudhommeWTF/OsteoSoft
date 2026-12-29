// Un total réglé supérieur au montant de la facture est refusé (l'application ne gère pas de trop-perçu).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

test('trop-perçu refusé, à la création de la facture comme à la modification des règlements', async () => {
  const server = await startTestServer();
  try {
    const { admin, officeA } = await twoOffices(server, ['read-billing-kpis']);
    const patient = await admin.post('/api/patients', { sex: 'Femme', lastName: 'Reglement', firstName: 'Anne', consentSigned: true, officeId: officeA });
    const patientId = patient.body.patient?.id ?? patient.body.id;
    const paidAt = new Date().toISOString();
    const body = (payments) => ({
      patientId, officeId: officeA, amountCents: 6000, status: 'payee', issuedAt: paidAt, currency: 'EUR',
      lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: 6000, vatRate: 0, displayOrder: 0 }], payments
    });

    // Faute de frappe : 600 € réglés sur une facture de 60 €.
    const typo = await admin.post('/api/billing/invoices', body([{ amountCents: 60000, paidAt, paymentMethod: 'Espèces' }]));
    assert.equal(typo.status, 400, typo.raw);
    const created = await admin.post('/api/billing/invoices', body([{ amountCents: 6000, paidAt, paymentMethod: 'Espèces' }]));
    assert.equal(created.status, 201, created.raw);
    const invoiceId = created.body.invoice?.id ?? created.body.invoiceId ?? created.body.id;
    const over = await admin.put(`/api/billing/invoices/${invoiceId}/payments`, { payments: [{ amountCents: 6001, paidAt, paymentMethod: 'Espèces' }] });
    assert.equal(over.status, 400, over.raw);
    assert.equal((await admin.put(`/api/billing/invoices/${invoiceId}/payments`, { payments: [{ amountCents: 6000, paidAt, paymentMethod: 'Espèces' }] })).status, 200);
  } finally {
    await server.stop();
  }
});
