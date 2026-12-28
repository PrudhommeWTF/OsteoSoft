// Adresse des liens envoyés par e-mail (réinitialisation, invitation) : sans OSTEOSOFT_PUBLIC_URL,
// c'est l'adresse de la dernière connexion d'un administrateur. Elle ne doit être retenue qu'une
// fois la connexion complète : quelqu'un qui n'a que le mot de passe (pas le second facteur) ne
// peut pas y mettre son propre domaine et recevoir ainsi les liens.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import Database from 'better-sqlite3';
import { startTestServer, setupCleanInstance, ADMIN_USERNAME, DEFAULT_ADMIN_PASSWORD } from './helpers/harness.mjs';
import { enableTotp, totp } from './helpers/mfa.mjs';

/** Connexion envoyée avec un en-tête Host choisi (comme le ferait un attaquant). */
function loginWithHost(baseUrl, host, body) {
  const url = new URL('/api/auth/login', baseUrl);
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'POST', headers: { Host: host, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } }, (res) => {
      let raw = '';
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : undefined }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

const storedOrigin = (server) => {
  const db = new Database(server.dbPath, { readonly: true });
  try {
    return db.prepare("SELECT value FROM config WHERE key = 'public_origin'").get()?.value ?? '';
  } finally {
    db.close();
  }
};

test('adresse des liens : jamais retenue avant le second facteur', async () => {
  const server = await startTestServer();
  try {
    const { client: admin } = await setupCleanInstance(server.baseUrl);
    const { secret } = await enableTotp(admin, DEFAULT_ADMIN_PASSWORD);
    const origin = storedOrigin(server);
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);

    // Bon mot de passe, mais le second facteur n'est pas donné : l'adresse ne change pas.
    const half = await loginWithHost(server.baseUrl, 'piege.example', { username: ADMIN_USERNAME, password: DEFAULT_ADMIN_PASSWORD });
    assert.equal(half.status, 200);
    assert.ok(half.body.pendingToken, `second facteur demandé : ${JSON.stringify(half.body)}`);
    assert.equal(storedOrigin(server), origin);

    // Connexion complète (second facteur donné) : l'adresse réelle de l'administrateur est retenue.
    const full = await loginWithHost(server.baseUrl, 'cabinet.example', { username: ADMIN_USERNAME, password: DEFAULT_ADMIN_PASSWORD });
    const pendingToken = full.body.pendingToken;
    assert.ok(pendingToken, JSON.stringify(full.body));
    const url = new URL('/api/auth/mfa/verify', server.baseUrl);
    const done = await new Promise((resolve, reject) => {
      const payload = JSON.stringify({ pendingToken, method: 'totp', code: totp(secret, 1) });
      const req = request(url, { method: 'POST', headers: { Host: 'cabinet.example', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end(payload);
    });
    assert.equal(done, 200);
    assert.equal(storedOrigin(server), 'http://cabinet.example');
  } finally {
    await server.stop();
  }
});
