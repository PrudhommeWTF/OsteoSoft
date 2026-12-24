// Restauration au premier démarrage (installation chez soi) : .zip et .osteobackup, uniquement
// sur une instance vide, avec rechiffrement si la sauvegarde vient d'une autre clé.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { startTestServer, setupCleanInstance, createClient, openTestDb, hostedExclusion, DEFAULT_ADMIN_PASSWORD } from './helpers/harness.mjs';
import { seedBackupData, SEED_PATIENT } from './helpers/backup-seed.mjs';
import { totp } from './helpers/mfa.mjs';
import { dumpDatabase, assertDatabaseUnchanged, plainBackupData, legacyFixture } from './helpers/backup-tools.mjs';

const PASSPHRASE = 'phrase-de-passe-installation';

const setupRestore = (server, archive, passphrase = '') =>
  createClient(server.baseUrl).post('/api/setup/restore', { archiveBase64: archive.toString('base64'), passphrase });
const setupStatus = async (server) => (await fetch(`${server.baseUrl}/api/setup/status`)).json();

/** Le patient de la sauvegarde se lit avec la clé de l'instance. */
function assertPatientReadable(server) {
  const dump = dumpDatabase(server);
  const plain = plainBackupData({ patients: dump.patients }, server.dataKey);
  assert.ok(plain.patients.some((row) => row.cipher_full_name.includes(SEED_PATIENT.lastName)), 'le patient se lit avec la clé de l\'instance');
}

describe('Restauration au premier démarrage', () => {
  let source;
  let zip;
  let encrypted;
  let seed;

  before(async () => {
    source = await startTestServer();
    const { client } = await setupCleanInstance(source.baseUrl, { officeName: 'Cabinet du Port' });
    seed = await seedBackupData(client, DEFAULT_ADMIN_PASSWORD);
    zip = (await client.getBinary('/api/data-management/backup')).buffer;
    encrypted = (await client.postBinary('/api/data-management/backup/encrypted', { passphrase: PASSPHRASE })).buffer;
  });
  after(async () => { await source?.stop(); });

  test('.osteobackup d\'une autre installation : restaurée, rechiffrée, connexion avec le second facteur', { skip: hostedExclusion('assistant-restauration-chiffree') }, async () => {
    const target = await startTestServer(); // autre clé
    try {
      assert.equal((await setupStatus(target)).requiresSetup, true);
      const restore = await setupRestore(target, encrypted, PASSPHRASE);
      assert.equal(restore.status, 200, restore.raw);
      assert.equal((await setupStatus(target)).requiresSetup, false, 'l\'installation est terminée');
      assertPatientReadable(target);

      const db = openTestDb(target);
      assert.deepEqual(db.prepare('SELECT name FROM offices').all(), [{ name: 'Cabinet du Port' }]);
      db.close();

      const temp = restore.body.tempPasswords.find((entry) => entry.username === 'admin').tempPassword;
      const client = createClient(target.baseUrl);
      const step1 = await client.login('admin', temp);
      assert.equal(step1.body?.mfaRequired, true);
      const step2 = await client.post('/api/auth/mfa/verify', { pendingToken: step1.body.pendingToken, method: 'totp', code: totp(seed.totpSecret, 1) });
      assert.equal(step2.status, 200, step2.raw);

      // Une seconde restauration n'est plus possible : l'instance n'est plus vide.
      const again = await setupRestore(target, encrypted, PASSPHRASE);
      assert.equal(again.status, 403);
    } finally {
      await target.stop();
    }
  });

  test('.zip sur une installation qui a la même clé : restaurée', { skip: hostedExclusion('assistant-restauration-zip') }, async () => {
    const target = await startTestServer({ dataKey: source.dataKey });
    try {
      const restore = await setupRestore(target, zip);
      assert.equal(restore.status, 200, restore.raw);
      assertPatientReadable(target);
    } finally {
      await target.stop();
    }
  });

  test('.zip sur une installation qui a une autre clé : refus clair, rien de modifié', { skip: hostedExclusion('assistant-restauration-autre-cle') }, async () => {
    const target = await startTestServer();
    try {
      const beforeDump = dumpDatabase(target);
      const restore = await setupRestore(target, zip);
      assert.equal(restore.status, 409);
      assert.match(restore.body.message, /ne contient pas sa clé.*\.osteobackup/);
      assertDatabaseUnchanged(beforeDump, dumpDatabase(target));
      assert.equal((await setupStatus(target)).requiresSetup, true);
    } finally {
      await target.stop();
    }
  });

  test('mauvaise phrase de passe : refus clair, rien de modifié', { skip: hostedExclusion('assistant-restauration-phrase') }, async () => {
    const target = await startTestServer();
    try {
      const beforeDump = dumpDatabase(target);
      const restore = await setupRestore(target, encrypted, 'pas-la-bonne-phrase');
      assert.equal(restore.status, 400);
      assert.match(restore.body.message, /Phrase de passe incorrecte/);
      assert.ok(!restore.raw.includes('pas-la-bonne-phrase'), 'la phrase de passe n\'est pas renvoyée');
      assertDatabaseUnchanged(beforeDump, dumpDatabase(target));
      assert.equal((await setupStatus(target)).requiresSetup, true);
    } finally {
      await target.stop();
    }
  });

  test('refusée sur une installation qui contient déjà des données', async () => {
    const target = await startTestServer();
    try {
      await setupCleanInstance(target.baseUrl);
      const beforeDump = dumpDatabase(target);
      const restore = await setupRestore(target, encrypted, PASSPHRASE);
      assert.equal(restore.status, 403);
      assertDatabaseUnchanged(beforeDump, dumpDatabase(target));
    } finally {
      await target.stop();
    }
  });

  test('offre hébergée : l\'assistant reste fermé', async () => {
    const target = await startTestServer({ env: { OSTEOSOFT_DEPLOYMENT: 'hosted' } });
    try {
      const restore = await setupRestore(target, encrypted, PASSPHRASE);
      assert.equal(restore.status, 403);
      assert.match(restore.body.message, /hébergeur/);
    } finally {
      await target.stop();
    }
  });

  test('une sauvegarde chiffrée faite avant la phase 3 se restaure sur une installation neuve', { skip: hostedExclusion('assistant-restauration-ancienne') }, async () => {
    const { info, encrypted: legacy } = legacyFixture();
    const target = await startTestServer(); // autre clé que celle de la sauvegarde de référence
    try {
      const restore = await setupRestore(target, legacy, info.passphrase);
      assert.equal(restore.status, 200, restore.raw);
      assertPatientReadable(target);
      // L'ancienne sauvegarde ne contenait pas les cabinets : un cabinet provisoire évite les orphelins.
      const db = openTestDb(target);
      assert.deepEqual(db.prepare('SELECT name FROM offices').all().map((row) => row.name), ['Cabinet 1 (à renommer)']);
      db.close();
      assert.equal((await setupStatus(target)).requiresSetup, false);
    } finally {
      await target.stop();
    }
  });
});
