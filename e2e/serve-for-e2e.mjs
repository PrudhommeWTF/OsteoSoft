// Lanceur du serveur pour les tests end-to-end Playwright.
//
// Demarre une instance reelle de server/index.mjs (API + frontend Angular
// compile servi par la meme instance) contre une base SQLite TEMPORAIRE et
// isolee, sans jamais toucher aux donnees de developpement. Le serveur resout
// son dossier de donnees depuis process.cwd() : on le lance donc avec un cwd
// jetable, supprime a l'arret. Aucune modification du code applicatif n'est
// necessaire (meme approche que le harnais des tests d'API).
//
// Le frontend compile (environment.ts) appelle http://localhost:4199/api : le
// serveur ecoute donc sur ce port fixe pour que l'interface atteigne l'API.
// Playwright attend que ce port reponde avant de lancer les scenarios, puis
// envoie SIGTERM a ce processus a la fin : on nettoie alors l'enfant et le
// dossier temporaire.
//
// Mises a jour : la cloche des administrateurs interroge GET /api/system/update,
// qui appelle GitHub. Aucun appel reseau reel en test : le serveur est branche
// sur un FAUX GitHub local (OSTEOSOFT_GITHUB_API) qui publie E2E_FAKE_RELEASE,
// et un faux script root (sa presence suffit a proposer le bouton ; rien ne
// l'execute, aucune unite systemd n'existe ici).

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

import { TEST_HOSTED, assertDeployment, deploymentEnv } from '../server/test/helpers/deployment.mjs';
import { setupHostedOffice } from '../server/test/helpers/harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const SERVER_ENTRY = join(REPO_ROOT, 'server', 'index.mjs');
const STATIC_DIR = join(REPO_ROOT, 'dist', 'OsteoSoft', 'browser');
const PORT = Number(process.env.E2E_API_PORT ?? 4199);

if (!existsSync(join(STATIC_DIR, 'index.html'))) {
  console.error(
    `[e2e] Frontend compile introuvable dans ${STATIC_DIR}.\n`
    + '[e2e] Lancez "npm run build" (ou "npm run e2e") avant les tests end-to-end.'
  );
  process.exit(1);
}

const dataDir = mkdtempSync(join(tmpdir(), 'osteosoft-pw-'));
// Dossier de l'instance partagee, lu par e2e/helpers/app.ts pour y trouver le code d'installation.
const dirFile = join(tmpdir(), `osteosoft-pw-${PORT}.txt`);
writeFileSync(dirFile, dataDir);
const helperDir = mkdtempSync(join(tmpdir(), 'osteosoft-pw-helper-'));
const helperPath = join(helperDir, 'osteosoft-self-update.sh');
writeFileSync(helperPath, '#!/bin/sh\n');

// Doit rester coherent avec e2e/06-updates.spec.ts.
const E2E_FAKE_RELEASE = {
  tag_name: 'v99.0.0',
  name: 'OsteoSoft 99.0.0',
  body: 'Nouveautés de test\n- Première ligne\n<script>alert(1)</script>',
  html_url: 'https://example.test/releases/v99.0.0',
  published_at: '2026-01-15T10:00:00Z',
  prerelease: false,
  draft: false
};

const fakeGithub = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  const url = String(req.url);
  if (url.endsWith('/releases/latest')) {
    res.end(JSON.stringify(E2E_FAKE_RELEASE));
  } else if (url.includes('/releases?')) {
    res.end(JSON.stringify([E2E_FAKE_RELEASE]));
  } else {
    res.statusCode = 404;
    res.end('{}');
  }
});
await new Promise((done) => fakeGithub.listen(0, '127.0.0.1', () => done(undefined)));
const fakeGithubAddress = /** @type {import('node:net').AddressInfo} */ (fakeGithub.address());

// Faux Microsoft (connexion et Graph), coherent avec e2e/05b-settings-navigation.spec.ts : la connexion
// par code est « en attente » a la premiere interrogation puis acceptee, et tout envoi reussit.
let fakeMicrosoftPolls = 0;
const fakeMicrosoft = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    const url = String(req.url);
    const json = (/** @type {number} */ status, /** @type {unknown} */ body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    if (url.endsWith('/oauth2/v2.0/devicecode')) {
      fakeMicrosoftPolls = 0;
      return json(200, { device_code: 'e2e-device', user_code: 'E2E-CODE', verification_uri: 'https://microsoft.com/devicelogin', expires_in: 900, interval: 1 });
    }
    if (url.endsWith('/oauth2/v2.0/token')) {
      const grant = new URLSearchParams(raw).get('grant_type');
      if (grant !== 'refresh_token' && fakeMicrosoftPolls++ === 0) return json(400, { error: 'authorization_pending' });
      return json(200, { access_token: 'e2e-access', refresh_token: 'e2e-refresh' });
    }
    if (url.startsWith('/graph/me?')) return json(200, { mail: 'praticien@cabinet.example', displayName: 'Camille Martin' });
    if (url === '/graph/me/sendMail') return json(202, undefined);
    return json(404, {});
  });
});
await new Promise((done) => fakeMicrosoft.listen(0, '127.0.0.1', () => done(undefined)));
const fakeMicrosoftBase = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (fakeMicrosoft.address()).port}`;

// Faux serveur d'envoi (SMTP) sur un port proposé dans les réglages : 2525.
const { createFakeSmtp } = await import('../server/test/helpers/fake-smtp.mjs');
await createFakeSmtp({ password: 'mot-de-passe-e2e' }).listen(2525);

const serverEnv = {
  ...process.env,
  NODE_ENV: 'development',
  OSTEOSOFT_DATA_KEY: randomBytes(32).toString('base64'),
  JWT_SECRET: randomBytes(48).toString('base64'),
  API_PORT: String(PORT),
  OSTEOSOFT_STATIC_DIR: STATIC_DIR,
  ALLOW_REMOTE_SETUP: 'false',
  OSTEOSOFT_GITHUB_API: `http://127.0.0.1:${fakeGithubAddress.port}`,
  OSTEOSOFT_GITHUB_TOKEN: '',
  OSTEOSOFT_MS_LOGIN_API: `${fakeMicrosoftBase}/login`,
  OSTEOSOFT_MS_GRAPH_API: `${fakeMicrosoftBase}/graph`,
  OSTEOSOFT_SMTP_ALLOW_INSECURE: '1',
  UPDATE_CHECK: 'true',
  OSTEOSOFT_SELF_UPDATE: '',
  OSTEOSOFT_SELF_UPDATE_HELPER: helperPath,
  ...deploymentEnv(`http://localhost:${PORT}`)
};
const child = spawn(process.execPath, [SERVER_ENTRY], {
  cwd: dataDir,
  env: serverEnv,
  stdio: ['ignore', 'inherit', 'inherit']
});

let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try { child.kill('SIGTERM'); } catch { /* deja arrete */ }
  try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  try { rmSync(dirFile, { force: true }); } catch { /* ignore */ }
  try { rmSync(helperDir, { recursive: true, force: true }); } catch { /* ignore */ }
  try { fakeGithub.close(); } catch { /* ignore */ }
  try { fakeMicrosoft.close(); } catch { /* ignore */ }
}

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(signal, () => {
    cleanup();
    process.exit(0);
  });
}
process.on('exit', cleanup);

child.on('exit', (code) => {
  cleanup();
  process.exit(code ?? 0);
});

// Mode heberge (OSTEOSOFT_TEST_DEPLOYMENT=hosted) : pas d'assistant, le cabinet partage est cree ici comme
// le fait l'hebergeur. Playwright attend E2E_READY_PORT, ouvert seulement quand le cabinet est pret et que
// le serveur annonce bien « hosted ». Toute erreur arrete ce lanceur, donc la suite.
if (TEST_HOSTED) {
  const baseUrl = `http://localhost:${PORT}`;
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (await fetch(`${baseUrl}/api/config`).then((r) => r.ok, () => false)) break;
    await new Promise((done) => setTimeout(done, 200));
  }
  await assertDeployment(baseUrl, 'hosted');
  await setupHostedOffice({ baseUrl, dir: dataDir, env: serverEnv, officeName: 'Cabinet de test E2E' });
  http.createServer((_req, res) => res.end('pret')).listen(Number(process.env.E2E_READY_PORT ?? 4198), '127.0.0.1');
}
