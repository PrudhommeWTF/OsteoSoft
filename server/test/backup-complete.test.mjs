// La sauvegarde contient tout ce qu'il faut pour changer d'instance sans perte (phase 3), et
// les sauvegardes faites avant ce changement se restaurent encore.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';

import { startTestServer, setupCleanInstance, createClient, downloadBackup, openTestDb, decryptField, hostedExclusion, ADMIN_USERNAME } from './helpers/harness.mjs';
import { BACKUP_WHOLE_TABLES, computeBackupDataSha256 } from '../lib/backup.mjs';
import { SEED_PATIENT, changeTemporaryPassword } from './helpers/backup-seed.mjs';
import { legacyFixture } from './helpers/backup-tools.mjs';

// Ce qui reste volontairement hors sauvegarde : secrets et états propres à une instance.
const EXCLUDED_TABLES = new Set(['user_sessions', 'password_tokens', 'user_mfa_lockout', 'schema_migrations', 'calendar_feed_tokens']);
const EXCLUDED_COLUMNS = new Set([
  'users.password_hash', 'users.must_change_password', 'users.failed_login_attempts', 'users.locked_until',
  'user_passkeys.id', 'user_recovery_codes.id', 'consultations.creation_key'
]);


describe('Sauvegarde complète', () => {
  test('chaque colonne de chaque table est sauvegardée, sauf les exclusions voulues', async () => {
    const source = readFileSync(new URL('../lib/backup.mjs', import.meta.url), 'utf8');
    /** @type {Map<string, string[]>} */
    const selected = new Map();
    for (const match of source.matchAll(/SELECT ([\s\S]*?)\s+FROM (\w+)/g)) {
      selected.set(match[2], [...(selected.get(match[2]) ?? []), ...match[1].split(',').map((column) => column.trim())]);
    }
    const whole = new Set(BACKUP_WHOLE_TABLES.map(({ table }) => table));

    const server = await startTestServer();
    try {
      await setupCleanInstance(server.baseUrl);
      const db = openTestDb(server);
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((row) => row.name);
      const missing = [];
      for (const table of tables) {
        if (EXCLUDED_TABLES.has(table) || whole.has(table)) continue;
        const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
        if (!selected.has(table)) { missing.push(`${table} (table entière)`); continue; }
        for (const column of columns) {
          if (!selected.get(table).includes(column) && !EXCLUDED_COLUMNS.has(`${table}.${column}`)) missing.push(`${table}.${column}`);
        }
      }
      db.close();
      assert.deepEqual(missing, [], `absent de la sauvegarde : ${missing.join(', ')}`);
    } finally {
      await server.stop();
    }
  });

  test('cabinet, numérotation des factures et réglages passent d\'une instance à l\'autre', async () => {
    const source = await startTestServer();
    const target = await startTestServer({ dataKey: source.dataKey });
    try {
      const { client } = await setupCleanInstance(source.baseUrl, { officeName: 'Cabinet des Tilleuls' });
      const patient = await client.post('/api/patients', { sex: 'Homme', lastName: 'Numero', firstName: 'Paul', consentSigned: true });
      const invoice = (number) => client.post('/api/billing/invoices', {
        patientId: patient.body.patient.id, invoiceNumber: 'X', amountCents: 5000, status: 'payee', issuedAt: '2026-06-1' + number,
        currency: 'EUR', paymentMethod: 'Espèces', lineItems: [{ label: 'Séance', quantity: 1, unitAmountHtCents: 5000, vatRate: 0, displayOrder: 0 }],
        payments: [{ amountCents: 5000, paidAt: '2026-06-1' + number, currency: 'EUR', paymentMethod: 'Espèces' }]
      });
      const first = await invoice(1);
      assert.equal(first.status, 201, first.raw);
      const backup = await downloadBackup(client);
      assert.equal(backup.data.offices.length, 1);
      assert.ok(backup.data.invoiceNumberSequences.length >= 1, 'la numérotation des factures est sauvegardée');

      const { client: targetClient } = await setupCleanInstance(target.baseUrl, { officeName: 'Autre nom' });
      const restore = await targetClient.post('/api/data-management/restore', backup);
      assert.equal(restore.status, 200, restore.raw);

      const db = openTestDb(target);
      assert.deepEqual(db.prepare('SELECT id, name FROM offices').all(), [{ id: backup.data.offices[0].id, name: 'Cabinet des Tilleuls' }]);
      db.close();

      // La numérotation continue : pas de doublon de numéro de facture après le déménagement.
      const temp = restore.body.tempPasswords.find((entry) => entry.username === ADMIN_USERNAME).tempPassword;
      const login = await targetClient.login(ADMIN_USERNAME, temp);
      assert.equal(login.status, 200, login.raw);
      await changeTemporaryPassword(targetClient, temp, 'Nouv3au!MotDePasse');
      assert.equal((await targetClient.login(ADMIN_USERNAME, 'Nouv3au!MotDePasse')).status, 200);
      const next = await targetClient.post('/api/billing/invoices', {
        patientId: patient.body.patient.id, invoiceNumber: 'X', amountCents: 5000, status: 'payee', issuedAt: '2026-06-12', currency: 'EUR',
        paymentMethod: 'Espèces', lineItems: [{ label: 'Séance', quantity: 1, unitAmountHtCents: 5000, vatRate: 0, displayOrder: 0 }],
        payments: [{ amountCents: 5000, paidAt: '2026-06-12', currency: 'EUR', paymentMethod: 'Espèces' }]
      });
      assert.equal(next.status, 201, next.raw);
      assert.notEqual(next.body.invoiceNumber, first.body.invoiceNumber, 'le numéro suivant ne reprend pas un numéro déjà utilisé');
    } finally {
      await source.stop();
      await target.stop();
    }
  });

  test('une sauvegarde .zip faite avant la phase 3 se restaure encore (Paramètres → Sauvegardes)', async () => {
    const { info, zip } = legacyFixture();
    const server = await startTestServer({ dataKey: info.dataKey });
    try {
      const { client } = await setupCleanInstance(server.baseUrl);
      const archive = await JSZip.loadAsync(zip);
      const payload = {
        manifest: JSON.parse(await archive.file('manifest.json').async('string')),
        data: JSON.parse(await archive.file('data.json').async('string'))
      };
      assert.equal(payload.data.offices, undefined, 'la sauvegarde de référence est bien au format d\'avant');
      const restore = await client.post('/api/data-management/restore', payload);
      assert.equal(restore.status, 200, restore.raw);

      const db = openTestDb(server);
      const names = db.prepare('SELECT cipher_full_name FROM patients').all().map((row) => decryptField(info.dataKey, row.cipher_full_name));
      assert.ok(names.some((name) => name.includes(SEED_PATIENT.lastName)), 'le patient se déchiffre');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM patient_documents').get().n, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_mfa_totp').get().n, 1);
      db.close();
    } finally {
      await server.stop();
    }
  });
});

describe('Sauvegardes d\'avant la double authentification', () => {
  test('une sauvegarde sans les collections de double authentification se restaure', async () => {
    const { info, zip } = legacyFixture();
    const archive = await JSZip.loadAsync(zip);
    const manifest = JSON.parse(await archive.file('manifest.json').async('string'));
    const data = JSON.parse(await archive.file('data.json').async('string'));
    // Ces collections n'existaient pas avant la phase 2b : l'empreinte d'origine ne les couvre pas.
    for (const key of ['userMfaTotp', 'userPasskeys', 'userRecoveryCodes']) delete data[key];
    manifest.dataSha256 = computeBackupDataSha256(data);

    const server = await startTestServer({ dataKey: info.dataKey });
    try {
      const { client } = await setupCleanInstance(server.baseUrl);
      const restore = await client.post('/api/data-management/restore', { manifest, data });
      assert.equal(restore.status, 200, restore.raw);
    } finally {
      await server.stop();
    }
  });

  test('une sauvegarde modifiée après coup reste refusée', async () => {
    const { info, zip } = legacyFixture();
    const archive = await JSZip.loadAsync(zip);
    const manifest = JSON.parse(await archive.file('manifest.json').async('string'));
    const data = JSON.parse(await archive.file('data.json').async('string'));
    data.patients[0].sex = 'Homme';

    const server = await startTestServer({ dataKey: info.dataKey });
    try {
      const { client } = await setupCleanInstance(server.baseUrl);
      const restore = await client.post('/api/data-management/restore', { manifest, data });
      assert.equal(restore.status, 400);
      assert.match(restore.body.message, /checksum/);
    } finally {
      await server.stop();
    }
  });
});

describe('Taille des sauvegardes', () => {
  test('l\'empreinte calculée en un passage est identique à l\'empreinte historique', async () => {
    const historical = (data) => {
      const sort = (value) => (Array.isArray(value) ? value.map(sort)
        : value && typeof value === 'object'
          ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, nested]) => [key, sort(nested)]))
          : value);
      return createHash('sha256').update(JSON.stringify(sort(data))).digest('hex');
    };
    const cases = [
      {}, [], null, 'é', { b: 1, a: [1, undefined, () => 1, NaN, Infinity, null, { z: undefined, y: 'x' }] },
      { 10: 'a', 2: 'b', a: 'c', B: 'd', b: 'e', _: 'f', 'É': 'g', '01': 'h' },
      { buffer: Buffer.from('abc'), date: new Date(0), text: '\ud800\n"\\' },
      { rows: Array.from({ length: 3000 }, (_, i) => ({ id: i, text: 'x'.repeat(i % 900), nested: { k: [i, String(i)] } })) }
    ];
    for (const value of cases) assert.equal(computeBackupDataSha256(value), historical(value));
    const { zip } = legacyFixture();
    const archive = await JSZip.loadAsync(zip);
    const manifest = JSON.parse(await archive.file('manifest.json').async('string'));
    const data = JSON.parse(await archive.file('data.json').async('string'));
    assert.equal(computeBackupDataSha256(data), manifest.dataSha256, 'les sauvegardes existantes gardent leur empreinte');
  });

  test('sauvegarde au-delà de la limite : refus qui nomme le réglage, rien de modifié', { skip: hostedExclusion('restauration-assistant-limite') }, async () => {
    const { info, zip } = legacyFixture();
    const server = await startTestServer({ dataKey: info.dataKey, env: { MAX_BACKUP_RESTORE_PAYLOAD_BYTES: '1000' } });
    try {
      const response = await createClient(server.baseUrl).post('/api/setup/restore', { archiveBase64: zip.toString('base64') });
      assert.equal(response.status, 400);
      assert.match(response.body.message, /trop volumineuse.*MAX_BACKUP_RESTORE_PAYLOAD_BYTES/);
      assert.equal((await (await fetch(`${server.baseUrl}/api/setup/status`)).json()).requiresSetup, true);
    } finally {
      await server.stop();
    }
  });
});
