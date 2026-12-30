import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { classifyUrl } from '../lib/navigation.mjs';
import { loadOrCreateSecrets } from '../lib/secrets.mjs';
import { serverEnv } from '../lib/server-process.mjs';
import { COPIES_DIR, PENDING_FILE, copyDatabase, runUpdate, settlePendingUpdate, takeUpdateRequest } from '../lib/updates.mjs';
import { writeUpdateTrigger, readUpdateStatus } from '../../server/lib/self-update.mjs';

const vault = {
  available: () => true,
  encrypt: (/** @type {string} */ t) => Buffer.from([...Buffer.from(t)].map((b) => b ^ 90)),
  decrypt: (/** @type {Buffer} */ d) => Buffer.from([...d].map((b) => b ^ 90)).toString()
};

function folders() {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bureau-test-'));
  const dataDir = path.join(userDir, 'data');
  fs.mkdirSync(dataDir);
  return { userDir, dataDir, dbPath: path.join(dataDir, 'osteo.db') };
}

test('la clé est créée une fois, chiffrée, puis relue', () => {
  const { userDir, dbPath } = folders();
  const first = loadOrCreateSecrets({ userDir, dbPath, vault });
  assert.equal(Buffer.from(first.dataKey, 'base64').length, 32);
  assert.ok(!fs.readFileSync(path.join(userDir, 'secrets.json'), 'utf8').includes(first.dataKey));
  fs.writeFileSync(dbPath, 'base');
  assert.deepEqual(loadOrCreateSecrets({ userDir, dbPath, vault }), first);
});

test('jamais de nouvelle clé si une base existe, ou si la clé est illisible', () => {
  const { userDir, dbPath } = folders();
  fs.writeFileSync(dbPath, 'base');
  assert.throws(() => loadOrCreateSecrets({ userDir, dbPath, vault }), /introuvable/);
  assert.equal(fs.existsSync(path.join(userDir, 'secrets.json')), false);

  fs.rmSync(dbPath);
  loadOrCreateSecrets({ userDir, dbPath, vault });
  const before = fs.readFileSync(path.join(userDir, 'secrets.json'), 'utf8');
  const refused = { ...vault, decrypt: () => { throw new Error('refusé'); } };
  assert.throws(() => loadOrCreateSecrets({ userDir, dbPath, vault: refused }), /n'a pas pu être lue/);
  assert.equal(fs.readFileSync(path.join(userDir, 'secrets.json'), 'utf8'), before);
});

test('sans coffre du système, refus sauf autorisation explicite', () => {
  const { userDir, dbPath } = folders();
  const none = { ...vault, available: () => false };
  assert.throws(() => loadOrCreateSecrets({ userDir, dbPath, vault: none }), /coffre/);
  assert.ok(loadOrCreateSecrets({ userDir, dbPath, vault: none, allowPlain: true }).dataKey);
});

test('le serveur n\'écoute que cet ordinateur, quel que soit l\'environnement', () => {
  const env = serverEnv({
    base: { PATH: '/bin', NODE_ENV: 'development', API_HOST: '0.0.0.0', OSTEOSOFT_DEPLOYMENT: 'hosted', OSTEOSOFT_SCRIPT_MODE: '1', TRUST_PROXY: 'true' },
    port: 4199, dataDir: '/d', staticDir: '/s', secrets: { dataKey: 'k', jwtSecret: 'j' }, helper: '/h', canUpdate: false
  });
  assert.equal(env.API_HOST, '127.0.0.1');
  assert.equal(env.NODE_ENV, 'production');
  assert.equal(env.PATH, '/bin');
  assert.equal(env.OSTEOSOFT_SELF_UPDATE, 'false');
  for (const name of ['OSTEOSOFT_DEPLOYMENT', 'OSTEOSOFT_SCRIPT_MODE', 'TRUST_PROXY']) assert.equal(env[name], undefined);
});

test('la fenêtre ne montre qu\'OsteoSoft et ses PDF', () => {
  const origin = 'http://localhost:4199';
  assert.equal(classifyUrl('about:blank', origin), 'inside');
  assert.equal(classifyUrl(`${origin}/patients/3`, origin), 'inside');
  assert.equal(classifyUrl(`blob:${origin}/abc`, origin), 'inside');
  assert.equal(classifyUrl('https://github.com/x', origin), 'outside');
  assert.equal(classifyUrl('http://localhost.example.test:4199/', origin), 'outside');
  assert.equal(classifyUrl('mailto:a@example.test', origin), 'outside');
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'blob:https://example.test/a', 'ms-settings:x', '::']) {
    assert.equal(classifyUrl(url, origin), 'refused', url);
  }
});

test('la demande déposée par le serveur est comprise, une seule fois', () => {
  const { dataDir } = folders();
  writeUpdateTrigger(dataDir, 'v1.2.0-rc.3');
  assert.equal(takeUpdateRequest(dataDir), 'v1.2.0-rc.3');
  assert.equal(takeUpdateRequest(dataDir), null);
  fs.writeFileSync(path.join(dataDir, '.update-trigger'), 'tag=../../x\n');
  assert.equal(takeUpdateRequest(dataDir), null);
});

test('copie de la base : complète, et trois gardées', () => {
  const { userDir, dataDir, dbPath } = folders();
  assert.throws(() => copyDatabase({ userDir, dataDir, version: '1.0.0' }), /introuvable/);
  fs.writeFileSync(dbPath, 'base');
  fs.writeFileSync(`${dbPath}-wal`, 'suite');
  for (let day = 1; day <= 5; day += 1) copyDatabase({ userDir, dataDir, version: '1.0.0', now: new Date(Date.UTC(2027, 0, day)) });
  const kept = fs.readdirSync(path.join(userDir, COPIES_DIR)).filter((n) => !n.endsWith('.partiel')).sort();
  assert.deepEqual(kept.map((n) => n.slice(0, 10)), ['2027-01-03', '2027-01-04', '2027-01-05']);
  assert.equal(fs.readFileSync(path.join(userDir, COPIES_DIR, kept[2], 'osteo.db-wal'), 'utf8'), 'suite');
});

function updateRun(/** @type {{ version?: string, download?: () => Promise<void>, withDb?: boolean }} */ { version = '1.1.0', download = async () => undefined, withDb = true } = {}) {
  const dirs = folders();
  if (withDb) fs.writeFileSync(dirs.dbPath, 'base');
  /** @type {string[]} */
  const calls = [];
  const updater = Object.assign(new EventEmitter(), {
    setFeedURL: (/** @type {any} */ feed) => calls.push(feed.url),
    checkForUpdates: async () => ({ updateInfo: { version } }),
    downloadUpdate: async () => { calls.push('télécharge'); await download(); }
  });
  const run = runUpdate({
    tag: 'v1.1.0', ...dirs, version: '1.0.0', downloadBase: 'https://releases.test', updater, log: () => undefined,
    stopServer: async () => { calls.push('arrête'); },
    restartServer: async () => { calls.push('relance'); },
    install: () => {
      assert.equal(JSON.parse(fs.readFileSync(path.join(dirs.userDir, PENDING_FILE), 'utf8')).to, '1.1.0');
      calls.push('installe');
    }
  });
  return { ...dirs, calls, run };
}

test('mise à jour : télécharge, arrête, copie, installe, puis annonce le résultat', async () => {
  const { calls, run, userDir, dataDir } = updateRun();
  await run;
  assert.deepEqual(calls, ['https://releases.test/v1.1.0', 'télécharge', 'arrête', 'installe']);
  assert.equal(fs.readdirSync(path.join(userDir, COPIES_DIR)).length, 1);
  settlePendingUpdate({ userDir, dataDir, version: '1.1.0' });
  assert.equal(readUpdateStatus(dataDir).state, 'done');
});

test('installateur sans effet : l\'écran le dit au redémarrage', async () => {
  const { run, userDir, dataDir } = updateRun();
  await run;
  settlePendingUpdate({ userDir, dataDir, version: '1.0.0' });
  assert.match(readUpdateStatus(dataDir).message ?? '', /ne s'est pas installée/);
});

test('téléchargement raté ou mauvaise version : le serveur ne s\'arrête pas', async () => {
  for (const options of [{ version: '1.2.0' }, { download: async () => { throw new Error('coupure'); } }]) {
    const { calls, run, dataDir } = updateRun(options);
    await run;
    assert.ok(!calls.includes('arrête') && !calls.includes('installe'));
    assert.equal(readUpdateStatus(dataDir).state, 'error');
  }
});

test('release sans installateur : message clair', async () => {
  const { dataDir, userDir } = folders();
  const updater = Object.assign(new EventEmitter(), { setFeedURL() {}, checkForUpdates: async () => { throw new Error('Cannot find channel "latest.yml" update info: HttpError: 404'); } });
  const never = async () => assert.fail('ne doit pas être appelé');
  await runUpdate({ tag: 'v1.1.0', userDir, dataDir, version: '1.0.0', downloadBase: 'x', updater, stopServer: never, restartServer: never, install: () => assert.fail(), log: () => undefined });
  assert.match(readUpdateStatus(dataDir).message ?? '', /pas encore en ligne/);
});

test('copie de la base impossible : rien n\'est installé, le serveur repart', async () => {
  const { calls, run, dataDir } = updateRun({ withDb: false });
  await run;
  assert.deepEqual(calls.slice(-2), ['arrête', 'relance']);
  assert.equal(readUpdateStatus(dataDir).state, 'error');
});

test('ordinateur éteint pendant le téléchargement : l\'écran ne reste pas bloqué', () => {
  const { userDir, dataDir } = folders();
  writeUpdateTrigger(dataDir, 'v1.1.0');
  settlePendingUpdate({ userDir, dataDir, version: '1.0.0' });
  assert.equal(readUpdateStatus(dataDir).state, 'error');
});
