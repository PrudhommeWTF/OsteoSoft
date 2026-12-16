// Comptabilité : demander les opérations, les recettes ou l'export du cabinet B depuis le cabinet A
// est refusé (403) ; avant, le cabinet inaccessible était ignoré et la réponse contenait les
// opérations de tous les cabinets. Un compte sans cabinet ne voit aucune opération.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

const RIGHTS = ['read-billing-kpis', 'export-billing'];
const PAID_AT = '2026-04-05T10:00:00.000Z';
const PERIOD = 'from=2026-04-01&to=2026-04-30';

test('comptabilité : cabinet B refusé depuis A, rien pour un compte sans cabinet', async () => {
  const server = await startTestServer();
  try {
    const { admin, a, orphan, officeB } = await twoOffices(server, RIGHTS);
    const patient = await admin.post('/api/patients', { sex: 'Femme', lastName: 'Comptable', firstName: 'Berthe', consentSigned: true, officeId: officeB });
    assert.equal(patient.status, 201, patient.raw);
    const invoice = await admin.post('/api/billing/invoices', {
      patientId: patient.body.patient?.id ?? patient.body.id,
      officeId: officeB,
      amountCents: 5000,
      status: 'payee',
      issuedAt: PAID_AT,
      currency: 'EUR',
      paymentMethod: 'Espèces',
      lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: 5000, vatRate: 0, displayOrder: 0 }],
      payments: [{ amountCents: 5000, paidAt: PAID_AT, currency: 'EUR', paymentMethod: 'Espèces' }]
    });
    assert.equal(invoice.status, 201, invoice.raw);
    const leaks = (body) => JSON.stringify(body ?? '').includes('Comptable');

    // Contrôle : le super administrateur voit l'opération du cabinet B.
    assert.ok(leaks((await admin.get(`/api/billing/operations?${PERIOD}&officeId=${officeB}`)).body));

    for (const path of [
      `/api/billing/operations?${PERIOD}`,
      `/api/billing/recettes?${PERIOD}`,
      `/api/billing/export?${PERIOD}`,
      '/api/billing/monthly-revenue?',
      '/api/invoices/summary?'
    ]) {
      const refused = await a.get(`${path}&officeId=${officeB}`);
      assert.equal(refused.status, 403, `${path} (cabinet B demandé depuis A)`);
      assert.ok(!leaks(refused.body), path);

      for (const [who, client] of [['A', a], ['sans cabinet', orphan]]) {
        const own = await client.get(path);
        assert.equal(own.status, 200, `${path} (${who}) : ${own.raw?.slice(0, 200)}`);
        assert.ok(!leaks(own.body), `${path} (${who}) ne montre rien du cabinet B`);
      }
    }
  } finally {
    await server.stop();
  }
});
