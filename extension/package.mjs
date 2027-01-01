// Fabrique les paquets téléchargeables depuis Réglages → Intégrations :
//   public/downloads/osteosoft-doctolib-chrome.zip  (Chrome / Edge, à charger en « non empaquetée »)
//   public/downloads/osteosoft-doctolib-firefox.zip (Firefox : mêmes sources, manifeste adapté, fichiers à la racine)
//   public/downloads/osteosoft-doctolib-safari.zip  (app macOS contenant l'extension Safari)
//   dist/extension-boutiques/*.zip (à envoyer aux boutiques : https://, ou http:// vers l'ordinateur lui-même, manifeste à la racine)
// Usage : npm run package:extension — à relancer après toute modification de extension/doctolib
// (server/test/extension-packages.test.mjs échoue tant que les paquets ne sont pas à jour).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source = path.join(root, 'extension/doctolib');
const out = path.join(root, 'public/downloads');
fs.mkdirSync(out, { recursive: true });

// Fichiers livrés dans l'extension (le README reste dans le dépôt).
export function extensionFiles(dir = source, prefix = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const rel = prefix + entry.name;
    if (entry.isDirectory()) return extensionFiles(path.join(dir, entry.name), `${rel}/`);
    return entry.name === 'README.md' || entry.name.startsWith('.') ? [] : [rel];
  });
}

/**
 * Manifeste pour Firefox : il ne lance pas de service worker (script d'arrière-plan à la place),
 * n'ouvre les réglages que par options_ui, et exige un identifiant pour signer ou installer hors signature.
 * @param {any} manifest
 */
export function firefoxManifest(manifest) {
  const { options_page: page, background, ...rest } = manifest;
  return {
    ...rest,
    background: { scripts: [background.service_worker] },
    options_ui: { page, open_in_tab: true },
    browser_specific_settings: {
      gecko: {
        id: 'osteosoft-doctolib@prudhommewtf.github.io',
        // 140 : première version qui affiche elle-même les données déclarées ci-dessous, à l'installation.
        strict_min_version: '140.0',
        // Obligatoire pour signer. Ce qui part vers l'OsteoSoft du cabinet : identité et coordonnées, rendez-vous de
        // santé et n° de sécurité sociale, jeton, contenu lu dans Doctolib.
        data_collection_permissions: { required: ['personallyIdentifyingInfo', 'healthInfo', 'authenticationInfo', 'websiteContent'] }
      }
    }
  };
}

const UPDATES_URL = 'https://prudhommewtf.github.io/OsteoSoft/extension/firefox-updates.json';

/**
 * Manifeste envoyé aux boutiques, qui exigent des échanges chiffrés sur le réseau : https://, ou http:// quand OsteoSoft
 * tourne sur l'ordinateur lui-même (Docker), car rien ne passe alors sur le réseau.
 * @param {any} manifest
 */
export function storeManifest(manifest) {
  return { ...manifest, optional_host_permissions: ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*'] };
}

/**
 * Manifeste à faire signer par Mozilla, hors de son catalogue : Firefox cherche alors les mises à jour à UPDATES_URL.
 * @param {any} manifest
 */
export function firefoxStoreManifest(manifest) {
  const firefox = firefoxManifest(storeManifest(manifest));
  firefox.browser_specific_settings.gecko = { ...firefox.browser_specific_settings.gecko, update_url: UPDATES_URL };
  return firefox;
}

/** Zip de l'extension, fichiers à la racine, avec le manifeste donné. @param {any} manifest */
export function flatZip(manifest) {
  const zip = new JSZip();
  for (const rel of extensionFiles()) {
    zip.file(rel, rel === 'manifest.json' ? `${JSON.stringify(manifest, null, 2)}\n` : fs.readFileSync(path.join(source, rel)));
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const zip = new JSZip();
  for (const rel of extensionFiles()) zip.file(`osteosoft-doctolib/${rel}`, fs.readFileSync(path.join(source, rel)));
  fs.writeFileSync(path.join(out, 'osteosoft-doctolib-chrome.zip'), await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  console.log('Chrome / Edge : public/downloads/osteosoft-doctolib-chrome.zip');

  // Fichiers à la racine : Firefox charge ce zip tel quel (about:debugging).
  const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
  fs.writeFileSync(path.join(out, 'osteosoft-doctolib-firefox.zip'), await flatZip(firefoxManifest(manifest)));
  console.log('Firefox : public/downloads/osteosoft-doctolib-firefox.zip');

  // À envoyer aux boutiques, jamais servis par OsteoSoft (dossier hors du dépôt).
  const stores = path.join(root, 'dist/extension-boutiques');
  fs.mkdirSync(stores, { recursive: true });
  fs.writeFileSync(path.join(stores, `osteosoft-chrome-edge-${manifest.version}.zip`), await flatZip(storeManifest(manifest)));
  fs.writeFileSync(path.join(stores, `osteosoft-firefox-a-signer-${manifest.version}.zip`), await flatZip(firefoxStoreManifest(manifest)));
  console.log(`Boutiques : ${path.relative(root, stores)}/`);

  if (process.platform !== 'darwin') {
    console.log('Safari : ignoré (nécessite macOS et Xcode) — le paquet existant est conservé.');
  } else {
    const name = 'OsteoSoft - Doctolib integration';
    const build = fs.mkdtempSync(path.join(os.tmpdir(), 'osteosoft-safari-'));
    // Signature locale (« - ») : sans compte développeur Apple, Safari exige « Autoriser les extensions non signées ».
    execFileSync('xcodebuild', [
      '-project', path.join(root, 'extension/safari', name, `${name}.xcodeproj`),
      '-scheme', name, '-configuration', 'Release', '-derivedDataPath', build,
      '-destination', 'generic/platform=macOS',
      // Mac Intel et Apple Silicon, à partir de macOS 12 (sinon : seulement la machine qui compile).
      'ARCHS=arm64 x86_64', 'ONLY_ACTIVE_ARCH=NO', 'MACOSX_DEPLOYMENT_TARGET=12.0',
      `MARKETING_VERSION=${manifest.version}`,
      'CODE_SIGN_IDENTITY=-', 'CODE_SIGNING_REQUIRED=NO', '-quiet', 'build'
    ], { stdio: 'inherit' });
    const target = path.join(out, 'osteosoft-doctolib-safari.zip');
    fs.rmSync(target, { force: true });
    // L'app porte le nom affiché de l'extension ; le projet Xcode garde son nom d'origine.
    execFileSync('ditto', ['-c', '-k', '--keepParent', path.join(build, 'Build/Products/Release', 'OsteoSoft Integrations.app'), target]);
    fs.rmSync(build, { recursive: true, force: true });
    console.log('Safari : public/downloads/osteosoft-doctolib-safari.zip');
  }
}
