import { createRequire } from 'node:module';

import { test, expect, type Page } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

const JSZip = createRequire(__filename)('jszip');
const PASSPHRASE = 'phrase-de-passe-parcours-27';

// Parcours 27 : Parametres met la restauration chiffree en avant, et les trois formats
// (.osteobackup, .zip, .json) se restaurent depuis cet ecran sur le serveur qui les a crees.

async function login(page: Page, baseUrl: string) {
  await page.goto(`${baseUrl}/login`);
  await page.locator('#username').fill(ADMIN_USERNAME);
  await page.locator('#password').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await page.waitForURL('**/accueil');
}

for (const format of ['osteobackup', 'zip', 'json'] as const) {
  test(`parametres : restaurer un fichier .${format}`, async ({ page }) => {
    test.setTimeout(120_000);
    const instance = await startInstance();
    try {
      await createOffice(instance, 'Cabinet sauvegarde');
      await login(page, instance.baseUrl);
      const call = async (method: string, url: string, data?: unknown) => {
        const csrf = (await page.context().cookies()).find((cookie) => cookie.name === 'os_csrf')?.value ?? '';
        const response = await page.request.fetch(`${instance.baseUrl}${url}`, { method, headers: { 'x-csrf-token': csrf }, data });
        expect(response.ok(), `${method} ${url}`).toBe(true);
        return response;
      };
      const addPatient = (lastName: string) =>
        call('POST', '/api/patients', { sex: 'Femme', lastName, firstName: 'Lou', consentSigned: true });

      await addPatient('Avant');
      let buffer: Buffer;
      if (format === 'osteobackup') {
        buffer = await (await call('POST', '/api/data-management/backup/encrypted', { passphrase: PASSPHRASE })).body();
      } else {
        buffer = await (await call('GET', '/api/data-management/backup')).body();
        if (format === 'json') {
          const zip = await JSZip.loadAsync(buffer);
          const read = async (name: string) => JSON.parse(await zip.file(name).async('string'));
          buffer = Buffer.from(JSON.stringify({ manifest: await read('manifest.json'), data: await read('data.json'), meta: await read('meta.json') }));
        }
      }
      await addPatient('Apres');

      await page.goto(`${instance.baseUrl}/parametres?section=data-management&reglage=restauration`);
      const encrypted = page.locator('#encrypted-backup-file');
      const plain = page.locator('#backup-file');
      await expect(encrypted).toBeVisible();
      expect((await encrypted.boundingBox())!.y).toBeLessThan((await plain.boundingBox())!.y);

      page.on('dialog', (dialog) => void dialog.accept());
      const file = { name: `sauvegarde.${format}`, mimeType: 'application/octet-stream', buffer };
      if (format === 'osteobackup') {
        await encrypted.setInputFiles(file);
        await page.locator('#encrypted-restore-passphrase').fill(PASSPHRASE);
        await page.getByRole('button', { name: 'Restaurer la sauvegarde chiffrée' }).click();
      } else {
        await plain.setInputFiles(file);
        await page.getByRole('button', { name: 'Restaurer sans phrase de passe' }).click();
      }
      await expect(page.getByText(/^Restauration.* terminée/).first()).toBeVisible({ timeout: 30_000 });

      // Mot de passe temporaire a changer avant de relire les donnees.
      const temporary = (await page.getByRole('listitem').filter({ hasText: ADMIN_USERNAME }).locator('code').textContent())?.trim() ?? '';
      const { profile } = await (await call('GET', '/api/profile/me')).json();
      await call('PUT', '/api/profile/me', { ...profile, currentPassword: temporary, password: ADMIN_PASSWORD });

      // La base est revenue a l'etat de la sauvegarde : le patient ajoute ensuite a disparu.
      const patients = JSON.stringify(await (await call('GET', '/api/patients')).json());
      expect(patients).toMatch(/avant/i);
      expect(patients).not.toMatch(/apres/i);
    } finally {
      instance.stop();
    }
  });
}
