// La fenêtre « Crédits » liste toutes les dépendances de package.json. Échoue si une dépendance
// a été ajoutée ou retirée sans relancer « npm run credits ».

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { CREDITS_FILE, renderCredits } from '../scripts/generate-credits.mjs';

test('la liste des crédits est à jour avec package.json (sinon : npm run credits)', () => {
  assert.equal(readFileSync(CREDITS_FILE, 'utf8'), renderCredits(), 'Liste des crédits périmée : lancez « npm run credits » et commitez le fichier.');
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const listed = readFileSync(CREDITS_FILE, 'utf8');
  for (const name of [...Object.keys(pkg.dependencies), ...Object.keys(pkg.devDependencies)]) {
    assert.ok(listed.includes(`"name": "${name}"`), name);
  }
});
