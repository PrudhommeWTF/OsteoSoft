// Offre hébergée : création d'un cabinet par server/scripts/provision-office.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { startTestServer, createClient } from './helpers/harness.mjs';

const SCRIPT = join(import.meta.dirname, '..', 'scripts', 'provision-office.mjs');
const ARGS = ['--cabinet', 'Cabinet Dupont', '--prenom', 'Camille', '--nom', 'Dupont', '--email', 'Camille.Dupont@Example.fr'];

/** Lance le script dans le dossier et avec la clé du serveur, comme dans le conteneur. */
function runScript(server, env = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...ARGS], {
    cwd: server.dir,
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'development', OSTEOSOFT_DATA_KEY: server.dataKey, OSTEOSOFT_DEPLOYMENT: 'hosted', ...env }
  });
}

test('provision-office : crée le cabinet et un administrateur nommé, puis refuse un second lancement', async () => {
  const server = await startTestServer({ env: { OSTEOSOFT_DEPLOYMENT: 'hosted' } });
  try {
    const first = runScript(server);
    assert.equal(first.status, 0, first.stderr);
    const password = first.stdout.match(/Mot de passe temporaire \(affiché une seule fois\) : (\S+)/)?.[1] ?? '';
    assert.match(password, /^\S{20}$/);
    assert.match(first.stdout, /Identifiant de l'administrateur : camille\.dupont@example\.fr/);

    const db = new Database(server.dbPath, { readonly: true });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM offices').get().n, 1);
      const users = db.prepare('SELECT username, first_name, last_name, email, must_change_password, profile_id FROM users').all();
      assert.deepEqual(users, [{
        username: 'camille.dupont@example.fr', first_name: 'Camille', last_name: 'Dupont',
        email: 'camille.dupont@example.fr', must_change_password: 1, profile_id: 'super-admin'
      }], 'un seul compte, jamais « admin »');
      const audit = db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n;
      assert.ok(audit >= 1);
    } finally {
      db.close();
    }
    assert.ok(!server.logs().includes(password), 'mot de passe absent du journal du serveur');
    assert.equal(first.stderr.includes(password), false);

    // Connexion directe, sans assistant ; le changement de mot de passe est exigé.
    const client = createClient(server.baseUrl);
    const login = await client.login('camille.dupont@example.fr', password);
    assert.equal(login.status, 200, JSON.stringify(login.body));
    assert.equal(login.body.user.mustChangePassword, true);
    const blocked = await client.get('/api/patients');
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.mustChangePassword, true);

    const second = runScript(server);
    assert.equal(second.status, 1);
    assert.match(second.stderr, /Un cabinet existe déjà sur cette instance/);
  } finally {
    await server.stop();
  }
});

test('provision-office : refuse hors mode hosted et sans les quatre informations', async () => {
  const server = await startTestServer();
  try {
    const selfhosted = runScript(server, { OSTEOSOFT_DEPLOYMENT: '' });
    assert.equal(selfhosted.status, 1);
    assert.match(selfhosted.stderr, /réservé à l'offre hébergée/);
    const db = new Database(server.dbPath, { readonly: true });
    try { assert.equal(db.prepare('SELECT COUNT(*) AS n FROM offices').get().n, 0); } finally { db.close(); }

    const missing = spawnSync(process.execPath, [SCRIPT, '--cabinet', 'X'], { cwd: server.dir, encoding: 'utf8' });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /les quatre informations sont obligatoires/);

    const badEmail = spawnSync(process.execPath, [SCRIPT, ...ARGS.slice(0, 6), '--email', 'pas-un-email'], {
      cwd: server.dir, encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'development', OSTEOSOFT_DATA_KEY: server.dataKey, OSTEOSOFT_DEPLOYMENT: 'hosted' }
    });
    assert.equal(badEmail.status, 1);
    assert.match(badEmail.stderr, /e-mail valide/);
  } finally {
    await server.stop();
  }
});
