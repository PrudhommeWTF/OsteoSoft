import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 25 : la seance est enregistree mais la reponse se perd (wifi coupe). La personne corrige et
// reessaie : une seule seance, avec la derniere saisie.

test('seance : reessayer apres une reponse perdue ne cree pas de doublon', async ({ page }) => {
  test.setTimeout(120_000);
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet du reessai');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');
    const csrf = (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '';
    const { patient } = await (await page.request.post(`${instance.baseUrl}/api/patients`, {
      data: { sex: 'Femme', lastName: 'Reessai', firstName: 'Alix', consentSigned: true }, headers: { 'x-csrf-token': csrf }
    })).json();

    await page.goto(`${instance.baseUrl}/patients/${patient.id}/consultations/nouvelle`);
    await page.locator('.cw-title-input').fill('Premiere saisie');
    // Le serveur recoit et enregistre, puis la connexion tombe.
    const url = `**/api/patients/${patient.id}/consultations`;
    await page.route(url, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      expect((await route.fetch()).status()).toBe(201);
      return route.abort();
    });
    await page.getByRole('button', { name: 'Enregistrer et fermer' }).click();
    await expect(page.getByText('La consultation n\'a pas pu être enregistrée.')).toBeVisible();
    await page.unroute(url);

    await page.locator('.cw-title-input').fill('Saisie corrigee');
    await page.getByRole('button', { name: 'Enregistrer et fermer' }).click();
    await expect(page).toHaveURL(/\/patients\/\d+$/);
    await expect(page.locator('.pd-consult-card')).toHaveCount(1);
    await expect(page.locator('.pd-consult-card')).toContainText('Saisie corrigee');
  } finally {
    await instance.stop();
  }
});
