import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 30 : sur la fiche patient, les consultations vont de la plus recente a la plus ancienne et
// le carre de date montre le jour, le mois et l'annee. Patient invente, sur sa propre instance.

test.use({ timezoneId: 'Europe/Paris' });

test('fiche patient : consultations recentes en premier, annee visible', async ({ page }) => {
  test.setTimeout(90_000);
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des Tilleuls');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');
    const headers = { 'x-csrf-token': (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const { patient } = await (await page.request.post(`${instance.baseUrl}/api/patients`, {
      headers, data: { sex: 'Femme', lastName: 'Exemple', firstName: 'Camille', consentSigned: true }
    })).json();

    const year = new Date().getFullYear();
    // Saisies dans le desordre, dont deux le meme jour et deux a la meme heure.
    for (const [startedAt, title] of [
      [`${year - 1}-03-21T09:00:00.000Z`, 'Matin'],
      [`${year - 3}-07-05T09:00:00.000Z`, 'Ancienne'],
      [`${year - 1}-03-21T15:00:00.000Z`, 'Soir A'],
      [`${year - 1}-03-21T15:00:00.000Z`, 'Soir B'],
      [`${year - 13}-05-12T09:00:00.000Z`, 'Tres ancienne'],
      [`${year - 2}-10-02T09:00:00.000Z`, 'Milieu']
    ]) {
      const created = await page.request.post(`${instance.baseUrl}/api/patients/${patient.id}/consultations`, {
        headers, data: { startedAt, title, practitioner: 'Praticien', reasonItems: [] }
      });
      expect(created.status(), await created.text()).toBe(201);
    }

    await page.goto(`${instance.baseUrl}/patients/${patient.id}`);
    // Trois ans et plus : repliees sous leur annee, en bas de la liste.
    await expect(page.locator('.pd-consult-title')).toHaveText(['Soir B', 'Soir A', 'Matin', 'Milieu']);
    if (process.env['CAPTURE']) await page.screenshot({ path: process.env['CAPTURE'].replace('.png', '-replie.png') });
    await page.getByRole('button', { name: String(year - 3) }).click();
    await page.getByRole('button', { name: String(year - 13) }).click();
    const titles = page.locator('.pd-consult-title');
    await expect(titles).toHaveText(['Soir B', 'Soir A', 'Matin', 'Milieu', 'Ancienne', 'Tres ancienne']);
    const blocks = page.locator('.pd-consult-date-block');
    await expect(blocks.first().locator('span')).toHaveText(['21', 'mars', String(year - 1)]);
    await expect(blocks.last().locator('span')).toHaveText(['12', 'mai', String(year - 13)]);
    if (process.env['CAPTURE']) await page.screenshot({ path: process.env['CAPTURE'], fullPage: true });

    // Sur telephone, l'annee tient dans le carre.
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await blocks.first().evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (process.env['CAPTURE']) await page.locator('.pd-consult-list').screenshot({ path: process.env['CAPTURE'].replace('.png', '-tel.png') });

    // Dernière visite un 4 mars : jour et mois dans le bon ordre, pas le 3 avril.
    const { patient: other } = await (await page.request.post(`${instance.baseUrl}/api/patients`, {
      headers, data: { sex: 'Femme', lastName: 'Exemple', firstName: 'Sacha', consentSigned: true }
    })).json();
    await page.request.post(`${instance.baseUrl}/api/patients/${other.id}/consultations`, {
      headers, data: { startedAt: `${year - 1}-03-04T09:00:00.000Z`, title: 'Mars', practitioner: 'Praticien', reasonItems: [] }
    });
    await page.goto(`${instance.baseUrl}/patients/${other.id}`);
    await expect(page.locator('.pd-stat', { hasText: 'Dernière visite' })).toContainText(`04/03/${year - 1}`);
  } finally {
    instance.stop();
  }
});
