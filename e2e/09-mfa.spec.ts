import { test, expect, type Page } from '@playwright/test';
import * as OTPAuth from 'otpauth';

import { ADMIN_PASSWORD } from './helpers/app';
import { startInstance } from './helpers/instance';

// Parcours 9 : double authentification sur une instance isolée (localhost = contexte sécurisé,
// les passkeys y fonctionnent). La passkey est simulée par l'authentificateur virtuel de Chrome.

const totp = (secret: string, steps = 0) =>
  new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate({ timestamp: Date.now() + steps * 30_000 });

async function loginWithPassword(page: Page, base: string, username: string, password: string) {
  await page.context().clearCookies();
  await page.goto(`${base}/login`);
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Se connecter' }).click();
}

test('application et passkey : activation dans le profil, puis connexion avec chacune', async ({ page }) => {
  const instance = await startInstance();
  try {
    const base = instance.baseUrl;
    expect((await page.request.post(`${base}/api/setup/office`, { data: { name: 'Cabinet E2E', adminPassword: ADMIN_PASSWORD } })).status()).toBe(201);

    // Sans second facteur : connexion comme avant.
    await loginWithPassword(page, base, 'admin', ADMIN_PASSWORD);
    await page.waitForURL(/\/accueil$/);

    // Application d'authentification.
    await page.goto(`${base}/mon-profil?rubrique=securite`);
    await page.locator('#mfa-confirm-password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Configurer une application' }).click();
    await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible();
    const secret = (await page.locator('code.user-select-all').textContent())?.trim() ?? '';
    await page.locator('#mfa-totp-code').fill(totp(secret));
    await page.getByRole('button', { name: 'Activer' }).click();
    const codes = page.getByRole('alert').filter({ hasText: 'Vos codes de secours' });
    await expect(codes.locator('li')).toHaveCount(10);
    await codes.getByRole('button', { name: 'J’ai rangé mes codes' }).click();
    await expect(page.getByText('Application d’authentification : active')).toBeVisible();

    // Passkey, avec un authentificateur virtuel.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true }
    });
    await page.locator('#mfa-confirm-password').fill(ADMIN_PASSWORD);
    await page.locator('#mfa-passkey-name').fill('Ordinateur du cabinet');
    await page.getByRole('button', { name: 'Ajouter une passkey' }).click();
    await expect(page.getByText('Passkey : Ordinateur du cabinet')).toBeVisible();

    // Connexion : mot de passe, puis passkey.
    await loginWithPassword(page, base, 'admin', ADMIN_PASSWORD);
    await expect(page.locator('#mfa-code')).toBeVisible();
    await page.getByRole('button', { name: 'Utiliser une passkey' }).click();
    await page.waitForURL(/\/accueil$/);

    // Connexion : mot de passe, puis code de l'application ; un mauvais code est refusé.
    await loginWithPassword(page, base, 'admin', ADMIN_PASSWORD);
    await page.locator('#mfa-code').fill('000000');
    await page.getByRole('button', { name: 'Valider' }).click();
    await expect(page.getByRole('alert')).toContainText('Code incorrect');
    await page.locator('#mfa-code').fill(totp(secret, 1));
    await page.getByRole('button', { name: 'Valider' }).click();
    await page.waitForURL(/\/accueil$/);
  } finally {
    instance.stop();
  }
});

test('politique « obligatoire » : activation imposée à la connexion', async ({ page }) => {
  const instance = await startInstance();
  try {
    const base = instance.baseUrl;
    expect((await page.request.post(`${base}/api/setup/office`, { data: { name: 'Cabinet E2E', adminPassword: ADMIN_PASSWORD } })).status()).toBe(201);
    expect((await page.request.post(`${base}/api/auth/login`, { data: { username: 'admin', password: ADMIN_PASSWORD } })).status()).toBe(200);
    const csrf = (await page.context().cookies(base)).find((c) => c.name === 'os_csrf')?.value ?? '';
    await page.goto(`${base}/parametres?section=user-management`);
    await page.locator('#mfa-policy').selectOption('required');
    await expect(page.getByText('Réglage enregistré.')).toBeVisible();
    expect((await (await page.request.get(`${base}/api/settings/mfa-policy`, { headers: { 'x-csrf-token': csrf } })).json()).policy).toBe('required');

    await loginWithPassword(page, base, 'admin', ADMIN_PASSWORD);
    await expect(page.getByText('Votre cabinet demande une double authentification')).toBeVisible();
    await page.getByRole('button', { name: 'Configurer une application' }).click();
    const secret = (await page.locator('code.user-select-all').textContent())?.trim() ?? '';
    await page.locator('#mfa-totp-code').fill(totp(secret));
    await page.getByRole('button', { name: 'Activer' }).click();
    await page.getByRole('button', { name: 'J’ai rangé mes codes' }).click();
    await page.waitForURL(/\/accueil$/);
  } finally {
    instance.stop();
  }
});
