// Mode de déploiement (OSTEOSOFT_DEPLOYMENT) : « selfhosted » par défaut, « hosted »
// réservé à l'offre hébergée, toute autre valeur refusée au démarrage.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadServerConfig } from '../lib/config.mjs';
import { startTestServer, setupCleanInstance, DEFAULT_ADMIN_PASSWORD } from './helpers/harness.mjs';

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

  test('le serveur journalise le mode actif au démarrage', async () => {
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

      const { client } = await setupCleanInstance(server.baseUrl);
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
