import { test, expect, type Browser, type Page } from '@playwright/test';
import { createPatient, login } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Un antécédent dont on ne connaît que l'année, ou le mois et l'année : « Valider » dans le calendrier
// garde ce qui a été choisi au lieu de laisser la date vide. Patient fictif.

const LAST_NAME = `Partielle${Date.now().toString().slice(-6)}`;
// Fenêtre d'ajout (ligne libre), ou fenêtre de modification.
const DATE = '#antecedent-date-libre-0, #antecedentDateInput';
const field = (page: Page) => page.locator(DATE).locator('.os-dp-field-value');

/** Ouvre le calendrier, choisit l'année, puis le mois s'il est donné, et valide sans aller plus loin. */
async function pickPartial(page: Page, year: number, month?: string): Promise<void> {
  await page.locator(DATE).locator('.os-dp-field').click();
  const popup = page.locator('.os-dp-popup');
  await popup.getByRole('tab', { name: 'Année' }).click();
  const cell = popup.getByRole('button', { name: String(year), exact: true });
  const range = popup.locator('.os-dp-nav-label');
  await expect(range).toHaveText(/^\s*\d{4} –/);
  let start = parseInt(await range.innerText(), 10);
  while (year < start || year > start + 11) {
    const back = year < start;
    await popup.getByRole('button', { name: back ? 'Années précédentes' : 'Années suivantes' }).click();
    start += back ? -12 : 12;
    await expect(range).toContainText(`${start} –`);
  }
  await cell.click();
  if (month) await popup.getByRole('button', { name: `${month} ${year}`, exact: true }).click();
  await popup.getByRole('button', { name: 'Valider' }).click();
  await expect(popup).toBeHidden();
}

/** Sur sa propre instance : l'instance partagée est à la limite de connexions (15 par 10 minutes). */
async function onOwnInstance(browser: Browser, scenario: (page: Page) => Promise<void>): Promise<void> {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des Antécédents');
    const context = await browser.newContext({ baseURL: instance.baseUrl, locale: 'fr-FR' });
    const page = await context.newPage();
    await login(page);
    await scenario(page);
    await context.close();
  } finally {
    instance.stop();
  }
}

test('année seule, ou mois et année : la date partielle est gardée et enregistrée', ({ browser }) => onOwnInstance(browser, async (page) => {
  await createPatient(page, { lastName: LAST_NAME, firstName: 'Nour' });
  await page.getByRole('tab', { name: 'Antécédents' }).click();

  const add = async (category: string, year: number, month: string | undefined, shown: string) => {
    await page.getByRole('button', { name: 'Ajouter des antécédents' }).click();
    await page.getByRole('combobox', { name: "Type d'antécédent" }).fill(category);
    await pickPartial(page, year, month);
    await expect(field(page)).toHaveText(shown);
    await page.getByRole('button', { name: 'Ajouter 1 antécédent' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
  };
  await add('Chirurgie', 2017, undefined, '2017');
  await add('Traumatologie', 2017, 'Février', '02/2017');

  // Corriger une date complète en année seule n'en garde ni le mois ni le jour.
  await page.getByRole('button', { name: 'Ajouter des antécédents' }).click();
  await page.getByRole('combobox', { name: "Type d'antécédent" }).fill('Allergie');
  await page.locator(DATE).locator('.os-dp-field').click();
  await page.locator('.os-dp-typed-input').fill('31/01/2015');
  await page.locator('.os-dp-typed-input').press('Enter');
  await expect(field(page)).toHaveText('31/01/2015');
  await pickPartial(page, 2016, 'Février');
  await expect(field(page)).toHaveText('02/2016');
  await pickPartial(page, 2014);
  await expect(field(page)).toHaveText('2014');
  await page.getByRole('button', { name: 'Ajouter 1 antécédent' }).click();

  const dates = page.locator('.pd-antecedent-date');
  const expected = ['Année 2017', 'Mois 02/2017', 'Année 2014'];
  await expect(dates).toHaveText(expected);

  const save = async () => {
    const saved = page.waitForResponse((r) => r.request().method() === 'PUT' && /\/patients\/\d+$/.test(r.url()) && r.ok());
    await page.getByRole('button', { name: 'Modifier la fiche' }).click();
    await page.locator('#pd-edit-panel').getByRole('button', { name: 'Enregistrer' }).click();
    await saved;
  };
  await save();
  await page.reload();
  await expect(dates).toHaveText(expected);

  // Rouvrir un antécédent à date partielle, changer son type et réenregistrer : la date reste.
  await page.getByRole('button', { name: "Modifier l'antécédent Traumatologie" }).click();
  await expect(field(page)).toHaveText('02/2017');
  await page.locator('#antecedentCategory').fill('Orthopédie');
  await page.locator('.antecedent-modal-footer button[type="submit"]').click();
  await save();
  await page.reload();
  await expect(dates).toHaveText(expected);
  await expect(page.locator('.pd-antecedent-cat')).toHaveText(['Chirurgie', 'Orthopédie', 'Allergie']);
}));

test('à la création de la fiche aussi', ({ browser }) => onOwnInstance(browser, async (page) => {
  await page.goto('/patients/nouveau');
  await page.getByRole('button', { name: 'Femme', exact: true }).click();
  await page.locator('#lastName').fill(`${LAST_NAME}B`);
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
  await page.getByRole('combobox', { name: "Type d'antécédent" }).fill('Chirurgie');
  await pickPartial(page, 2017, 'Février');
  await expect(field(page)).toHaveText('02/2017');
  await page.getByRole('button', { name: 'Ajouter 1 antécédent' }).click();
  await page.getByRole('button', { name: 'Enregistrer la fiche', exact: true }).click();
  await page.waitForURL(/\/patients\/\d+\?nouveau=1$/);
  await page.getByRole('tab', { name: 'Antécédents' }).click();
  await expect(page.locator('.pd-antecedent-date')).toHaveText(['Mois 02/2017']);
}));
