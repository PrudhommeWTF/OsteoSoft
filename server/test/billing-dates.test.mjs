// Dates de facturation : une date qui n'existe pas est refusée, et ne consomme aucun numéro de facture.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';
import { isRealDate } from '../lib/billing.mjs';

test('isRealDate : jours du calendrier, avec ou sans heure', () => {
  for (const ok of ['2026-06-12', '2028-02-29', '2026-06-12T10:00:00.000Z', '2026-06-12T10:00', '2026-06-12 10:00:00', '2026-01-01T00:30:00+02:00']) {
    assert.equal(isRealDate(ok), true, ok);
  }
  for (const bad of ['', 'pas une date', 'facture 3', '3', '12/06/2026', '2026-02-30', '2026-02-30T10:00:00Z', '2026-13-01', '2026-06-12Tmidi', '2026-06-12T99:00']) {
    assert.equal(isRealDate(bad), false, bad);
  }
});

test('facture, règlement, dépense et remise : date invalide refusée, rien n\'est écrit', async () => {
  const server = await startTestServer();
  try {
    const { admin, officeA } = await twoOffices(server, ['read-billing-kpis']);
    const patient = await admin.post('/api/patients', { sex: 'Femme', lastName: 'Datee', firstName: 'Anne', consentSigned: true, officeId: officeA });
    const patientId = patient.body.patient?.id ?? patient.body.id;
    const invoice = (extra) => admin.post('/api/billing/invoices', { patientId, officeId: officeA, amountCents: 6000, status: 'impayee', payments: [], ...extra });

    const first = await invoice({ issuedAt: '2026-06-10' });
    assert.equal(first.status, 201, first.raw);
    for (const issuedAt of ['pas une date', '', '2026-02-30', '10/06/2026']) {
      const refused = await invoice({ issuedAt });
      assert.equal(refused.status, 400, `${issuedAt} : ${refused.raw}`);
      assert.equal(refused.body.message, 'Date invalide.');
    }
    const badPayment = await invoice({ issuedAt: '2026-06-10', payments: [{ amountCents: 6000, paymentMethod: 'Espèces', paidAt: 'hier' }] });
    assert.equal(badPayment.status, 400, badPayment.raw);

    const second = await invoice({ issuedAt: '2026-06-11T09:00:00.000Z' });
    assert.equal(second.status, 201, second.raw);
    const sequence = (response) => Number(/(\d+)$/.exec(response.body.invoiceNumber)[1]);
    assert.equal(sequence(second), sequence(first) + 1, 'aucun numéro perdu par les refus');

    const payments = (paidAt) => admin.put(`/api/billing/invoices/${first.body.invoiceId}/payments`, { payments: [{ amountCents: 6000, paymentMethod: 'Espèces', paidAt }] });
    assert.equal((await payments('hier')).status, 400);
    assert.equal((await payments('2026-06-12')).status, 200);

    const expense = (occurredAt) => admin.post('/api/billing/expenses', { title: 'Loyer', amount: 10, officeId: officeA, occurredAt });
    assert.equal((await expense('hier')).status, 400);
    assert.equal((await expense('2026-06-12')).status, 201);
    const deposit = await admin.post('/api/billing/deposits', { type: 'especes', officeId: officeA, occurredAt: 'hier', operationIds: [] });
    assert.equal(deposit.status, 400, deposit.raw);
    assert.equal(deposit.body.message, 'Date invalide.');
  } finally {
    await server.stop();
  }
});
