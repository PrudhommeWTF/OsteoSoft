// Recherche rapide (barre du haut) : sans accents ni majuscules, comme la recherche avancée.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupCleanInstance, startTestServer } from './helpers/harness.mjs';

test('recherche rapide : « helene » trouve « Hélène », « lefevre » trouve « LEFÈVRE »', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId } = await setupCleanInstance(server.baseUrl);
    for (const [lastName, firstName] of [['Accent', 'Hélène'], ['LEFÈVRE', 'Paul'], ['Autre', 'Marc']]) {
      const created = await admin.post('/api/patients', { sex: 'Femme', lastName, firstName, consentSigned: true, officeId });
      assert.ok(created.status < 300, created.raw);
    }
    const names = async (search) => (await admin.get(`/api/patients?search=${encodeURIComponent(search)}`)).body.patients
      .map((patient) => patient.fullName).sort();

    assert.equal((await names('helene')).length, 1);
    assert.match((await names('helene'))[0], /Hélène/);
    assert.match((await names('lefevre'))[0] ?? '', /LEFÈVRE/);
    assert.match((await names('Lefèvre'))[0] ?? '', /LEFÈVRE/, 'une saisie accentuée trouve toujours');
    assert.deepEqual(await names('zzz'), []);
  } finally {
    await server.stop();
  }
});
