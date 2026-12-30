import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 18 : chacun compose sa page d'accueil (banque, souris, clavier, telephone) ; les 4 cases du haut ne bougent pas.

test.use({ timezoneId: 'Europe/Paris' });

test('accueil : ajouter, retirer et ranger les widgets', async ({ page }) => {
  test.setTimeout(120_000);
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des widgets');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');

    const columns = async () => page.locator('.dash-col').evaluateAll((all) => all.map((column) => [...column.querySelectorAll('article')].map((card) => card.getAttribute('aria-label'))));
    const customize = page.getByRole('button', { name: 'Personnaliser' });
    const save = page.getByRole('button', { name: 'Enregistrer' });
    const origin = [['Agenda du jour', 'Consultations par mois'], ['Paiements en attente', 'Répartition patients', 'Équipe & rétrocessions']];
    await expect(customize).toBeVisible();
    await expect.poll(columns).toEqual(origin);

    // Au clavier : le focus suit l'etiquette deplacee, et rien n'est garde apres Annuler.
    await customize.press('Enter');
    await expect(page.getByRole('heading', { name: 'Banque de widgets' })).toBeFocused();
    await expect(page.locator('.kpi-card')).toHaveCount(4);
    await page.getByRole('button', { name: 'Descendre Agenda du jour' }).press('Enter');
    await expect(page.getByRole('article', { name: 'Agenda du jour' })).toBeFocused();
    await expect.poll(async () => (await columns())[0]).toEqual(['Consultations par mois', 'Agenda du jour']);
    await page.getByRole('button', { name: 'Annuler' }).click();
    await expect.poll(columns).toEqual(origin);

    // Banque, retrait, puis glisser d'une colonne a l'autre.
    await customize.click();
    await page.getByRole('button', { name: 'Ajouter À recontacter' }).click();
    await page.getByRole('button', { name: 'Ajouter Motifs de consultation' }).click();
    await page.getByRole('button', { name: 'Retirer Équipe & rétrocessions' }).click();
    await expect(page.getByRole('button', { name: 'Ajouter Équipe & rétrocessions' })).toBeVisible();
    await page.getByRole('article', { name: 'Paiements en attente' }).dragTo(page.getByRole('article', { name: 'Agenda du jour' }), { targetPosition: { x: 60, y: 5 } });
    const mine = [['Paiements en attente', 'Agenda du jour', 'Consultations par mois'], ['Répartition patients', 'À recontacter', 'Motifs de consultation']];
    await expect.poll(columns).toEqual(mine);
    await save.click();
    await expect(customize).toBeFocused();
    await page.reload();
    await expect(customize).toBeVisible();
    await expect.poll(columns).toEqual(mine);
    await expect(page.getByRole('article', { name: 'Motifs de consultation' })).toContainText('Rien à afficher');

    // Telephone : tout tient, et la disposition d'origine revient.
    await page.setViewportSize({ width: 375, height: 812 });
    await customize.click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByRole('button', { name: 'Disposition d’origine' }).click();
    await save.click();
    await page.reload();
    await expect(customize).toBeVisible();
    await expect.poll(columns).toEqual(origin);
  } finally {
    instance.stop();
  }
});

test('accueil : une séance du 4 mai en attente de paiement est datée du 04/05, pas du 05/04', async ({ page }) => {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des dates');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');
    const headers = { 'x-csrf-token': (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const { patient } = await (await page.request.post(`${instance.baseUrl}/api/patients`, { headers, data: { sex: 'Femme', lastName: 'Attente', firstName: 'Alix', consentSigned: true } })).json();
    const created = await page.request.post(`${instance.baseUrl}/api/patients/${patient.id}/consultations`, {
      headers, data: { startedAt: '2026-05-04T09:00:00.000Z', title: 'Séance', practitioner: 'Praticien', reasonItems: [] }
    });
    expect(created.status(), await created.text()).toBe(201);
    await page.reload();
    await expect(page.locator('.payment-meta')).toContainText('04/05/2026');
  } finally {
    instance.stop();
  }
});
