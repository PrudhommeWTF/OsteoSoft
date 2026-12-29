// Harnais de tests d'API de bout en bout.
//
// Démarre une instance réelle du serveur (server/index.mjs) contre une base
// SQLite TEMPORAIRE et isolée, sans toucher aux données de développement. Le
// serveur résout son dossier de données depuis process.cwd(), donc on le lance
// avec un cwd temporaire : la base est créée dans ce dossier jetable, supprimé
// à l'arrêt. Aucune modification du code applicatif n'est nécessaire.

import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { promisify } from 'node:util';
import { randomBytes, createDecipheriv } from 'node:crypto';
import Database from 'better-sqlite3';
import JSZip from 'jszip';

import { HOSTED_ADMIN, assertDeployment, deploymentEnv } from './deployment.mjs';
import { changeTemporaryPassword } from './temporary-password.mjs';

export { ADMIN_USERNAME, DEMO_ADMIN_USERNAME, TEST_HOSTED, HOSTED_ADMIN, hostedExclusion } from './deployment.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const SERVER_ENTRY = join(REPO_ROOT, 'server', 'index.mjs');

/** Serveurs démarrés par ce processus : dossier et environnement, pour y lancer provision-office.mjs. */
const servers = new Map();

function getFreePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.once('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => res(port));
    });
  });
}

// Démarre le serveur sur un port libre, avec une base et une clé jetables.
// options.dataKey : réutiliser une clé existante (base64 32 octets), par exemple
// pour tester une restauration avec la même clé ou avec une clé différente.
// options.dir : démarrer sur un dossier déjà préparé (base copiée), par exemple pour un redémarrage.
export async function startTestServer(options = {}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), 'osteosoft-e2e-'));
  const dataKey = options.dataKey ?? randomBytes(32).toString('base64');
  const jwtSecret = randomBytes(48).toString('base64');

  // Plusieurs fichiers de tests démarrent des serveurs en même temps : un port vu libre peut être
  // pris entre-temps. Le serveur s'arrête alors (code 1) ; on recommence sur un autre port.
  let port = 0;
  let proc;
  let env;
  let logs = '';
  for (let attempt = 1; ; attempt += 1) {
    port = await getFreePort();
    env = {
      ...process.env,
      NODE_ENV: 'development',
      OSTEOSOFT_DATA_KEY: dataKey,
      JWT_SECRET: jwtSecret,
      API_PORT: String(port),
      ALLOW_REMOTE_SETUP: 'false',
      // Mode de la suite (OSTEOSOFT_TEST_DEPLOYMENT), sauf si le test impose le sien.
      ...('OSTEOSOFT_DEPLOYMENT' in (options.env ?? {}) ? {} : deploymentEnv('https://cabinet-test.example.fr')),
      // Surcharges d'environnement pour un test (ex. NODE_ENV=production, FORCE_HTTPS).
      ...(options.env ?? {})
    };
    proc = spawn(process.execPath, [SERVER_ENTRY], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    logs = '';
    const child = proc;
    const started = await new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error('Timeout au démarrage du serveur de test.\n' + logs)), 30000);
      const onData = (chunk) => {
        logs += String(chunk);
        if (process.env.HARNESS_DEBUG) process.stderr.write(chunk);
        if (logs.includes('ready on')) {
          clearTimeout(timer);
          res(true);
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.once('exit', (code) => {
        clearTimeout(timer);
        if (logs.includes('déjà utilisé') && attempt < 5) return res(false);
        rej(new Error(`Le serveur de test s'est arrêté avant d'être prêt (code=${code}).\n` + logs));
      });
    });
    if (started) break;
  }

  const baseUrl = `http://127.0.0.1:${port}`;
  const hosted = env.OSTEOSOFT_DEPLOYMENT === 'hosted';
  servers.set(baseUrl, { dir, env, hosted });
  await assertDeployment(baseUrl, hosted ? 'hosted' : 'selfhosted');

  return {
    baseUrl,
    dir,
    dataKey,
    // À ajouter à l'environnement d'un script lancé par un test : sans le mode du serveur, il
    // travaillerait en mode classique sur la base d'une instance hébergée.
    modeEnv: hosted ? { OSTEOSOFT_DEPLOYMENT: 'hosted', OSTEOSOFT_PUBLIC_URL: env.OSTEOSOFT_PUBLIC_URL ?? '' } : {},
    dbPath: join(dir, 'server', 'data', 'osteo.db'),
    // Journal du serveur depuis son démarrage (sortie standard et erreurs).
    logs: () => logs,
    async stop() {
      try { proc.kill('SIGTERM'); } catch {}
      try { rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  };
}

/** Code d'installation d'une instance de test encore vierge ; vide s'il n'y en a pas (offre hébergée, cabinet créé). */
export function readSetupCode(dir = '', dataDir = '') {
  try {
    return readFileSync(resolve(dir, dataDir || 'server/data', '.setup-code'), 'utf8').trim();
  } catch {
    return '';
  }
}

// Client HTTP avec bocal à cookies et gestion automatique du double-submit CSRF.
export function createClient(baseUrl) {
  const jar = new Map();

  function absorb(res) {
    const set = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const line of set) {
      const first = line.split(';')[0];
      const i = first.indexOf('=');
      if (i > 0) jar.set(first.slice(0, i).trim(), first.slice(i + 1).trim());
    }
  }

  async function request(method, path, { body, headers = {} } = {}) {
    const h = { ...headers };
    if (jar.size) h.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());
    // N'ajoute le jeton CSRF que si l'appelant ne l'a pas fixé explicitement
    // (permet de tester le rejet CSRF en passant un en-tête vide ou faux).
    if (unsafe && jar.has('os_csrf') && !('x-csrf-token' in h)) {
      h['x-csrf-token'] = jar.get('os_csrf');
    }
    if (body !== undefined) h['Content-Type'] = 'application/json';
    // Assistant de premier démarrage : code d'installation joint, sauf si le test fixe le sien.
    if (unsafe && path.startsWith('/api/setup/') && !('x-setup-code' in h)) h['x-setup-code'] = readSetupCode(servers.get(baseUrl)?.dir, servers.get(baseUrl)?.env.OSTEOSOFT_DATA_DIR);

    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: h,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    absorb(res);
    const raw = await res.text();
    let json;
    try { json = raw ? JSON.parse(raw) : undefined; } catch { json = undefined; }
    return { status: res.status, body: json, raw };
  }

  // Récupère une réponse binaire (ex : le ZIP de sauvegarde) avec les cookies.
  async function getBinary(path) {
    const h = {};
    if (jar.size) h.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(`${baseUrl}${path}`, { headers: h });
    absorb(res);
    return { status: res.status, buffer: Buffer.from(await res.arrayBuffer()) };
  }

  // POST JSON avec réponse binaire (ex : sauvegarde chiffrée), CSRF géré.
  async function postBinary(path, body) {
    const h = {};
    if (jar.size) h.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (jar.has('os_csrf')) h['x-csrf-token'] = jar.get('os_csrf');
    h['Content-Type'] = 'application/json';
    const res = await fetch(`${baseUrl}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    absorb(res);
    return { status: res.status, buffer: Buffer.from(await res.arrayBuffer()) };
  }

  return {
    request,
    getBinary,
    postBinary,
    cookies: jar,
    get: (p, o) => request('GET', p, o),
    post: (p, body, o) => request('POST', p, { ...o, body }),
    put: (p, body, o) => request('PUT', p, { ...o, body }),
    patch: (p, body, o) => request('PATCH', p, { ...o, body }),
    del: (p, o) => request('DELETE', p, o),
    login: (username, password) => request('POST', '/api/auth/login', { body: { username, password } })
  };
}

export const DEFAULT_ADMIN_PASSWORD = 'Str0ng!Passw0rd';

// Amorce une instance propre (un cabinet, un administrateur) et renvoie un client administrateur
// authentifié. Mode classique : assistant d'installation, compte « admin ». Mode hébergé : le vrai
// chemin de l'hébergeur (provision-office.mjs), puis le mot de passe temporaire est changé.
export async function setupCleanInstance(baseUrl, opts = {}) {
  const officeName = opts.officeName ?? 'Cabinet Test';
  const adminPassword = opts.adminPassword ?? DEFAULT_ADMIN_PASSWORD;
  const server = servers.get(baseUrl);
  if (server?.hosted) {
    return setupHostedOffice({ baseUrl, dir: server.dir, env: server.env, officeName, adminPassword, demo: opts.demo });
  }

  const client = createClient(baseUrl);
  const setup = await client.post('/api/setup/office', { name: officeName, adminPassword });
  if (setup.status !== 200 && setup.status !== 201) {
    throw new Error(`setup/office a échoué (${setup.status}): ${setup.raw?.slice(0, 300)}`);
  }
  const login = await client.login('admin', adminPassword);
  if (login.status !== 200) {
    throw new Error(`login admin a échoué (${login.status}): ${login.raw?.slice(0, 300)}`);
  }
  return { client, officeId: setup.body?.officeId ?? null, adminPassword, adminUsername: 'admin' };
}

// À appeler avant seed-demo.mjs sur une base vide. Mode classique : rien à faire. Mode hébergé : seule
// une instance créée par provision-office.mjs --demo accepte le générateur.
export async function prepareDemoInstance(server) {
  const { dir, env, hosted } = servers.get(server.baseUrl);
  if (hosted) await provisionOffice({ dir, env, officeName: 'Cabinet Démo', demo: true });
}

// Cabinet de démonstration rempli, avec son administrateur connecté. Mode classique : démonstration de
// l'assistant. Mode hébergé : provision-office.mjs --demo, puis le générateur seed-demo.mjs.
export async function setupFilledDemo(baseUrl) {
  const { dir, env, hosted } = servers.get(baseUrl);
  if (hosted) {
    const { client, adminPassword } = await setupCleanInstance(baseUrl, { demo: true });
    await promisify(execFile)(process.execPath, [join(REPO_ROOT, 'server', 'scripts', 'seed-demo.mjs'), '--patients', '12'], { cwd: dir, env: { ...env, OSTEOSOFT_DEMO: '1' } });
    return { client, password: adminPassword };
  }
  const client = createClient(baseUrl);
  const demo = await client.post('/api/setup/demo', {});
  if (demo.status !== 201) throw new Error(`setup/demo a échoué (${demo.status}): ${demo.raw?.slice(0, 200)}`);
  const login = await client.login('admin', 'admin');
  if (login.status !== 200) throw new Error(`login admin a échoué (${login.status}): ${login.raw?.slice(0, 200)}`);
  return { client, password: 'admin' };
}

/**
 * Crée le cabinet comme l'hébergeur : provision-office.mjs, dans le dossier et avec l'environnement
 * du serveur. Renvoie l'identifiant et le mot de passe temporaire affiché par le script.
 * @param {{ dir: string, env: NodeJS.ProcessEnv, officeName: string, demo?: boolean }} options
 */
export async function provisionOffice({ dir, env, officeName, demo = false }) {
  const { stdout } = await promisify(execFile)(process.execPath, [
    join(REPO_ROOT, 'server', 'scripts', 'provision-office.mjs'), '--cabinet', officeName, '--prenom', HOSTED_ADMIN.firstName, '--nom', HOSTED_ADMIN.lastName,
    '--email', HOSTED_ADMIN.email, ...(demo ? ['--demo'] : [])
  ], { cwd: dir, env });
  const temporaryPassword = stdout.match(/Mot de passe temporaire \(affiché une seule fois\) : (\S+)/)?.[1];
  if (!temporaryPassword) throw new Error('provision-office.mjs n\'a pas affiché de mot de passe temporaire.');
  return { username: HOSTED_ADMIN.email, temporaryPassword };
}

// Crée le cabinet d'une instance hébergée comme l'hébergeur, change le mot de passe temporaire et laisse
// l'administrateur nommé connecté. Aussi utilisé par les tests navigateur (e2e/).
export async function setupHostedOffice({ baseUrl, dir, env, officeName = 'Cabinet Test', adminPassword = DEFAULT_ADMIN_PASSWORD, demo = false }) {
  const { username, temporaryPassword } = await provisionOffice({ dir, env, officeName, demo });
  const client = createClient(baseUrl);
  const first = await client.login(username, temporaryPassword);
  if (first.status !== 200) throw new Error(`première connexion refusée (${first.status}): ${first.raw?.slice(0, 300)}`);
  await changeTemporaryPassword(client, temporaryPassword, adminPassword);
  const { offices } = (await client.get('/api/offices')).body;
  await waitForRequestTrace(resolve(dir, env.OSTEOSOFT_DATA_DIR?.trim() || join('server', 'data'), 'osteo.db'), '/api/offices');
  return { client, officeId: offices[0].id, adminPassword, adminUsername: username };
}

// Le serveur trace une requête juste après avoir répondu : sans attendre, cette ligne peut arriver
// au milieu d'un test qui compare le journal d'audit avant et après.
async function waitForRequestTrace(dbPath, route) {
  const db = openTestDb({ dbPath });
  try {
    const trace = db.prepare("SELECT 1 FROM audit_logs WHERE action = 'REQUEST' AND metadata LIKE ? LIMIT 1");
    for (const limit = Date.now() + 5000; Date.now() < limit;) {
      if (trace.get(`%"route":"${route}"%`)) return;
      await new Promise((done) => setTimeout(done, 10));
    }
    throw new Error(`trace d'audit absente pour ${route}`);
  } finally {
    db.close();
  }
}

// Crée un cabinet (nécessite un client admin super-admin) et renvoie son id.
export async function createOffice(client, name) {
  const r = await client.post('/api/offices', { name });
  if (r.status !== 200 && r.status !== 201) {
    throw new Error(`création du cabinet "${name}" a échoué (${r.status}): ${r.raw?.slice(0, 200)}`);
  }
  let id = r.body?.officeId ?? r.body?.office?.id ?? r.body?.id;
  if (!Number.isInteger(id)) {
    // Repli : retrouver l'id via la liste des cabinets.
    const list = await client.get('/api/offices');
    const arr = list.body?.offices ?? (Array.isArray(list.body) ? list.body : []);
    id = arr.find((o) => o.name === name)?.id;
  }
  if (!Number.isInteger(id)) {
    throw new Error(`impossible de récupérer l'id du cabinet "${name}"`);
  }
  return id;
}

// Crée un utilisateur rattaché à un ou plusieurs cabinets (client admin requis).
export async function createUser(client, { username, password, profileId, officeIds = [], role = 'practitioner' }) {
  const r = await client.post('/api/users', {
    username,
    password,
    profileId,
    role,
    isActive: true,
    lastName: 'Test',
    firstName: username,
    officeIds
  });
  if (r.status !== 201) {
    throw new Error(`création de l'utilisateur "${username}" a échoué (${r.status}): ${r.raw?.slice(0, 200)}`);
  }
  return r.body?.user?.id ?? null;
}

// Télécharge et décompresse la sauvegarde (ZIP contenant manifest.json et
// data.json). Renvoie { manifest, data }, prêt à repasser à /restore.
export async function downloadBackup(client) {
  const r = await client.getBinary('/api/data-management/backup');
  if (r.status !== 200) {
    throw new Error(`téléchargement de la sauvegarde a échoué (${r.status})`);
  }
  const zip = await JSZip.loadAsync(r.buffer);
  const manifest = JSON.parse(await zip.file('manifest.json').async('string'));
  const data = JSON.parse(await zip.file('data.json').async('string'));
  return { manifest, data };
}

// Ouvre la base de test en lecture seule (pour vérifier le chiffrement au repos).
export function openTestDb(server) {
  return new Database(server.dbPath, { readonly: true });
}

// Déchiffre une valeur AES-256-GCM produite par encryptSensitiveField (base64 de iv(12) + tag(16) + ciphertext).
export function decryptField(dataKeyBase64, cipherB64) {
  const key = Buffer.from(dataKeyBase64, 'base64');
  const payload = Buffer.from(String(cipherB64), 'base64');
  const iv = payload.subarray(0, 12);
  const tag = payload.subarray(12, 28);
  const data = payload.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return decipher.update(data, undefined, 'utf8') + decipher.final('utf8');
}

/** Retire tous les cabinets d'un compte, directement en base : l'application ne le permet plus. */
export function detachUser(dbPath, userId) {
  const db = new Database(dbPath);
  db.prepare('DELETE FROM user_offices WHERE user_id = ?').run(userId);
  db.prepare('UPDATE users SET office_id = NULL WHERE id = ?').run(userId);
  db.close();
}
