import { test, expect } from '@playwright/test';

import { login } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 35 : les antécédents ont leur onglet, entre Consultations et Suivi corporel, en frise de haut en
// bas (une étape par année, sans date à la fin). Seuls ceux marqués importants restent rappelés dans
// « Informations médicales ». Patient fictif.

test('fiche patient : antécédents en frise dans leur onglet, les importants rappelés sur la fiche', async ({ browser }) => {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet de la frise');
    const context = await browser.newContext({ baseURL: instance.baseUrl, locale: 'fr-FR' });
    const page = await context.newPage();
    await login(page);
    const headers = { 'x-csrf-token': (await context.cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const create = async (data: Record<string, unknown>): Promise<number> => {
      const response = await page.request.post('/api/patients', {
        data: { sex: 'Femme', firstName: 'Alix', birthDate: '1980-02-03', consentSigned: true, ...data }, headers
      });
      expect(response.status(), await response.text()).toBe(201);
      return (await response.json()).patient.id;
    };
    const id = await create({
      lastName: 'Frise',
      primaryDoctor: 'Dr Paul Fictif',
      antecedentRemarks: 'Suivi orthodontique dans l’enfance.',
      medicalHistory: JSON.stringify([
        { datePrecision: 'date', date: '', category: 'Familial', description: 'Migraines chez la mère' },
        { datePrecision: 'year', date: '2008', category: 'Chirurgie', description: 'Appendicectomie' },
        { datePrecision: 'date', date: '14/03/2019', category: 'Traumatologie', description: 'Entorse de la cheville droite' },
        { datePrecision: 'month', date: '11/2019', category: 'Allergie', description: 'Pénicilline', important: true },
        { datePrecision: 'date', date: '02/06/2023', category: 'Obstétrique', description: 'Accouchement par césarienne' }
      ])
    });

    await page.goto(`/patients/${id}`);
    await expect(page.getByRole('tab')).toHaveText([/Consultations/, /Antécédents/, /Suivi corporel/, /Facturation/]);
    const reminder = page.getByTestId('important-antecedents');
    await expect(reminder.locator('li')).toHaveCount(1);
    await expect(reminder).toContainText('Pénicilline');
    await expect(reminder).not.toContainText('Appendicectomie');
    // Les antécédents importants passent avant le médecin traitant.
    const medicalCard = page.locator('.pd-card').filter({ has: reminder });
    await expect(medicalCard.locator('.pd-info-row')).toHaveText([/Antécédents importants/, /Dr Paul Fictif.*Médecin traitant/]);
    if (process.env['CAPTURE']) await medicalCard.screenshot({ path: process.env['CAPTURE'].replace('.png', '-carte.png') });
    await expect(page.locator('.pd-antecedent-item')).toHaveCount(0);

    const tab = page.getByRole('tab', { name: /Antécédents/ });
    await expect(tab.locator('.pd-tab-badge')).toHaveText('5');
    await tab.click();
    await expect(page).toHaveURL(/onglet=antecedents/);
    const years = page.locator('.pd-antecedent-year');
    await expect(years).toHaveText(['2023', '2019', '2008', 'Sans date']);
    const cats = page.locator('.pd-antecedent-cat');
    await expect(cats).toHaveText(['Obstétrique', 'Allergie', 'Traumatologie', 'Chirurgie', 'Familial']);
    const tops = await page.locator('.pd-antecedent-item').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
    if (process.env['CAPTURE']) await page.screenshot({ path: process.env['CAPTURE'], fullPage: true });

    // Retirer la marque « important » retire le rappel, sans toucher à la frise.
    await page.getByRole('button', { name: "Modifier l'antécédent Allergie" }).click();
    await page.locator('#antecedentImportant').uncheck();
    await page.getByRole('button', { name: 'Enregistrer les modifications' }).click();
    await expect(reminder).toContainText('Aucun antécédent marqué important');
    await expect(cats).toHaveCount(5);

    // Sur téléphone, rien ne déborde de la frise.
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.locator('#pd-panel-antecedents').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (process.env['CAPTURE']) await page.locator('#pd-panel-antecedents').screenshot({ path: process.env['CAPTURE'].replace('.png', '-tel.png') });

    // Fiche sans antécédent, mais avec une remarque : l'onglet la signale.
    const bare = await create({ lastName: 'Remarque', antecedentRemarks: 'Chute de cheval.' });
    await page.goto(`/patients/${bare}`);
    await page.getByRole('tab', { name: 'Antécédents Remarques à lire' }).click();
    await expect(page.getByTestId('antecedent-remarks')).toHaveText('Chute de cheval.');
    await context.close();
  } finally {
    instance.stop();
  }
});
