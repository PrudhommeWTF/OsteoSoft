// Installateurs de l'application de bureau. Avant : npm run build (racine), npm ci et npm run stage (ici).
//
// Signature : sur Mac, avec les secrets CSC_LINK et APPLE_* ; sans eux, signature « ad hoc » (l'application
// s'ouvre après accord dans Réglages > Confidentialité et sécurité) et mise à jour à la main, car macOS
// refuse qu'une application non signée se remplace. Windows accepte la mise à jour sans signature.

import fs from 'node:fs';
import path from 'node:path';

const version = process.env.DESKTOP_VERSION
  || JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'stage/package.json'), 'utf8')).version;
const macSigned = Boolean(process.env.CSC_LINK);

export default {
  appId: 'fr.osteosoft.desktop',
  productName: 'OsteoSoft',
  copyright: 'TPH-IT',
  directories: { output: 'out', buildResources: 'build' },
  files: ['main.mjs', 'lib/**', 'package.json'],
  extraMetadata: { version, osteosoft: { autoUpdate: process.platform !== 'darwin' || macSigned } },
  extraResources: [
    { from: 'stage', to: 'osteosoft', filter: ['**/*', '!node_modules'] },
    { from: 'stage/node_modules', to: 'osteosoft/node_modules', filter: ['**/*'] }
  ],
  // Les modules natifs embarqués passent par Node-API : rien à recompiler pour Electron.
  npmRebuild: false,
  electronLanguages: ['fr', 'en-US', 'en'],
  // Toujours latest*.yml, même pour une préversion : le canal est choisi par OsteoSoft, pas par le fichier.
  detectUpdateChannel: false,
  publish: { provider: 'generic', url: 'https://github.com/PrudhommeWTF/OsteoSoft/releases' },
  artifactName: 'OsteoSoft-${version}-${os}-${arch}.${ext}',
  mac: {
    category: 'public.app-category.medical',
    target: ['dmg', 'zip'],
    identity: macSigned ? undefined : '-',
    hardenedRuntime: macSigned,
    notarize: macSigned && Boolean(process.env.APPLE_API_KEY || process.env.APPLE_ID)
  },
  // Le zip ne sert qu'à la mise à jour automatique : le praticien, lui, ne télécharge que le dmg.
  dmg: { writeUpdateInfo: false },
  // Un dmg par puce, avec un nom que l'on comprend. Le zip garde « arm64 » : la mise à jour s'y fie pour choisir.
  afterAllArtifactBuild: ({ artifactPaths }) => {
    for (const file of artifactPaths.filter((name) => name.endsWith('.dmg'))) {
      fs.renameSync(file, file.replace(/-mac-arm64\.dmg$/, '-Mac-puce-Apple.dmg').replace(/-mac-x64\.dmg$/, '-Mac-puce-Intel.dmg'));
    }
    return [];
  },
  win: { target: ['nsis'] },
  nsis: {
    // Un installateur par type de processeur. « x64 » et « arm64 » restent dans le nom : la mise à jour s'y fie.
    artifactName: 'OsteoSoft-${version}-Windows-${arch}.${ext}',
    buildUniversalInstaller: false,
    oneClick: true,
    perMachine: false,
    // Désinstaller ne supprime jamais les dossiers des patients.
    deleteAppDataOnUninstall: false,
    shortcutName: 'OsteoSoft'
  },
  // Pour les essais automatiques seulement : aucun paquet Linux n'est publié.
  linux: { target: ['AppImage'], category: 'Office' }
};
