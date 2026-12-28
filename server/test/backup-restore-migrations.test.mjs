// Après une restauration, les migrations de données que la sauvegarde n'avait pas reçues sont
// rejouées (médecins traitants dans le carnet, dates des antécédents repris de WebOsteo), une
// seule fois : une sauvegarde récente n'est pas retouchée. Données entièrement fictives.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createCipheriv, randomBytes } from 'node:crypto';
import { startTestServer, setupCleanInstance, downloadBackup, openTestDb, decryptField } from './helpers/harness.mjs';
import { computeBackupDataSha256 } from '../lib/backup.mjs';
import { migrationsToReplayAfterRestore } from '../lib/migrations.mjs';

test('choix des migrations à rejouer', () => {
  const migrations = [{ version: 6, shippedAt: '2026-12-16T00:10:13Z' }, { version: 4, shippedAt: '2026-12-13T22:58:22Z' }];
  const versions = (manifest) => migrationsToReplayAfterRestore(manifest, migrations).map((m) => m.version);
  assert.deepEqual(versions({ appliedMigrations: [1, 2, 3, 4, 5, 6] }), []);
  assert.deepEqual(versions({ appliedMigrations: [1, 2, 3, 4], createdAt: '2027-01-01T00:00:00Z' }), [6], 'la liste prime sur la date');
  assert.deepEqual(versions({ createdAt: '2026-12-01T00:00:00Z' }), [4, 6], 'sauvegarde d\'avant les deux');
  assert.deepEqual(versions({ createdAt: '2026-12-15T00:00:00Z' }), [6]);
  assert.deepEqual(versions({ createdAt: '2026-12-17T00:00:00Z' }), []);
  assert.deepEqual(versions(null), [4, 6], 'sans manifeste : sauvegarde ancienne');
  assert.deepEqual(versions({ createdAt: 'illisible' }), [4, 6]);
});

const DOCTOR = 'Dr Jeanne Fictive';

async function restoreOnNewServer(dataKey, backup) {
  const target = await startTestServer({ dataKey });
  const { client } = await setupCleanInstance(target.baseUrl);
  const restore = await client.post('/api/data-management/restore', backup);
  assert.equal(restore.status, 200, restore.raw);
  const db = openTestDb(target);
  try {
    return {
      doctors: db.prepare("SELECT last_name FROM directory_contacts WHERE role = 'Médecin traitant'").all().map((row) => row.last_name),
      dates: db.prepare('SELECT date_display FROM patient_antecedents').all().map((row) => decryptField(dataKey, row.date_display))
    };
  } finally {
    db.close();
    await target.stop();
  }
}

test('restauration : migrations rejouées pour une sauvegarde ancienne, pas pour une récente', async () => {
  const source = await startTestServer();
  try {
    const { client } = await setupCleanInstance(source.baseUrl);
    const created = await client.post('/api/patients', { sex: 'Femme', lastName: 'Migration', firstName: 'Lise', consentSigned: true, primaryDoctor: DOCTOR });
    assert.equal(created.status, 201, created.raw);
    const encrypt = (value) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', Buffer.from(source.dataKey, 'base64'), iv);
      const data = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
    };
    // Antécédent comme l'ancienne reprise WebOsteo (date AAAA-MM-JJ).
    const db = new Database(source.dbPath);
    db.prepare(`INSERT INTO patient_antecedents (patient_id, date_precision, date_display, category, description, important, sort_key)
      VALUES (?, 'date', ?, ?, ?, 0, 3)`).run(created.body.patient.id, encrypt('2015-03-02'), encrypt('Chirurgie'), encrypt('Appendicectomie'));
    db.close();

    const backup = await downloadBackup(client);
    assert.ok(backup.manifest.appliedMigrations.includes(6), 'le manifeste liste les migrations jouées');

    // Sauvegarde faite avant les migrations 4 et 6 : sans la liste, datée d'avant, carnet vide.
    const legacyData = { ...backup.data, directoryContacts: [] };
    const { appliedMigrations, ...legacyManifest } = backup.manifest;
    const legacy = {
      ...backup,
      data: legacyData,
      manifest: { ...legacyManifest, appVersion: '0.0.2', createdAt: '2026-12-01T09:00:00.000Z', dataSha256: computeBackupDataSha256(legacyData) }
    };
    const fromLegacy = await restoreOnNewServer(source.dataKey, legacy);
    assert.deepEqual(fromLegacy.doctors, ['Jeanne Fictive'], 'médecin traitant ajouté au carnet, une fois');
    assert.deepEqual(fromLegacy.dates, ['02/03/2015'], 'date de l\'antécédent remise au format');

    // Sauvegarde récente où le cabinet a retiré le médecin du carnet : il ne revient pas.
    const recentData = { ...backup.data, directoryContacts: [] };
    const recent = { ...backup, data: recentData, manifest: { ...backup.manifest, dataSha256: computeBackupDataSha256(recentData) } };
    const fromRecent = await restoreOnNewServer(source.dataKey, recent);
    assert.deepEqual(fromRecent.doctors, [], 'migration déjà jouée : pas rejouée');
  } finally {
    await source.stop();
  }
});
