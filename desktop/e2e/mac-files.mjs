// Chaque Mac reçoit-il la version de sa puce ? À lancer sur Mac après « npm run dist -- --mac --arm64 --x64 ».
//   node e2e/mac-files.mjs out
// Le choix est celui de la vraie bibliothèque de mise à jour, sur le vrai latest-mac.yml.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { MacUpdater } = require('electron-updater/out/MacUpdater');
const out = path.resolve(process.argv[2] ?? 'out');
const { files } = require('js-yaml').load(fs.readFileSync(path.join(out, 'latest-mac.yml'), 'utf8'));
const entries = files.map((/** @type {{ url: string }} */ info) => ({ info, url: new URL(info.url, 'https://exemple.test/') }));
const architecture = (/** @type {string} */ folder) => execFileSync('lipo', ['-archs', path.join(folder, 'OsteoSoft.app/Contents/MacOS/OsteoSoft')], { encoding: 'utf8' }).trim();

for (const [puce, arm, expected] of /** @type {const} */ ([['Apple', true, 'arm64'], ['Intel', false, 'x86_64']])) {
  const chosen = MacUpdater.filterFilesForArch(entries, arm);
  assert.equal(chosen.length, 1, `un seul fichier de mise à jour pour la puce ${puce}`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'osteosoft-mac-'));
  execFileSync('ditto', ['-xk', path.join(out, chosen[0].info.url), work]);
  assert.equal(architecture(work), expected);
  console.log(`ok - mise à jour, puce ${puce} : ${chosen[0].info.url}`);

  const [dmg, ...others] = fs.readdirSync(out).filter((name) => name.endsWith(`-Mac-puce-${puce}.dmg`));
  assert.ok(dmg && others.length === 0, `un seul dmg pour la puce ${puce}`);
  const mount = path.join(work, 'dmg');
  execFileSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, path.join(out, dmg)]);
  try {
    assert.equal(architecture(mount), expected);
  } finally {
    execFileSync('hdiutil', ['detach', '-force', mount]);
  }
  console.log(`ok - téléchargement, puce ${puce} : ${dmg} (${Math.round(fs.statSync(path.join(out, dmg)).size / 1e6)} Mo)`);
}
