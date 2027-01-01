// Marqueur « instance de démonstration » : posé seulement à la création, jamais ajouté
// après coup ni retiré ; une démo et une instance réelle ne s'échangent pas leurs sauvegardes ;
// la réinitialisation de démonstration n'efface jamais une instance réelle.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { startTestServer, createClient, setupCleanInstance, downloadBackup, TEST_HOSTED } from './helpers/harness.mjs';

const PROVISION = join(import.meta.dirname, '..', 'scripts', 'provision-office.mjs');

/** Ouvre la base du serveur en écriture, comme le ferait un script ou un outil SQLite. */
function openWritable(server) {
  return new Database(server.dbPath);
}

/** @returns {Promise<{ server: any, client: any }>} démo créée par l'assistant de premier démarrage (mode hébergé : par provision-office.mjs --demo) */
async function startSetupDemo() {
  const server = await startTestServer();
  if (TEST_HOSTED) return { server, client: (await setupCleanInstance(server.baseUrl, { demo: true })).client };
  const client = createClient(server.baseUrl);
  assert.equal((await client.post('/api/setup/demo', {})).status, 201);
  assert.equal((await client.login('admin', 'admin')).status, 200);
  return { server, client };
}

test('démo de l\'assistant : marqueur posé, ni modifiable ni retirable', async () => {
  const { server, client } = await startSetupDemo();
  try {
    assert.equal((await client.get('/api/setup/status')).body.demoInstance, true);
    const db = openWritable(server);
    try {
      assert.throws(() => db.prepare("DELETE FROM config WHERE key = 'demo_instance'").run(), /ne peut pas être retiré/);
      assert.throws(() => db.prepare("UPDATE config SET value = '0' WHERE key = 'demo_instance'").run(), /ne peut pas être modifié/);
      assert.throws(() => db.prepare("UPDATE config SET key = 'autre' WHERE key = 'demo_instance'").run(), /ne peut pas être modifié/);
      assert.throws(() => db.prepare('DELETE FROM config').run(), /ne peut pas être retiré/);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM config WHERE key = 'demo_instance'").get().n, 1);
    } finally {
      db.close();
    }
    // La réinitialisation de démonstration garde le marqueur (fermée en mode hébergé).
    assert.equal((await client.post('/api/data-management/reset-demo', {})).status, TEST_HOSTED ? 403 : 201);
    assert.equal((await createClient(server.baseUrl).get('/api/setup/status')).body.demoInstance, true);
  } finally {
    await server.stop();
  }
});

test('comptes d\'exemple : montrés sur une démo, sauf mot de passe changé ou compte désactivé', { skip: TEST_HOSTED }, async () => {
  const { server } = await startSetupDemo();
  try {
    const visitor = createClient(server.baseUrl);
    const shown = async () => (await visitor.get('/api/setup/status')).body.demoAccounts;
    const accounts = await shown();
    assert.deepEqual(accounts.map((account) => account.username), ['admin', 'claire.martin', 'antoine.rousseau']);
    for (const { username, password } of accounts) {
      assert.equal((await createClient(server.baseUrl).login(username, password)).status, 200);
    }

    const claire = createClient(server.baseUrl);
    await claire.login('claire.martin', 'demo-claire');
    const profile = (await claire.get('/api/profile/me')).body.profile;
    const changed = await claire.put('/api/profile/me', { ...profile, password: 'Autre!Passw0rd-2026', currentPassword: 'demo-claire' });
    assert.equal(changed.status, 204, JSON.stringify(changed.body));
    assert.deepEqual((await shown()).map((account) => account.username), ['admin', 'antoine.rousseau']);

    const db = openWritable(server);
    db.prepare("UPDATE users SET is_active = 0 WHERE username = 'antoine.rousseau'").run();
    db.close();
    assert.deepEqual((await shown()).map((account) => account.username), ['admin']);
  } finally {
    await server.stop();
  }
});

test('instance réelle : marqueur impossible à ajouter, réinitialisation de démo refusée', async () => {
  const server = await startTestServer();
  try {
    const { client } = await setupCleanInstance(server.baseUrl);
    const patient = await client.post('/api/patients', { sex: 'Femme', lastName: 'Réelle', firstName: 'Anne', consentSigned: true });
    assert.equal(patient.status, 201);
    const status = (await client.get('/api/setup/status')).body;
    assert.equal(status.demoInstance, undefined);
    assert.equal(status.demoAccounts, undefined);

    const db = openWritable(server);
    try {
      assert.throws(() => db.prepare("INSERT INTO config (key, value) VALUES ('demo_instance', '1')").run(), /contient déjà des données/);
      assert.throws(() => db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('demo_instance', '1')").run(), /contient déjà des données/);
      assert.throws(() => db.prepare("UPDATE config SET key = 'demo_instance' WHERE key = 'app_name'").run(), /ne peut pas être modifié/);
    } finally {
      db.close();
    }

    const reset = await client.post('/api/data-management/reset-demo', {});
    assert.equal(reset.status, 403);
    assert.match(reset.body.message, TEST_HOSTED ? /seed:demo --reset/ : /réservée aux instances de démonstration/);
    const after = await client.get('/api/patients');
    assert.equal(after.status, 200);
    assert.equal(JSON.stringify(after.body).includes('Réelle'), true, 'le patient est toujours là');
    assert.equal((await client.get('/api/setup/status')).body.demoInstance, undefined);
  } finally {
    await server.stop();
  }
});

test('offre hébergée : provision-office --demo crée une démo ; sans --demo, une instance réelle', async () => {
  const run = (server, extra) => spawnSync(process.execPath, [PROVISION,
    '--cabinet', 'Cabinet Démo', '--prenom', 'Camille', '--nom', 'Démo', '--email', 'camille@example.com', ...extra], {
    cwd: server.dir,
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'development', OSTEOSOFT_DATA_KEY: server.dataKey, OSTEOSOFT_DEPLOYMENT: 'hosted' }
  });

  const demo = await startTestServer({ env: { OSTEOSOFT_DEPLOYMENT: 'hosted' } });
  try {
    const result = run(demo, ['--demo']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Cabinet créé : Cabinet Démo \(instance de démonstration\)/);
    assert.equal((await createClient(demo.baseUrl).get('/api/setup/status')).body.demoInstance, true);
  } finally {
    await demo.stop();
  }

  const real = await startTestServer({ env: { OSTEOSOFT_DEPLOYMENT: 'hosted' } });
  try {
    assert.equal(run(real, []).status, 0);
    assert.equal((await createClient(real.baseUrl).get('/api/setup/status')).body.demoInstance, undefined);
    // Après coup, --demo ne change rien : le cabinet existe déjà.
    const late = run(real, ['--demo']);
    assert.equal(late.status, 1);
    assert.match(late.stderr, /Un cabinet existe déjà/);
    assert.equal((await createClient(real.baseUrl).get('/api/setup/status')).body.demoInstance, undefined);
  } finally {
    await real.stop();
  }
});

test('sauvegardes : une démo ne se restaure pas sur une instance réelle, ni l\'inverse', async () => {
  const demo = await startSetupDemo();
  const real = await startTestServer({ dataKey: demo.server.dataKey });
  try {
    const { client: realClient } = await setupCleanInstance(real.baseUrl);
    assert.equal((await realClient.post('/api/patients', { sex: 'Homme', lastName: 'Garde', firstName: 'Paul', consentSigned: true })).status, 201);
    const demoBackup = await downloadBackup(demo.client);
    const realBackup = await downloadBackup(realClient);
    assert.ok(demoBackup.data.config.some((row) => row.key === 'demo_instance'), 'le marqueur fait partie de la sauvegarde');
    assert.ok(!realBackup.data.config.some((row) => row.key === 'demo_instance'));

    const demoOnReal = await realClient.post('/api/data-management/restore', demoBackup);
    assert.equal(demoOnReal.status, 409);
    assert.match(demoOnReal.body.message, /instance de démonstration/);
    const realOnDemo = await demo.client.post('/api/data-management/restore', realBackup);
    assert.equal(realOnDemo.status, 409);

    // Rien n'a bougé : l'instance réelle garde son patient et reste réelle.
    assert.ok(JSON.stringify((await realClient.get('/api/patients')).body).includes('Garde'));
    assert.equal((await realClient.get('/api/setup/status')).body.demoInstance, undefined);

    // Une démo se restaure sur une démo ; le marqueur reste.
    const demoOnDemo = await demo.client.post('/api/data-management/restore', demoBackup);
    assert.equal(demoOnDemo.status, 200, JSON.stringify(demoOnDemo.body));
    assert.equal((await createClient(demo.server.baseUrl).get('/api/setup/status')).body.demoInstance, true);
  } finally {
    await demo.server.stop();
    await real.stop();
  }
});

test('sauvegarde de démo sur une instance neuve et vide : elle devient une démo, définitivement', async () => {
  const demo = await startSetupDemo();
  const blank = await startTestServer({ dataKey: demo.server.dataKey, env: { OSTEOSOFT_DEPLOYMENT: 'hosted' } });
  try {
    const archive = await demo.client.getBinary('/api/data-management/backup');
    assert.equal(archive.status, 200);
    const file = join(blank.dir, 'demo.zip');
    writeFileSync(file, archive.buffer);
    assert.equal((await createClient(blank.baseUrl).get('/api/setup/status')).body.demoInstance, undefined);
    const run = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'import-backup.mjs'), '--fichier', file], {
      cwd: blank.dir, encoding: 'utf8', input: 'RESTAURER\n',
      env: { ...process.env, NODE_ENV: 'development', OSTEOSOFT_DATA_KEY: blank.dataKey, OSTEOSOFT_DEPLOYMENT: 'hosted' }
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal((await createClient(blank.baseUrl).get('/api/setup/status')).body.demoInstance, true);
    const db = openWritable(blank);
    try {
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM config WHERE key = 'demo_instance'").get().n, 1);
      assert.throws(() => db.prepare("DELETE FROM config WHERE key = 'demo_instance'").run(), /ne peut pas être retiré/);
    } finally {
      db.close();
    }
  } finally {
    await demo.server.stop();
    await blank.stop();
  }
});
