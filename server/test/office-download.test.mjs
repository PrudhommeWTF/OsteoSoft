// Offre hébergée : « Télécharger mon cabinet », puis restauration chez soi.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { startTestServer, setupCleanInstance, createClient, openTestDb, hostedExclusion, DEFAULT_ADMIN_PASSWORD } from './helpers/harness.mjs';
import { seedBackupData, SEED_PATIENT } from './helpers/backup-seed.mjs';
import { dumpDatabase, plainBackupData } from './helpers/backup-tools.mjs';

const PASSPHRASE = 'phrase-de-passe-du-cabinet';
const OTHER_PASSWORD = 'Aut1e!MotDePasse';

test('Télécharger mon cabinet : administrateur, mot de passe, journal d\'audit, puis restauration chez soi', async () => {
  const hosted = await startTestServer({ env: { OSTEOSOFT_DEPLOYMENT: 'hosted' } });
  const home = await startTestServer({ env: { OSTEOSOFT_DEPLOYMENT: 'selfhosted' } }); // installation chez soi, autre clé
  try {
    const { client } = await setupCleanInstance(hosted.baseUrl);
    await seedBackupData(client, DEFAULT_ADMIN_PASSWORD);

    const wrong = await client.postBinary('/api/data-management/office-download', { password: 'pas-le-bon', passphrase: PASSPHRASE });
    assert.equal(wrong.status, 403);
    const short = await client.postBinary('/api/data-management/office-download', { password: DEFAULT_ADMIN_PASSWORD, passphrase: 'courte' });
    assert.equal(short.status, 400);

    // Un compte qui n'est pas administrateur ne peut pas emporter le cabinet.
    const created = await client.post('/api/users', {
      username: 'secretaire', password: OTHER_PASSWORD, profileId: 'secretariat', role: 'practitioner', isActive: true,
      lastName: 'Martin', firstName: 'Alix', email: '', mobilePhone: '', country: 'France',
      siret: '', adeliCode: '', rppsCode: '', apeNafCode: '', nameSuffixText: '', letterHeader: '', letterFooter: '',
      signatureText: '', colorHex: '', bankName: '', iban: '', retrocessionPercent: 0, retrocessionRecipient: '',
      defaultAgendaView: '', visibleCalendars: '', defaultService: '', invoiceMentions: '',
      includeFreeConsultations: false, showConsultationHour: false, officeIds: [], sendInvitation: false
    });
    assert.equal(created.status, 201, created.raw);
    const secretary = createClient(hosted.baseUrl);
    await secretary.login('secretaire', OTHER_PASSWORD);
    const refused = await secretary.postBinary('/api/data-management/office-download', { password: OTHER_PASSWORD, passphrase: PASSPHRASE });
    assert.equal(refused.status, 403);

    const download = await client.postBinary('/api/data-management/office-download', { password: DEFAULT_ADMIN_PASSWORD, passphrase: PASSPHRASE });
    assert.equal(download.status, 200);
    assert.ok(!download.buffer.toString('latin1').includes(hosted.dataKey), 'la clé n\'apparaît pas en clair');

    const db = openTestDb(hosted);
    const audit = db.prepare("SELECT action, entity FROM audit_logs WHERE entity = 'office-download'").all();
    db.close();
    assert.deepEqual(audit, [{ action: 'BACKUP', entity: 'office-download' }]);
    assert.ok(!hosted.logs().includes(PASSPHRASE) && !hosted.logs().includes(DEFAULT_ADMIN_PASSWORD));

    // Chez soi : restauration au premier démarrage, données lisibles avec la clé de cette installation.
    const restore = await createClient(home.baseUrl).post('/api/setup/restore', { archiveBase64: download.buffer.toString('base64'), passphrase: PASSPHRASE });
    assert.equal(restore.status, 200, restore.raw);
    const plain = plainBackupData({ patients: dumpDatabase(home).patients }, home.dataKey);
    assert.ok(plain.patients.some((row) => row.cipher_full_name.includes(SEED_PATIENT.lastName)));
  } finally {
    await hosted.stop();
    await home.stop();
  }
});

test('Télécharger mon cabinet : réservé à l\'offre hébergée', { skip: hostedExclusion('telechargement-chez-soi') }, async () => {
  const server = await startTestServer();
  try {
    const { client } = await setupCleanInstance(server.baseUrl);
    const response = await client.postBinary('/api/data-management/office-download', { password: DEFAULT_ADMIN_PASSWORD, passphrase: PASSPHRASE });
    assert.equal(response.status, 409);
  } finally {
    await server.stop();
  }
});
