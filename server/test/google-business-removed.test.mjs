// Intégration Google Business retirée : une installation qui l'avait configurée garde dans sa base
// le code secret du projet Google et le jeton du compte. La table est supprimée au démarrage, et
// les anciennes adresses de l'intégration n'existent plus.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { startTestServer, openTestDb, setupCleanInstance } from './helpers/harness.mjs';

test('Google Business retiré : table et secrets supprimés au démarrage, routes absentes', async () => {
  let server = await startTestServer();
  try {
    const { client, officeId } = await setupCleanInstance(server.baseUrl);
    assert.equal((await client.get(`/api/integrations/google-business?officeId=${officeId}`)).status, 404);

    // Base d'une version précédente, avec une connexion Google enregistrée.
    const dir = mkdtempSync(join(tmpdir(), 'osteosoft-e2e-'));
    mkdirSync(join(dir, 'server', 'data'), { recursive: true });
    const target = join(dir, 'server', 'data', 'osteo.db');
    const source = new Database(server.dbPath, { readonly: true });
    try { await source.backup(target); } finally { source.close(); }
    await server.stop();
    const legacy = new Database(target);
    try {
      legacy.exec(`CREATE TABLE google_business_connections (
        office_id INTEGER PRIMARY KEY REFERENCES offices(id) ON DELETE CASCADE,
        client_id TEXT NOT NULL DEFAULT '', client_secret_cipher TEXT, refresh_token_cipher TEXT)`);
      legacy.prepare('INSERT INTO google_business_connections (office_id, client_id, client_secret_cipher) VALUES (?, ?, ?)')
        .run(officeId, 'client.apps.googleusercontent.com', 'secret-google');
    } finally {
      legacy.close();
    }

    server = await startTestServer({ dir, dataKey: server.dataKey });
    const db = openTestDb(server);
    try {
      assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name = 'google_business_connections'").get().n, 0);
    } finally {
      db.close();
    }
  } finally {
    await server.stop();
  }
});
