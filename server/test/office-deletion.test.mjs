// Supprimer un cabinet ne doit jamais faire perdre ni exposer de dossiers : le dernier cabinet et un
// cabinet qui contient encore des données sont refusés, et le démarrage ne vide plus une base qui
// contient des dossiers sous prétexte qu'elle n'a plus de cabinet.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { startTestServer, createClient, setupCleanInstance, ADMIN_USERNAME } from './helpers/harness.mjs';

const count = (server, table) => {
  const db = new Database(server.dbPath, { readonly: true });
  try {
    return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
  } finally {
    db.close();
  }
};

test('le dernier cabinet ne se supprime pas, même vide', async () => {
  const server = await startTestServer();
  try {
    const { client, officeId } = await setupCleanInstance(server.baseUrl);
    const refused = await client.del(`/api/offices/${officeId}`);
    assert.equal(refused.status, 409);
    assert.match(refused.body.message, /seul cabinet/);
    assert.equal(count(server, 'offices'), 1);
  } finally {
    await server.stop();
  }
});

test('une base sans cabinet mais avec des dossiers n\'est jamais vidée au redémarrage', async () => {
  const first = await startTestServer();
  const dir = mkdtempSync(join(tmpdir(), 'osteosoft-e2e-'));
  let second;
  try {
    const { client } = await setupCleanInstance(first.baseUrl);
    assert.equal((await client.post('/api/patients', { sex: 'Homme', lastName: 'Survivant', firstName: 'Paul', consentSigned: true })).status, 201);

    // État laissé par une version précédente : le dernier cabinet a été supprimé, les dossiers sont restés.
    mkdirSync(join(dir, 'server', 'data'), { recursive: true });
    const source = new Database(first.dbPath, { readonly: true });
    await source.backup(join(dir, 'server', 'data', 'osteo.db'));
    source.close();
    const copy = new Database(join(dir, 'server', 'data', 'osteo.db'));
    copy.exec('DELETE FROM offices');
    copy.close();

    second = await startTestServer({ dir, dataKey: first.dataKey });
    assert.equal(count(second, 'offices'), 0);
    assert.equal(count(second, 'patients'), 1, 'le patient est toujours là après le redémarrage');

    // L'assistant ne se rouvre pas sur une base qui contient des dossiers (il redonnerait un mot de
    // passe au compte admin) : l'administrateur se connecte et recrée un cabinet, rien n'est effacé.
    const setup = await createClient(second.baseUrl).post('/api/setup/office', { name: 'Cabinet recréé', adminPassword: 'Autre!Passw0rd2026' });
    assert.equal(setup.status, 403, setup.raw);
    const admin = createClient(second.baseUrl);
    assert.equal((await admin.login(ADMIN_USERNAME, 'Str0ng!Passw0rd')).status, 200, 'mot de passe d\'origine gardé');
    const office = await admin.post('/api/offices', { name: 'Cabinet recréé' });
    assert.ok([200, 201].includes(office.status), office.raw);
    assert.equal(count(second, 'patients'), 1, 'le patient est toujours là après la recréation du cabinet');
  } finally {
    await first.stop();
    await second?.stop();
  }
});
