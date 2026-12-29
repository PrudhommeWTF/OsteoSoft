// Un redémarrage du serveur (donc chaque mise à jour) ne doit rien changer aux fiches patients.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, startTestServer, setupCleanInstance } from './helpers/harness.mjs';

test('une fiche patient complète est identique après redémarrage', async () => {
  let server = await startTestServer();
  try {
    const { client: admin, adminUsername, adminPassword } = await setupCleanInstance(server.baseUrl);
    const filled = {
      occupationOrSchool: 'Menuisière', hobbies: 'Escalade', primaryDoctor: 'Dr Fictif', socialSecurityNumber: 'NSS-FICTIF',
      insuranceNumber: 'MUT-42', referredBy: 'Une collègue', manualPreference: 'Gaucher', generalRemarks: 'Remarque', city: 'Nantes'
    };
    const created = await admin.post('/api/patients', { sex: 'Femme', lastName: 'Redemarrage', firstName: 'Test', consentSigned: true, ...filled });
    assert.equal(created.status, 201, created.raw);
    const url = `/api/patients/${created.body.patient.id}`;
    const { updatedAt: _before, ...before } = (await admin.get(url)).body.patient;
    for (const [key, value] of Object.entries(filled)) assert.equal(before[key], value, key);

    // stop() supprime le dossier : on redémarre sur une copie.
    const dir = mkdtempSync(join(tmpdir(), 'osteosoft-redemarrage-'));
    cpSync(server.dir, dir, { recursive: true });
    const { dataKey } = server;
    await server.stop();
    server = await startTestServer({ dir, dataKey });
    const again = createClient(server.baseUrl);
    assert.equal((await again.login(adminUsername, adminPassword)).status, 200);
    const { updatedAt: _after, ...after } = (await again.get(url)).body.patient;
    assert.deepEqual(after, before);
  } finally {
    await server.stop();
  }
});
