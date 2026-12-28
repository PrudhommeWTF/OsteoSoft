import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 16 : une journee de travail (9 h - 20 h) se voit entiere, sans ascenseur, a chaque taille de fenetre.

test.use({ timezoneId: 'Europe/Paris' });

test('agenda : la journee entiere tient dans la fenetre (Jour, 3 jours, Semaine)', async ({ page }) => {
  test.setTimeout(120_000);
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet de la journee');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');

    const csrf = (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '';
    const headers = { 'x-csrf-token': csrf };
    const call = async (method: 'post' | 'put', path: string, data: unknown) => {
      const response = await page.request[method](`${instance.baseUrl}${path}`, { data, headers });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    const { offices } = await (await page.request.get(`${instance.baseUrl}/api/offices`)).json();
    const openingHours = Object.fromEntries(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
      .map((day) => [day, [{ start: '09:00', end: '20:00' }]]));
    await call('put', `/api/offices/${offices[0].id}`, { ...offices[0], openingHours });
    // Reglage constate chez un cabinet : 56 px par heure, soit 616 px pour la journee.
    const { preferences } = await (await page.request.get(`${instance.baseUrl}/api/profile/agenda-preferences`)).json();
    await call('put', '/api/profile/agenda-preferences', { ...preferences, showWeekend: true, slotDurationMinutes: 30, displayHeight: 28 });
    const { patient } = await call('post', '/api/patients', { sex: 'Femme', lastName: 'Matinale', firstName: 'Alix', consentSigned: true });
    // De 9 h a 19 h, un par heure : une journee pleine, aujourd'hui.
    for (let hour = 9; hour < 20; hour += 1) {
      const startsAt = await page.evaluate((h) => new Date(new Date().setHours(h, 0, 0, 0)).toISOString(), hour);
      await call('post', '/api/appointments', { patientId: patient.id, startsAt, status: 'A confirmer', reason: 'Suivi' });
    }

    for (const [name, width, height] of [['grand', 1920, 1080], ['portable', 1440, 780], ['petit', 1280, 650], ['telephone', 390, 844]] as const) {
      await page.setViewportSize({ width, height });
      for (const view of ['jour', '3-jours', 'semaine']) {
        await page.goto(`${instance.baseUrl}/agenda?vue=${view}`);
        const frame = page.locator(view === 'jour' ? '.wc-day-slots' : '.wc-scroll');
        const events = frame.locator(view === 'jour' ? '.wc-day-slot-booked' : '.wc-event');
        await expect(events).toHaveCount(11);
        const label = `${name}, ${view}`;
        // Le dernier rendez-vous (19 h) est entierement dans la fenetre, et la grille n'a pas d'ascenseur vertical.
        await expect.poll(async () => {
          const box = await events.last().boundingBox();
          return box ? Math.ceil(box.y + box.height) : Infinity;
        }, { message: label }).toBeLessThanOrEqual(height);
        expect(await frame.evaluate((element) => element.scrollHeight - element.clientHeight), label).toBeLessThanOrEqual(0);
        if (width > 600) expect(await page.locator('main').evaluate((main) => main.scrollHeight - main.clientHeight), label).toBeLessThanOrEqual(1);
        // L'heure et le nom restent lisibles : rien n'est coupe en hauteur.
        const cut = await events.first().evaluate((card) => card.querySelector('.wc-appt-name')!.getBoundingClientRect().bottom - card.getBoundingClientRect().bottom);
        expect(cut, label).toBeLessThanOrEqual(0);
        // Meme cadre dans toutes les vues : l'etiquette d'heure fait 20 px, ou remplit un cadre plus bas que cela.
        const tag = await events.first().evaluate((card) => ({ height: card.querySelector('.wc-appt-time')!.getBoundingClientRect().height, room: card.clientHeight }));
        expect(tag.height, label).toBeCloseTo(Math.min(20, tag.room), 0);
        await page.screenshot({ path: test.info().outputPath(`${name}-${view}.png`) });
      }
    }

    // La fenetre change de taille sans recharger : la grille suit.
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${instance.baseUrl}/agenda?vue=semaine`);
    const rowHeight = () => page.locator('.wc-slot').first().evaluate((slot) => slot.getBoundingClientRect().height);
    await expect.poll(rowHeight).toBe(28);
    await page.setViewportSize({ width: 1440, height: 700 });
    await expect.poll(rowHeight).toBeLessThan(28);
  } finally {
    await instance.stop();
  }
});
