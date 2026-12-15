// Offre hébergée : restauration de la sauvegarde d'un cabinet par server/scripts/import-backup.mjs.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { startTestServer, setupCleanInstance, createClient, DEFAULT_ADMIN_PASSWORD } from './helpers/harness.mjs';
import { seedBackupData, SEED_PATIENT } from './helpers/backup-seed.mjs';
import { totp } from './helpers/mfa.mjs';
import { dumpDatabase, assertDatabaseUnchanged, plainBackupData } from './helpers/backup-tools.mjs';

const SCRIPT = join(import.meta.dirname, '..', 'scripts', 'import-backup.mjs');
const PASSPHRASE = 'phrase-de-passe-hebergement';

/** Lance le script dans le dossier et avec la clé du serveur, comme dans le conteneur. */
export function runImport(server, file, input) {
  return spawnSync(process.execPath, [SCRIPT, '--fichier', file], {
    cwd: server.dir,
    encoding: 'utf8',
    input,
    env: { ...process.env, NODE_ENV: 'development', OSTEOSOFT_DATA_KEY: server.dataKey, OSTEOSOFT_DEPLOYMENT: 'hosted' }
  });
}

describe('import-backup.mjs', () => {
  let source;
  let file;
  let seed;

  before(async () => {
    source = await startTestServer();
    const { client } = await setupCleanInstance(source.baseUrl, { officeName: 'Cabinet des Tilleuls' });
    seed = await seedBackupData(client, DEFAULT_ADMIN_PASSWORD);
    const backup = await client.postBinary('/api/data-management/backup/encrypted', { passphrase: PASSPHRASE });
    file = join(source.dir, 'cabinet.osteobackup');
    writeFileSync(file, backup.buffer);
  });
  after(async () => { await source?.stop(); });

  test('instance hébergée vide, autre clé : résumé, confirmation, rechiffrement, connexion avec le second facteur', async () => {
    const target = await startTestServer({ env: { OSTEOSOFT_DEPLOYMENT: 'hosted' } });
    try {
      const run = runImport(target, file, `${PASSPHRASE}\nRESTAURER\n`);
      assert.equal(run.status, 0, run.stderr + run.stdout);
      assert.match(run.stdout, /cabinet\(s\) : Cabinet des Tilleuls/);
      assert.match(run.stdout, /rechiffrées avec la clé de cette instance/);
      assert.ok(!run.stdout.includes(PASSPHRASE), 'la phrase de passe ne s\'affiche pas');
      assert.ok(!target.logs().includes(PASSPHRASE));

      const plain = plainBackupData({ patients: dumpDatabase(target).patients }, target.dataKey);
      assert.ok(plain.patients.some((row) => row.cipher_full_name.includes(SEED_PATIENT.lastName)));

      const temporary = run.stdout.match(/^ {2}admin : (\S+)$/m)?.[1] ?? '';
      const client = createClient(target.baseUrl);
      const step1 = await client.login('admin', temporary);
      assert.equal(step1.body?.mfaRequired, true, step1.raw);
      const step2 = await client.post('/api/auth/mfa/verify', { pendingToken: step1.body.pendingToken, method: 'totp', code: totp(seed.totpSecret, 1) });
      assert.equal(step2.status, 200, step2.raw);

      const again = runImport(target, file, `${PASSPHRASE}\nRESTAURER\n`);
      assert.equal(again.status, 1);
      assert.match(again.stderr, /contient déjà des données/);
    } finally {
      await target.stop();
    }
  });

  test('sans la confirmation exacte, ou avec une mauvaise phrase de passe : rien n\'est modifié', async () => {
    const target = await startTestServer({ env: { OSTEOSOFT_DEPLOYMENT: 'hosted' } });
    // Chaque démarrage du serveur (le script le charge) remet à jour la date des profils d'accès par défaut.
    const dump = () => {
      const tables = dumpDatabase(target);
      return { ...tables, access_profiles: tables.access_profiles.map(({ updated_at, ...row }) => row) };
    };
    try {
      const beforeDump = dump();
      const declined = runImport(target, file, `${PASSPHRASE}\nrestaurer\n`);
      assert.equal(declined.status, 1);
      assert.match(declined.stdout, /rien n'a été modifié/);
      const wrong = runImport(target, file, 'pas-la-bonne-phrase\nRESTAURER\n');
      assert.equal(wrong.status, 1);
      assert.match(wrong.stderr, /Phrase de passe incorrecte/);
      assertDatabaseUnchanged(beforeDump, dump());
    } finally {
      await target.stop();
    }
  });
});
