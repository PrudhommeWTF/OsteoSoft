import { test, expect } from '@playwright/test';
import { join } from 'node:path';

import { ADMIN_PASSWORD } from './helpers/app';
import { REPO_ROOT, linkTokenFrom, startInstance } from './helpers/instance';

// Parcours 8 : « mot de passe oublié » de bout en bout, sur une instance isolée dont la boîte
// d'envoi de l'administrateur est branchée sur un faux serveur SMTP local.

const NEW_PASSWORD = 'N0uveau!MotDePasse';

test('mot de passe oublié : demande, e-mail, nouveau mot de passe, connexion', async ({ page }) => {
  const { createFakeSmtp } = await import(join(REPO_ROOT, 'server', 'test', 'helpers', 'fake-smtp.mjs'));
  const fake = createFakeSmtp();
  const smtpPort: number = await fake.listen();
  const instance = await startInstance({ OSTEOSOFT_SMTP_ALLOW_INSECURE: '1' });
  try {
    const base = instance.baseUrl;
    expect((await page.request.post(`${base}/api/setup/office`, { data: { name: 'Cabinet E2E', adminPassword: ADMIN_PASSWORD } })).status()).toBe(201);
    expect((await page.request.post(`${base}/api/auth/login`, { data: { username: 'admin', password: ADMIN_PASSWORD } })).status()).toBe(200);
    const csrf = (await page.context().cookies(base)).find((c) => c.name === 'os_csrf')?.value ?? '';
    const headers = { 'x-csrf-token': csrf };
    const smtp = await page.request.put(`${base}/api/integrations/smtp`, {
      headers,
      data: { host: '127.0.0.1', port: smtpPort, security: 'none', username: 'cabinet@exemple.fr', password: 'bon-mot-de-passe', email: 'cabinet@exemple.fr', displayName: 'Cabinet' }
    });
    expect(smtp.status()).toBe(200);
    const profile = await (await page.request.get(`${base}/api/profile/me`)).json();
    const saved = await page.request.put(`${base}/api/profile/me`, { headers, data: { ...(profile.profile ?? profile), email: 'admin@exemple.fr', password: '', currentPassword: ADMIN_PASSWORD } });
    expect(saved.status()).toBe(204);
    await page.context().clearCookies();

    // Écran de connexion : le lien apparaît, la demande donne la réponse habituelle.
    await page.goto(`${base}/login`);
    await page.getByRole('link', { name: 'Mot de passe oublié ?' }).click();
    await page.waitForURL(/\/mot-de-passe-oublie$/);
    await page.locator('#identifier').fill('admin');
    await page.getByRole('button', { name: 'Recevoir un lien' }).click();
    await expect(page.getByText('Si un compte correspond', { exact: false })).toBeVisible();

    await expect.poll(() => fake.state.messages.length, { timeout: 10_000 }).toBe(1);
    expect(fake.state.recipients).toEqual(['admin@exemple.fr']);
    const token = linkTokenFrom(fake.state.messages[0]);
    expect(token.length).toBeGreaterThanOrEqual(43);

    // Lien de l'e-mail : le jeton disparaît aussitôt de la barre d'adresse.
    await page.goto(`${base}/mot-de-passe#jeton=${token}`);
    await expect(page.getByRole('heading', { name: 'Choisissez un nouveau mot de passe' })).toBeVisible();
    await expect.poll(() => new URL(page.url()).hash).toBe('');
    await page.locator('#new-password').fill(NEW_PASSWORD);
    await page.locator('#new-password-confirmation').fill(NEW_PASSWORD);
    await page.getByRole('button', { name: 'Enregistrer le mot de passe' }).click();
    await expect(page.getByText('Votre mot de passe est enregistré')).toBeVisible();

    // E-mail de confirmation, puis connexion avec le nouveau mot de passe.
    await expect.poll(() => fake.state.messages.length, { timeout: 10_000 }).toBe(2);
    await page.getByRole('link', { name: 'Se connecter' }).click();
    await page.locator('#username').fill('admin');
    await page.locator('#password').fill(NEW_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL(/\/accueil$/);

    // Seul administrateur actif : conseil d'en ajouter un second, masquable durablement.
    await page.goto(`${base}/parametres`);
    const hint = page.getByRole('note').filter({ hasText: 'qu’un seul administrateur' });
    await expect(hint).toBeVisible();
    await hint.getByRole('button', { name: 'Masquer ce conseil' }).click();
    await expect(hint).toBeHidden();
    await page.reload();
    await expect(page.getByRole('heading').first()).toBeVisible();
    await expect(hint).toBeHidden();

    // Le même lien ne sert pas deux fois.
    await page.goto(`${base}/mot-de-passe#jeton=${token}`);
    await page.locator('#new-password').fill(ADMIN_PASSWORD);
    await page.locator('#new-password-confirmation').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Enregistrer le mot de passe' }).click();
    await expect(page.getByRole('alert')).toContainText('plus valable');
  } finally {
    instance.stop();
    fake.close();
  }
});
