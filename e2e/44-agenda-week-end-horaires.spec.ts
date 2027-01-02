import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 44 : samedi et dimanche suivent les horaires du cabinet, sans reglage a activer sur le compte.
// Un rendez-vous note un jour ferme reste visible.

test.use({ timezoneId: 'Europe/Paris' });

test('agenda : le week-end suit les horaires du cabinet', async ({ page }) => {
  test.setTimeout(120_000);
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet du samedi');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');

    const csrf = (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '';
    const call = async (method: 'post' | 'put', path: string, data: unknown) => {
      const response = await page.request[method](`${instance.baseUrl}${path}`, { data, headers: { 'x-csrf-token': csrf } });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    const { offices } = await (await page.request.get(`${instance.baseUrl}/api/offices`)).json();
    const openOn = (days: string[]) => call('put', `/api/offices/${offices[0].id}`, {
      ...offices[0],
      openingHours: Object.fromEntries(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
        .map((day) => [day, days.includes(day) ? [{ start: '09:00', end: '18:00' }] : []]))
    });
    // Semaine du lundi 8 au dimanche 14 mars 2027, et vue 3 jours a partir du vendredi 12.
    const expectDays = async (week: number, threeDays: number, month: string[], label: string) => {
      await page.goto(`${instance.baseUrl}/agenda?vue=semaine&date=2027-03-10`);
      await expect(page.locator('.wc-day-head'), label).toHaveCount(week);
      await page.screenshot({ path: test.info().outputPath(`${label}-semaine.png`) });
      await page.goto(`${instance.baseUrl}/agenda?vue=3-jours&date=2027-03-12`);
      await expect(page.locator('.wc-day-head'), label).toHaveCount(threeDays);
      await page.screenshot({ path: test.info().outputPath(`${label}-3-jours.png`) });
      await page.goto(`${instance.baseUrl}/agenda?vue=mois&date=2027-03-10`);
      await expect(page.locator('.wc-month-head-cell'), label).toHaveText(month);
      await page.screenshot({ path: test.info().outputPath(`${label}-mois.png`) });
    };
    const weekdays = ['monday', 'tuesday', 'thursday', 'friday'];
    const monthDays = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven'];

    // Mercredi ferme : il reste affiche, seul le week-end suit les horaires.
    await openOn(weekdays);
    await expectDays(5, 1, monthDays, 'ferme');
    await openOn([...weekdays, 'saturday']);
    await expectDays(6, 2, [...monthDays, 'Sam'], 'samedi');

    // Dimanche ferme, avec un rendez-vous.
    const { patient } = await call('post', '/api/patients', { sex: 'Femme', lastName: 'Dominicale', firstName: 'Alix', consentSigned: true });
    await call('post', '/api/appointments', { patientId: patient.id, startsAt: '2027-03-14T10:00:00.000Z', status: 'A confirmer', reason: 'Urgence' });
    await expectDays(7, 3, [...monthDays, 'Sam', 'Dim'], 'dimanche-pris');
    await expect(page.locator('.wc-month-event')).toHaveCount(1);
    await page.goto(`${instance.baseUrl}/agenda?vue=semaine&date=2027-03-10`);
    await expect(page.locator('.wc-event')).toHaveCount(1);
    // La semaine suivante, le dimanche ferme disparait de nouveau.
    await page.getByRole('button', { name: 'Période suivante' }).click();
    await expect(page.locator('.wc-day-head')).toHaveCount(6);
  } finally {
    await instance.stop();
  }
});
