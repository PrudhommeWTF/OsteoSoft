// Facture et consultation d'un autre cabinet (revue du 17 décembre, constat 14). Sur un patient de
// son cabinet, une personne qui a le droit de facturer créait une facture citant l'identifiant d'une
// consultation du cabinet B : la consultation disparaissait de la liste « à facturer » de B et sa date
// apparaissait dans la facture. La consultation doit être celle du patient de la facture.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, openTestDb } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

const RIGHTS = ['read-patient-record', 'create-patient-record', 'create-consultation', 'invoice-consultation', 'read-billing-kpis', 'read-patient-list'];

/** @param {any} client @param {string} lastName @param {number} officeId */
async function patientWithConsultation(client, lastName, officeId) {
  const created = await client.post('/api/patients', { sex: 'Femme', lastName, firstName: 'Test', consentSigned: true });
  assert.equal(created.status, 201, created.raw);
  const patientId = created.body.patient?.id ?? created.body.id;
  const consultation = await client.post(`/api/patients/${patientId}/consultations`, {
    startedAt: new Date().toISOString(), practitioner: 'Praticien', title: 'Séance', reasonItems: [], officeId
  });
  assert.equal(consultation.status, 201, consultation.raw);
  return { patientId, consultationId: consultation.body.consultation?.id ?? consultation.body.id };
}

test('facture : la consultation citée doit être celle du patient de la facture', async () => {
  const server = await startTestServer();
  try {
    const { a, b, officeA, officeB } = await twoOffices(server, RIGHTS);
    const own = await patientWithConsultation(a, 'Patiente-A', officeA);
    const foreign = await patientWithConsultation(b, 'Patiente-B', officeB);
    const invoice = (/** @type {number} */ consultationId) => a.post('/api/billing/invoices', {
      patientId: own.patientId, consultationId, officeId: officeA, amountCents: 5000, status: 'impayee',
      issuedAt: new Date().toISOString(), currency: 'EUR', payments: [],
      lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: 5000, vatRate: 0, displayOrder: 0 }]
    });

    const attack = await invoice(foreign.consultationId);
    assert.equal(attack.status, 403, attack.raw);
    // La consultation de B reste à facturer : aucune facture ne la cite.
    const db = openTestDb(server);
    try {
      assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices WHERE consultation_id = ?').get(foreign.consultationId).n, 0);
    } finally {
      db.close();
    }

    // Sa propre consultation se facture normalement.
    const legit = await invoice(own.consultationId);
    assert.equal(legit.status, 201, legit.raw);

    // Une seule facture en cours par séance : le second envoi est refusé et dit laquelle existe.
    const again = await invoice(own.consultationId);
    assert.equal(again.status, 409, again.raw);
    assert.equal(again.body.code, 'CONSULTATION_ALREADY_INVOICED');
    assert.equal(again.body.invoiceId, legit.body.invoiceId);
    assert.ok(again.body.message.includes(legit.body.invoiceNumber));
    const numbers = openTestDb(server);
    try {
      assert.equal(numbers.prepare('SELECT COUNT(*) n FROM invoices WHERE consultation_id = ?').get(own.consultationId).n, 1);
    } finally {
      numbers.close();
    }
  } finally {
    await server.stop();
  }
});
