// Jetons de lien (server/lib/password-tokens.mjs) : empreinte seule en base, usage unique,
// remplacement, annulation par compte ou globale (restauration).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createPasswordTokens } from '../lib/password-tokens.mjs';

test('jetons : usage unique, remplacés, annulés par compte et globalement', () => {
  const tokens = createPasswordTokens(new Database(':memory:'));
  const a = tokens.issue(1, 'reset', 60_000);
  assert.equal(Buffer.from(a, 'base64url').length, 32);
  const b = tokens.issue(1, 'reset', 60_000);
  assert.equal(tokens.consume(a), null, 'remplacé par la demande suivante');
  assert.deepEqual(tokens.consume(b), { userId: 1, purpose: 'reset' });
  assert.equal(tokens.consume(b), null, 'déjà utilisé');
  assert.equal(tokens.consume(tokens.issue(2, 'invite', -1)), null, 'expiré');

  const c = tokens.issue(3, 'invite', 60_000);
  const d = tokens.issue(4, 'reset', 60_000);
  tokens.revoke(3);
  assert.equal(tokens.consume(c), null, 'compte supprimé');
  tokens.revoke();
  assert.equal(tokens.consume(d), null, 'restauration');
  assert.equal(tokens.countRecent(1, 'reset', 60_000), 2);
});
