// Restaurer une sauvegarde faite avec une autre clé : tout est rechiffré avec la clé de
// l'instance qui reçoit, et au moindre échec la base reste dans son état d'avant.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import { startTestServer, setupCleanInstance, createClient, ADMIN_USERNAME, DEFAULT_ADMIN_PASSWORD } from './helpers/harness.mjs';
import { seedBackupData, SEED_PATIENT } from './helpers/backup-seed.mjs';
import { totp } from './helpers/mfa.mjs';
import { dumpDatabase, assertDatabaseUnchanged, openArchive, buildEncryptedArchive, plainBackupData, brokenAuditLinks, plainFingerprint } from './helpers/backup-tools.mjs';
import { rekeyBackupData } from '../lib/backup-rekey.mjs';

const PASSPHRASE = 'phrase-de-passe-migration';

describe('Rechiffrement d\'une sauvegarde vers une autre clé', () => {
  let source;
  let archive; // .osteobackup produite par la source
  let seed;

  before(async () => {
    source = await startTestServer();
    const { client } = await setupCleanInstance(source.baseUrl);
    seed = await seedBackupData(client, DEFAULT_ADMIN_PASSWORD);
    const response = await client.postBinary('/api/data-management/backup/encrypted', { passphrase: PASSPHRASE });
    assert.equal(response.status, 200);
    archive = response.buffer;
  });
  after(async () => { await source?.stop(); });

  test('toutes les données chiffrées passent à la nouvelle clé, en clair identiques', async () => {
    const { data } = await openArchive(archive, PASSPHRASE);
    const targetKey = randomBytes(32);
    const rekeyed = rekeyBackupData(data, Buffer.from(source.dataKey, 'base64'), targetKey);
    const withoutSignatures = (plain) => ({ ...plain, auditLogs: plain.auditLogs.map(({ integrity_hash, ...row }) => row) });
    assert.deepEqual(withoutSignatures(plainBackupData(rekeyed, targetKey.toString('base64'))), withoutSignatures(plainBackupData(data, source.dataKey)));
    assert.notEqual(rekeyed.patients[0].cipher_full_name, data.patients[0].cipher_full_name);
    assert.ok(data.auditLogs.length > 1);
    assert.deepEqual(brokenAuditLinks(rekeyed.auditLogs, targetKey.toString('base64')), [], 'la chaîne d\'audit est re-signée');
    assert.equal(
      plainFingerprint(rekeyed, targetKey.toString('base64')),
      plainFingerprint(data, source.dataKey),
      'même empreinte des données en clair'
    );
  });

  test('un détail du journal modifié dans la sauvegarde reste signalé après le rechiffrement', async () => {
    const { data } = await openArchive(archive, PASSPHRASE);
    const altered = data.auditLogs.find((row, index) => index > 0 && String(row.metadata).includes('Cipher'));
    assert.match(altered.integrity_hash, /^v3:/);
    altered.metadata = JSON.stringify({ ...JSON.parse(altered.metadata), ajout: 1 });
    const targetKey = randomBytes(32);
    const rekeyed = rekeyBackupData(data, Buffer.from(source.dataKey, 'base64'), targetKey);
    assert.deepEqual(brokenAuditLinks(rekeyed.auditLogs, targetKey.toString('base64')), [altered.id]);
  });

  test('un élément illisible fait échouer tout le rechiffrement, sans rien révéler', async () => {
    const { data } = await openArchive(archive, PASSPHRASE);
    data.consultationSections[1].content_cipher = randomBytes(60).toString('base64');
    assert.throws(
      () => rekeyBackupData(data, Buffer.from(source.dataKey, 'base64'), randomBytes(32)),
      (error) => /Rechiffrement impossible : une donnée \(consultationSections, content_cipher/.test(error.message)
        && !error.message.includes(SEED_PATIENT.lastName)
    );
  });

  test('Paramètres → Sauvegardes : une sauvegarde chiffrée d\'une autre instance se restaure, avec la double authentification', async () => {
    const target = await startTestServer(); // autre clé
    try {
      const { client } = await setupCleanInstance(target.baseUrl);
      const restore = await client.post('/api/data-management/restore/encrypted', { archiveBase64: archive.toString('base64'), passphrase: PASSPHRASE });
      assert.equal(restore.status, 200, restore.raw);

      const dump = dumpDatabase(target);
      const restored = plainBackupData({ patients: dump.patients }, target.dataKey);
      assert.ok(restored.patients.some((row) => row.cipher_full_name.includes(SEED_PATIENT.lastName)), 'le patient se lit avec la clé de l\'instance');
      const notes = restored.patients.filter((row) => row.cipher_full_name.includes(SEED_PATIENT.firstName)).map((row) => JSON.parse(row.cipher_medical_notes));
      assert.deepEqual(notes.map((n) => [n.generalRemarks, n.antecedentRemarks]), [[SEED_PATIENT.generalRemarks, SEED_PATIENT.antecedentRemarks]], 'les deux remarques reviennent, chacune dans son champ');
      const relations = plainBackupData({ patientRelations: dump.patient_relations }, target.dataKey).patientRelations;
      assert.equal(relations.length, 2, 'le lien de parenté est restauré dans les deux sens');
      assert.deepEqual(relations.map((row) => row.relation_cipher).filter(Boolean), ['mère'], 'le lien se lit avec la clé de l\'instance');

      const temp = restore.body.tempPasswords.find((entry) => entry.username === ADMIN_USERNAME).tempPassword;
      const login = createClient(target.baseUrl);
      const step1 = await login.login(ADMIN_USERNAME, temp);
      assert.equal(step1.body?.mfaRequired, true, 'le second facteur est toujours demandé');
      const step2 = await login.post('/api/auth/mfa/verify', { pendingToken: step1.body.pendingToken, method: 'totp', code: totp(seed.totpSecret, 1) });
      assert.equal(step2.status, 200, step2.raw);
    } finally {
      await target.stop();
    }
  });

  test('échec au milieu du rechiffrement : la base ne bouge pas', async () => {
    const target = await startTestServer();
    try {
      const { client } = await setupCleanInstance(target.baseUrl);
      const content = await openArchive(archive, PASSPHRASE);
      const middle = Math.floor(content.data.consultationSections.length / 2);
      content.data.consultationSections[middle].content_cipher = randomBytes(60).toString('base64');
      const broken = await buildEncryptedArchive(content, PASSPHRASE);

      const beforeDump = dumpDatabase(target);
      const restore = await client.post('/api/data-management/restore/encrypted', { archiveBase64: broken.toString('base64'), passphrase: PASSPHRASE });
      assert.equal(restore.status, 400);
      assert.match(restore.body.message, /Rechiffrement impossible.*Rien n'a été modifié/);
      assertDatabaseUnchanged(beforeDump, dumpDatabase(target));
    } finally {
      await target.stop();
    }
  });

  test('échec au milieu de l\'écriture : la base ne bouge pas', async () => {
    const target = await startTestServer();
    try {
      const { client } = await setupCleanInstance(target.baseUrl);
      const content = await openArchive(archive, PASSPHRASE);
      // Deux consultations avec le même numéro : l'écriture échoue après avoir déjà tout effacé
      // et réécrit les patients, dans la transaction.
      content.data.consultations.push({ ...content.data.consultations[0] });
      const broken = await buildEncryptedArchive(content, PASSPHRASE);

      const beforeDump = dumpDatabase(target);
      const restore = await client.post('/api/data-management/restore/encrypted', { archiveBase64: broken.toString('base64'), passphrase: PASSPHRASE });
      assert.equal(restore.status, 400);
      assertDatabaseUnchanged(beforeDump, dumpDatabase(target));
    } finally {
      await target.stop();
    }
  });
});
