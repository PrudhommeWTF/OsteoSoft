// Enregistrer une fiche ne doit pas effacer ses antécédents : une fiche reprise de WebOsteo a ses
// antécédents en lignes et un texte vide. Données entièrement fictives.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer, setupCleanInstance } from './helpers/harness.mjs';

let server;
let admin;
before(async () => {
  server = await startTestServer();
  ({ client: admin } = await setupCleanInstance(server.baseUrl));
});
after(async () => { await server?.stop(); });

test('antécédents en lignes gardés à l enregistrement, remplacés quand la liste change', async () => {
  const id = (await admin.post('/api/patients', { sex: 'Femme', lastName: 'Reprise', firstName: 'Iris', consentSigned: true })).body.patient.id;
  const db = new Database(server.dbPath);
  try {
    // Comme l'import WebOsteo : une ligne, le texte de la fiche reste vide (valeurs en clair, lues telles quelles).
    db.prepare(`INSERT INTO patient_antecedents (patient_id, date_precision, date_display, category, description, important, sort_key)
      VALUES (?, 'date', '', 'Chirurgie', 'Appendicectomie', 0, 99)`).run(id);
    const count = () => db.prepare('SELECT COUNT(*) AS n FROM patient_antecedents WHERE patient_id = ?').get(id).n;

    assert.equal((await admin.put(`/api/patients/${id}`, { city: 'Brest', medicalHistory: '' })).status, 204);
    assert.equal(count(), 1, 'la ville change, les antécédents restent');

    const list = JSON.stringify([{ datePrecision: 'year', date: '2019', category: 'Traumatologie', description: 'Entorse cheville', important: true }]);
    assert.equal((await admin.put(`/api/patients/${id}`, { medicalHistory: list })).status, 204);
    const antecedents = (await admin.get(`/api/patients/${id}/antecedents`)).body.antecedents;
    assert.deepEqual(antecedents.map((a) => a.description), ['Entorse cheville'], 'la liste modifiée remplace les lignes');
  } finally {
    db.close();
  }
});
