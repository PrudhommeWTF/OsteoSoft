#!/usr/bin/env node
// Liste des dépendances affichée dans la fenêtre « Crédits » (src/app/layout/credits.generated.ts).
//
//   npm run credits
//
// À relancer après chaque ajout ou retrait de dépendance : server/test/credits.test.mjs échoue
// tant que la liste n'est pas à jour. Les versions ne sont pas reprises (une simple mise à jour
// ne change rien) ; nom, licence et lien viennent du package.json de chaque paquet installé.

import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CREDITS_FILE = join(ROOT, 'src', 'app', 'layout', 'credits.generated.ts');

/** GitHub et npm servent tous en HTTPS. @param {string} url */
const secure = (url) => url.replace(/^http:\/\/(www\.)?(github\.com|npmjs\.com)/, 'https://$1$2');

/** Lien lisible : site du projet, sinon dépôt, sinon page npm. @param {string} name @param {any} pkg */
function linkFor(name, pkg) {
  const homepage = typeof pkg.homepage === 'string' ? pkg.homepage.trim() : '';
  if (/^https?:\/\//.test(homepage)) return secure(homepage.replace(/#readme$/, ''));
  let repo = typeof pkg.repository === 'string' ? pkg.repository : String(pkg.repository?.url ?? '');
  repo = repo.trim()
    .replace(/^git\+/, '')
    .replace(/^git:\/\//, 'https://')
    .replace(/^ssh:\/\/git@/, 'https://')
    .replace(/^git@([^:]+):/, 'https://$1/')
    .replace(/^github:/, 'https://github.com/')
    .replace(/\.git$/, '');
  if (/^[\w.-]+\/[\w.-]+$/.test(repo)) repo = `https://github.com/${repo}`;
  if (/^https?:\/\//.test(repo)) return secure(repo);
  return `https://www.npmjs.com/package/${name}`;
}

/** @param {any} pkg */
const licenseOf = (pkg) => String(typeof pkg.license === 'string' ? pkg.license : pkg.license?.type ?? '').trim() || 'non précisée';

/** @param {Record<string, string> | undefined} deps */
function describe(deps) {
  return Object.keys(deps ?? {}).sort((a, b) => a.localeCompare(b)).map((name) => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'node_modules', name, 'package.json'), 'utf8'));
    return { name, license: licenseOf(pkg), url: linkFor(name, pkg) };
  });
}

export function renderCredits() {
  const root = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const runtime = describe(root.dependencies);
  const tooling = describe(root.devDependencies);
  return `// Fichier généré par server/scripts/generate-credits.mjs (npm run credits) : ne pas modifier à la main.

export type CreditEntry = { name: string; license: string; url: string };

/** Dépendances livrées avec le logiciel (interface et serveur). */
export const RUNTIME_CREDITS: CreditEntry[] = ${JSON.stringify(runtime, null, 2)};

/** Outils de développement, de compilation et de test. */
export const TOOLING_CREDITS: CreditEntry[] = ${JSON.stringify(tooling, null, 2)};
`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(CREDITS_FILE, renderCredits());
  console.log(`Liste des crédits écrite dans ${CREDITS_FILE}`);
}
