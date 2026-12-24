import { test, expect, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ADMIN_PASSWORD } from './helpers/app';

// Parcours 7 : ce que l'interface montre selon OSTEOSOFT_DEPLOYMENT.
//
// Chaque test démarre SON instance vierge (base jetable, port libre) : l'instance
// partagée des autres scénarios n'est pas touchée. Le frontend compilé appelle
// l'API à la même adresse (/api), donc chaque instance sert sa propre interface.

const REPO_ROOT = process.cwd();

type Instance = { baseUrl: string; dir: string; dataKey: string; stop: () => void };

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

async function startInstance(env: Record<string, string>): Promise<Instance> {
  const dir = mkdtempSync(join(tmpdir(), 'osteosoft-pw-mode-'));
  const port = await freePort();
  const dataKey = env.OSTEOSOFT_DATA_KEY ?? '';
  const child: ChildProcess = spawn(process.execPath, [join(REPO_ROOT, 'server', 'index.mjs')], {
    cwd: dir,
    env: {
      ...process.env,
      NODE_ENV: 'development',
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
    dataKey,
    stop: () => {
      child.kill('SIGTERM');
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

async function loginAs(page: Page, baseUrl: string, username: string, password: string): Promise<void> {
  await page.goto(`${baseUrl}/login`);
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Se connecter' }).click();
}

test('selfhosted : assistant, saisie de la clé et rubrique Mises à jour sont présents', async ({ page }) => {
  // Sans clé fournie (développement) : l'assistant demande la clé, comme aujourd'hui.
  const instance = await startInstance({ OSTEOSOFT_DEPLOYMENT: 'selfhosted', OSTEOSOFT_DATA_KEY: '' });
  try {
    await page.goto(`${instance.baseUrl}/`);
    await page.waitForURL(/\/installation$/);
    await page.getByRole('button', { name: 'Nouveau cabinet' }).click();
    await expect(page.locator('#setup-encryption-key')).toBeVisible();

    // Cabinet créé par l'API (la même que l'assistant), puis compte admin habituel.
    const setup = await page.request.post(`${instance.baseUrl}/api/setup/office`, {
      data: { name: 'Cabinet selfhosted', adminPassword: ADMIN_PASSWORD, encryptionKey: randomBytes(32).toString('base64') }
    });
    expect(setup.status()).toBe(201);
    await loginAs(page, instance.baseUrl, 'admin', ADMIN_PASSWORD);
    await page.waitForURL(/\/accueil$/);

    await page.goto(`${instance.baseUrl}/parametres?section=mises-a-jour`);
    await expect(page.getByTestId('update-current')).toBeVisible();
    await expect(page.getByText('Mises à jour, historique des actions')).toBeVisible();
  } finally {
    instance.stop();
  }
});

test('hosted : ni assistant ni clé ni mises à jour ; le cabinet vient du script', async ({ page }) => {
  const instance = await startInstance({ OSTEOSOFT_DEPLOYMENT: 'hosted', OSTEOSOFT_DATA_KEY: randomBytes(32).toString('base64') });
  try {
    // Instance vierge : la connexion, jamais l'assistant.
    await page.goto(`${instance.baseUrl}/`);
    await page.waitForURL(/\/login$/);
    await page.goto(`${instance.baseUrl}/installation`);
    await page.waitForURL(/\/login$/);
    await expect(page.getByRole('button', { name: 'Nouveau cabinet' })).toHaveCount(0);

    const provision = spawnSync(process.execPath, [
      join(REPO_ROOT, 'server', 'scripts', 'provision-office.mjs'),
      '--cabinet', 'Cabinet hébergé', '--prenom', 'Camille', '--nom', 'Dupont', '--email', 'camille@example.fr'
    ], {
      cwd: instance.dir,
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'development', OSTEOSOFT_DEPLOYMENT: 'hosted', OSTEOSOFT_DATA_KEY: instance.dataKey }
    });
    expect(provision.status, provision.stderr).toBe(0);
    const temporary = provision.stdout.match(/Mot de passe temporaire \(affiché une seule fois\) : (\S+)/)?.[1] ?? '';

    // Première connexion : le mot de passe temporaire doit être changé.
    await loginAs(page, instance.baseUrl, 'camille@example.fr', temporary);
    await page.waitForURL(/\/mon-profil/);
    await page.locator('#profile-current-password').fill(temporary);
    await page.locator('#profile-password').fill(ADMIN_PASSWORD);
    await page.locator('#profile-password-confirmation').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Enregistrer mon profil' }).click();
    await expect(page.getByText('Votre mot de passe est temporaire')).toHaveCount(0);

    // L'ancienne adresse de la rubrique ouvre la vue d'ensemble ; Système n'a plus de mises à jour.
    await page.goto(`${instance.baseUrl}/parametres?section=mises-a-jour`);
    await expect(page.getByRole('heading', { name: 'Vue d\'ensemble', level: 2 })).toBeVisible();
    await page.goto(`${instance.baseUrl}/parametres?section=audit-logs`);
    await expect(page.getByRole('heading', { name: 'Système', exact: true, level: 2 })).toBeVisible();
    await expect(page.getByTestId('update-current')).toHaveCount(0);
    await expect(page.getByTestId('update-notice')).toHaveCount(0);
    await expect(page.getByText('Mises à jour', { exact: false })).toHaveCount(0);
  } finally {
    instance.stop();
  }
});
