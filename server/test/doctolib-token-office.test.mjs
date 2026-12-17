// Jeton Doctolib limité à un cabinet (revue du 17 décembre, constat 6). Le cabinet choisi à la
// création du jeton était ignoré : un jeton volé lisait les patients de tous les cabinets du compte,
// toute la base pour un administrateur, et créait patients et rendez-vous dans son premier cabinet.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer, createClient, setupCleanInstance, createOffice } from './helpers/harness.mjs';

test('jeton limité au cabinet A : rien hors de A, même pour un administrateur', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId: officeA, adminPassword } = await setupCleanInstance(server.baseUrl);
    // « Annexe » passe avant « Cabinet Test » dans l'ordre alphabétique : c'est le premier cabinet de l'administrateur.
    const annexe = await createOffice(admin, 'Annexe');
    const ids = {};
    for (const [lastName, officeId] of [['Patiente-A', officeA], ['Patiente-Annexe', annexe]]) {
      const r = await admin.post('/api/patients', { sex: 'Femme', lastName, firstName: 'Test', consentSigned: true });
      assert.equal(r.status, 201, r.raw);
      ids[lastName] = r.body.patient?.id ?? r.body.id;
      const db = new Database(server.dbPath);
      try { db.prepare('UPDATE patients SET office_id = ? WHERE id = ?').run(officeId, ids[lastName]); } finally { db.close(); }
    }

    const created = await admin.post('/api/integrations/doctolib/tokens', { label: 'Accueil A', officeId: officeA, password: adminPassword });
    assert.equal(created.status, 201, created.raw);
    const extension = createClient(server.baseUrl);
    const auth = { headers: { Authorization: `Bearer ${created.body.token}` } };

    // Liste des patients : seulement ceux de A.
    const list = await extension.get('/api/patients?search=Patiente', auth);
    assert.equal(list.status, 200, list.raw);
    const names = JSON.stringify(list.body);
    assert.ok(names.includes('Patiente-A'), names);
    assert.ok(!names.includes('Patiente-Annexe'), 'un patient de l\'annexe sort par le jeton de A');

    // Un patient créé par le jeton va dans A, pas dans le premier cabinet du compte.
    const newPatient = await extension.post('/api/patients', { sex: 'Homme', lastName: 'Doctolib', firstName: 'Paul', consentSigned: true }, auth);
    assert.equal(newPatient.status, 201, newPatient.raw);
    const newId = newPatient.body.patient?.id ?? newPatient.body.id;
    const db = new Database(server.dbPath, { readonly: true });
    try {
      assert.equal(db.prepare('SELECT office_id FROM patients WHERE id = ?').get(newId).office_id, officeA);
    } finally {
      db.close();
    }

    // Rendez-vous dans l'annexe, ou pour un patient de l'annexe : refusés.
    const slot = { startsAt: '2027-03-15T09:00:00.000Z', status: 'A confirmer', reason: '' };
    assert.equal((await extension.post('/api/appointments', { ...slot, patientLastName: 'Nouveau', patientFirstName: 'Test', officeId: annexe }, auth)).status, 403);
    assert.equal((await extension.post('/api/appointments', { ...slot, patientId: ids['Patiente-Annexe'] }, auth)).status, 403);
    // Dans A, il fonctionne.
    const own = await extension.post('/api/appointments', { ...slot, patientId: ids['Patiente-A'], officeId: officeA }, auth);
    assert.equal(own.status, 201, own.raw);
  } finally {
    await server.stop();
  }
});
