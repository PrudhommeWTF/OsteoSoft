import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 23 : creer un compte demande un profil d'acces, puis au moins un cabinet quand il y en a
// plusieurs. Une fiche patient va dans le cabinet actif. Sur sa propre instance.

test.use({ actionTimeout: 8_000 });

test('un nouveau compte a un profil choisi et un cabinet', async ({ page }) => {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet Nord');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');
    const headers = { 'x-csrf-token': (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    expect((await page.request.post(`${instance.baseUrl}/api/offices`, { data: { name: 'Cabinet Sud' }, headers })).ok()).toBe(true);

    await page.goto(`${instance.baseUrl}/parametres?section=user-management`);
    await page.getByRole('button', { name: 'Ajouter un utilisateur' }).click();
    const modal = page.locator('.settings-user-modal');
    await modal.locator('#user-username').fill('nadia');
    await modal.locator('input[formcontrolname="password"]').fill('Remplacante-2026!x');
    await modal.locator('input[formcontrolname="confirmPassword"]').fill('Remplacante-2026!x');
    const save = modal.locator('.settings-user-modal-footer button').last();

    // Aucun profil par defaut : l'onglet des droits s'ouvre.
    await save.click();
    const profile = modal.getByLabel('Profil d\'accès', { exact: true });
    await expect(profile).toHaveValue('');
    await profile.selectOption({ label: 'Secrétariat' });

    // Deux cabinets : il faut en choisir un.
    await save.click();
    await expect(modal.getByText('Choisissez au moins un cabinet pour ce compte.')).toBeVisible();
    await modal.getByLabel('Cabinet Sud').check();
    await save.click();
    await expect(modal).toHaveCount(0);

    const users = (await (await page.request.get(`${instance.baseUrl}/api/users`)).json()).users;
    const offices = (await (await page.request.get(`${instance.baseUrl}/api/offices`)).json()).offices;
    const nadia = users.find((user: { username: string }) => user.username === 'nadia');
    expect(nadia.profileId).toBe('secretariat');
    expect(nadia.officeIds).toEqual([offices.find((office: { name: string }) => office.name === 'Cabinet Sud').id]);
  } finally {
    instance.stop();
  }
});
