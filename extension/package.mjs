// Fabrique les paquets téléchargeables depuis Réglages → Intégrations :
//   public/downloads/osteosoft-doctolib-chrome.zip  (Chrome / Edge, à charger en « non empaquetée »)
//   public/downloads/osteosoft-doctolib-firefox.zip (Firefox : mêmes sources, manifeste adapté, fichiers à la racine)
//   public/downloads/osteosoft-doctolib-safari.zip  (app macOS contenant l'extension Safari)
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
    // 128 : première version avec optional_host_permissions (l'accès à l'adresse d'OsteoSoft, demandé aux réglages).
    browser_specific_settings: { gecko: { id: 'osteosoft-doctolib@prudhommewtf.github.io', strict_min_version: '128.0' } }
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const zip = new JSZip();
  for (const rel of extensionFiles()) zip.file(`osteosoft-doctolib/${rel}`, fs.readFileSync(path.join(source, rel)));
  fs.writeFileSync(path.join(out, 'osteosoft-doctolib-chrome.zip'), await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  console.log('Chrome / Edge : public/downloads/osteosoft-doctolib-chrome.zip');

  // Fichiers à la racine : Firefox charge ce zip tel quel (about:debugging), et Mozilla le signe tel quel.
  const firefox = new JSZip();
  for (const rel of extensionFiles()) {
    const content = fs.readFileSync(path.join(source, rel));
    firefox.file(rel, rel === 'manifest.json' ? `${JSON.stringify(firefoxManifest(JSON.parse(String(content))), null, 2)}\n` : content);
  }
  fs.writeFileSync(path.join(out, 'osteosoft-doctolib-firefox.zip'), await firefox.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  console.log('Firefox : public/downloads/osteosoft-doctolib-firefox.zip');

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
