// Les paquets téléchargeables de l'extension doivent contenir exactement les sources actuelles.
// En cas d'échec : npm run package:extension (sur macOS pour régénérer aussi le paquet Safari).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { extensionFiles, firefoxManifest, firefoxStoreManifest, flatZip, storeManifest } from '../../extension/package.mjs';

const root = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));

for (const [browser, locate] of [
  ['chrome', (/** @type {string} */ rel) => (/** @type {string} */ name) => name === `osteosoft-doctolib/${rel}`],
  ['safari', (/** @type {string} */ rel) => (/** @type {string} */ name) => name.endsWith(`.appex/Contents/Resources/${rel}`)]
]) {
  test(`le paquet ${browser} est à jour avec extension/doctolib`, async () => {
    const zip = await JSZip.loadAsync(fs.readFileSync(path.join(root, `public/downloads/osteosoft-doctolib-${browser}.zip`)));
    const names = Object.keys(zip.files);
    const files = extensionFiles();
    assert.ok(files.includes('manifest.json'));
    for (const rel of files) {
      const name = names.find(/** @type {any} */ (locate)(rel));
      assert.ok(name, `${rel} absent du paquet ${browser}`);
      assert.ok((await zip.files[name].async('nodebuffer')).equals(fs.readFileSync(path.join(root, 'extension/doctolib', rel))), `${rel} n'est pas à jour dans le paquet ${browser}`);
    }
  });
}

test('le paquet firefox est à jour, avec un manifeste adapté à Firefox', async () => {
  const zip = await JSZip.loadAsync(fs.readFileSync(path.join(root, 'public/downloads/osteosoft-doctolib-firefox.zip')));
  const source = (/** @type {string} */ rel) => fs.readFileSync(path.join(root, 'extension/doctolib', rel));
  for (const rel of extensionFiles().filter((name) => name !== 'manifest.json')) {
    assert.ok(zip.files[rel], `${rel} absent du paquet firefox`);
    assert.ok((await zip.files[rel].async('nodebuffer')).equals(source(rel)), `${rel} n'est pas à jour dans le paquet firefox`);
  }
  const manifest = JSON.parse(await zip.files['manifest.json'].async('string'));
  assert.deepEqual(manifest, firefoxManifest(JSON.parse(String(source('manifest.json')))));
  // Firefox refuse un service worker seul et ignore options_page.
  assert.deepEqual(manifest.background, { scripts: ['src/background.js'] });
  assert.equal(manifest.options_ui.page, 'src/options.html');
  assert.equal(manifest.options_page, undefined);
  assert.ok(manifest.browser_specific_settings.gecko.id);
});

test('les paquets des boutiques : manifeste à la racine, https ou cet ordinateur, données déclarées à Mozilla', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'extension/doctolib/manifest.json'), 'utf8'));
  for (const make of [storeManifest, firefoxStoreManifest]) {
    const zip = await JSZip.loadAsync(await flatZip(make(manifest)));
    const packed = JSON.parse(await zip.files['manifest.json'].async('string'));
    assert.deepEqual(packed.optional_host_permissions, ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*']);
    assert.equal(packed.version, manifest.version);
  }
  const { gecko } = firefoxStoreManifest(manifest).browser_specific_settings;
  assert.ok(gecko.data_collection_permissions.required.includes('healthInfo'));
  const updates = JSON.parse(fs.readFileSync(path.join(root, 'docs/extension/firefox-updates.json'), 'utf8'));
  assert.ok(gecko.update_url.endsWith('/extension/firefox-updates.json') && updates.addons[gecko.id], 'adresse des mises à jour Firefox');
});

test('le texte d\'accord a la même version dans les réglages et dans le service worker', () => {
  const version = (/** @type {string} */ name) => /CONSENT_VERSION = (\d+)/.exec(fs.readFileSync(path.join(root, 'extension/doctolib/src', name), 'utf8'))?.[1];
  assert.ok(version('options.js'));
  assert.equal(version('options.js'), version('background.js'));
});
