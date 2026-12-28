// Recettes : une facture de 60 € payée par chèque puis remise en banque compte 60 €, pas 120 €
// (la remise déplace un argent déjà compté) ; une facture annulée compte 0 €. L'écran Opérations,
// le badge du mois (tableau de bord), les statistiques, l'export comptable et le livre des recettes
// donnent tous le même total.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

test('recettes : 60 € par chèque remis en banque = 60 €, facture annulée = 0 €, même total partout', async () => {
  const server = await startTestServer();
  try {
    const { admin, officeA } = await twoOffices(server, ['read-billing-kpis']);
    const patient = await admin.post('/api/patients', { sex: 'Femme', lastName: 'Recette', firstName: 'Anne', consentSigned: true, officeId: officeA });
    const patientId = patient.body.patient?.id ?? patient.body.id;
    const now = new Date();
    const issuedAt = new Date(now.getTime() - 60_000).toISOString();
    const invoice = async (payment) => {
      const created = await admin.post('/api/billing/invoices', {
        patientId, officeId: officeA, amountCents: 6000, status: 'payee', issuedAt, currency: 'EUR', paymentMethod: payment.paymentMethod,
        lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: 6000, vatRate: 0, displayOrder: 0 }],
        payments: [{ amountCents: 6000, paidAt: issuedAt, currency: 'EUR', ...payment }]
      });
      assert.equal(created.status, 201, created.raw);
      return created.body.invoice?.id ?? created.body.invoiceId ?? created.body.id;
    };

    const byCheque = await invoice({ paymentMethod: 'Chèque', bankName: 'Banque test', chequeNumber: '1234567' });
    const deposit = await admin.post('/api/billing/deposits', { type: 'cheque', officeId: officeA, operationIds: [`invoice:${byCheque}`], occurredAt: now.toISOString() });
    assert.equal(deposit.status, 201, deposit.raw);
    const cancelled = await invoice({ paymentMethod: 'Espèces' });
    assert.equal((await admin.del(`/api/billing/invoices/${cancelled}`)).status, 200);

    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const period = `from=${month}-01&to=${month}-${lastDay}&officeId=${officeA}`;

    const operations = await admin.get(`/api/billing/operations?${period}`);
    assert.equal(operations.body.stats.creditCents, 6000, 'écran Opérations');
    const depositRow = operations.body.operations.find((row) => row.sourceType === 'deposit');
    assert.equal(depositRow.creditCents, 0, 'la remise n\'est pas une recette');
    assert.equal(depositRow.bankDepositCents, 6000, 'la remise reste visible comme mouvement de banque');

    assert.equal((await admin.get(`/api/billing/monthly-revenue?officeId=${officeA}`)).body.amountCents, 6000, 'badge du mois');

    const statistics = await admin.post('/api/statistics/query', {
      from: `${month}-01`, to: `${month}-${lastDay}`, officeId: officeA, practitionerId: null,
      charts: [{ measure: 'collected', dimension: 'time', split: null, display: 'bar' }]
    });
    assert.equal(statistics.status, 200, statistics.raw);
    assert.equal(statistics.body.charts[0].total, 6000, 'statistiques');

    const csv = await admin.get(`/api/billing/export?${period}&format=excel`);
    const lines = csv.raw.replace(/^﻿/, '').trim().split('\n').map((line) => line.split(';'));
    const creditColumn = lines[0].indexOf('Credit');
    const exported = lines.slice(1).reduce((sum, cells) => sum + Math.round(Number(cells[creditColumn]) * 100), 0);
    assert.equal(exported, 6000, 'export comptable');

    assert.equal((await admin.get(`/api/billing/recettes?${period}`)).body.totalCents, 6000, 'livre des recettes');
  } finally {
    await server.stop();
  }
});
