import { test, expect, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ADMIN_PASSWORD } from './helpers/app';
import { setupCode } from './helpers/instance';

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
    const code = setupCode(instance);
    await page.locator('#setup-code').fill(code);
    await page.getByRole('button', { name: 'Continuer' }).click();
    await page.getByRole('button', { name: 'Nouveau cabinet' }).click();
    await expect(page.locator('#setup-encryption-key')).toBeVisible();

    // Cabinet créé par l'API (la même que l'assistant), puis compte admin habituel.
    const setup = await page.request.post(`${instance.baseUrl}/api/setup/office`, {
      headers: { 'x-setup-code': code },
      data: { name: 'Cabinet selfhosted', adminPassword: ADMIN_PASSWORD, encryptionKey: randomBytes(32).toString('base64') }
    });
    expect(setup.status()).toBe(201);
    await loginAs(page, instance.baseUrl, 'admin', ADMIN_PASSWORD);
    await page.waitForURL(/\/accueil$/);

    await page.goto(`${instance.baseUrl}/parametres?section=mises-a-jour`);
    await expect(page.getByTestId('update-current')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Mises à jour', exact: true })).toBeVisible();

    // Sans adresse publique : pas de lien d'agenda pour le téléphone, mais le fichier.
    await page.goto(`${instance.baseUrl}/agenda`);
    await page.getByRole('button', { name: 'Sur mon téléphone' }).click();
    const dialog = page.getByRole('dialog', { name: 'Mon agenda sur mon téléphone' });
    await expect(dialog.getByText('Pas de nouveau lien possible')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Créer mon lien' })).toHaveCount(0);
    await expect(dialog.getByRole('checkbox', { name: 'Afficher les initiales du patient' })).not.toBeChecked();
    await expect(dialog.getByText('Ce fichier ne se met pas à jour.')).toBeVisible();
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Télécharger mon agenda' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe('agenda-osteosoft.ics');
    expect(readFileSync(await file.path(), 'utf8')).toContain('BEGIN:VCALENDAR');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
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
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(page.getByText('Votre mot de passe est temporaire')).toHaveCount(0);

    // L'ancienne adresse de la rubrique ouvre l'onglet Cabinet ; aucun onglet Mises à jour.
    await page.goto(`${instance.baseUrl}/parametres?section=mises-a-jour`);
    await expect(page.getByRole('button', { name: /^Cabinet/, exact: true }).and(page.locator('[aria-current="page"]'))).toBeVisible();
    await page.goto(`${instance.baseUrl}/parametres?section=audit-logs`);
    await expect(page.getByRole('group', { name: 'Historique des actions' })).toBeVisible();
    await expect(page.getByTestId('update-current')).toHaveCount(0);
    await page.getByTestId('notifications').click();
    await expect(page.getByTestId('backup-notice')).toBeVisible();
    await expect(page.getByTestId('update-notice')).toHaveCount(0);
    await expect(page.getByText('Mises à jour', { exact: false })).toHaveCount(0);
  } finally {
    instance.stop();
  }
});

test('agenda sur le téléphone : lien créé avec le mot de passe, affiché une fois, puis supprimé', async ({ page }) => {
  // Ici plutôt que dans l'agenda : il faut une instance dont l'adresse publique est en HTTPS, et chaque
  // connexion à l'instance partagée compte dans sa limite (15 en 10 minutes).
  const instance = await startInstance({
    OSTEOSOFT_DEPLOYMENT: 'selfhosted', OSTEOSOFT_DATA_KEY: randomBytes(32).toString('base64'), OSTEOSOFT_PUBLIC_URL: 'https://agenda-test.example.fr'
  });
  try {
    const setup = await page.request.post(`${instance.baseUrl}/api/setup/office`, { headers: { 'x-setup-code': setupCode(instance) }, data: { name: 'Cabinet agenda', adminPassword: ADMIN_PASSWORD } });
    expect(setup.status()).toBe(201);
    await loginAs(page, instance.baseUrl, 'admin', ADMIN_PASSWORD);
    await page.waitForURL(/\/accueil$/);
    await page.goto(`${instance.baseUrl}/agenda`);
    await page.getByRole('button', { name: 'Sur mon téléphone' }).click();
    const dialog = page.getByRole('dialog', { name: 'Mon agenda sur mon téléphone' });
    await expect(dialog.getByText('Aucun lien pour l’instant.')).toBeVisible();

    await dialog.getByLabel('Votre mot de passe OsteoSoft').fill('Faux-2026!xyz');
    await dialog.getByRole('button', { name: 'Créer mon lien' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Mot de passe incorrect');
    await dialog.getByLabel('Votre mot de passe OsteoSoft').fill(ADMIN_PASSWORD);
    await dialog.getByRole('button', { name: 'Créer mon lien' }).click();
    const field = dialog.getByLabel('Votre lien, affiché une seule fois');
    await expect(field).toHaveValue(/^https:\/\/agenda-test\.example\.fr\/api\/calendar-feed\/osteo_cal_[0-9a-f]{64}\.ics$/);

    await expect(field).toBeFocused();

    // L'adresse répond sans session ; rouverte, la fenêtre ne la montre plus mais donne la dernière lecture.
    const path = new URL(await field.inputValue()).pathname;
    const calendar = await fetch(`${instance.baseUrl}${path}`);
    expect(calendar.status).toBe(200);
    expect(await calendar.text()).toContain('BEGIN:VCALENDAR');
    page.on('dialog', (question) => void question.accept());
    await dialog.getByRole('button', { name: 'Fermer' }).click();
    await page.getByRole('button', { name: 'Sur mon téléphone' }).click();
    await expect(dialog.getByText(/Dernière lecture\s*: \d{2}\/\d{2}\/\d{4}/)).toBeVisible();
    await expect(field).toHaveCount(0);

    await dialog.getByRole('button', { name: 'Supprimer le lien' }).click();
    await expect(dialog.getByText('Aucun lien pour l’instant.')).toBeVisible();
    expect((await fetch(`${instance.baseUrl}${path}`)).status).toBe(404);
  } finally {
    instance.stop();
  }
});

test('agenda sur le téléphone : sans adresse réglée, celle de la dernière connexion d\'un administrateur', async ({ page }) => {
  const instance = await startInstance({
    OSTEOSOFT_DEPLOYMENT: 'selfhosted', OSTEOSOFT_DATA_KEY: randomBytes(32).toString('base64'), OSTEOSOFT_PUBLIC_URL: '', TRUST_PROXY: 'true'
  });
  // Le proxy est simulé par son en-tête : l'adresse reste celle de l'instance, en https ou en http.
  const loginThroughProxy = async (proto: string): Promise<void> => {
    const response = await fetch(`${instance.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': proto },
      body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD })
    });
    expect(response.status).toBe(200);
  };
  try {
    const setup = await page.request.post(`${instance.baseUrl}/api/setup/office`, { headers: { 'x-setup-code': setupCode(instance) }, data: { name: 'Cabinet agenda', adminPassword: ADMIN_PASSWORD } });
    expect(setup.status()).toBe(201);
    await loginAs(page, instance.baseUrl, 'admin', ADMIN_PASSWORD);
    await page.waitForURL(/\/accueil$/);
    const dialog = page.getByRole('dialog', { name: 'Mon agenda sur mon téléphone' });
    const open = async (): Promise<void> => {
      await page.goto(`${instance.baseUrl}/agenda`);
      await page.getByRole('button', { name: 'Sur mon téléphone' }).click();
    };

    await open();
    await expect(dialog.getByText('Un administrateur doit se déconnecter, puis se reconnecter par l’adresse en https://.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Créer mon lien' })).toHaveCount(0);

    await loginThroughProxy('https');
    await open();
    await dialog.getByLabel('Votre mot de passe OsteoSoft').fill(ADMIN_PASSWORD);
    await dialog.getByRole('button', { name: 'Créer mon lien' }).click();
    await expect(dialog.getByLabel('Votre lien, affiché une seule fois')).toHaveValue(
      new RegExp(`^${instance.baseUrl.replace('http:', 'https:')}/api/calendar-feed/osteo_cal_[0-9a-f]{64}\\.ics$`)
    );

    // Revenu en http : plus de nouveau lien, mais l'ancien se voit et se supprime toujours.
    await loginThroughProxy('http');
    page.on('dialog', (question) => void question.accept());
    await open();
    await expect(dialog.getByText(/Lien actif depuis le/)).toBeVisible();
    await expect(dialog.getByText(/Pas de nouveau lien possible/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Supprimer le lien' }).click();
    await expect(dialog.getByText(/Lien actif depuis le/)).toHaveCount(0);
  } finally {
    instance.stop();
  }
});
