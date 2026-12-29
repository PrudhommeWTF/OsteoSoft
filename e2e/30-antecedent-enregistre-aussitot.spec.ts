import { test, expect, type Page } from '@playwright/test';
import { createPatient, ensureLoggedIn } from './helpers/app';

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

test('un antécédent ajouté, modifié ou supprimé reste ainsi quand on quitte la fiche', async ({ page }) => {
  await ensureLoggedIn(page);
  await createPatient(page, { lastName: `Aussitot${Date.now().toString().slice(-6)}`, firstName: 'Nour' });
  const url = page.url().replace(/\?.*$/, '');
  const modal = page.locator('.antecedent-modal');

  await page.getByRole('button', { name: 'Ajouter un antécédent' }).click();
  await page.locator('#antecedentDateInput .os-dp-field').click();
  await page.locator('.os-dp-typed-input').fill('14/02/2017');
  await page.locator('.os-dp-typed-input').press('Enter');
  await page.locator('#antecedentCategory').fill('Chirurgie');

  // Serveur injoignable : le message le dit, la fenêtre et la saisie restent.
  await page.route('**/api/patients/*', (route) => route.request().method() === 'PUT' ? route.abort() : route.continue());
  await page.getByRole('button', { name: "Ajouter l'antécédent" }).click();
  await expect(modal.getByRole('alert')).toContainText('n’ont pas été enregistrés');
  await expect(page.locator('#antecedentCategory')).toHaveValue('Chirurgie');
  await expect(items(page)).toHaveCount(0);
  await page.unroute('**/api/patients/*');

  await page.getByRole('button', { name: "Ajouter l'antécédent" }).click();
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
});
