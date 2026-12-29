import { expect } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { assertDeployment, deploymentEnv } from '../../server/test/helpers/deployment.mjs';
import { ADMIN_PASSWORD } from './app';

// Instance vierge et isolée (base jetable, port libre) pour un scénario qui ne doit pas
// toucher l'instance partagée. Le frontend compilé appelle l'API à la même adresse (/api).

export const REPO_ROOT = process.cwd();

export type Instance = { baseUrl: string; dir: string; env: NodeJS.ProcessEnv; stop: () => void };

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}

export async function startInstance(env: Record<string, string> = {}): Promise<Instance> {
  const dir = mkdtempSync(join(tmpdir(), 'osteosoft-pw-instance-'));
  const port = await freePort();
  const baseUrl = `http://localhost:${port}`;
  const serverEnv: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'development',
    OSTEOSOFT_DATA_KEY: randomBytes(32).toString('base64'),
    JWT_SECRET: randomBytes(48).toString('base64'),
    API_PORT: String(port),
    OSTEOSOFT_STATIC_DIR: join(REPO_ROOT, 'dist', 'OsteoSoft', 'browser'),
    UPDATE_CHECK: 'false',
    ...deploymentEnv(baseUrl),
    ...env
  };
  const child: ChildProcess = spawn(process.execPath, [join(REPO_ROOT, 'server', 'index.mjs')], {
    cwd: dir,
    env: serverEnv,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise<void>((resolve, reject) => {
    let logs = '';
    const timer = setTimeout(() => reject(new Error(`Instance non prête :\n${logs}`)), 30_000);
    const onData = (chunk: Buffer) => {
      logs += String(chunk);
      if (logs.includes('ready on')) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('exit', (code) => reject(new Error(`Instance arrêtée (code ${code}) :\n${logs}`)));
  });
  await assertDeployment(baseUrl, serverEnv['OSTEOSOFT_DEPLOYMENT'] === 'hosted' ? 'hosted' : 'selfhosted');
  return {
    baseUrl,
    dir,
    env: serverEnv,
    stop: () => {
      child.kill('SIGTERM');
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** Code d'installation affiché par une instance vierge, à joindre aux demandes de l'assistant. */
export function setupCode(instance: { dir: string }): string {
  return readFileSync(join(instance.dir, 'server', 'data', '.setup-code'), 'utf8').trim();
}

/** Crée le cabinet : par l'assistant (son API), ou en mode hébergé comme l'hébergeur (provision-office.mjs). */
export async function createOffice(instance: Instance, officeName: string, options: { demo?: boolean } = {}): Promise<void> {
  if (instance.env['OSTEOSOFT_DEPLOYMENT'] === 'hosted') {
    // Dans un processus Node à part : Playwright convertit les modules, le harnais ne s'y charge pas.
    const run = spawnSync(process.execPath, [
      join(REPO_ROOT, 'e2e', 'helpers', 'hosted-office.mjs'), instance.baseUrl, officeName, ADMIN_PASSWORD, ...(options.demo ? ['--demo'] : [])
    ], { cwd: instance.dir, encoding: 'utf8', env: instance.env });
    expect(run.status, run.stderr).toBe(0);
    return;
  }
  const setup = await fetch(`${instance.baseUrl}/api/setup/office`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-setup-code': setupCode(instance) },
    body: JSON.stringify({ name: officeName, adminPassword: ADMIN_PASSWORD })
  });
  expect(setup.status).toBe(201);
}

/** Jeton du lien reçu (corps quoted-printable décodé). */
export function linkTokenFrom(raw: string): string {
  const decoded = Buffer.from(
    raw.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16))),
    'latin1'
  ).toString('utf8');
  return decoded.match(/\/mot-de-passe#(?:jeton|invitation)=([A-Za-z0-9_-]+)/)?.[1] ?? '';
}
