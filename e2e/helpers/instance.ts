import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Instance vierge et isolée (base jetable, port libre) pour un scénario qui ne doit pas
// toucher l'instance partagée. Le frontend compilé appelle l'API à la même adresse (/api).

export const REPO_ROOT = process.cwd();

export type Instance = { baseUrl: string; dir: string; stop: () => void };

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
  const child: ChildProcess = spawn(process.execPath, [join(REPO_ROOT, 'server', 'index.mjs')], {
    cwd: dir,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      OSTEOSOFT_DATA_KEY: randomBytes(32).toString('base64'),
      JWT_SECRET: randomBytes(48).toString('base64'),
      API_PORT: String(port),
      OSTEOSOFT_STATIC_DIR: join(REPO_ROOT, 'dist', 'OsteoSoft', 'browser'),
      UPDATE_CHECK: 'false',
      ...env
    },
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
  return {
    baseUrl: `http://localhost:${port}`,
    dir,
    stop: () => {
      child.kill('SIGTERM');
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** Jeton du lien reçu (corps quoted-printable décodé). */
export function linkTokenFrom(raw: string): string {
  const decoded = Buffer.from(
    raw.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16))),
    'latin1'
  ).toString('utf8');
  return decoded.match(/\/mot-de-passe#(?:jeton|invitation)=([A-Za-z0-9_-]+)/)?.[1] ?? '';
}
