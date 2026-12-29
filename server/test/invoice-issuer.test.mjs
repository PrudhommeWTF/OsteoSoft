// La facture porte l'identité, les codes et la signature du praticien de la consultation, même quand
// c'est une autre personne qui la génère ou la télécharge. Aucun autre champ du compte ne sort.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer, setupCleanInstance, createUser } from './helpers/harness.mjs';

test('facture : praticien de la consultation, pas la personne connectée', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId } = await setupCleanInstance(server.baseUrl);
    const camille = await createUser(admin, { username: 'camille', password: 'Praticienne-2026!x', profileId: 'super-admin', officeIds: [officeId] });
    const db = new Database(server.dbPath);
    db.prepare("UPDATE users SET last_name = 'Exemple', first_name = 'Camille', siret = '00000000000000', signature_text = 'data:image/png;base64,AAAA' WHERE id = ?").run(camille);

    const patientId = (await admin.post('/api/patients', { sex: 'Femme', lastName: 'Roux', firstName: 'Alix', consentSigned: true, officeId })).body.patient.id;
    const issuedAt = new Date(Date.now() - 60_000).toISOString();
    const consultation = await admin.post(`/api/patients/${patientId}/consultations`, { startedAt: issuedAt, practitioner: 'camille', title: 'Séance', reasonItems: [], officeId });
    assert.equal(consultation.status, 201, consultation.raw);
    const consultationId = db.prepare('SELECT MAX(id) id FROM consultations').get().id;

    const created = await admin.post('/api/billing/invoices', {
      patientId, consultationId, officeId, amountCents: 6000, status: 'impayee', issuedAt, currency: 'EUR', payments: [],
      lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: 6000, vatRate: 0, displayOrder: 0 }]
    });
    assert.equal(created.status, 201, created.raw);
    const expected = {
      lastName: 'Exemple', firstName: 'Camille', nameSuffixText: '', siret: '00000000000000',
      rppsCode: '', apeNafCode: '', adeliCode: '', signatureText: 'data:image/png;base64,AAAA'
    };
    assert.deepEqual(created.body.issuer, expected);
    assert.deepEqual((await admin.get(`/api/billing/invoices/${created.body.invoiceId}`)).body.invoice.issuer, expected);

    // Praticien sans compte (parti, repris de WebOsteo) : son nom seul, jamais les codes ni la signature d'un autre.
    db.prepare("DELETE FROM accounting_operation_meta WHERE source_type = 'invoice' AND source_id = ?").run(created.body.invoiceId);
    db.prepare("UPDATE consultations SET user_id = NULL, practitioner = 'Dominique Ancien' WHERE id = ?").run(consultationId);
    const issuer = async () => (await admin.get(`/api/billing/invoices/${created.body.invoiceId}`)).body.invoice.issuer;
    assert.deepEqual(await issuer(), {
      lastName: 'Dominique Ancien', firstName: '', nameSuffixText: '', siret: '', rppsCode: '', apeNafCode: '', adeliCode: '', signatureText: ''
    });

    // Aucun nom non plus : null, l'interface garde alors la personne connectée.
    db.prepare("UPDATE consultations SET practitioner = '' WHERE id = ?").run(consultationId);
    assert.equal(await issuer(), null);
    db.close();
  } finally {
    await server.stop();
  }
});
