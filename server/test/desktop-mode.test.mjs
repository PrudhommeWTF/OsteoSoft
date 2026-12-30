// Réglages de l'application de bureau (desktop/) : écoute limitée à l'ordinateur, écran des mises à jour.
import assert from 'node:assert/strict';
import { networkInterfaces } from 'node:os';
import { test } from 'node:test';

import { TEST_HOSTED, createClient, startTestServer } from './helpers/harness.mjs';

const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;

const reachable = (/** @type {string} */ url) => fetch(`${url}/api/config`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false);

for (const [host, expected] of /** @type {[string, boolean][]} */ ([['', true], ['127.0.0.1', false]])) {
  test(`API_HOST=« ${host} » : ${expected ? 'joignable' : 'injoignable'} depuis le réseau`, { skip: TEST_HOSTED || !lan }, async () => {
    const server = await startTestServer({ env: { API_HOST: host } });
    try {
      assert.equal(await reachable(server.baseUrl), true);
      assert.equal(await reachable(`http://${lan}:${new URL(server.baseUrl).port}`), expected);
      assert.equal((await createClient(server.baseUrl).get('/api/system/update')).status, 401);
    } finally {
      await server.stop();
    }
  });
}
