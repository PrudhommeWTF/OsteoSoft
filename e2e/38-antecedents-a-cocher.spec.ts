import { test, expect, type Page } from '@playwright/test';

import { createPatient, login } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 38 : les antécédents s'ajoutent en cochant des lignes rangées par groupe, plusieurs à la fois,
// avec ou sans date, sur la fiche comme à sa création. Patients fictifs.

const row = (page: Page, label: string) => page.locator('.ac-row').filter({ has: page.getByRole('checkbox', { name: label, exact: true }) });
const shoot = async (page: Page, suffix: string) => {
  if (process.env['CAPTURE']) await page.screenshot({ path: process.env['CAPTURE'].replace('.png', `${suffix}.png`) });
};

test('antécédents cochés par groupe, ajoutés en une fois', async ({ browser }) => {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des Cases');
    const context = await browser.newContext({ baseURL: instance.baseUrl, locale: 'fr-FR', viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await login(page);
    await createPatient(page, { lastName: 'Cochet', firstName: 'Alix' });
    await page.goto(page.url().replace(/\?.*$/, '?onglet=antecedents'));
    const open = page.getByRole('button', { name: 'Ajouter des antécédents' });
    const dialog = page.getByRole('dialog', { name: 'Ajouter des antécédents' });

    await open.click();
    await expect(dialog.getByRole('group')).toHaveCount(9);
    await expect(dialog.getByRole('button', { name: 'Ajouter', exact: true })).toBeDisabled();

    // Cocher, ou écrire directement sur la ligne : les deux retiennent l'antécédent.
    await dialog.getByRole('checkbox', { name: 'Hernie', exact: true }).check();
    await dialog.getByRole('textbox', { name: 'Précisions : Entorse' }).fill('Cheville droite');
    await dialog.getByRole('textbox', { name: 'Précisions : Entorse' }).press('Enter');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('checkbox', { name: 'Entorse', exact: true })).toBeChecked();
    await row(page, 'Entorse').locator('.os-dp-field').click();
    await page.locator('.os-dp-typed-input').fill('2019');
    await page.locator('.os-dp-typed-input').press('Enter');
    await expect(row(page, 'Entorse').locator('.os-dp-field-value')).toHaveText('2019');
    await dialog.getByRole('textbox', { name: 'Précisions : Allergie' }).fill('Pénicilline');
    await dialog.getByRole('checkbox', { name: 'Important : Allergie' }).check();
    await dialog.getByRole('textbox', { name: 'Précisions : Tête' }).fill('Sinus');
    // Décochée, une ligne n'est pas ajoutée.
    await dialog.getByRole('checkbox', { name: 'Scanner', exact: true }).check();
    await dialog.getByRole('checkbox', { name: 'Scanner', exact: true }).uncheck();

    // Ligne libre : le type est demandé.
    await dialog.getByRole('textbox', { name: "Précisions de l'autre type" }).fill('Depuis l’enfance');
    await dialog.getByRole('button', { name: 'Ajouter 5 antécédents' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Indiquez le type');
    await dialog.getByRole('combobox', { name: "Type d'antécédent" }).fill('Migraines');
    await expect(dialog.getByRole('alert')).toBeHidden();
    await shoot(page, '');
    await dialog.getByRole('button', { name: 'Ajouter 5 antécédents' }).click();
    await expect(dialog).toBeHidden();

    await page.reload();
    await expect(page.locator('.pd-antecedent-year')).toHaveText(['2019', 'Sans date']);
    await expect(page.locator('.pd-antecedent-cat')).toHaveText(['Entorse', 'Allergie', 'Hernie', 'Tête', 'Migraines']);
    await expect(page.locator('.pd-antecedent-item').nth(3)).toContainText('Chirurgie');
    await expect(page.getByTestId('important-antecedents')).toContainText('Pénicilline');
    await shoot(page, '-frise');

    // À la réouverture : rien de coché, ce qui est déjà sur la fiche est rappelé.
    await open.click();
    await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(0);
    await expect(row(page, 'Entorse')).toContainText('Déjà noté : 2019 · Cheville droite');
    await expect(row(page, 'Hernie')).toContainText('Déjà noté : sans précision');

    // Fermer avec une saisie demande confirmation.
    await dialog.getByRole('checkbox', { name: 'IRM', exact: true }).check();
    page.once('dialog', (confirm) => void confirm.dismiss());
    await dialog.getByRole('button', { name: 'Annuler' }).click();
    await expect(dialog).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    expect(await dialog.locator('.ac-body').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await shoot(page, '-tel');
    page.once('dialog', (confirm) => void confirm.accept());
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.locator('.pd-antecedent-item')).toHaveCount(5);
    await page.setViewportSize({ width: 1280, height: 900 });

    // À la création de la fiche : sans date aussi, et le brouillon les garde.
    await page.goto('/patients/nouveau');
    await page.getByRole('button', { name: 'Femme', exact: true }).click();
    await page.locator('#lastName').fill('Brouillon');
    await page.locator('#firstName').fill('Sacha');
    await page.locator('#birthDate .os-dp-field').click();
    await page.locator('.os-dp-typed-input').fill('15/03/1980');
    await page.locator('.os-dp-typed-input').press('Enter');
    await page.locator('#consentSigned').check();
    for (const heading of ['Coordonnées', 'Autres informations', 'Antécédents']) {
      await page.getByRole('button', { name: 'Continuer', exact: true }).click();
      await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    }
    await page.getByRole('button', { name: 'Ajouter', exact: true }).click();
    await dialog.getByRole('checkbox', { name: 'Fracture', exact: true }).check();
    await dialog.getByRole('textbox', { name: 'Précisions : Césarienne' }).fill('Une');
    const draft = page.waitForResponse((r) => r.request().method() !== 'GET' && /draft/.test(r.url()) && (r.request().postData() ?? '').includes('Fracture') && r.ok());
    await dialog.getByRole('button', { name: 'Ajouter 2 antécédents' }).click();
    await expect(page.locator('.timeline-item')).toHaveCount(2);
    await shoot(page, '-creation');
    await draft;
    await page.reload();
    await expect(page.locator('.timeline-item')).toHaveCount(2);
    await page.getByRole('button', { name: 'Enregistrer la fiche', exact: true }).click();
    await page.waitForURL(/\/patients\/\d+\?nouveau=1$/);
    await page.getByRole('tab', { name: 'Antécédents' }).click();
    await expect(page.locator('.pd-antecedent-cat')).toHaveText(['Fracture', 'Césarienne']);
    await context.close();
  } finally {
    instance.stop();
  }
});
