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
      insuranceNumber: 'MUT-42', referredBy: 'Une collègue', manualPreference: 'Gaucher', generalRemarks: 'Remarque', antecedentRemarks: 'Remarque sur les antécédents', city: 'Nantes'
    };
    const created = await admin.post('/api/patients', { sex: 'Femme', lastName: 'Redemarrage', firstName: 'Test', consentSigned: true, ...filled });
    assert.equal(created.status, 201, created.raw);
    const url = `/api/patients/${created.body.patient.id}`;
    const { updatedAt: _before, ...before } = (await admin.get(url)).body.patient;
    for (const [key, value] of Object.entries(filled)) assert.equal(before[key], value, key);

    // Numéros et sexe tels que saisis : fixe seul, numéros effacés, nom d'une ancienne fiche de démonstration.
    const others = [];
    for (const [fields, changes] of [
      [{ lastName: 'Fixe', landlinePhone: '02 40 00 00 01' }, null],
      [{ lastName: 'Efface', mobilePhone: '06 00 00 00 01', landlinePhone: '02 40 00 00 02' }, { mobilePhone: '', landlinePhone: '' }],
      [{ lastName: 'JOLY', firstName: 'Pierre', sex: 'Femme' }, null]
    ]) {
      const added = await admin.post('/api/patients', { sex: 'Homme', firstName: 'Test', consentSigned: true, ...fields });
      assert.equal(added.status, 201, added.raw);
      const otherUrl = `/api/patients/${added.body.patient.id}`;
      if (changes) assert.equal((await admin.put(otherUrl, changes)).status, 204);
      others.push([otherUrl, (await admin.get(otherUrl)).body.patient]);
    }
    assert.deepEqual([others[0][1].mobilePhone, others[0][1].landlinePhone], ['', '02 40 00 00 01']);
    assert.deepEqual([others[1][1].phone, others[1][1].mobilePhone, others[1][1].landlinePhone], ['Non renseigne', '', '']);
    // Modifier autre chose ne touche pas au numéro.
    assert.equal((await admin.put(others[0][0], { city: 'Nantes' })).status, 204);
    others[0][1] = (await admin.get(others[0][0])).body.patient;
    assert.deepEqual([others[0][1].phone, others[0][1].mobilePhone], ['02 40 00 00 01', '']);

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
    for (const [otherUrl, expected] of others) assert.deepEqual((await again.get(otherUrl)).body.patient, expected);
  } finally {
    await server.stop();
  }
});
