import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 26 : le rappel de sauvegarde s'affiche sur l'accueil de l'administrateur, mene a la
// sauvegarde, disparait une fois celle-ci faite, puis revient au bout du delai regle (un mois).

test('accueil : le rappel de sauvegarde disparait apres la sauvegarde et revient un mois plus tard', async ({ page }) => {
  test.setTimeout(120_000);
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet du rappel');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');

    const reminder = page.getByTestId('backup-reminder');
    await expect(reminder).toContainText('aucune sauvegarde');

    await reminder.getByRole('link', { name: 'Faire une sauvegarde' }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Télécharger la sauvegarde' }).click();
    expect((await download).suggestedFilename()).toMatch(/\.zip$/);
    await expect(page.getByText('Sauvegarde téléchargée.')).toBeVisible();

    const openHome = async () => {
      await page.goto(`${instance.baseUrl}/accueil`);
      await expect(page.getByRole('button', { name: 'Personnaliser' })).toBeVisible();
    };
    await openHome();
    await expect(reminder).toHaveCount(0);

    // L'horloge du navigateur avance : 29 jours, rien ; 31 jours, le rappel revient.
    const day = 86_400_000;
    const now = Date.now();
    await page.clock.setSystemTime(now + 29 * day);
    await openHome();
    await expect(reminder).toHaveCount(0);
    await page.clock.setSystemTime(now + 31 * day);
    await openHome();
    await expect(reminder).toContainText('cela fait 31 jours');
  } finally {
    instance.stop();
  }
});
