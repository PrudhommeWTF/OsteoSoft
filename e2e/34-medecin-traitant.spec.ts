import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 34 : sur la fiche patient, un clic sur le medecin traitant ouvre ses informations, reprises
// du repertoire. La fiche ne montre que le nom. Sans contact a ce nom, la fenetre le dit. Personnes inventees, sur sa propre instance.

test('fiche patient : le medecin traitant se consulte d un clic', async ({ page }) => {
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
    const { offices } = await (await page.request.get(`${instance.baseUrl}/api/directory/contacts`)).json();
    const added = await page.request.post(`${instance.baseUrl}/api/directory/contacts`, {
      headers,
      data: {
        officeId: offices[0].id, kind: 'person', firstName: 'Camille', lastName: 'MARTIN', role: 'Médecin généraliste',
        email: 'camille.martin@exemple.test', mobilePhone: '06 00 00 00 00', address1: '1 rue des Tilleuls', postalCode: '69000', city: 'Lyon'
      }
    });
    expect(added.status(), await added.text()).toBe(201);
    const { contacts } = await (await page.request.get(`${instance.baseUrl}/api/directory/contacts`)).json();
    const { patient } = await (await page.request.post(`${instance.baseUrl}/api/patients`, {
      headers, data: { sex: 'Femme', lastName: 'Exemple', firstName: 'Lou', consentSigned: true, primaryDoctor: 'Dr Camille Martin' }
    })).json();

    await page.goto(`${instance.baseUrl}/patients/${patient.id}`);
    const doctor = page.getByRole('button', { name: /Dr Camille Martin/ });
    await expect(doctor).toBeVisible();
    await expect(page.getByText('06 00 00 00 00')).toHaveCount(0);
    await expect(page.getByText('camille.martin@exemple.test')).toHaveCount(0);
    await doctor.click();
    const dialog = page.getByRole('dialog', { name: 'MARTIN Camille' });
    for (const text of ['Médecin généraliste', '06 00 00 00 00', 'camille.martin@exemple.test', '1 rue des Tilleuls', '69000 Lyon']) {
      await expect(dialog.getByText(text)).toBeVisible();
    }
    if (process.env['CAPTURE']) await page.screenshot({ path: process.env['CAPTURE'] });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(doctor).toBeFocused();
    if (process.env['CAPTURE']) await page.screenshot({ path: process.env['CAPTURE'].replace('.png', '-fiche.png') });

    await doctor.click();
    await dialog.getByRole('link', { name: 'Voir dans le répertoire' }).click();
    await expect(page.locator('.dir-card-name')).toHaveText(['MARTIN Camille']);

    // Contact retire du repertoire : la fenetre le signale.
    expect((await page.request.delete(`${instance.baseUrl}/api/directory/contacts/${contacts[0].id}`, { headers })).ok()).toBe(true);
    await page.goto(`${instance.baseUrl}/patients/${patient.id}`);
    await doctor.click();
    const missing = page.getByRole('dialog', { name: 'Dr Camille Martin' });
    await expect(missing.getByText('Aucun contact à ce nom dans le répertoire')).toBeVisible();
    if (process.env['CAPTURE']) await page.screenshot({ path: process.env['CAPTURE'].replace('.png', '-absent.png') });
    await missing.getByRole('link', { name: 'Ouvrir le répertoire' }).click();
    await page.waitForURL('**/repertoire');
  } finally {
    instance.stop();
  }
});
