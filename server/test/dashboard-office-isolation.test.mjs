// Tableau de bord et cabinet demandé par la requête. Avant la correction, le responsable du cabinet A :
// - voyait sur son tableau de bord les patients récents, impayés et répartitions du cabinet B ;
// - obtenait le tableau de bord (et les compteurs de l'agenda) du cabinet B en ajoutant ?officeId=B ;
// - pouvait ranger une consultation dans le cabinet B en le nommant dans la requête.
// Un compte sans cabinet voyait les impayés de tous les cabinets.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, openTestDb } from './helpers/harness.mjs';
import Database from 'better-sqlite3';
import { twoOffices } from './helpers/two-offices.mjs';

const RIGHTS = ['read-dashboard', 'read-agenda', 'read-patient-record', 'create-patient-record', 'read-patient-list',
  'create-consultation', 'read-consultation'];

const consultation = (officeId) => ({
  startedAt: '2026-03-01T09:00:00.000Z', title: 'Consultation', practitioner: 'Praticien', reasonItems: [],
  heightCm: null, weightKg: null, evaBefore: 0, evaAfter: 0, profile: 'Adulte', important: false,
  motifMainHtml: '', testsHtml: '', schemaHtml: '', treatmentsHtml: '', remarksHtml: '', officeId
});

test('tableau de bord : rien du cabinet B pour le responsable du cabinet A, rien pour un compte sans cabinet', async () => {
  const server = await startTestServer();
  try {
    const { a, b, orphan, officeA, officeB } = await twoOffices(server, RIGHTS);
    const patientA = (await a.post('/api/patients', { sex: 'Femme', lastName: 'Alpha', firstName: 'Anne', consentSigned: true })).body.patient.id;
    const patientB = (await b.post('/api/patients', { sex: 'Homme', lastName: 'Bravo', firstName: 'Bruno', consentSigned: true })).body.patient.id;

    const writable = new Database(server.dbPath);
    try {
      for (const [patientId, officeId] of [[patientA, officeA], [patientB, officeB]]) {
        writable.prepare('UPDATE patients SET last_visit = ? WHERE id = ?').run('2026-03-01', patientId);
        writable.prepare(`INSERT INTO consultations (patient_id, started_at, office_id, practitioner, title, important, eva_before, eva_after, profile)
                          VALUES (?, '2026-03-01T09:00:00.000Z', ?, 'Praticien', '', 0, 0, 0, 'Adulte')`).run(patientId, officeId);
        writable.prepare(`INSERT INTO invoices (patient_id, invoice_number, amount_cents, status, issued_at, due_at, office_id, notes_cipher)
                          VALUES (?, ?, 5000, 'impayee', '2026-03-01', '2026-03-31', ?, '')`).run(patientId, `F-${officeId}`, officeId);
      }
      // Facture sans cabinet d'un patient du cabinet B (ancienne donnée) : pas pour le cabinet A non plus.
      writable.prepare(`INSERT INTO invoices (patient_id, invoice_number, amount_cents, status, issued_at, due_at, office_id, notes_cipher)
                        VALUES (?, 'F-SANS', 5000, 'impayee', '2026-03-01', '2026-03-31', NULL, '')`).run(patientB);
    } finally {
      writable.close();
    }

    // 1. Sans filtre : seulement le cabinet A.
    const own = await a.get('/api/dashboard');
    assert.equal(own.status, 200, own.raw);
    assert.deepEqual(own.body.recentPatients.map((p) => p.id), [patientA]);
    assert.deepEqual(own.body.pendingPayments.map((p) => p.patientId).sort(), [patientA, patientA], 'facture et consultation non facturée du seul cabinet A');
    assert.equal(own.body.patientsBySex.find((s) => s.label === 'Homme').count, 0, 'le patient du cabinet B n\'est pas compté');

    // 2. En demandant le cabinet B : refus, au tableau de bord comme à l'agenda.
    assert.equal((await a.get(`/api/dashboard?officeId=${officeB}`)).status, 403);
    assert.equal((await a.get(`/api/appointments?officeId=${officeB}`)).status, 403);
    assert.equal((await a.get(`/api/dashboard?officeId=${officeA}`)).status, 200);

    // 3. Compte sans cabinet : aucun accès.
    assert.equal((await orphan.get('/api/dashboard')).status, 403);

    // 4. Écrire une consultation dans le cabinet B, depuis une fiche du cabinet A ou avec une nouvelle fiche.
    assert.equal((await a.post(`/api/patients/${patientA}/consultations`, consultation(officeB))).status, 403);
    const withNote = await a.post('/api/patients', {
      sex: 'Femme', lastName: 'Charlie', firstName: 'Claire', consentSigned: true,
      consultationNote: JSON.stringify({ title: 'Première', officeId: officeB, startedAt: '2026-03-02T09:00:00.000Z' })
    });
    assert.equal(withNote.status, 403, withNote.raw);
    const db = openTestDb(server);
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM consultations WHERE office_id = ?').get(officeB).n, 1, 'aucune consultation ajoutée au cabinet B');
    } finally {
      db.close();
    }
    assert.equal((await a.post(`/api/patients/${patientA}/consultations`, consultation(officeA))).status, 201);
  } finally {
    await server.stop();
  }
});
