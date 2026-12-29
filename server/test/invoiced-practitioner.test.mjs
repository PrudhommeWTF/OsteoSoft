// Séance facturée : son praticien ne change plus, par aucun des deux chemins qui l'écrivent, tant que
// la facture n'est pas annulée. Le reste de la séance reste modifiable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer, setupCleanInstance, createUser } from './helpers/harness.mjs';

test('praticien d\'une séance facturée : bloqué, puis libre après annulation de la facture', async () => {
  const server = await startTestServer();
  let db;
  try {
    const { client: admin, officeId } = await setupCleanInstance(server.baseUrl);
    db = new Database(server.dbPath);
    const password = 'Praticienne-2026!x';
    const nadia = await createUser(admin, { username: 'nadia', password, profileId: 'super-admin', officeIds: [officeId] });
    await createUser(admin, { username: 'sophie', password, profileId: 'super-admin', officeIds: [officeId] });
    const appointment = await admin.post('/api/appointments', {
      startsAt: '2026-03-02T09:00:00.000Z', status: 'A confirmer', reason: '', patientLastName: 'Roux', patientFirstName: 'Alix', officeId
    });
    assert.equal(appointment.status, 201, appointment.raw);
    const appointmentId = appointment.body.appointment?.id ?? appointment.body.id;
    const meta = (practitioner) => admin.patch(`/api/appointments/${appointmentId}/consultation-meta`, { title: 'Séance', practitioner });
    const id = (await meta('nadia Test')).body.consultation.id;
    const saved = () => db.prepare('SELECT practitioner, user_id, patient_id FROM consultations WHERE id = ?').get(id);
    const patientId = saved().patient_id;
    const edit = (changes) => admin.patch(`/api/consultations/${id}`, {
      startedAt: '2026-03-02T09:00:00.000Z', practitioner: 'nadia Test', title: 'Séance', important: false, heightCm: null, weightKg: null,
      evaBefore: 0, evaAfter: 0, profile: 'Adulte', reasonItems: [], motifMainHtml: '', testsHtml: '', schemaHtml: '', treatmentsHtml: '', remarksHtml: '', ...changes
    });
    const invoice = async () => {
      const r = await admin.post('/api/billing/invoices', {
        patientId, consultationId: id, officeId, amountCents: 6000, status: 'impayee', issuedAt: new Date(Date.now() - 60_000).toISOString(), currency: 'EUR', payments: [],
        lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: 6000, vatRate: 0, displayOrder: 0 }]
      });
      assert.equal(r.status, 201, r.raw);
      return r.body.invoiceId;
    };
    const listed = async () => (await admin.get(`/api/patients/${patientId}/consultations`)).body.consultations.find((c) => c.id === id).billingInvoiceId;

    const invoiceId = await invoice();
    assert.equal(await listed(), invoiceId);
    for (const refused of [await edit({ practitioner: 'sophie Test', title: 'Autre' }), await edit({ practitioner: '' }), await meta('sophie Test')]) {
      assert.equal(refused.status, 409, refused.raw);
      assert.equal(refused.body.code, 'PRACTITIONER_INVOICED');
      assert.match(refused.body.message, /nadia Test/);
    }
    assert.equal(saved().practitioner, 'nadia Test');

    // Le reste se modifie toujours, même quand le praticien a quitté le cabinet.
    db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(nadia);
    assert.equal((await edit({ title: 'Séance relue' })).status, 200);
    assert.equal(saved().user_id, nadia);

    // Facture annulée : la séance n'est plus facturée, son praticien se corrige, puis se bloque à nouveau.
    assert.equal((await admin.del(`/api/billing/invoices/${invoiceId}`)).status, 200);
    assert.equal(await listed(), null);
    assert.equal((await edit({ practitioner: 'sophie Test' })).status, 200);
    await invoice();
    assert.equal((await edit({})).status, 409);

    // Séance reprise sans praticien : on peut le renseigner.
    db.prepare("UPDATE consultations SET practitioner = '', user_id = NULL WHERE id = ?").run(id);
    assert.equal((await edit({ practitioner: 'sophie Test' })).status, 200);
  } finally {
    db?.close();
    await server.stop();
  }
});
