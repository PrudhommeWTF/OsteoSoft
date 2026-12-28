// Double authentification : le second facteur traverse la sauvegarde et la restauration.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { startTestServer, setupCleanInstance, createClient, downloadBackup } from './helpers/harness.mjs';
import { USER_PASSWORD, totp, enableTotp, instance } from './helpers/mfa.mjs';

test('sauvegarde puis restauration : le second facteur reste actif', async () => {
  const source = await instance();
  let target;
  try {
    const user = createClient(source.server.baseUrl);
    await user.login('kine', USER_PASSWORD);
    const { secret, recoveryCodes } = await enableTotp(user);
    const backup = await downloadBackup(source.admin);
    assert.equal(backup.data.userMfaTotp.length, 1);
    assert.equal(backup.data.userRecoveryCodes.length, 10);
    assert.equal(JSON.stringify(backup.data).includes(secret), false, 'secret chiffré dans la sauvegarde');

    target = await startTestServer({ dataKey: source.server.dataKey });
    const { client } = await setupCleanInstance(target.baseUrl);
    const restore = await client.post('/api/data-management/restore', backup);
    assert.equal(restore.status, 200, restore.raw?.slice(0, 300));
    const temp = restore.body.tempPasswords.find((entry) => entry.username === 'kine').tempPassword;
    const step = await createClient(target.baseUrl).login('kine', temp);
    assert.equal(step.body.mfaRequired, true, 'second facteur toujours demandé');
    const viaCode = createClient(target.baseUrl);
    const step2 = await viaCode.login('kine', temp);
    assert.equal((await viaCode.post('/api/auth/mfa/verify', { pendingToken: step2.body.pendingToken, method: 'totp', code: totp(secret, 1) })).status, 200);
    const viaRecovery = createClient(target.baseUrl);
    const step3 = await viaRecovery.login('kine', temp);
    assert.equal((await viaRecovery.post('/api/auth/mfa/verify', { pendingToken: step3.body.pendingToken, method: 'recovery', code: recoveryCodes[2] })).status, 200);
    assert.equal(readFileSync(target.dbPath).toString('latin1').includes(secret), false);
  } finally {
    await source.server.stop();
    await target?.stop();
  }
});
