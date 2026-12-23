// Port déjà pris (un autre OsteoSoft encore lancé, un autre programme) : le serveur doit s'arrêter
// avec un message clair et un code de sortie non nul, pour que systemd le signale, et ne jamais
// annoncer « ready » alors que personne ne lui répond.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { deploymentEnv } from './helpers/deployment.mjs';

const SERVER_ENTRY = join(import.meta.dirname, '..', 'index.mjs');

test('port déjà utilisé : arrêt avec un message clair et le code 1, jamais « ready »', async () => {
  const blocker = createServer();
  await new Promise((resolve) => blocker.listen(0, resolve));
  const { port } = /** @type {import('node:net').AddressInfo} */ (blocker.address());
  const dir = mkdtempSync(join(tmpdir(), 'osteosoft-port-'));
  try {
    const child = spawn(process.execPath, [SERVER_ENTRY], {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NODE_ENV: 'development',
        OSTEOSOFT_DATA_KEY: randomBytes(32).toString('base64'),
        JWT_SECRET: randomBytes(48).toString('base64'),
        API_PORT: String(port),
        ...deploymentEnv('https://cabinet-test.example.fr')
      }
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    const code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`le serveur ne s'est pas arrêté\n${output}`)); }, 30000);
      child.once('exit', (exitCode) => { clearTimeout(timer); resolve(exitCode); });
    });
    assert.equal(code, 1, output);
    assert.match(output, new RegExp(`le port ${port} est déjà utilisé`));
    assert.doesNotMatch(output, /ready on/);
  } finally {
    blocker.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
