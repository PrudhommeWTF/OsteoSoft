// Fabrique les paquets téléchargeables depuis Réglages → Intégrations :
//   public/downloads/osteosoft-doctolib-chrome.zip  (Chrome / Edge, à charger en « non empaquetée »)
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const zip = new JSZip();
  for (const rel of extensionFiles()) zip.file(`osteosoft-doctolib/${rel}`, fs.readFileSync(path.join(source, rel)));
  fs.writeFileSync(path.join(out, 'osteosoft-doctolib-chrome.zip'), await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  console.log('Chrome / Edge : public/downloads/osteosoft-doctolib-chrome.zip');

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
    execFileSync('ditto', ['-c', '-k', '--keepParent', path.join(build, 'Build/Products/Release', `${name}.app`), target]);
    fs.rmSync(build, { recursive: true, force: true });
    console.log('Safari : public/downloads/osteosoft-doctolib-safari.zip');
  }
}
