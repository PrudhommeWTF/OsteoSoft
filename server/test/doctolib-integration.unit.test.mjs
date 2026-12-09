import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

import { createDoctolibIntegration } from '../lib/doctolib-integration.mjs';

/** @type {any} */
let db;
/** @type {ReturnType<typeof createDoctolibIntegration>} */
let integ;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT);`);
  db.prepare('INSERT INTO users (id, username) VALUES (1, ?), (2, ?)').run('alice', 'bob');
  integ = createDoctolibIntegration(db);
});

describe('jetons d intégration Doctolib', () => {
  test('un jeton délivré se vérifie et porte son contexte', () => {
    const t = integ.issueToken({ userId: 1, officeId: 7, label: 'Poste cabinet' });
    assert.ok(t.token.startsWith('osteo_dl_'), 'préfixe attendu');
    assert.equal(t.officeId, 7);

    const resolved = integ.verifyToken(t.token);
    assert.deepEqual(resolved, { tokenId: t.id, userId: 1, officeId: 7 });
  });

  test('le clair n est jamais stocké, seulement son empreinte', () => {
    const t = integ.issueToken({ userId: 1 });
    const stored = db
      .prepare('SELECT token_sha256 FROM doctolib_integration_tokens WHERE id = ?')
      .get(t.id);
    assert.notEqual(stored.token_sha256, t.token);
    assert.match(stored.token_sha256, /^[0-9a-f]{64}$/);
  });

  test('un jeton inconnu ou mal formé est rejeté', () => {
    integ.issueToken({ userId: 1 });
    assert.equal(integ.verifyToken('osteo_dl_deadbeef'), null, 'jeton inexistant');
    assert.equal(integ.verifyToken('pas-un-jeton'), null, 'mauvais préfixe');
    assert.equal(integ.verifyToken(''), null, 'chaîne vide');
    assert.equal(integ.verifyToken(null), null, 'non-chaîne');
  });

  test('un jeton révoqué ne se vérifie plus', () => {
    const t = integ.issueToken({ userId: 1 });
    assert.ok(integ.verifyToken(t.token), 'valide avant révocation');

    const ok = integ.revokeToken({ id: t.id, userId: 1 });
    assert.equal(ok, true);
    assert.equal(integ.verifyToken(t.token), null, 'invalide après révocation');
  });

  test('on ne révoque pas le jeton d un autre utilisateur', () => {
    const t = integ.issueToken({ userId: 1 });
    assert.equal(integ.revokeToken({ id: t.id, userId: 2 }), false, 'bob ne peut pas révoquer');
    assert.ok(integ.verifyToken(t.token), 'toujours valide');
    // Révocation déjà faite : seconde tentative sans effet (idempotent).
    assert.equal(integ.revokeToken({ id: t.id, userId: 1 }), true);
    assert.equal(integ.revokeToken({ id: t.id, userId: 1 }), false);
  });

  test('listTokens masque l empreinte et reflète la révocation', () => {
    const a = integ.issueToken({ userId: 1, label: 'A' });
    integ.issueToken({ userId: 1, label: 'B' });
    integ.issueToken({ userId: 2, label: 'autre' });
    integ.revokeToken({ id: a.id, userId: 1 });

    const list = integ.listTokens(1);
    assert.equal(list.length, 2, 'seulement les jetons d alice');
    assert.ok(!('token' in list[0]) && !('tokenSha256' in list[0]), 'aucune empreinte exposée');
    const revoked = list.find((/** @type {any} */ x) => x.id === a.id);
    assert.equal(revoked.revoked, true);
  });

  test('verifyToken met à jour last_used_at', () => {
    const t = integ.issueToken({ userId: 1 });
    assert.equal(integ.listTokens(1)[0].lastUsedAt, null);
    integ.verifyToken(t.token);
    assert.ok(integ.listTokens(1)[0].lastUsedAt, 'last_used_at renseigné après usage');
  });
});
