import path from 'node:path';
import { _electron } from 'playwright-core';

export const ADMIN_PASSWORD = 'Str0ng!Passw0rd';

/** @param {{ executable?: string, userDir?: string, env?: Record<string, string> }} options */
export async function launch({ executable, userDir, env = {} }) {
  // En conteneur, Chromium refuse le compte root sans cette option.
  const args = process.platform === 'linux' ? ['--no-sandbox'] : [];
  const app = await _electron.launch({
    executablePath: executable,
    args: executable ? args : [...args, path.resolve(import.meta.dirname, '..')],
    env: { ...process.env, ...(userDir ? { OSTEOSOFT_DESKTOP_USER_DIR: userDir } : {}), ...env },
    timeout: 60_000
  });
  const page = await app.firstWindow({ timeout: 60_000 });
  await page.waitForURL(/\/(installation|login|accueil)/, { timeout: 60_000 });
  return { app, page };
}

export async function installOffice(/** @type {import('playwright-core').Page} */ page) {
  await page.waitForFunction(() => /** @type {HTMLInputElement} */ (document.querySelector('#setup-code'))?.value.length === 14);
  await page.getByRole('button', { name: 'Continuer' }).click();
  await page.getByRole('button', { name: 'Nouveau cabinet' }).click();
  await page.locator('#setup-name').fill('Cabinet d\'essai');
  await page.locator('#setup-admin-password').fill(ADMIN_PASSWORD);
  await page.locator('#setup-admin-password-confirmation').fill(ADMIN_PASSWORD);
  for (let i = 0; i < 5; i += 1) await page.getByRole('button', { name: 'Suivant' }).click();
  await page.getByRole('button', { name: 'Terminer l\'installation' }).click();
  await page.waitForURL('**/login');
}

export async function login(/** @type {import('playwright-core').Page} */ page) {
  await page.locator('#username').fill('admin');
  await page.locator('#password').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await page.waitForURL('**/accueil');
}
