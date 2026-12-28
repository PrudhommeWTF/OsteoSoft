// Jetons de l'extension Doctolib. Avant la correction :
// - une session laissée ouverte suffisait pour créer un jeton, un accès durable aux patients ;
// - « Déconnecter mes autres sessions » laissait les jetons actifs ;
// - restaurer une sauvegarde rouvrait un jeton révoqué depuis (la table est restaurée telle quelle) ;
// - un jeton n'expirait jamais.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer, createClient, setupCleanInstance, downloadBackup } from './helpers/harness.mjs';

test('jetons Doctolib : mot de passe à la création, révocation avec les sessions et à la restauration, expiration', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, adminPassword } = await setupCleanInstance(server.baseUrl);
    const works = async (token) => (await createClient(server.baseUrl).get('/api/patients', { headers: { Authorization: `Bearer ${token}` } })).status === 200;
    const issue = async () => {
      const created = await admin.post('/api/integrations/doctolib/tokens', { label: 'Extension', password: adminPassword });
      assert.equal(created.status, 201, created.raw);
      return created.body;
    };

    // 1. Session laissée ouverte : pas de jeton sans le mot de passe.
    assert.equal((await admin.post('/api/integrations/doctolib/tokens', { label: 'Pirate' })).status, 403);
    assert.equal((await admin.post('/api/integrations/doctolib/tokens', { label: 'Pirate', password: 'Faux-2026!xyz' })).status, 403);

    // 2. Durée de vie : 90 jours par défaut ; un jeton échu est refusé.
    const fresh = await issue();
    const days = (Date.parse(fresh.expiresAt) - Date.now()) / 86400000;
    assert.ok(days > 89 && days <= 90, `échéance à 90 jours (${days})`);
    assert.ok(await works(fresh.token), 'contrôle : le jeton fonctionne');
    const writable = new Database(server.dbPath);
    try { writable.prepare('UPDATE doctolib_integration_tokens SET expires_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', fresh.id); } finally { writable.close(); }
    assert.equal(await works(fresh.token), false, 'jeton expiré refusé');
    const listed = (await admin.get('/api/integrations/doctolib/tokens')).body.tokens.find((t) => t.id === fresh.id);
    assert.equal(listed.expired, true);

    // 3. « Déconnecter mes autres sessions » révoque aussi les jetons.
    const second = await issue();
    assert.ok(await works(second.token));
    assert.equal((await admin.post('/api/auth/sessions/revoke-others', {})).status, 200);
    assert.equal(await works(second.token), false, 'jeton révoqué avec les autres sessions');

    // 4. Un jeton révoqué ne revient pas avec une sauvegarde faite avant sa révocation.
    const third = await issue();
    const backup = await downloadBackup(admin);
    assert.equal((await admin.del(`/api/integrations/doctolib/tokens/${third.id}`)).status, 200);
    assert.equal(await works(third.token), false);
    const restored = await admin.post('/api/data-management/restore', backup);
    assert.equal(restored.status, 200, restored.raw);
    assert.equal(await works(third.token), false, 'jeton révoqué toujours refusé après la restauration');
    const db = new Database(server.dbPath, { readonly: true });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM doctolib_integration_tokens WHERE revoked_at IS NULL').get().n, 0, 'aucun jeton actif après une restauration');
    } finally {
      db.close();
    }
  } finally {
    await server.stop();
  }
});
