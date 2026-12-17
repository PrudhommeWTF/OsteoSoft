// Sauvegarde faite par le responsable d'un cabinet. Avant la correction, il pouvait :
// - télécharger la sauvegarde chiffrée, qui contient key.json, la clé de chiffrement de TOUTE
//   l'installation (avec elle, n'importe quelle donnée chiffrée des autres cabinets se lit) ;
// - emporter dans sa sauvegarde .zip le journal d'audit et les secrets de ses collègues (graine de
//   double authentification, codes de secours, connexions e-mail, Microsoft 365 et Google).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer, createClient, setupCleanInstance, createOffice, createUser, downloadBackup } from './helpers/harness.mjs';
import { decryptBackupArchive } from '../lib/backup.mjs';
import JSZip from 'jszip';

const PASSPHRASE = 'Phrase-de-passe-2026';

test('responsable de cabinet : ni clé de l\'installation, ni secrets des collègues, ni journal d\'audit', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId: officeA } = await setupCleanInstance(server.baseUrl);
    await createOffice(admin, 'Cabinet B');
    const respId = await createUser(admin, { username: 'resp-a', password: 'Test-resp-a-1!', profileId: 'secretariat', officeIds: [officeA] });
    const colleagueId = await createUser(admin, { username: 'collegue-a', password: 'Test-coll-a-1!', profileId: 'secretariat', officeIds: [officeA] });

    const writable = new Database(server.dbPath);
    try {
      // Responsable du seul cabinet A : délégation super administrateur sur ce cabinet.
      writable.prepare('INSERT INTO office_user_delegations (office_id, user_id, profile_id) VALUES (?, ?, ?)').run(officeA, respId, 'super-admin');
      // Secrets du collègue et du cabinet.
      writable.prepare('INSERT INTO user_mfa_totp (user_id, secret_cipher, confirmed_at, last_used_step, created_at) VALUES (?, ?, ?, 0, ?)')
        .run(colleagueId, 'graine-secrete', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
      writable.prepare('INSERT INTO user_recovery_codes (user_id, code_hash, created_at) VALUES (?, ?, ?)').run(colleagueId, 'code-hash', '2026-12-01T00:00:00Z');
      writable.prepare('INSERT INTO smtp_accounts (user_id, host, port, security, username, password_cipher, from_email) VALUES (?, ?, 587, ?, ?, ?, ?)')
        .run(colleagueId, 'smtp.example.fr', 'starttls', 'collegue', 'mot-de-passe-smtp', 'collegue@example.fr');
      writable.prepare('INSERT INTO microsoft365_accounts (user_id, client_id, tenant_id, refresh_token_cipher) VALUES (?, ?, ?, ?)')
        .run(colleagueId, 'client', 'tenant', 'jeton-microsoft');
      writable.prepare('INSERT INTO google_business_connections (office_id, client_id, client_secret_cipher) VALUES (?, ?, ?)')
        .run(officeA, 'client', 'secret-google');
    } finally {
      writable.close();
    }

    const resp = createClient(server.baseUrl);
    assert.equal((await resp.login('resp-a', 'Test-resp-a-1!')).status, 200);

    // 1. La sauvegarde chiffrée (avec la clé) lui est refusée.
    const encrypted = await resp.postBinary('/api/data-management/backup/encrypted', { passphrase: PASSPHRASE });
    assert.equal(encrypted.status, 403);

    // 2. Sa sauvegarde .zip reste possible, limitée au cabinet A, sans secrets ni journal d'audit.
    const { manifest, data } = await downloadBackup(resp);
    assert.deepEqual(manifest.scopedOfficeIds, [officeA]);
    assert.ok(data.users.some((u) => Number(u.id) === colleagueId), 'le collègue fait partie du cabinet sauvegardé');
    assert.deepEqual(data.userMfaTotp, []);
    assert.deepEqual(data.userRecoveryCodes, []);
    assert.deepEqual(data.auditLogs, []);
    assert.deepEqual(data.smtpAccounts, []);
    assert.deepEqual(data.microsoft365Accounts, []);
    assert.deepEqual(data.microsoft365Settings, []);
    assert.deepEqual(data.googleBusinessConnections, []);
    const raw = JSON.stringify(data);
    for (const secret of ['graine-secrete', 'code-hash', 'mot-de-passe-smtp', 'jeton-microsoft', 'secret-google']) {
      assert.ok(!raw.includes(secret), `${secret} absent de la sauvegarde`);
    }

    // Le super administrateur garde la sauvegarde chiffrée complète, avec la clé.
    const full = await admin.postBinary('/api/data-management/backup/encrypted', { passphrase: PASSPHRASE });
    assert.equal(full.status, 200);
    const zip = await JSZip.loadAsync(decryptBackupArchive(full.buffer, PASSPHRASE));
    assert.ok(zip.file('key.json'), 'la sauvegarde du super administrateur contient la clé');
    const fullData = JSON.parse(await zip.file('data.json').async('string'));
    assert.equal(fullData.userMfaTotp.length, 1, 'et les secrets, pour une reprise complète');
  } finally {
    await server.stop();
  }
});
