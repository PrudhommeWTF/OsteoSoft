import { test, expect, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { DEMO_ADMIN_USERNAME, TEST_HOSTED } from '../server/test/helpers/deployment.mjs';
import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { REPO_ROOT, createOffice, setupCode, startInstance } from './helpers/instance';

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
  const instance = await startInstance();
  try {
    // Mode hébergé : seule une instance créée avec --demo accepte le générateur.
    if (TEST_HOSTED) await createOffice(instance, 'Cabinet Démo', { demo: true });
    const seed = spawnSync(process.execPath, [join(REPO_ROOT, 'server', 'scripts', 'seed-demo.mjs'), '--patients', '10'], {
      cwd: instance.dir,
      encoding: 'utf8',
      env: { ...instance.env, OSTEOSOFT_DEMO: '1' }
    });
    expect(seed.status, seed.stderr).toBe(0);
    const [, username, password] = seed.stdout.match(/identifiant : (\S+)\n\s+mot de passe : (\S+)/) ?? [];
    expect(username).toBe(DEMO_ADMIN_USERNAME);

    await page.goto(`${instance.baseUrl}/login`);
    const banner = page.getByTestId('demo-banner');
    await expect(banner).toHaveText(BANNER);
    await expect(banner.getByRole('button')).toHaveCount(0);

    await login(page, instance.baseUrl, username, password);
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
    await createOffice(instance, 'Cabinet réel');
    await page.goto(`${instance.baseUrl}/login`);
    await expect(page.locator('#username')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('demo-banner')).toHaveCount(0);
    await expect(page.getByTestId('demo-accounts')).toHaveCount(0);
    await login(page, instance.baseUrl, ADMIN_USERNAME, ADMIN_PASSWORD);
    await expect(page.getByText('Instance de démonstration')).toHaveCount(0);
  } finally {
    instance.stop();
  }
});

test('démo de l\'assistant : un clic sur un compte d\'exemple connecte, une instance normale n\'en montre pas', async ({ page }) => {
  test.skip(TEST_HOSTED, 'L\'offre hébergée ne montre jamais ces comptes.');
  const instance = await startInstance();
  try {
    const response = await page.request.post(`${instance.baseUrl}/api/setup/demo`, { data: {}, headers: { 'x-setup-code': setupCode(instance) } });
    expect(response.status(), await response.text()).toBe(201);
    await page.goto(`${instance.baseUrl}/login`);
    const accounts = page.getByTestId('demo-accounts').getByRole('button');
    await expect(accounts).toHaveCount(3);
    await accounts.filter({ hasText: 'claire.martin' }).click();
    await page.waitForURL(/\/accueil$/);
    expect((await (await page.request.get(`${instance.baseUrl}/api/profile/me`)).json()).profile.username).toBe('claire.martin');
  } finally {
    instance.stop();
  }
});
