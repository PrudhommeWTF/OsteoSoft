// Prépare desktop/stage : le serveur et l'interface tels que l'application les embarque.
// À lancer depuis desktop/, après « npm run build » à la racine et « npm ci » ici.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const desktop = path.resolve(import.meta.dirname, '..');
const root = path.resolve(desktop, '..');
const stage = path.join(desktop, 'stage');

if (!fs.existsSync(path.join(root, 'dist/OsteoSoft/browser/index.html'))) {
  throw new Error('Interface non compilée : lancez d\'abord « npm run build » à la racine.');
}

fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage);
for (const name of ['package.json', 'package-lock.json', 'CHANGELOG.md', 'LICENSE']) fs.copyFileSync(path.join(root, name), path.join(stage, name));
fs.cpSync(path.join(root, 'dist'), path.join(stage, 'dist'), { recursive: true });
for (const name of ['index.mjs', 'lib', 'scripts']) fs.cpSync(path.join(root, 'server', name), path.join(stage, 'server', name), { recursive: true });

const npm = (/** @type {string[]} */ ...args) => execFileSync('npm', args, { cwd: stage, stdio: 'inherit', shell: process.platform === 'win32' });

// Versions du package-lock de la racine, sans ce qui ne sert qu'à compiler l'interface.
const SERVER_NEEDS = new Set(['@simplewebauthn/server', 'argon2', 'better-sqlite3', 'cookie-parser', 'cors', 'dotenv', 'exceljs',
  'express', 'express-rate-limit', 'file-type', 'helmet', 'jsonwebtoken', 'jszip', 'nodemailer', 'otpauth', 'qrcode', 'zod']);
const manifestPath = path.join(stage, 'package.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
for (const name of Object.keys(manifest.dependencies)) if (!SERVER_NEEDS.has(name)) delete manifest.dependencies[name];
delete manifest.devDependencies;
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
npm('install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline');

// better-sqlite3 12 n'a pas de binaire pour cet Electron ; la 13 passe par Node-API, valable pour toutes les versions.
const sqlite = path.join(stage, 'node_modules/better-sqlite3');
fs.rmSync(sqlite, { recursive: true, force: true });
for (const name of ['lib', 'prebuilds', 'package.json', 'LICENSE']) {
  fs.cpSync(path.join(desktop, 'node_modules/better-sqlite3', name), path.join(sqlite, name), { recursive: true });
}

// argon2 (mots de passe) n'est pas livré pour Windows ARM : compilé ici, avec les outils C++ de Visual Studio.
if (process.argv.includes('--windows-arm')) {
  const argon2 = path.join(stage, 'node_modules/argon2');
  const gyp = path.join(desktop, 'node_modules/node-gyp/bin/node-gyp.js');
  execFileSync(process.execPath, [gyp, 'rebuild', '--arch=arm64'], { cwd: argon2, stdio: 'inherit' });
  fs.mkdirSync(path.join(argon2, 'prebuilds/win32-arm64'), { recursive: true });
  fs.copyFileSync(path.join(argon2, 'build/Release/argon2.node'), path.join(argon2, 'prebuilds/win32-arm64/argon2.armv8.glibc.node'));
  // Sinon ce dossier passerait avant les binaires livrés, y compris dans la version x64.
  fs.rmSync(path.join(argon2, 'build'), { recursive: true });
}
fs.rmSync(path.join(stage, 'package-lock.json'));
console.log(`Prêt : ${stage} (OsteoSoft ${manifest.version})`);
