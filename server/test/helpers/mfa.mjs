// Aides communes aux tests de double authentification.

import assert from 'node:assert/strict';
import * as OTPAuth from 'otpauth';

import { startTestServer, setupCleanInstance, createUser } from './harness.mjs';

export const USER_PASSWORD = 'Utilis4teur!Pass';

/** Code TOTP, décalé de `steps` périodes de 30 s. @param {string} secret @param {number} [steps] */
export const totp = (secret, steps = 0) => new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate({ timestamp: Date.now() + steps * 30_000 });

/** Active l'application TOTP pour le client connecté ; renvoie le secret et les codes de secours. */
export async function enableTotp(client, password = USER_PASSWORD) {
  const start = await client.post('/api/profile/mfa/totp/start', { password });
  assert.equal(start.status, 200, start.raw);
  assert.match(start.body.qrDataUrl, /^data:image\/png;base64,/);
  assert.match(start.body.uri, /^otpauth:\/\/totp\//);
  const confirm = await client.post('/api/profile/mfa/totp/confirm', { code: totp(start.body.secret) });
  assert.equal(confirm.status, 200, confirm.raw);
  assert.equal(confirm.body.recoveryCodes.length, 10);
  return { secret: start.body.secret, recoveryCodes: confirm.body.recoveryCodes };
}

/** Instance avec un utilisateur « kine » (sans second facteur). */
export async function instance(env = {}) {
  const server = await startTestServer({ env });
  const { client: admin } = await setupCleanInstance(server.baseUrl);
  const userId = await createUser(admin, { username: 'kine', password: USER_PASSWORD, profileId: 'secretariat' });
  return { server, admin, userId };
}
