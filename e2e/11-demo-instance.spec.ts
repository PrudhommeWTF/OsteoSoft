import { test, expect, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

import { ADMIN_PASSWORD } from './helpers/app';
import { REPO_ROOT, startInstance } from './helpers/instance';

// Parcours 11 : le bandeau « Instance de démonstration » est affiché sur une démo, à chaque écran,
// connexion comprise, sans bouton pour le fermer ; il est absent d'une instance normale.

const BANNER = 'Instance de démonstration – données fictives, ne saisissez aucune donnée réelle';

async function login(page: Page, baseUrl: string, username: string, password: string): Promise<void> {
  await page.goto(`${baseUrl}/login`);
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await page.waitForURL(/\/accueil$/);
}

test('démo générée : bandeau permanent, sur la connexion et dans l\'application', async ({ page }) => {
  const dataKey = randomBytes(32).toString('base64');
  const instance = await startInstance({ OSTEOSOFT_DATA_KEY: dataKey });
  try {
    const seed = spawnSync(process.execPath, [join(REPO_ROOT, 'server', 'scripts', 'seed-demo.mjs'), '--patients', '10'], {
      cwd: instance.dir,
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'development', OSTEOSOFT_DATA_KEY: dataKey, OSTEOSOFT_DEMO: '1' }
    });
    expect(seed.status, seed.stderr).toBe(0);
    const password = seed.stdout.match(/identifiant : admin\n\s+mot de passe : (\S+)/)?.[1] ?? '';

    await page.goto(`${instance.baseUrl}/login`);
    const banner = page.getByTestId('demo-banner');
    await expect(banner).toHaveText(BANNER);
    await expect(banner.getByRole('button')).toHaveCount(0);

    await login(page, instance.baseUrl, 'admin', password);
    await expect(banner).toBeVisible();
    await page.goto(`${instance.baseUrl}/patients`);
    await expect(banner).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(banner).toBeVisible();
    // Le bandeau ne cache rien : il occupe sa propre bande en haut de l'écran.
    const box = await banner.boundingBox();
    expect(box?.y).toBe(0);
  } finally {
    instance.stop();
  }
});

test('instance normale : aucun bandeau', async ({ page }) => {
  const instance = await startInstance();
  try {
    const setup = await page.request.post(`${instance.baseUrl}/api/setup/office`, { data: { name: 'Cabinet réel', adminPassword: ADMIN_PASSWORD } });
    expect(setup.status()).toBe(201);
    await page.goto(`${instance.baseUrl}/login`);
    await expect(page.locator('#username')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('demo-banner')).toHaveCount(0);
    await login(page, instance.baseUrl, 'admin', ADMIN_PASSWORD);
    await expect(page.getByText('Instance de démonstration')).toHaveCount(0);
  } finally {
    instance.stop();
  }
});
