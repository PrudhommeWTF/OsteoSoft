// Dates de facturation à l'heure du cabinet, et non en UTC. Le serveur tourne ici comme dans un
// conteneur sans fuseau (TZ=UTC) : le réglage OSTEOSOFT_TIME_ZONE (Europe/Paris par défaut) doit
// suffire. Une facture émise le 1er janvier 2027 à 0 h 30, heure de Paris, appartient à 2027 (série
// et recettes de janvier) ; celle du 31 décembre 2026 à 23 h 30 reste en 2026. Les changements
// d'heure ne décalent aucun jour.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

async function setup(env) {
  const server = await startTestServer({ env: { TZ: 'UTC', OSTEOSOFT_TIME_ZONE: '', ...env } });
  const { admin, officeA } = await twoOffices(server, ['read-billing-kpis']);
  const patient = await admin.post('/api/patients', { sex: 'Femme', lastName: 'Fuseau', firstName: 'Anne', consentSigned: true, officeId: officeA });
  assert.equal(patient.status, 201, patient.raw);
  const patientId = patient.body.patient?.id ?? patient.body.id;
  const issue = async (issuedAt) => {
    const created = await admin.post('/api/billing/invoices', {
      patientId, officeId: officeA, amountCents: 6000, status: 'payee', issuedAt, currency: 'EUR', paymentMethod: 'Espèces',
      lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: 6000, vatRate: 0, displayOrder: 0 }],
      payments: [{ amountCents: 6000, paidAt: issuedAt, currency: 'EUR', paymentMethod: 'Espèces' }]
    });
    assert.equal(created.status, 201, created.raw);
    return created.body.invoice?.invoiceNumber ?? created.body.invoiceNumber;
  };
  const day = async (from, to = from) => {
    const journal = await admin.get(`/api/billing/recettes?from=${from}&to=${to}&officeId=${officeA}`);
    assert.equal(journal.status, 200, journal.raw);
    return journal.body.entries.map((entry) => entry.invoiceNumber).sort();
  };
  return { server, admin, officeA, issue, day };
}

test('nouvel an : 1er janvier 2027 à 0 h 30 (Paris) en 2027, 31 décembre à 23 h 30 en 2026', async () => {
  const { server, admin, officeA, issue, day } = await setup({});
  try {
    const lateDecember = await issue('2026-12-31T22:30:00.000Z'); // 23 h 30 à Paris
    const newYear = await issue('2026-12-31T23:30:00.000Z'); // 0 h 30 le 1er janvier à Paris
    assert.match(lateDecember, /^2026-/);
    assert.match(newYear, /^2027-/, 'série 2027');
    assert.deepEqual(await day('2027-01-01', '2027-01-31'), [newYear], 'recettes de janvier 2027');
    assert.deepEqual(await day('2026-12-01', '2026-12-31'), [lateDecember], 'recettes de décembre 2026');

    // Export CSV : la date d'encaissement est celle de Paris.
    const csv = await admin.get(`/api/billing/recettes?from=2027-01-01&to=2027-01-31&officeId=${officeA}&format=csv`);
    assert.match(csv.raw, /2027-01-01;/);
    assert.doesNotMatch(csv.raw, /2026-12-31;/);
  } finally {
    await server.stop();
  }
});

test('changement d\'heure : aucun jour décalé (passage à l\'heure d\'été et d\'hiver 2027)', async () => {
  const { server, issue, day } = await setup({});
  try {
    // 28 mars 2027 : 0 h 30 (UTC+1) et 23 h 30 (UTC+2) à Paris, même jour.
    const springEarly = await issue('2027-03-27T23:30:00.000Z');
    const springLate = await issue('2027-03-28T21:30:00.000Z');
    // 31 octobre 2027 : 0 h 30 (UTC+2) et 23 h 30 (UTC+1) à Paris, même jour.
    const autumnEarly = await issue('2027-10-30T22:30:00.000Z');
    const autumnLate = await issue('2027-10-31T22:30:00.000Z');
    assert.deepEqual(await day('2027-03-28'), [springEarly, springLate].sort());
    assert.deepEqual(await day('2027-03-27'), []);
    assert.deepEqual(await day('2027-03-29'), []);
    assert.deepEqual(await day('2027-10-31'), [autumnEarly, autumnLate].sort());
    assert.deepEqual(await day('2027-10-30'), []);
    assert.deepEqual(await day('2027-11-01'), []);
  } finally {
    await server.stop();
  }
});

test('fuseau réglable : un cabinet de Martinique compte à son heure', async () => {
  const { server, issue, day } = await setup({ OSTEOSOFT_TIME_ZONE: 'America/Martinique' });
  try {
    // 31 décembre 2026 à 22 h en Martinique (UTC-4) : déjà le 1er janvier à Paris et en UTC.
    const number = await issue('2027-01-01T02:00:00.000Z');
    assert.match(number, /^2026-/);
    assert.deepEqual(await day('2026-12-31'), [number]);
    assert.deepEqual(await day('2027-01-01'), []);
  } finally {
    await server.stop();
  }
});

test('fuseau inconnu : le serveur refuse de démarrer', async () => {
  const started = await startTestServer({ env: { OSTEOSOFT_TIME_ZONE: 'Europe/Pariss' } }).catch(() => null);
  await started?.stop();
  assert.equal(started, null, 'démarrage refusé');
});
