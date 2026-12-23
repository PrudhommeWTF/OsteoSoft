// Sessions révocables : un jeton déconnecté, d'un compte désactivé ou dont le mot de passe a
// changé ne donne plus accès, même avant son expiration.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import Database from 'better-sqlite3';
import jwt from 'jsonwebtoken';
import { startTestServer, setupCleanInstance, createClient, createUser, ADMIN_USERNAME, DEFAULT_ADMIN_PASSWORD } from './helpers/harness.mjs';

const PASSWORD = 'Aut1e!MotDePasse';

/** Rejoue les cookies d'une session sur /api/auth/me. */
async function meWith(/** @type {string} */ baseUrl, /** @type {Map<string, string>} */ cookies) {
  const Cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  return (await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie } })).status;
}

test('déconnexion, autres sessions, mot de passe changé, compte désactivé ou supprimé : anciens jetons refusés', async () => {
  const server = await startTestServer();
  try {
    const { client: admin } = await setupCleanInstance(server.baseUrl);

    // Déconnexion : le cookie copié avant ne sert plus.
    const a = createClient(server.baseUrl);
    assert.equal((await a.login(ADMIN_USERNAME, DEFAULT_ADMIN_PASSWORD)).status, 200);
    const stolen = new Map(a.cookies);
    assert.equal(await meWith(server.baseUrl, stolen), 200);
    assert.equal((await a.post('/api/auth/logout', {})).status, 204);
    assert.equal(await meWith(server.baseUrl, stolen), 401, 'jeton déconnecté refusé');

    // « Déconnecter mes autres sessions » : seule la session en cours reste ouverte.
    const other = createClient(server.baseUrl);
    await other.login(ADMIN_USERNAME, DEFAULT_ADMIN_PASSWORD);
    const revoked = await admin.post('/api/auth/sessions/revoke-others', {});
    assert.equal(revoked.status, 200);
    assert.ok(revoked.body.revoked >= 1);
    assert.equal((await other.get('/api/auth/me')).status, 401);
    assert.equal((await admin.get('/api/auth/me')).status, 200);

    // Mot de passe changé par l'administrateur : sessions de l'utilisateur fermées.
    const userId = await createUser(admin, { username: 'secretaire', password: PASSWORD, profileId: 'secretariat' });
    const user = createClient(server.baseUrl);
    assert.equal((await user.login('secretaire', PASSWORD)).status, 200);
    const update = await admin.put(`/api/users/${userId}`, { username: 'secretaire', profileId: 'secretariat', isActive: true, password: 'N0uveau!MotDePasse' });
    assert.equal(update.status, 204, update.raw);
    assert.equal((await user.get('/api/auth/me')).status, 401, 'mot de passe changé : session fermée');

    // Mot de passe changé par l'utilisateur lui-même (profil) : ses autres sessions sont fermées.
    const self1 = createClient(server.baseUrl);
    const self2 = createClient(server.baseUrl);
    await self1.login('secretaire', 'N0uveau!MotDePasse');
    await self2.login('secretaire', 'N0uveau!MotDePasse');
    const profile = (await self1.get('/api/profile/me')).body;
    const changed = await self1.put('/api/profile/me', { ...profile.profile ?? profile, password: PASSWORD, currentPassword: 'N0uveau!MotDePasse' });
    assert.equal(changed.status, 204, changed.raw);
    assert.equal((await self2.get('/api/auth/me')).status, 401, 'autre session fermée');
    assert.equal((await self1.get('/api/auth/me')).status, 200, 'la session qui a changé le mot de passe continue');

    // Désactivation puis suppression.
    assert.equal((await user.login('secretaire', PASSWORD)).status, 200);
    const deactivated = await admin.put(`/api/users/${userId}`, { username: 'secretaire', profileId: 'secretariat', isActive: false });
    assert.equal(deactivated.status, 204, deactivated.raw);
    assert.equal((await user.get('/api/auth/me')).status, 401, 'compte désactivé : session fermée');
    assert.equal((await admin.del(`/api/users/${userId}`)).status, 204);
    assert.equal((await self1.get('/api/auth/me')).status, 401, 'compte supprimé : session fermée');
  } finally {
    await server.stop();
  }
});

test('mise à jour : un utilisateur existant se reconnecte normalement ; un ancien jeton sans session est refusé', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'osteosoft-sessions-'));
  const dataKey = randomBytes(32).toString('base64');
  const jwtSecret = randomBytes(48).toString('base64');
  const env = { OSTEOSOFT_DATA_DIR: dataDir, JWT_SECRET: jwtSecret };
  try {
    const before = await startTestServer({ dataKey, env });
    try {
      const { client } = await setupCleanInstance(before.baseUrl);
      await createUser(client, { username: 'praticien', password: PASSWORD, profileId: 'secretariat' });
    } finally {
      await before.stop();
    }
    // Base telle qu'avant cette version : pas de table des sessions.
    const db = new Database(join(dataDir, 'osteo.db'));
    db.exec('DROP TABLE user_sessions');
    const userId = db.prepare("SELECT id FROM users WHERE username = 'praticien'").get().id;
    db.close();

    const after = await startTestServer({ dataKey, env });
    try {
      // Jeton émis par l'ancienne version (sans identifiant de session), encore valable 2 h.
      const legacy = jwt.sign({ sub: userId, role: 'practitioner', username: 'praticien' }, jwtSecret, { algorithm: 'HS256', expiresIn: '2h' });
      assert.equal(await meWith(after.baseUrl, new Map([['os_session', legacy]])), 401, 'une seule reconnexion');

      const client = createClient(after.baseUrl);
      const login = await client.login('praticien', PASSWORD);
      assert.equal(login.status, 200, login.raw);
      assert.equal((await client.get('/api/auth/me')).status, 200);
    } finally {
      await after.stop();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
