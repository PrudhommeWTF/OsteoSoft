// Sauvegarde : un administrateur de cabinet rattaché à aucun cabinet n'obtient jamais de
// sauvegarde (une liste vide de cabinets donnait la base entière). Le responsable du cabinet A
// obtient une sauvegarde limitée à son cabinet, sans les patients du B.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { startTestServer } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

const RIGHTS = ['manage-data-backup-restore', 'read-patient-record', 'create-patient-record'];

test('sauvegarde : refusée sans cabinet, limitée à son cabinet sinon', async () => {
  const server = await startTestServer();
  try {
    const { admin, a, b, orphan, officeA } = await twoOffices(server, RIGHTS);
    assert.equal((await b.post('/api/patients', { sex: 'Femme', lastName: 'Sauvegardee', firstName: 'Berthe', consentSigned: true })).status, 201);

    // Compte sans cabinet : ni sauvegarde .zip, ni sauvegarde chiffrée.
    const zip = await orphan.getBinary('/api/data-management/backup');
    assert.equal(zip.status, 403);
    const encrypted = await orphan.post('/api/data-management/backup/encrypted', { passphrase: 'phrase-de-passe-longue' });
    assert.equal(encrypted.status, 403);

    // Responsable du cabinet A : sauvegarde partielle, sans le patient ni le cabinet B.
    const own = await a.getBinary('/api/data-management/backup');
    assert.equal(own.status, 200);
    const archive = await JSZip.loadAsync(own.buffer);
    const manifest = JSON.parse(await archive.file('manifest.json').async('string'));
    const data = JSON.parse(await archive.file('data.json').async('string'));
    assert.deepEqual(manifest.scopedOfficeIds, [officeA]);
    assert.deepEqual(data.offices.map((office) => office.id), [officeA]);
    assert.equal(data.patients.length, 0, 'aucun patient du cabinet B');

    // Rappel de sauvegarde : seule la sauvegarde chiffrée compte.
    const lastBackupAt = async () => (await admin.get('/api/dashboard')).body.lastBackupAt;
    assert.equal((await admin.getBinary('/api/data-management/backup')).status, 200);
    assert.equal(await lastBackupAt(), null, 'une sauvegarde .zip, partielle ou non, ne compte pas');
    assert.equal((await admin.post('/api/data-management/backup/encrypted', { passphrase: 'phrase-de-passe-longue' })).status, 200);
    assert.ok(await lastBackupAt(), 'une sauvegarde chiffrée compte');
  } finally {
    await server.stop();
  }
});
