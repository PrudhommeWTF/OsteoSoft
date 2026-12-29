import { test, expect, request as playwrightRequest } from '@playwright/test';
import * as OTPAuth from 'otpauth';

import { ADMIN_PASSWORD, skipWhenHosted } from './helpers/app';
import { setupCode, startInstance } from './helpers/instance';

// Parcours 10 : une installation neuve reprend la sauvegarde chiffrée d'une autre installation
// (autre clé de chiffrement) dès l'écran d'installation, puis on s'y connecte avec le mot de passe
// temporaire et le second facteur d'origine.

const PASSPHRASE = 'phrase-de-passe-parcours-10';
const totp = (secret: string, steps = 0) =>
  new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate({ timestamp: Date.now() + steps * 30_000 });

test('nouvelle instance → restauration d\'une sauvegarde chiffrée → connexion', async ({ page }) => {
  skipWhenHosted('navigateur-assistant-restauration');
  const source = await startInstance();
  const target = await startInstance();
  try {
    // Installation d'origine : un patient, la double authentification, une sauvegarde chiffrée.
    const api = await playwrightRequest.newContext({ baseURL: source.baseUrl });
    expect((await api.post('/api/setup/office', { headers: { 'x-setup-code': setupCode(source) }, data: { name: 'Cabinet du Parcours', adminPassword: ADMIN_PASSWORD } })).status()).toBe(201);
    expect((await api.post('/api/auth/login', { data: { username: 'admin', password: ADMIN_PASSWORD } })).status()).toBe(200);
    const headers = { 'x-csrf-token': (await api.storageState()).cookies.find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    expect((await api.post('/api/patients', { headers, data: { sex: 'Femme', lastName: 'Restauree', firstName: 'Lou', consentSigned: true } })).status()).toBe(201);
    const start = await (await api.post('/api/profile/mfa/totp/start', { headers, data: { password: ADMIN_PASSWORD } })).json();
    expect((await api.post('/api/profile/mfa/totp/confirm', { headers, data: { code: totp(start.secret) } })).status()).toBe(200);
    const backup = await api.post('/api/data-management/backup/encrypted', { headers, data: { passphrase: PASSPHRASE } });
    expect(backup.status()).toBe(200);
    const archive = await backup.body();
    await api.dispose();

    // Installation neuve : restauration depuis l'écran d'installation.
    await page.goto(`${target.baseUrl}/`);
    await page.waitForURL(/\/installation$/);
    // Code d'installation : refusé s'il est faux, accepté en minuscules et sans tirets.
    await page.locator('#setup-code').fill('AAAA-AAAA-AAAA');
    await page.getByRole('button', { name: 'Continuer' }).click();
    await expect(page.getByRole('alert')).toContainText('Code d\'installation incorrect');
    await page.locator('#setup-code').fill(setupCode(target).toLowerCase().replaceAll('-', ''));
    await page.getByRole('button', { name: 'Continuer' }).click();
    await page.getByRole('button', { name: /Restaurer/ }).first().click();
    await page.locator('#setup-restore-file').setInputFiles({ name: 'cabinet.osteobackup', mimeType: 'application/octet-stream', buffer: archive });
    await page.locator('#setup-restore-passphrase').fill(PASSPHRASE);
    await page.getByRole('button', { name: 'Restaurer le cabinet' }).click();
    await expect(page.getByRole('heading', { name: 'Sauvegarde restaurée' })).toBeVisible();
    const temporary = (await page.getByRole('row', { name: /admin/ }).locator('code').textContent())?.trim() ?? '';
    expect(temporary).not.toBe('');
    await page.getByRole('button', { name: 'Aller à la connexion' }).click();
    await page.waitForURL(/\/login$/);

    // Connexion : mot de passe temporaire, code de l'application d'origine, nouveau mot de passe.
    await page.locator('#username').fill('admin');
    await page.locator('#password').fill(temporary);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.locator('#mfa-code').fill(totp(start.secret, 1));
    await page.getByRole('button', { name: 'Valider' }).click();
    await page.waitForURL(/\/mon-profil/);
    await page.locator('#profile-current-password').fill(temporary);
    await page.locator('#profile-password').fill(ADMIN_PASSWORD);
    await page.locator('#profile-password-confirmation').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(page.getByText('Votre mot de passe est temporaire')).toHaveCount(0);

    // Les données restaurées se lisent avec la clé de la nouvelle installation.
    await page.goto(`${target.baseUrl}/patients`);
    await expect(page.getByText(/Restauree/i).first()).toBeVisible();
  } finally {
    source.stop();
    target.stop();
  }
});
