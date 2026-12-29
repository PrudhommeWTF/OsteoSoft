import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 24 : l'agenda ne charge que les mois autour de la date affichee. On passe de mois en mois, on
// saute loin, et une panne de chargement ne se fait jamais passer pour un agenda vide.

test.use({ timezoneId: 'Europe/Paris' });

test('agenda : les rendez-vous suivent la periode affichee', async ({ page }) => {
  test.setTimeout(120_000);
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet de la periode');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');

    const csrf = (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '';
    const post = async (path: string, data: unknown) => {
      const response = await page.request.post(`${instance.baseUrl}${path}`, { data, headers: { 'x-csrf-token': csrf } });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    const { patient } = await post('/api/patients', { sex: 'Femme', lastName: 'Periodique', firstName: 'Alix', consentSigned: true });
    // Vers le 15 de chaque mois, jamais un week-end (masque par defaut) : il y a un an, ce mois-ci, et les cinq suivants.
    const now = new Date();
    const at = (months: number) => {
      const date = new Date(now.getFullYear(), now.getMonth() + months, 15, 10);
      while ([0, 6].includes(date.getDay())) date.setDate(date.getDate() + 1);
      return date;
    };
    const dayOf = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${date.getDate()}`;
    for (const months of [-12, 0, 1, 2, 3, 4, 5]) {
      await post('/api/appointments', { patientId: patient.id, startsAt: `${dayOf(at(months))}T10:00:00.000Z`, status: 'A confirmer', reason: `Mois ${months}` });
    }

    const notice = page.locator('.ag-period-notice');
    const chips = page.locator('.wc-month-event');
    await page.goto(`${instance.baseUrl}/agenda?vue=mois`);
    await expect(chips.first()).toBeVisible();

    // De mois en mois, chacun montre son rendez-vous.
    for (const months of [1, 2, 3, 4, 5]) {
      await page.getByRole('button', { name: 'Période suivante' }).click();
      await expect(page).toHaveURL(new RegExp(`date=${at(months).getFullYear()}-${String(at(months).getMonth() + 1).padStart(2, '0')}`));
      await expect(chips.first()).toBeVisible();
      await expect(notice).toHaveCount(0);
    }

    // Lien direct vers une date lointaine.
    await page.goto(`${instance.baseUrl}/agenda?vue=jour&date=${dayOf(at(-12))}`);
    await expect(page.locator('.wc-day-slot-booked')).toHaveCount(1);
    await expect(notice).toHaveCount(0);

    // Panne : l'ecran le dit, et « Reessayer » affiche le rendez-vous.
    await page.route('**/api/dashboard*', (route) => (route.request().url().includes(`from=${dayOf(at(-13)).slice(0, 4)}`) ? route.abort() : route.continue()));
    await page.goto(`${instance.baseUrl}/agenda?vue=jour&date=${dayOf(at(-12))}`);
    await expect(notice).toContainText('n\'ont pas pu être chargés');
    await page.unroute('**/api/dashboard*');
    await notice.getByRole('button', { name: 'Réessayer' }).click();
    await expect(page.locator('.wc-day-slot-booked')).toHaveCount(1);
    await expect(notice).toHaveCount(0);
  } finally {
    await instance.stop();
  }
});
