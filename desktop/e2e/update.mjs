// Essai de la vraie mise à jour : une ancienne version installée passe à la nouvelle depuis Paramètres.
//   node e2e/update.mjs <exécutable ancien> <dossier contenant latest*.yml et le nouvel installateur> <nouvelle version>
// Un faux GitHub local annonce la release et sert les fichiers : aucune publication réelle.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { ADMIN_PASSWORD, installOffice, launch, login } from './helpers.mjs';

const [executable, releaseDir, target] = process.argv.slice(2);
assert.ok(executable && releaseDir && target, 'arguments manquants');
// Sous Windows, l'installateur rouvre l'application sans nos variables d'environnement : l'essai se fait dans
// le vrai dossier de données, donc seulement sur une machine jetable et si ce dossier n'existe pas.
const realDir = process.platform === 'win32';
const userDir = realDir ? path.join(String(process.env.APPDATA), 'OsteoSoft') : fs.mkdtempSync(path.join(os.tmpdir(), 'osteosoft-maj-'));
if (realDir) assert.ok(process.env.CI && !fs.existsSync(userDir), `essai refusé : ${userDir} contient peut-être de vraies données`);

const github = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname.includes('/releases')) {
    const release = { tag_name: `v${target}`, name: `OsteoSoft ${target}`, body: 'Essai', html_url: 'https://example.test/', published_at: '2027-01-01T00:00:00Z', prerelease: false, draft: false };
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify(url.pathname.endsWith('/latest') ? release : [release]));
  }
  const file = path.join(releaseDir, path.basename(decodeURIComponent(url.pathname)));
  if (!url.pathname.startsWith(`/telechargements/v${target}/`) || !fs.existsSync(file)) {
    res.statusCode = 404;
    return res.end();
  }
  res.setHeader('Content-Length', fs.statSync(file).size);
  return fs.createReadStream(file).pipe(res);
});
await new Promise((done) => { github.listen(0, '127.0.0.1', () => done(undefined)); });
const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (github.address()).port}`;

const version = async () => {
  try {
    return (await (await fetch('http://127.0.0.1:4199/api/config', { signal: AbortSignal.timeout(2000) })).json()).version;
  } catch {
    return null;
  }
};

let app;
try {
  let page;
  ({ app, page } = await launch({
    executable,
    userDir: realDir ? undefined : userDir,
    env: {
      OSTEOSOFT_GITHUB_API: base,
      OSTEOSOFT_DESKTOP_DOWNLOADS: `${base}/telechargements`,
      ...(process.platform === 'linux' ? { APPIMAGE_EXTRACT_AND_RUN: '1', ELECTRON_DISABLE_SANDBOX: '1' } : {})
    }
  }));
  const arch = await app.evaluate(() => process.arch);
  await installOffice(page);
  await login(page);
  const before = await version();
  await page.goto('http://localhost:4199/parametres?section=mises-a-jour');
  await page.locator('#update-password').fill(ADMIN_PASSWORD);
  await page.getByText('copie la base sur cet ordinateur').waitFor();
  if (process.env.SCREENSHOT) await page.screenshot({ path: process.env.SCREENSHOT });
  await page.getByRole('button', { name: `Installer la version ${target}` }).click();
  console.log(`ok - mise à jour demandée depuis l'écran (${before} vers ${target})`);

  let now = null;
  // Dix minutes au plus : sur la machine Windows ARM de GitHub, une installation seule en prend près de trois.
  const asked = Date.now();
  while (now !== target && Date.now() - asked < 600_000) {
    await new Promise((done) => { setTimeout(done, 1000); });
    now = await version();
  }
  assert.equal(now, target);
  console.log(`ok - application fermée, remplacée et rouverte toute seule (${Math.round((Date.now() - asked) / 1000)} s)`);

  if (process.platform === 'win32') {
    // En-tête du programme installé : la mise à jour a-t-elle pris l'installateur de ce processeur ?
    const program = fs.readFileSync(executable);
    const machine = program.readUInt16LE(program.readUInt32LE(0x3c) + 4);
    assert.equal(machine, arch === 'arm64' ? 0xaa64 : 0x8664);
    console.log(`ok - la nouvelle version est bien celle du processeur (${arch})`);
  }

  await new Promise((done) => { setTimeout(done, 1500); });
  const status = JSON.parse(fs.readFileSync(path.join(userDir, 'data', 'update-status.json'), 'utf8'));
  assert.equal(status.state, 'done', status.message);
  const copies = fs.readdirSync(path.join(userDir, 'copies-avant-mise-a-jour'));
  assert.equal(copies.length, 1);
  assert.ok(fs.statSync(path.join(userDir, 'copies-avant-mise-a-jour', copies[0], 'osteo.db')).size > 0);
  console.log(`ok - base copiée avant (${copies[0]})`);

  const signedIn = await fetch('http://127.0.0.1:4199/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD })
  });
  assert.equal(signedIn.status, 200);
  console.log('ok - même compte et mêmes données dans la nouvelle version');
} catch (error) {
  console.error(error);
  for (const name of ['osteosoft.log', 'data/update-status.json']) {
    try { console.error(fs.readFileSync(path.join(userDir, name), 'utf8').slice(-4000)); } catch { /* absent */ }
  }
  process.exitCode = 1;
} finally {
  github.close();
  // La nouvelle version a été ouverte par l'installateur, pas par cet essai : on la ferme par son verrou de port.
  try {
    if (process.platform === 'win32') {
      execFileSync('powershell', ['-Command', 'Get-NetTCPConnection -LocalPort 4199 -State Listen | ForEach-Object { $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)"; Stop-Process -Id $p.ParentProcessId -Force }']);
    } else {
      const pid = execFileSync('sh', ['-c', 'lsof -ti tcp:4199 -s tcp:listen || ss -ltnpH "sport = :4199" | grep -o "pid=[0-9]*" | head -1 | cut -d= -f2']).toString().trim();
      if (pid) process.kill(Number(execFileSync('ps', ['-o', 'ppid=', '-p', pid]).toString().trim()));
    }
  } catch { /* déjà fermée */ }
  await app?.close().catch(() => undefined);
  await new Promise((done) => { setTimeout(done, 2000); });
  fs.rmSync(userDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}
process.exit();
