// Restauration .zip depuis Paramètres → Sauvegardes : elle est tracée dans le journal d'audit,
// comme la restauration chiffrée, celle du premier démarrage et celle de import-backup.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, setupCleanInstance, downloadBackup, openTestDb } from './helpers/harness.mjs';

test('restauration .zip depuis les Paramètres : entrée RESTORE dans le journal', async () => {
  const server = await startTestServer();
  try {
    const { client } = await setupCleanInstance(server.baseUrl);
    assert.equal((await client.post('/api/patients', { sex: 'Femme', lastName: 'Tracee', firstName: 'Lou', consentSigned: true })).status, 201);
    const backup = await downloadBackup(client);
    assert.equal((await client.post('/api/data-management/restore', backup)).status, 200);

    const db = openTestDb(server);
    try {
      const row = db.prepare("SELECT metadata FROM audit_logs WHERE action = 'RESTORE' AND entity = 'data-management' ORDER BY id DESC LIMIT 1").get();
      assert.ok(row, 'entrée RESTORE attendue');
      assert.equal(JSON.parse(row.metadata).encrypted, false);
    } finally {
      db.close();
    }
  } finally {
    await server.stop();
  }
});
