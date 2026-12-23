// Mode de déploiement (OSTEOSOFT_DEPLOYMENT) : « selfhosted » par défaut, « hosted »
// réservé à l'offre hébergée, toute autre valeur refusée au démarrage.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { join, resolve } from 'node:path';
import { loadServerConfig } from '../lib/config.mjs';
import { randomBytes } from 'node:crypto';
import { startTestServer, setupCleanInstance, downloadBackup, openTestDb, createClient, hostedExclusion, HOSTED_ADMIN, DEFAULT_ADMIN_PASSWORD } from './helpers/harness.mjs';

describe('OSTEOSOFT_DEPLOYMENT', () => {
  test('absent ou vide : selfhosted', () => {
    assert.equal(loadServerConfig({}, { cwd: '/app' }).deployment, 'selfhosted');
    assert.equal(loadServerConfig({ OSTEOSOFT_DEPLOYMENT: '  ' }, { cwd: '/app' }).deployment, 'selfhosted');
  });

  test('selfhosted et hosted sont acceptés', () => {
    assert.equal(loadServerConfig({ OSTEOSOFT_DEPLOYMENT: 'selfhosted' }, { cwd: '/app' }).deployment, 'selfhosted');
    assert.equal(loadServerConfig({ OSTEOSOFT_DEPLOYMENT: ' Hosted ' }, { cwd: '/app' }).deployment, 'hosted');
  });

  test('une valeur inconnue est refusée avec un message clair', () => {
    assert.throws(
      () => loadServerConfig({ OSTEOSOFT_DEPLOYMENT: 'saas' }, { cwd: '/app' }),
      /OSTEOSOFT_DEPLOYMENT="saas" n'est pas une valeur reconnue\. Valeurs possibles : selfhosted ou hosted/
    );
  });

  test('le serveur refuse de démarrer avec une valeur inconnue', async () => {
    await assert.rejects(
      startTestServer({ env: { OSTEOSOFT_DEPLOYMENT: 'saas' } }),
      /arrêté avant d'être prêt[\s\S]*OSTEOSOFT_DEPLOYMENT="saas" n'est pas une valeur reconnue/
    );
  });

  test('le serveur journalise le mode actif au démarrage', { skip: hostedExclusion('mode-defaut-journal') }, async () => {
    const server = await startTestServer();
    try {
      assert.match(server.logs(), /Mode de déploiement : selfhosted/);
    } finally {
      await server.stop();
    }
  });
});

describe('mode hosted : réglages d exploitation imposés', () => {
  // Valeurs contraires à ce que le mode hosted impose.
  const contrary = { UPDATE_CHECK: 'true', OSTEOSOFT_SELF_UPDATE: 'true', FORCE_HTTPS: 'false', TRUST_PROXY: 'false', ALLOW_REMOTE_SETUP: 'true' };

  test('selfhosted garde les réglages fournis, sans rien imposer', () => {
    const cfg = loadServerConfig(contrary, { cwd: '/app' });
    assert.deepEqual(
      [cfg.updateCheckEnabled, cfg.selfUpdateRefusal, cfg.forceHttpsUpgrade, cfg.trustedProxies, cfg.allowRemoteSetup, cfg.forcedSettings],
      [true, 'true', false, false, true, []]
    );
  });

  test('hosted coupe la vérification et l installation des mises à jour', () => {
    const cfg = loadServerConfig({ ...contrary, OSTEOSOFT_DEPLOYMENT: 'hosted' }, { cwd: '/app' });
    assert.equal(cfg.updateCheckEnabled, false);
    assert.equal(cfg.selfUpdateRefusal, 'false');
  });

  test('hosted active FORCE_HTTPS et TRUST_PROXY', () => {
    const cfg = loadServerConfig({ ...contrary, OSTEOSOFT_DEPLOYMENT: 'hosted' }, { cwd: '/app' });
    assert.equal(cfg.forceHttpsUpgrade, true);
    assert.equal(cfg.trustedProxies, 1);
    // Un réglage de proxy déjà actif est gardé tel quel.
    assert.equal(loadServerConfig({ TRUST_PROXY: 'loopback', OSTEOSOFT_DEPLOYMENT: 'hosted' }, { cwd: '/app' }).trustedProxies, 'loopback');
  });

  test('hosted ignore ALLOW_REMOTE_SETUP', () => {
    assert.equal(loadServerConfig({ ...contrary, OSTEOSOFT_DEPLOYMENT: 'hosted' }, { cwd: '/app' }).allowRemoteSetup, false);
  });

  test('hosted refuse de démarrer sans OSTEOSOFT_DATA_KEY, même en développement', async () => {
    await assert.rejects(
      startTestServer({ env: { OSTEOSOFT_DEPLOYMENT: 'hosted', OSTEOSOFT_DATA_KEY: '' } }),
      /OSTEOSOFT_DEPLOYMENT=hosted : OSTEOSOFT_DATA_KEY doit être fournie par l'environnement/
    );
  });

  test('hosted en marche : réglages journalisés sans secret, mises à jour coupées, HTTPS imposé, aucun .env écrit', async () => {
    // Script de mise à jour présent : seul le mode hosted peut couper le bouton.
    const server = await startTestServer({ env: { ...contrary, OSTEOSOFT_DEPLOYMENT: 'hosted', OSTEOSOFT_SELF_UPDATE_HELPER: process.execPath } });
    try {
      const logs = server.logs();
      assert.match(logs, /Mode de déploiement : hosted \(réglages imposés : UPDATE_CHECK=false, OSTEOSOFT_SELF_UPDATE=false, FORCE_HTTPS=true, TRUST_PROXY=true, ALLOW_REMOTE_SETUP=false/);
      assert.ok(!logs.includes(server.dataKey), 'la clé de chiffrement n apparaît jamais dans le journal');

      const csp = (await fetch(`${server.baseUrl}/api/health`)).headers.get('content-security-policy') ?? '';
      assert.match(csp, /upgrade-insecure-requests/);

      const { client, adminUsername } = await setupCleanInstance(server.baseUrl);
      const login = await fetch(`${server.baseUrl}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: adminUsername, password: DEFAULT_ADMIN_PASSWORD })
      });
      assert.equal(login.status, 200);
      for (const cookie of login.headers.getSetCookie()) assert.match(cookie, /;\s*Secure/i, 'cookies réservés au HTTPS');
      assert.match(login.headers.getSetCookie().join(), /os_session=/);

      const update = await client.get('/api/system/update');
      assert.equal(update.status, 200, JSON.stringify(update.body));
      assert.equal(update.body.checkEnabled, false);
      assert.equal(update.body.selfUpdate, false);
      const install = await client.post('/api/system/update', { password: DEFAULT_ADMIN_PASSWORD });
      assert.equal(install.status, 409, JSON.stringify(install.body));
      assert.match(install.body.message, /désactivée sur ce serveur/);

      assert.equal(existsSync(join(server.dir, '.env')), false, 'aucun fichier .env créé');
    } finally {
      await server.stop();
    }
  });
});

describe('OSTEOSOFT_DATA_DIR', () => {
  test('sans le réglage, le dossier reste server/data', () => {
    for (const env of [{}, { OSTEOSOFT_DATA_DIR: '  ' }]) {
      const cfg = loadServerConfig(env, { cwd: '/app' });
      assert.equal(cfg.dataDir, resolve('/app', 'server/data'));
      assert.equal(cfg.dbPath, resolve('/app', 'server/data', 'osteo.db'));
    }
  });

  test('le réglage choisit le dossier, absolu ou relatif au dossier de lancement', () => {
    assert.equal(loadServerConfig({ OSTEOSOFT_DATA_DIR: '/srv/osteo' }, { cwd: '/app' }).dbPath, resolve('/srv/osteo', 'osteo.db'));
    assert.equal(loadServerConfig({ OSTEOSOFT_DATA_DIR: 'donnees' }, { cwd: '/app' }).dataDir, resolve('/app', 'donnees'));
  });

  test('base, sauvegarde, restauration, documents et mises à jour utilisent ce dossier', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'osteosoft-data-dir-'));
    const server = await startTestServer({ env: { OSTEOSOFT_DATA_DIR: dataDir } });
    try {
      assert.ok(existsSync(join(dataDir, 'osteo.db')), 'base créée dans le dossier choisi');
      assert.equal(existsSync(join(server.dir, 'server', 'data')), false, 'rien dans server/data');

      const { client } = await setupCleanInstance(server.baseUrl);
      const created = await client.post('/api/patients', { sex: 'Femme', lastName: 'MARTIN', firstName: 'Camille', birthDate: '1990-01-01' });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const patientId = created.body.patient.id;
      const doc = await client.post(`/api/patients/${patientId}/documents`, {
        fileName: 'bilan.pdf', mimeType: 'application/pdf', contentBase64: Buffer.from('%PDF-1.4 bilan').toString('base64')
      });
      assert.ok(doc.status < 300, JSON.stringify(doc.body));

      const countIn = (/** @type {string} */ table) => {
        const db = new Database(join(dataDir, 'osteo.db'), { readonly: true });
        try { return db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n; } finally { db.close(); }
      };
      assert.deepEqual([countIn('patients'), countIn('patient_documents')], [1, 1], 'patient et document dans la base du dossier choisi');

      // État des mises à jour : lu dans ce même dossier.
      assert.equal((await client.get('/api/system/update')).status, 200);

      // Sauvegarde puis restauration : lues et écrites dans la base du dossier choisi.
      const backup = await downloadBackup(client);
      const restore = await client.post('/api/data-management/restore', backup);
      assert.equal(restore.status, 200, JSON.stringify(restore.body));
      assert.deepEqual([countIn('patients'), countIn('patient_documents')], [1, 1], 'données restaurées dans ce dossier');
      assert.equal(existsSync(join(server.dir, 'server', 'data')), false, 'toujours rien dans server/data');
    } finally {
      await server.stop();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('mode de déploiement exposé à l interface', () => {
  for (const mode of ['selfhosted', 'hosted']) {
    test(`/api/config renvoie ${mode}, sans secret`, async () => {
      const server = await startTestServer({ env: { OSTEOSOFT_DEPLOYMENT: mode } });
      try {
        const response = await fetch(`${server.baseUrl}/api/config`);
        const raw = await response.text();
        assert.equal(response.status, 200);
        assert.equal(JSON.parse(raw).deployment, mode);
        assert.ok(!raw.includes(server.dataKey), 'jamais la clé de chiffrement');
      } finally {
        await server.stop();
      }
    });
  }

  test('/api/config sans réglage : selfhosted', { skip: hostedExclusion('mode-defaut-config') }, async () => {
    const server = await startTestServer();
    try {
      assert.equal((await (await fetch(`${server.baseUrl}/api/config`)).json()).deployment, 'selfhosted');
    } finally {
      await server.stop();
    }
  });
});

describe('mode hosted : mises à jour et clé refusées par le serveur', () => {
  test('hosted : réglage et suivi des mises à jour refusés, clé refusée, assistant jamais proposé', async () => {
    const server = await startTestServer({ env: { OSTEOSOFT_DEPLOYMENT: 'hosted' } });
    try {
      const status = await (await fetch(`${server.baseUrl}/api/setup/status`)).json();
      assert.deepEqual(status, { requiresSetup: false, hasEncryptionKey: true }, 'pas d assistant ni de saisie de clé');

      const anonymous = createClient(server.baseUrl);
      const withKey = await anonymous.post('/api/setup/office', {
        name: 'Cabinet', adminPassword: DEFAULT_ADMIN_PASSWORD, encryptionKey: randomBytes(32).toString('base64')
      });
      assert.equal(withKey.status, 403, JSON.stringify(withKey.body));
      assert.match(withKey.body.message, /gérée par l'hébergeur/);

      const { client } = await setupCleanInstance(server.baseUrl);
      const channel = await client.put('/api/system/update/channel', { channel: 'prerelease' });
      assert.equal(channel.status, 409, JSON.stringify(channel.body));
      assert.equal((await client.get('/api/system/update/status')).status, 409);
      const install = await client.post('/api/system/update', { password: DEFAULT_ADMIN_PASSWORD });
      assert.equal(install.status, 409);
      assert.match(install.body.message, /l'hébergeur s'en charge/);
    } finally {
      await server.stop();
    }
  });

  test('hosted : création du cabinet par l assistant refusée, même depuis la machine ; provision-office reste le seul chemin', async () => {
    const server = await startTestServer({ env: { OSTEOSOFT_DEPLOYMENT: 'hosted' } });
    const counts = () => {
      const db = openTestDb(server);
      try { return db.prepare('SELECT (SELECT COUNT(*) FROM offices) AS offices, (SELECT COUNT(*) FROM users) AS users').get(); } finally { db.close(); }
    };
    try {
      // Base vide et requête locale : le seul cas qui passait avant.
      const refused = await createClient(server.baseUrl).post('/api/setup/office', { name: 'Cabinet', adminPassword: DEFAULT_ADMIN_PASSWORD });
      assert.equal(refused.status, 403, refused.raw);
      assert.match(refused.body.message, /gérée par l'hébergeur/);
      assert.deepEqual({ ...counts() }, { offices: 0, users: 0 }, 'ni cabinet ni compte « admin »');

      const { client, adminUsername } = await setupCleanInstance(server.baseUrl);
      assert.equal(adminUsername, HOSTED_ADMIN.email);
      assert.equal((await client.get('/api/patients')).status, 200);
      assert.deepEqual({ ...counts() }, { offices: 1, users: 1 });
    } finally {
      await server.stop();
    }
  });

  test('selfhosted : rien ne change (assistant proposé, canal et suivi accessibles)', { skip: hostedExclusion('mode-defaut-assistant') }, async () => {
    const server = await startTestServer();
    try {
      assert.deepEqual(await (await fetch(`${server.baseUrl}/api/setup/status`)).json(), { requiresSetup: true, hasEncryptionKey: true });
      const { client } = await setupCleanInstance(server.baseUrl);
      assert.equal((await client.put('/api/system/update/channel', { channel: 'prerelease' })).status, 200);
      assert.equal((await client.get('/api/system/update/status')).status, 200);
    } finally {
      await server.stop();
    }
  });
});

describe('compte admin/admin', () => {
  const adminCount = (/** @type {string} */ dir) => {
    const db = new Database(join(dir, 'server', 'data', 'osteo.db'), { readonly: true });
    try { return db.prepare("SELECT COUNT(*) AS n FROM users WHERE lower(username) = 'admin'").get().n; } finally { db.close(); }
  };

  test('hosted : jamais créé, ni au démarrage ni par la démonstration', async () => {
    const server = await startTestServer({ env: { OSTEOSOFT_DEPLOYMENT: 'hosted' } });
    try {
      assert.equal(adminCount(server.dir), 0, 'aucun compte admin au démarrage');
      const demo = await createClient(server.baseUrl).post('/api/setup/demo', {});
      assert.equal(demo.status, 403, JSON.stringify(demo.body));
      assert.equal(adminCount(server.dir), 0);
      assert.equal((await createClient(server.baseUrl).login('admin', 'admin')).status, 401);
    } finally {
      await server.stop();
    }
  });

  test('selfhosted : toujours créé avant l installation, comme aujourd hui', { skip: hostedExclusion('mode-defaut-compte-admin') }, async () => {
    const server = await startTestServer();
    try {
      assert.equal(adminCount(server.dir), 1);
    } finally {
      await server.stop();
    }
  });
});
