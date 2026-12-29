// Règlements et écran Opérations : un total réglé supérieur au montant de la facture est refusé
// (l'application ne gère pas de trop-perçu) ; « supprimer » une facture en action groupée est refusé
// (seule l'annulation est permise) ; changer le propriétaire ne remet pas la rétrocession à zéro.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

test('trop-perçu refusé, suppression groupée d\'une facture refusée, propriétaire changé sans perdre la rétrocession', async () => {
  const server = await startTestServer();
  try {
    const { admin, officeA, userA } = await twoOffices(server, ['read-billing-kpis']);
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

    const operationId = `invoice:${invoiceId}`;
    const removal = await admin.patch('/api/billing/operations/bulk', { operationIds: [operationId], delete: true });
    assert.equal(removal.status, 400, removal.raw);

    const retro = await admin.patch('/api/billing/operations/bulk', { operationIds: [operationId], retrocessionPercent: 30, retrocessionRecipient: 'Collaborateur' });
    assert.equal(retro.status, 204, retro.raw);
    const owner = await admin.patch('/api/billing/operations/bulk', { operationIds: [operationId], ownerUserId: userA });
    assert.equal(owner.status, 204, owner.raw);

    // Jusqu'à demain : une fin de période fixée au 28 faisait échouer ce test les derniers jours du mois.
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const operations = await admin.get(`/api/billing/operations?from=${paidAt.slice(0, 7)}-01&to=${tomorrow}&officeId=${officeA}`);
    const row = operations.body.operations.find((item) => item.id === operationId);
    assert.ok(row, 'la facture reste dans la comptabilité');
    assert.equal(row.ownerUserId, userA);
    assert.equal(row.retrocessionPercent, 30, 'rétrocession conservée');
    assert.equal(row.retrocessionRecipient, 'Collaborateur');
  } finally {
    await server.stop();
  }
});
