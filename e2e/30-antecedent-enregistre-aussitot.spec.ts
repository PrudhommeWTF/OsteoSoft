import { test, expect, type Browser, type Page } from '@playwright/test';
import { createPatient, login } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Sur la fiche patient, ajouter, modifier ou supprimer un antécédent l'enregistre tout de suite :
// quitter la page juste après ne perd rien. Patient fictif.

const items = (page: Page) => page.locator('.pd-antecedent-item');

/** Quitte la fiche aussitôt par le menu, puis y revient. */
async function leaveAndReturn(page: Page, url: string): Promise<void> {
  await page.getByRole('link', { name: 'Agenda' }).first().click();
  await page.waitForURL(/\/agenda/);
  await page.goto(url);
  await expect(page.getByText('Informations médicales')).toBeVisible();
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

test('un antécédent ajouté, modifié ou supprimé reste ainsi quand on quitte la fiche', ({ browser }) => onOwnInstance(browser, async (page) => {
  await createPatient(page, { lastName: `Aussitot${Date.now().toString().slice(-6)}`, firstName: 'Nour' });
  const url = page.url().replace(/\?.*$/, '?onglet=antecedents');
  await page.goto(url);
  const modal = page.getByRole('dialog');

  await page.getByRole('button', { name: 'Ajouter des antécédents' }).click();
  const type = page.getByRole('combobox', { name: "Type d'antécédent" });
  await type.fill('Chirurgie');
  await page.locator('#antecedent-date-libre-0 .os-dp-field').click();
  await page.locator('.os-dp-typed-input').fill('14/02/2017');
  await page.locator('.os-dp-typed-input').press('Enter');

  // Serveur injoignable : le message le dit, la fenêtre et la saisie restent.
  await page.route('**/api/patients/*', (route) => route.request().method() === 'PUT' ? route.abort() : route.continue());
  await page.getByRole('button', { name: 'Ajouter 1 antécédent' }).click();
  await expect(modal.getByRole('alert')).toContainText('n’ont pas été enregistrés');
  await expect(type).toHaveValue('Chirurgie');
  await expect(items(page)).toHaveCount(0);
  await page.unroute('**/api/patients/*');

  await page.getByRole('button', { name: 'Ajouter 1 antécédent' }).click();
  await expect(modal).toBeHidden();
  await leaveAndReturn(page, url);
  await expect(items(page)).toHaveCount(1);
  await expect(items(page)).toContainText('14/02/2017');

  await page.getByRole('button', { name: "Modifier l'antécédent Chirurgie" }).click();
  await page.locator('#antecedentDescription').fill('Appendicectomie');
  await page.getByRole('button', { name: 'Enregistrer les modifications' }).click();
  await expect(modal).toBeHidden();
  await leaveAndReturn(page, url);
  await expect(items(page)).toContainText('Appendicectomie');

  // Enregistrer ensuite la fiche entière garde la liste.
  await page.getByRole('button', { name: 'Modifier la fiche' }).click();
  const saved = page.waitForResponse((r) => r.request().method() === 'PUT' && r.ok());
  await page.locator('#pd-edit-panel').getByRole('button', { name: 'Enregistrer' }).click();
  await saved;
  await page.reload();
  await expect(items(page)).toContainText('Appendicectomie');

  page.on('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: "Supprimer l'antécédent Chirurgie" }).click();
  await expect(items(page)).toHaveCount(0);
  await leaveAndReturn(page, url);
  await expect(page.getByText('Aucun antécédent enregistré')).toBeVisible();
}));
