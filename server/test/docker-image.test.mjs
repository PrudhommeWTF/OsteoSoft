// Publication de l'image Docker (.github/scripts/image-*) : etiquettes, « deja publiee ? », contenu
// interdit, et egalite des deux fichiers Compose. Aucun reseau, aucun Docker.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { imageTags, isPublished } from '../../.github/scripts/image-registry.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TAGS = ['v0.2.0', 'v0.4.0', 'v0.4.1-rc.42', 'v0.4.1-rc.43', 'v0.10.0-rc.1'];

test('étiquettes : une préversion ne touche jamais « latest »', () => {
  assert.deepEqual(imageTags('0.4.1-rc.43', TAGS), ['0.4.1-rc.43']);
  // Meme sans aucune version stable, et meme si elle est la plus recente.
  assert.deepEqual(imageTags('0.1.0-rc.1', ['v0.1.0-rc.1']), ['0.1.0-rc.1']);
});

test('étiquettes : une stable devient « latest », le numéro exact est envoyé en dernier', () => {
  assert.deepEqual(imageTags('0.4.1', [...TAGS, 'v0.4.1']), ['latest', '0.4.1']);
  // Relance de la stable courante : meme resultat, malgre des preversions plus recentes.
  assert.deepEqual(imageTags('0.4.0', TAGS), ['latest', '0.4.0']);
  // 0.10.0 > 0.9.0 : comparaison par nombre, pas par ordre alphabetique.
  assert.deepEqual(imageTags('0.10.0', ['v0.9.0', 'v0.10.0']), ['latest', '0.10.0']);
});

test('étiquettes : relancer une ancienne version ne fait pas reculer « latest »', () => {
  assert.deepEqual(imageTags('0.2.0', TAGS), ['0.2.0']);
  assert.deepEqual(imageTags('0.9.0', ['v0.9.0', 'v0.10.0']), ['0.9.0']);
  assert.throws(() => imageTags('0.2.0', []), /absent du depot/, 'liste de tags vide : erreur, pas « latest »');
});

test('déjà publiée ? seule une absence certaine compte comme absence', async () => {
  const registry = (status, body, auth = 200) => async (url) => String(url).includes('/token?')
    ? new Response(JSON.stringify({ token: 'x' }), { status: auth })
    : new Response(body, { status });
  const ask = (fetch) => isPublished('0.4.1-rc.43', { user: 'u', token: 't', fetch });
  const error = (code) => JSON.stringify({ errors: [{ code }] });

  assert.equal(await ask(registry(200, '{}')), true);
  assert.equal(await ask(registry(404, error('MANIFEST_UNKNOWN'))), false);
  assert.equal(await ask(registry(404, error('NAME_UNKNOWN'))), false);

  await assert.rejects(ask(registry(404, 'page introuvable')), /inattendue \(404\)/, '404 d\'un intermédiaire');
  await assert.rejects(ask(registry(401, error('UNAUTHORIZED'))), /401/);
  await assert.rejects(ask(registry(403, error('DENIED'))), /403/);
  await assert.rejects(ask(registry(429, '')), /429/);
  await assert.rejects(ask(registry(503, '')), /503/);
  await assert.rejects(ask(registry(200, '{}', 403)), /connexion refusee \(403\)/);
  await assert.rejects(ask(async () => { throw new TypeError('fetch failed'); }), /fetch failed/);
});

test('contenu interdit : trouvé même renommé, sans fausse alerte', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osteo-image-'));
  const write = (name, content = 'x') => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  };
  const scan = () => {
    const r = spawnSync('sh', [path.join(ROOT, '.github/scripts/image-content.sh'), dir], { encoding: 'utf8' });
    return { status: r.status, files: r.stdout.split('\n').filter(Boolean).map((f) => path.relative(dir, f)).sort() };
  };
  try {
    write('server/index.mjs', "const magic = 'SQLite format 3';");
    write('dist/OsteoSoft/browser/downloads/osteosoft-doctolib-chrome.zip');
    write('node_modules/@angular/forms/resources/code-examples.db', 'SQLite format 3\0');
    assert.deepEqual(scan(), { status: 0, files: [] });

    write('server/.env');
    write('server/data/osteo.db-wal');
    write('server/data/copie', 'SQLite format 3\0donnees');
    write('cabinet.osteobackup');
    write('osteosoft-backup-2026.zip');
    write('cle.txt', `-----BEGIN ${'PRIVATE'} KEY-----`);
    assert.deepEqual(scan(), {
      status: 1,
      files: ['cabinet.osteobackup', 'cle.txt', 'osteosoft-backup-2026.zip', 'server/.env', 'server/data/copie', 'server/data/osteo.db-wal']
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('docker-compose.ghcr.yml ne diffère de docker-compose.yml que par l\'image', () => {
  const body = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8').replace(/^(#.*\n)+/, '');
  const built = body('docker-compose.yml').replace(/ {4}build:\n {6}context: \.\n {6}dockerfile: Dockerfile\n/, '');
  const published = body('docker-compose.ghcr.yml').replace(/ {4}image: ghcr\.io\/prudhommewtf\/osteosoft:.*\n/, '');
  assert.notEqual(built, body('docker-compose.yml'));
  assert.equal(published, built, 'même service, même conteneur, même volume');
});
