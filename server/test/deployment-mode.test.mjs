// Mode de déploiement (OSTEOSOFT_DEPLOYMENT) : « selfhosted » par défaut, « hosted »
// réservé à l'offre hébergée, toute autre valeur refusée au démarrage.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerConfig } from '../lib/config.mjs';
import { startTestServer } from './helpers/harness.mjs';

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
