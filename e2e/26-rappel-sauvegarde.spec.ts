import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 26 : le rappel de sauvegarde s'affiche sur l'accueil et dans la cloche de l'administrateur, mene a la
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

    // La cloche porte le meme rappel et mene au meme endroit.
    const bell = page.getByTestId('notifications');
    await bell.click();
    await page.getByTestId('backup-notice').press('Escape');
    await expect(page.getByTestId('backup-notice')).toHaveCount(0);
    await expect(bell).toBeFocused();
    await bell.press('Enter');
    await page.getByTestId('backup-notice').click();
    await expect(page).toHaveURL(/reglage=sauvegarde/);
    // La sauvegarde chiffree passe en premier ; l'autre annonce sa limite et n'arrete pas le rappel.
    await expect(page.getByTestId('encrypted-backup')).toContainText('Phrase de passe perdue, sauvegarde perdue');
    await expect(page.getByTestId('plain-backup-limits')).toContainText('Restaurable uniquement sur le serveur actuel');
    const plain = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Télécharger sans phrase de passe' }).click();
    expect((await plain).suggestedFilename()).toMatch(/\.zip$/);
    await expect(page.getByText('Elle ne se restaure que sur le serveur actuel.')).toBeVisible();
    await expect(bell).toBeVisible();
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
    await page.getByLabel('Phrase de passe (au moins 12').first().fill('phrase-de-passe-longue');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Télécharger une sauvegarde chiffrée' }).click();
    expect((await download).suggestedFilename()).toMatch(/\.osteobackup$/);
    await expect(page.getByText('Sauvegarde chiffrée téléchargée.')).toBeVisible();
    await expect(bell).toHaveCount(0);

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

    // Le delai suit le reglage : 31 jours ne suffisent plus avec trois mois, 8 jours suffisent avec une semaine.
    const setFrequency = async (frequency: string) => {
      await page.goto(`${instance.baseUrl}/parametres?section=data-management&reglage=rappel`);
      await page.getByLabel('Fréquence de rappel').selectOption(frequency);
      await page.getByRole('button', { name: 'Enregistrer le rappel' }).click();
      await expect(page.getByText('Rappel de sauvegarde enregistré.')).toBeVisible();
      await openHome();
    };
    await setFrequency('Tous les 3 mois');
    await expect(reminder).toHaveCount(0);
    await page.clock.setSystemTime(now + 8 * day);
    await openHome();
    await expect(reminder).toHaveCount(0);
    await setFrequency('Toutes les semaines');
    await expect(reminder).toContainText('cela fait 8 jours');
    await expect(bell).toHaveAttribute('aria-label', /cela fait 8 jours/);
  } finally {
    instance.stop();
  }
});
