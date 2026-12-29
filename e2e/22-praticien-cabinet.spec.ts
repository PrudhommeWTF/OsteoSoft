import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 22 : la liste des praticiens suit le cabinet selectionne, et une seance deja enregistree
// garde son praticien, facturee ou non, meme desactive depuis. Sur sa propre instance.

const PASSWORD = 'Praticienne-2026!x';

test.use({ actionTimeout: 8_000 });

test('praticiens du cabinet selectionne, praticien d\'origine garde', async ({ page }) => {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet Nord');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');
    const headers = { 'x-csrf-token': (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const send = async (method: 'post' | 'put', path: string, data: unknown) => {
      const response = await page.request[method](`${instance.baseUrl}${path}`, { data, headers });
      expect(response.ok(), await response.text()).toBe(true);
      return response.status() === 204 ? null : response.json();
    };
    const get = async (path: string) => (await page.request.get(`${instance.baseUrl}${path}`)).json();

    const nord = (await get('/api/offices')).offices[0].id;
    await send('post', '/api/offices', { name: 'Cabinet Sud' });
    const sud = (await get('/api/offices')).offices.find((office: { name: string }) => office.name === 'Cabinet Sud').id;
    const user = (username: string, firstName: string, officeIds: number[], isActive = true) => ({
      username, firstName, lastName: 'Test', password: PASSWORD, profileId: 'super-admin', role: 'practitioner', isActive, officeIds
    });
    await send('post', '/api/users', user('nadia', 'Nadia', [nord]));
    await send('post', '/api/users', user('sophie', 'Sophie', [sud]));
    const { user: paul } = await send('post', '/api/users', user('paul', 'Paul', [nord]));
    const { patient } = await send('post', '/api/patients', { sex: 'Femme', lastName: 'Roux', firstName: 'Alix', consentSigned: true, officeId: nord });
    const { consultation } = await send('post', `/api/patients/${patient.id}/consultations`, {
      startedAt: '2026-03-02T09:00:00.000Z', practitioner: 'Paul Test', title: 'Séance', reasonItems: [], officeId: nord
    });
    await send('put', `/api/users/${paul.id}`, user('paul', 'Paul', [nord], false));

    const choose = async (office: string) => {
      await page.locator('.office-picker-btn').click();
      await page.locator('.office-option', { hasText: office }).click();
    };
    await page.goto(`${instance.baseUrl}/patients/${patient.id}/consultations/nouvelle`);
    const list = page.getByLabel('Praticien', { exact: true });
    await choose('Cabinet Nord');
    await expect(list.locator('option', { hasText: 'Nadia Test' })).toHaveCount(1);
    await expect(list.locator('option', { hasText: /Sophie|Paul/ })).toHaveCount(0);
    const own = await list.inputValue();
    expect(own).not.toBe('');
    await list.selectOption('Nadia Test');

    // Autre cabinet : Nadia n'y travaille pas, elle n'est plus proposee ni choisie.
    await choose('Cabinet Sud');
    await expect(list.locator('option', { hasText: 'Sophie Test' })).toHaveCount(1);
    await expect(list.locator('option', { hasText: 'Nadia Test' })).toHaveCount(0);
    await expect(list).not.toHaveValue('Nadia Test');

    // Seance de Paul, non facturee, compte desactive : son nom reste choisi, pas la personne connectee.
    await page.goto(`${instance.baseUrl}/patients/${patient.id}/consultations/${consultation.id}`);
    await expect(list).toHaveValue('Paul Test');
  } finally {
    instance.stop();
  }
});
