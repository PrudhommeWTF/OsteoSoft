// Suites en mode hébergé (OSTEOSOFT_TEST_DEPLOYMENT=hosted) : le serveur de test est bien celui de
// l'offre hébergée, et la liste d'exclusions correspond exactement aux tests.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { startTestServer, setupCleanInstance, openTestDb, ADMIN_USERNAME, HOSTED_ADMIN, TEST_HOSTED } from './helpers/harness.mjs';
import { assertDeployment } from './helpers/deployment.mjs';
import { HOSTED_EXCLUSIONS } from './hosted-exclusions.mjs';

const REPO_ROOT = join(import.meta.dirname, '..', '..');

/**
 * Compare la liste d'exclusions aux fichiers de tests ; renvoie les écarts (vide = tout correspond) :
 * exclusion sans test, test renommé, marque absente ou en trop, test de remplacement disparu ou exclu.
 */
function checkHostedExclusions(entries = HOSTED_EXCLUSIONS) {
  const files = ['server/test', 'e2e'].flatMap((dir) => readdirSync(join(REPO_ROOT, dir))
    .filter((name) => /\.(test\.mjs|spec\.ts)$/.test(name)).map((name) => `${dir}/${name}`));
  /** @type {{ file: string, test: string, id: string }[]} chaque test, avec la marque d'exclusion qu'il porte */
  const tests = files.flatMap((file) => {
    const source = readFileSync(join(REPO_ROOT, file), 'utf8');
    return source.split(/^ *(?=test\()/m).slice(1).map((block) => ({
      file,
      test: (block.match(/^test\((['"`])(.*?)(?<!\\)\1/)?.[2] ?? '').replace(/\\(['"`])/g, '$1'),
      id: block.match(/^test\(.*(?:hostedExclusion|\n *skipWhenHosted)\('([^']+)'\)/)?.[1] ?? ''
    }));
  });
  const problems = [];
  for (const { id, file, test, reason, coveredBy } of entries) {
    if (entries.filter((entry) => entry.id === id).length > 1) problems.push(`${id} : identifiant en double.`);
    if (!reason) problems.push(`${id} : raison absente.`);
    if (!tests.some((item) => item.file === file && item.test === test && item.id === id)) problems.push(`${id} : aucun test « ${test} » marqué de cette exclusion dans ${file}.`);
    if (!tests.some((item) => item.file === coveredBy.file && item.test === coveredBy.test && !item.id)) problems.push(`${id} : le test de remplacement « ${coveredBy.test} » n'existe plus dans ${coveredBy.file}, ou est exclu.`);
  }
  for (const { file, test, id } of tests) {
    if (id && !entries.some((entry) => entry.id === id && entry.file === file && entry.test === test)) problems.push(`${file} : « ${test} » est exclu (${id}) sans figurer dans la liste.`);
  }
  return problems;
}

test('le serveur de test annonce le mode de la suite, avec l administrateur de ce mode', async () => {
  const server = await startTestServer();
  try {
    await assertDeployment(server.baseUrl, TEST_HOSTED ? 'hosted' : 'selfhosted');
    await assert.rejects(assertDeployment(server.baseUrl, TEST_HOSTED ? 'selfhosted' : 'hosted'), /Serveur de test en mode/);
    await setupCleanInstance(server.baseUrl);
    const db = openTestDb(server);
    try {
      const users = db.prepare('SELECT username, must_change_password FROM users').all();
      assert.deepEqual(users.map((row) => ({ ...row })), [{ username: TEST_HOSTED ? HOSTED_ADMIN.email : 'admin', must_change_password: 0 }]);
      assert.equal(users[0].username, ADMIN_USERNAME);
    } finally {
      db.close();
    }
  } finally {
    await server.stop();
  }
});

test('exclusions du mode hébergé : chacune correspond à un test, avec sa raison et son test de remplacement', () => {
  assert.deepEqual(checkHostedExclusions(), []);

  // Le contrôle voit bien une exclusion périmée, un remplacement disparu et une marque hors liste.
  const [first, ...others] = HOSTED_EXCLUSIONS;
  assert.match(checkHostedExclusions([{ ...first, test: 'test renommé' }, ...others]).join('\n'), /aucun test « test renommé »/);
  assert.match(checkHostedExclusions([{ ...first, coveredBy: { ...first.coveredBy, test: 'disparu' } }, ...others]).join('\n'), /remplacement « disparu »/);
  assert.match(checkHostedExclusions(others).join('\n'), /sans figurer dans la liste/);
});
