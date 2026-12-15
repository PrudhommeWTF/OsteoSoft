// Aller-retour complet entre installations (chez soi → offre hébergée → nouvelle installation),
// avec le même fichier de sauvegarde : voir server/scripts/e2e-backup-restore.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

test('aller-retour de sauvegarde entre trois installations : mêmes données, connexion avec le second facteur', () => {
  const run = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'e2e-backup-restore.mjs')], { encoding: 'utf8', timeout: 300_000 });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /\d+ verification\(s\) OK, 0 echec\(s\)\./);
  assert.match(run.stdout, /ok {3}empreinte des données identique entre A et C/);
});
