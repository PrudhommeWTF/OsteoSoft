// Identifiant « admin » : au démarrage, le serveur promouvait Super Administrateur tout compte nommé
// « admin ». Dans l'offre hébergée, où ce compte n'existe pas (l'administrateur est nommé par son
// e-mail), n'importe quel compte prenait ce nom dans « Mon profil » et devenait super administrateur au
// redémarrage suivant. Désormais le nom est réservé, et aucun compte existant n'est promu au démarrage.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { startTestServer, createClient, setupCleanInstance, hostedExclusion, DEFAULT_ADMIN_PASSWORD } from './helpers/harness.mjs';

const PROVISION = join(import.meta.dirname, '..', 'scripts', 'provision-office.mjs');
const OWNER = 'camille.dupont@example.fr';
const OWNER_PASSWORD = 'Proprio-2026!xy';
const STAFF_PASSWORD = 'Secretaire-2026!x';

/** Redémarre le serveur sur une copie de sa base (même clé), comme après une mise à jour. */
async function restart(server, env) {
  const dir = mkdtempSync(join(tmpdir(), 'osteosoft-e2e-'));
  mkdirSync(join(dir, 'server', 'data'), { recursive: true });
  const source = new Database(server.dbPath, { readonly: true });
  try { await source.backup(join(dir, 'server', 'data', 'osteo.db')); } finally { source.close(); }
  await server.stop();
  return startTestServer({ dir, dataKey: server.dataKey, env });
}

test('offre hébergée : un compte ne peut ni prendre le nom admin, ni devenir super administrateur au redémarrage', async () => {
  const env = { OSTEOSOFT_DEPLOYMENT: 'hosted' };
  let server = await startTestServer({ env });
  try {
    const run = spawnSync(process.execPath, [PROVISION, '--cabinet', 'Cabinet Dupont', '--prenom', 'Camille', '--nom', 'Dupont', '--email', OWNER], {
      cwd: server.dir, encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'development', OSTEOSOFT_DATA_KEY: server.dataKey, ...env }
    });
    assert.equal(run.status, 0, run.stderr);
    const temporary = run.stdout.match(/Mot de passe temporaire \(affiché une seule fois\) : (\S+)/)[1];

    const owner = createClient(server.baseUrl);
    assert.equal((await owner.login(OWNER, temporary)).status, 200);
    const ownerProfile = (await owner.get('/api/profile/me')).body.profile;
    assert.equal((await owner.put('/api/profile/me', { ...ownerProfile, password: OWNER_PASSWORD, currentPassword: temporary })).status, 204);

    // Un compte secrétariat sans aucun droit d'administration.
    const profile = await owner.post('/api/access-profiles', { label: 'Accueil sans droits' });
    assert.equal(profile.status, 201, profile.raw);
    const officeId = (await owner.get('/api/offices')).body.offices[0].id;
    const createdStaff = await owner.post('/api/users', {
      username: 'secretaire', password: STAFF_PASSWORD, profileId: profile.body.profile.id, role: 'practitioner',
      isActive: true, lastName: 'Test', firstName: 'Sec', officeIds: [officeId]
    });
    assert.equal(createdStaff.status, 201, createdStaff.raw);
    const staffId = createdStaff.body.user.id;

    // L'attaquant : la secrétaire se renomme « admin » dans Mon profil, quelle que soit la casse.
    const staff = createClient(server.baseUrl);
    assert.equal((await staff.login('secretaire', STAFF_PASSWORD)).status, 200);
    const staffProfile = (await staff.get('/api/profile/me')).body.profile;
    for (const name of ['admin', 'Admin', ' ADMIN ']) {
      const renamed = await staff.put('/api/profile/me', { ...staffProfile, username: name });
      assert.equal(renamed.status, 403, `${name} : ${renamed.raw}`);
    }

    // L'administrateur du cabinet non plus : ni à la création, ni à la modification d'un compte.
    const createdAdmin = await owner.post('/api/users', {
      username: 'Admin', password: STAFF_PASSWORD, profileId: profile.body.profile.id, role: 'practitioner',
      isActive: true, lastName: 'Test', firstName: 'Faux', officeIds: [officeId]
    });
    assert.equal(createdAdmin.status, 403, createdAdmin.raw);
    const listed = (await owner.get('/api/users')).body.users.find((u) => u.id === staffId);
    assert.equal((await owner.put(`/api/users/${staffId}`, { ...listed, username: 'admin', password: '' })).status, 403);

    // Un compte qui porterait déjà ce nom (renommé avant la correction) n'est pas promu au démarrage.
    const writable = new Database(server.dbPath);
    try { writable.prepare("UPDATE users SET username = 'admin' WHERE id = ?").run(staffId); } finally { writable.close(); }
    server = await restart(server, env);
    const db = new Database(server.dbPath, { readonly: true });
    try {
      const row = db.prepare('SELECT role, profile_id FROM users WHERE id = ?').get(staffId);
      assert.deepEqual({ ...row }, { role: 'practitioner', profile_id: profile.body.profile.id });
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE profile_id = 'super-admin'").get().n, 1, 'seul le propriétaire reste super administrateur');
    } finally {
      db.close();
    }
  } finally {
    await server.stop();
  }
});

test('installation existante : le compte admin reste super administrateur après un redémarrage', async () => {
  let server = await startTestServer();
  try {
    const { client, adminUsername } = await setupCleanInstance(server.baseUrl);
    const me = (await client.get('/api/profile/me')).body.profile;
    assert.equal(me.profileId, 'super-admin');
    // Le compte admin garde son propre identifiant.
    assert.equal((await client.put('/api/profile/me', { ...me, username: adminUsername })).status, 204);

    server = await restart(server);
    const again = createClient(server.baseUrl);
    assert.equal((await again.login(adminUsername, DEFAULT_ADMIN_PASSWORD)).status, 200);
    const profile = (await again.get('/api/profile/me')).body.profile;
    assert.equal(profile.profileId, 'super-admin');
    assert.equal(profile.role, 'admin');
  } finally {
    await server.stop();
  }
});

test('première installation : le compte admin est créé super administrateur', { skip: hostedExclusion('compte-admin-amorcage') }, async () => {
  const server = await startTestServer();
  try {
    const db = new Database(server.dbPath, { readonly: true });
    try {
      const row = db.prepare("SELECT role, profile_id, is_active FROM users WHERE username = 'admin'").get();
      assert.deepEqual({ ...row }, { role: 'admin', profile_id: 'super-admin', is_active: 1 });
    } finally {
      db.close();
    }
  } finally {
    await server.stop();
  }
});
