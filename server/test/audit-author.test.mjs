// Journal d'audit : l'auteur de chaque action est gardé au moment de l'action (actor_name). Un compte
// supprimé reste nommé, suivi de « (compte supprimé) » ; un compte renommé garde son ancien nom sur ses
// anciennes lignes ; une action faite par un jeton Doctolib le précise. Une base d'avant le changement
// est migrée (auteurs remplis depuis les comptes) sans rompre la chaîne d'intégrité, et une sauvegarde
// d'avant le changement se restaure avec ses auteurs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import Database from 'better-sqlite3';
import { startTestServer, setupCleanInstance, createClient, openTestDb, prepareDemoInstance, DEMO_ADMIN_USERNAME } from './helpers/harness.mjs';
import { twoOffices, PASSWORD_A } from './helpers/two-offices.mjs';
import { legacyFixture } from './helpers/backup-tools.mjs';
import { auditIntegrityHash, createAuditLog } from '../lib/audit.mjs';

const RIGHTS = ['read-patient-record', 'create-patient-record', 'read-patient-list', 'create-appointment'];

/** Crée un patient et renvoie l'auteur affiché de sa ligne « CREATE » dans le journal. */
async function createPatient(client, lastName, options) {
  const created = await client.post('/api/patients', { sex: 'Femme', lastName, firstName: 'Test', consentSigned: true }, options);
  assert.equal(created.status, 201, created.raw);
  return String(created.body.patient?.id ?? created.body.id);
}

async function authorOf(admin, patientId) {
  const logs = await admin.get('/api/audit-logs?limit=500');
  assert.equal(logs.status, 200, logs.raw);
  const row = logs.body.logs.find((log) => log.entity === 'patients' && log.action === 'CREATE' && log.entityId === patientId);
  assert.ok(row, `ligne CREATE du patient ${patientId}`);
  return row.username;
}

test('auteur gardé : compte renommé puis supprimé, et action faite par l\'intégration Doctolib', async () => {
  const server = await startTestServer();
  try {
    const { admin, a, userA, profileId, officeA } = await twoOffices(server, RIGHTS);
    const first = await createPatient(a, 'Avant-Renommage');
    assert.equal(await authorOf(admin, first), 'resp-a (resp-a Test)');

    // Action faite par l'extension Doctolib, avec un jeton de resp-a.
    const token = await a.post('/api/integrations/doctolib/tokens', { label: 'Accueil', officeId: officeA, password: PASSWORD_A });
    assert.equal(token.status, 201, token.raw);
    const viaDoctolib = await createPatient(createClient(server.baseUrl), 'Doctolib', { headers: { Authorization: `Bearer ${token.body.token}` } });
    assert.equal(await authorOf(admin, viaDoctolib), 'resp-a (resp-a Test), via l\'intégration Doctolib');

    // Renommage : les anciennes lignes gardent l'ancien nom, les nouvelles prennent le nouveau.
    const renamed = await admin.put(`/api/users/${userA}`, { username: 'resp-a2', firstName: 'Renée', lastName: 'Nouvelle', profileId, officeIds: [officeA], password: '' });
    assert.equal(renamed.status, 204, renamed.raw);
    const a2 = createClient(server.baseUrl);
    assert.equal((await a2.login('resp-a2', PASSWORD_A)).status, 200);
    const second = await createPatient(a2, 'Apres-Renommage');
    assert.equal(await authorOf(admin, first), 'resp-a (resp-a Test)', 'ancienne ligne : nom au moment de l\'action');
    assert.equal(await authorOf(admin, second), 'resp-a2 (Renée Nouvelle)');

    // Suppression du compte : le nom reste, avec la mention.
    const removed = await admin.del(`/api/users/${userA}`);
    assert.ok([200, 204].includes(removed.status), removed.raw);
    assert.equal(await authorOf(admin, first), 'resp-a (resp-a Test) (compte supprimé)');
    assert.equal(await authorOf(admin, second), 'resp-a2 (Renée Nouvelle) (compte supprimé)');
    assert.equal(await authorOf(admin, viaDoctolib), 'resp-a (resp-a Test), via l\'intégration Doctolib (compte supprimé)');

    // Export RGPD du dossier patient : même auteur.
    const exported = await admin.get(`/api/patients/${first}/export`);
    assert.equal(exported.status, 200, exported.raw);
    assert.ok(exported.body.auditTrail.some((entry) => entry.by === 'resp-a (resp-a Test) (compte supprimé)'), JSON.stringify(exported.body.auditTrail));

    const db = openTestDb(server);
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE user_id = ?').get(userA).n, 0, 'lien au compte effacé');
    } finally {
      db.close();
    }
    const integrity = await admin.get('/api/audit-logs/integrity');
    assert.equal(integrity.body.intact, true, JSON.stringify(integrity.body.brokenLinks));
  } finally {
    await server.stop();
  }
});

test('le nom enregistré est couvert par la chaîne d\'intégrité des nouvelles lignes', async () => {
  const server = await startTestServer();
  try {
    const { admin, a } = await twoOffices(server, RIGHTS);
    const patientId = await createPatient(a, 'Signee');
    const db = new Database(server.dbPath);
    try {
      db.prepare("UPDATE audit_logs SET actor_name = 'quelqu-un-d-autre' WHERE entity = 'patients' AND entity_id = ? AND action = 'CREATE'").run(patientId);
    } finally {
      db.close();
    }
    const integrity = await admin.get('/api/audit-logs/integrity');
    assert.equal(integrity.body.intact, false, 'un auteur modifié après coup se voit');
  } finally {
    await server.stop();
  }
});

// ── Base d'avant le changement : démo générée (jamais une vraie base), ramenée à l'ancien schéma ──

async function seedDemo(server) {
  await prepareDemoInstance(server);
  const run = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'seed-demo.mjs'), '--patients', '12'], {
    cwd: server.dir,
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'development', OSTEOSOFT_DATA_KEY: server.dataKey, OSTEOSOFT_DEMO: '1', ...server.modeEnv }
  });
  assert.equal(run.status, 0, run.stderr);
  const [, , password] = /identifiant : (\S+)\n\s+mot de passe : (\S+)/.exec(run.stdout) ?? [];
  return password;
}

/** Copie arrêtée de la base, sans la colonne actor_name, et chaîne entière signée comme avant (sans auteur) : intacte. */
async function copyAsLegacy(server) {
  const dir = mkdtempSync(join(tmpdir(), 'osteosoft-e2e-'));
  mkdirSync(join(dir, 'server', 'data'), { recursive: true });
  const target = join(dir, 'server', 'data', 'osteo.db');
  const source = new Database(server.dbPath, { readonly: true });
  try { await source.backup(target); } finally { source.close(); }
  await server.stop();
  const key = Buffer.from(server.dataKey, 'base64');
  const db = new Database(target);
  try {
    db.exec('ALTER TABLE audit_logs DROP COLUMN actor_name');
    let prev = '';
    const update = db.prepare('UPDATE audit_logs SET integrity_hash = ? WHERE id = ?');
    for (const row of db.prepare('SELECT * FROM audit_logs ORDER BY id').all()) {
      prev = auditIntegrityHash(key, prev, row.action, row.entity, row.entity_id ?? null, row.created_at);
      update.run(prev, row.id);
    }
  } finally {
    db.close();
  }
  return dir;
}

test('migration d\'une démo d\'avant le changement : chaque ligne a son auteur, la chaîne reste intacte', async () => {
  const seeded = await startTestServer();
  const password = await seedDemo(seeded);
  const dir = await copyAsLegacy(seeded);
  const legacy = new Database(join(dir, 'server', 'data', 'osteo.db'), { readonly: true });
  const before = {
    rows: legacy.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n,
    withUser: legacy.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE user_id IS NOT NULL').get().n
  };
  legacy.close();
  assert.ok(before.withUser > 0, 'la démo a des actions faites par des comptes');

  const server = await startTestServer({ dir, dataKey: seeded.dataKey });
  try {
    const db = openTestDb(server);
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE id <= ?').get(before.rows).n, before.rows, 'aucune ligne perdue');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE user_id IS NOT NULL AND (actor_name IS NULL OR actor_name = \'\')').get().n, 0,
        'toute ligne faite par un compte a son auteur');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE user_id IS NULL AND actor_name IS NOT NULL AND id <= ?').get(before.rows).n, 0,
        'les lignes sans compte restent « system »');
    } finally {
      db.close();
    }
    const admin = createClient(server.baseUrl);
    assert.equal((await admin.login(DEMO_ADMIN_USERNAME, password)).status, 200);
    const integrity = await admin.get('/api/audit-logs/integrity');
    assert.equal(integrity.body.intact, true, JSON.stringify(integrity.body.brokenLinks));
    const logs = await admin.get('/api/audit-logs?limit=500');
    assert.ok(logs.body.logs.every((log) => typeof log.username === 'string' && log.username.length > 0));
  } finally {
    await server.stop();
  }
});

test('sauvegarde d\'avant le changement : se restaure, auteurs repris des comptes restaurés', async () => {
  const { info, zip } = legacyFixture();
  const server = await startTestServer({ dataKey: info.dataKey });
  try {
    const { client } = await setupCleanInstance(server.baseUrl);
    const archive = await JSZip.loadAsync(zip);
    const data = JSON.parse(await archive.file('data.json').async('string'));
    assert.ok(data.auditLogs.every((row) => !('actor_name' in row)), 'sauvegarde au format d\'avant');
    const restore = await client.post('/api/data-management/restore', {
      manifest: JSON.parse(await archive.file('manifest.json').async('string')),
      data
    });
    assert.equal(restore.status, 200, restore.raw);
    const db = openTestDb(server);
    try {
      const withUser = db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE user_id IS NOT NULL').get().n;
      assert.ok(withUser > 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE user_id IS NOT NULL AND actor_name IS NULL').get().n, 0);
      const check = await createAuditLog(db, () => Buffer.from(info.dataKey, 'base64')).verifyAuditLogChain();
      assert.equal(check.intact, true, JSON.stringify(check.brokenLinks));
    } finally {
      db.close();
    }
  } finally {
    await server.stop();
  }
});
