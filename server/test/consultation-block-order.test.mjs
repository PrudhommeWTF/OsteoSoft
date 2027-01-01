// Ordre des éléments de la consultation : un réglage par compte, conservé quand la requête ne le mentionne
// pas (page ouverte avant une mise à jour), présent dans la sauvegarde.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer, setupCleanInstance, createClient, createUser, downloadBackup } from './helpers/harness.mjs';

test('ordre des éléments de la consultation : par compte, conservé, refusé si mal formé', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId } = await setupCleanInstance(server.baseUrl);
    const password = 'Motdepasse-Test-2026!';
    await createUser(admin, { username: 'alix', password, profileId: 'super-admin', officeIds: [officeId] });
    const alix = createClient(server.baseUrl);
    assert.equal((await alix.login('alix', password)).status, 200);
    const url = '/api/profile/agenda-preferences';
    const read = async (client) => (await client.get(url)).body.preferences;

    const { consultationBlockOrder: initial, ...others } = await read(alix);
    assert.deepEqual(initial, [], 'ordre d\'origine');
    const order = ['remarksHtml', 'motifMainHtml', 'testsHtml'];
    const saved = await alix.put(url, { ...others, consultationBlockOrder: order });
    assert.equal(saved.status, 200, saved.raw);
    assert.deepEqual(saved.body.preferences.consultationBlockOrder, order);
    assert.deepEqual((await read(admin)).consultationBlockOrder, [], 'celui des autres ne bouge pas');

    assert.equal((await alix.put(url, { ...others, showWeekend: true })).status, 200);
    assert.deepEqual((await read(alix)).consultationBlockOrder, order, 'absent de la requête : gardé');

    for (const wrong of ['remarksHtml', [12], ['<script>'], Array(41).fill('a')]) {
      assert.equal((await alix.put(url, { ...others, consultationBlockOrder: wrong })).status, 400, JSON.stringify(wrong));
    }

    const backup = await downloadBackup(admin);
    assert.ok(backup.data.userPreferences.some((row) => row.consultation_block_order_json === JSON.stringify(order)), 'dans la sauvegarde');

    const db = new Database(server.dbPath);
    db.prepare("UPDATE user_preference SET consultation_block_order_json = 'illisible'").run();
    db.close();
    assert.deepEqual((await read(alix)).consultationBlockOrder, [], 'illisible : ordre d\'origine');
  } finally {
    await server.stop();
  }
});
