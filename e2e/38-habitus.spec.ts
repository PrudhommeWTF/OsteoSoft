import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 38 : le travail et le sport du patient se lisent dans le bloc « Habitus » de sa fiche, sous
// « Coordonnées », et non plus dans une étiquette à côté du nom.

test('fiche patient : travail et sport dans le bloc Habitus', async ({ page }) => {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des habitus');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');

    const headers = { 'x-csrf-token': (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const response = await page.request.post(`${instance.baseUrl}/api/patients`, {
      data: {
        sex: 'Femme', lastName: 'Fictive', firstName: 'Alix', birthDate: '1980-02-03', consentSigned: true,
        mobilePhone: '06 00 00 00 01', occupationOrSchool: 'Infirmière', hobbies: 'Natation, course à pied'
      },
      headers
    });
    expect(response.status(), await response.text()).toBe(201);
    const { patient } = await response.json();

    await page.goto(`${instance.baseUrl}/patients/${patient.id}`);
    const habitus = page.getByTestId('habitus');
    await expect(habitus).toContainText('Infirmière');
    await expect(habitus).toContainText('Natation, course à pied');
    await expect(page.locator('.pd-summary-card')).not.toContainText('Infirmière');
    await expect(page.locator('.pd-sidebar .pd-card-header').nth(1)).toHaveText('Habitus');
    if (process.env['CAPTURE']) await page.screenshot({ path: process.env['CAPTURE'] });

    // Vider les deux champs dans « Modifier la fiche » laisse un bloc vide, sans ligne orpheline.
    await page.getByRole('button', { name: /^Modifier( la fiche)?$/ }).first().click();
    await page.locator('#edit-occupation').fill('');
    await page.locator('#edit-hobbies').fill('');
    await page.getByRole('button', { name: /^Enregistrer/ }).first().click();
    await expect(habitus).toContainText('Aucun habitus renseigné');
    await expect(habitus.locator('.pd-info-row')).toHaveCount(0);
  } finally {
    instance.stop();
  }
});
