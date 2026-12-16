// Le manifeste d'une sauvegarde porte la vraie version du logiciel (et non « 0.0.2 ») ; une
// sauvegarde faite par une version plus récente que celle en service est refusée avant toute
// écriture, et les anciennes sauvegardes marquées « 0.0.2 » restent restaurables.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startTestServer, setupCleanInstance, downloadBackup } from './helpers/harness.mjs';
import { dumpDatabase, assertDatabaseUnchanged } from './helpers/backup-tools.mjs';

const { version: APP_VERSION } = createRequire(import.meta.url)('../../package.json');

test('version des sauvegardes : écrite, plus récente refusée, 0.0.2 acceptée', async () => {
  const server = await startTestServer();
  try {
    const { client } = await setupCleanInstance(server.baseUrl);
    const created = await client.post('/api/patients', { sex: 'Femme', lastName: 'Version', firstName: 'Iris', consentSigned: true });
    assert.equal(created.status, 201, created.raw);
    const backup = await downloadBackup(client);
    assert.equal(backup.manifest.appVersion, APP_VERSION, 'version réelle du logiciel');

    const before = dumpDatabase(server);
    const newer = await client.post('/api/data-management/restore', { ...backup, manifest: { ...backup.manifest, appVersion: '99.0.0' } });
    assert.equal(newer.status, 400, newer.raw);
    assert.match(newer.body.message, /OsteoSoft 99\.0\.0, plus récent que la version en service/);
    assert.match(newer.body.message, /Rien n'a été modifié/);
    assertDatabaseUnchanged(before, dumpDatabase(server));

    const legacy = await client.post('/api/data-management/restore', { ...backup, manifest: { ...backup.manifest, appVersion: '0.0.2', appMajorVersion: 0 } });
    assert.equal(legacy.status, 200, legacy.raw);
  } finally {
    await server.stop();
  }
});
