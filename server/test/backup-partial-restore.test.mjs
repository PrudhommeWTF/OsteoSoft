// Restaurer ne doit jamais mélanger ni effacer des données par erreur :
// - une sauvegarde limitée à un cabinet ne remplace jamais toute une base qui contient des données ;
// - une sauvegarde d'avant une table ne laisse pas les lignes actuelles de cette table se rattacher
//   aux patients, factures ou comptes restaurés.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { startTestServer, createClient, setupCleanInstance, createOffice, createUser, downloadBackup, TEST_HOSTED } from './helpers/harness.mjs';
import { dumpDatabase, assertDatabaseUnchanged, runImport } from './helpers/backup-tools.mjs';

test('sauvegarde partielle (un cabinet) : refusée en restauration globale, acceptée sur une installation vide', async () => {
  const server = await startTestServer();
  const blank = await startTestServer({ dataKey: server.dataKey });
  try {
    const { client: admin, officeId: officeA } = await setupCleanInstance(server.baseUrl);
    const officeB = await createOffice(admin, 'Cabinet B');
    const userId = await createUser(admin, { username: 'resp-a', password: 'Test-resp-a-1', profileId: 'secretariat', officeIds: [officeA] });
    // Administrateur du seul cabinet A (délégation super administrateur sur ce cabinet).
    const writable = new Database(server.dbPath);
    writable.prepare('INSERT INTO office_user_delegations (office_id, user_id, profile_id) VALUES (?, ?, ?)').run(officeA, userId, 'super-admin');
    writable.close();
    assert.equal((await admin.post('/api/patients', { sex: 'Femme', lastName: 'Autre', firstName: 'Cabinet', consentSigned: true, officeId: officeB })).status, 201);

    const officeAdmin = createClient(server.baseUrl);
    assert.equal((await officeAdmin.login('resp-a', 'Test-resp-a-1')).status, 200);
    const partial = await downloadBackup(officeAdmin);
    assert.deepEqual(partial.manifest.scopedOfficeIds, [officeA], 'la sauvegarde dit qu\'elle est limitée au cabinet A');

    const before = dumpDatabase(server);
    const refused = await admin.post('/api/data-management/restore', partial);
    assert.equal(refused.status, 409);
    assert.match(refused.body.message, /une partie des cabinets/);
    assertDatabaseUnchanged(before, dumpDatabase(server));

    // Une sauvegarde partielle d'avant ce marquage (sans scopedOfficeIds) est reconnue à ses réglages vides.
    const { scopedOfficeIds: _ignored, ...legacyManifest } = partial.manifest;
    assert.equal((await admin.post('/api/data-management/restore', { ...partial, manifest: legacyManifest })).status, 409);
    assertDatabaseUnchanged(before, dumpDatabase(server));

    // Sur une installation neuve et vide, rien ne peut être effacé : elle est acceptée.
    const archive = await officeAdmin.getBinary('/api/data-management/backup');
    assert.equal(archive.status, 200);
    if (TEST_HOSTED) {
      // Offre hébergée : pas d'assistant, l'hébergeur restaure avec import-backup.mjs.
      const file = join(blank.dir, 'cabinet.zip');
      writeFileSync(file, archive.buffer);
      const run = runImport(blank, file, 'RESTAURER\n');
      assert.equal(run.status, 0, run.stderr);
    } else {
      const accepted = await createClient(blank.baseUrl).post('/api/setup/restore', { archiveBase64: archive.buffer.toString('base64') });
      assert.equal(accepted.status, 200, accepted.raw);
    }
  } finally {
    await server.stop();
    await blank.stop();
  }
});

test('sauvegarde d\'avant une table : les lignes actuelles de cette table ne restent pas', async () => {
  const server = await startTestServer();
  try {
    const { client } = await setupCleanInstance(server.baseUrl);
    const backup = await downloadBackup(client);
    assert.ok(Array.isArray(backup.data.userPreferences));

    // Ligne présente dans la base actuelle, rattachée au compte n° 1.
    const db = new Database(server.dbPath);
    db.prepare('INSERT OR REPLACE INTO user_preference (user_id, theme_mode) VALUES (1, ?)').run('dark');
    db.close();

    // Sauvegarde ancienne : la collection userPreferences n'existait pas (ni son empreinte).
    const { userPreferences: _absent, ...oldData } = backup.data;
    assert.equal((await client.post('/api/data-management/restore', { data: oldData })).status, 200);

    const after = new Database(server.dbPath, { readonly: true });
    try {
      assert.equal(after.prepare('SELECT COUNT(*) AS n FROM user_preference').get().n, 0);
      assert.ok(after.prepare('SELECT COUNT(*) AS n FROM offices').get().n >= 1, 'les cabinets sont gardés');
    } finally {
      after.close();
    }
  } finally {
    await server.stop();
  }
});
