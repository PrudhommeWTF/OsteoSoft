import { test, expect, type Page } from '@playwright/test';

import { createPatient, login } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 43 : l'administrateur règle les antécédents à cocher de son cabinet ; la fenêtre de la fiche
// suit la liste, et les antécédents déjà saisis ne bougent pas. Patients fictifs.

const LABEL = 'Antécédents à cocher';
const editor = (page: Page) => page.getByRole('group', { name: LABEL, exact: true });
const group = (page: Page, title: string) => editor(page).getByRole('group', { name: title, exact: true });
const line = (page: Page, title: string, label: string) => group(page, title).getByRole('button', { name: `Supprimer la ligne ${label}`, exact: true });
const shoot = async (page: Page, suffix: string) => {
  if (process.env['CAPTURE']) await page.screenshot({ path: process.env['CAPTURE'].replace('.png', `${suffix}.png`) });
};

async function openEditor(page: Page): Promise<void> {
  await page.goto('/parametres');
  await page.getByRole('button', { name: `Modifier : ${LABEL}`, exact: true }).click();
  await expect(editor(page)).toBeVisible();
}

test('antécédents à cocher réglés par cabinet', async ({ browser }) => {
  test.setTimeout(90_000);
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des Listes');
    const context = await browser.newContext({ baseURL: instance.baseUrl, locale: 'fr-FR', viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await login(page);
    await createPatient(page, { lastName: 'Listier', firstName: 'Alix' });
    const patientUrl = page.url().replace(/\?.*$/, '?onglet=antecedents');
    await page.goto(patientUrl);
    const dialog = page.getByRole('dialog', { name: 'Ajouter des antécédents' });
    const open = page.getByRole('button', { name: 'Ajouter des antécédents' });
    await open.click();
    for (const label of ['Scanner', 'AVP']) await dialog.getByRole('checkbox', { name: label, exact: true }).check();
    await dialog.getByRole('button', { name: 'Ajouter 2 antécédents' }).click();
    await expect(page.locator('.pd-antecedent-cat')).toHaveText(['AVP', 'Scanner']);

    // Au départ, la liste d'origine.
    await openEditor(page);
    await expect(editor(page).getByRole('group')).toHaveCount(8);
    await expect(editor(page).getByRole('button', { name: 'Revenir à la liste d\'origine' })).toBeDisabled();

    // Un nouveau groupe, passé devant les bilans ; une ligne renommée, une supprimée, une déplacée au clavier.
    await editor(page).getByRole('button', { name: 'Ajouter un groupe' }).click();
    await expect(group(page, 'Nouveau groupe').getByRole('textbox', { name: 'Nom du groupe' })).toBeFocused();
    await page.keyboard.type('Grossesse');
    await group(page, 'Grossesse').getByRole('textbox', { name: 'Nom de la ligne' }).fill('Césarienne');
    await group(page, 'Grossesse').getByRole('button', { name: 'Avancer ce groupe' }).click();
    await line(page, 'Imagerie', 'Scanner').click();
    await group(page, 'Traumatismes').getByRole('textbox', { name: 'Nom de la ligne' }).nth(4).fill('Accident de la route');
    await group(page, 'Traumatismes').getByRole('button', { name: /^Changer l'ordre/ }).nth(4).press('ArrowUp');
    await expect(group(page, 'Traumatismes').getByRole('button', { name: /^Changer l'ordre/ }).nth(3)).toBeFocused();
    await shoot(page, '-reglage');

    // « Césarienne » est déjà dans « Chirurgie » : refusé, avec l'explication.
    await editor(page).getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(editor(page).getByRole('alert')).toContainText('« Césarienne » est écrit deux fois (Chirurgie et Grossesse)');
    await line(page, 'Chirurgie', 'Césarienne').click();
    // Glisser une ligne vers un autre groupe.
    await group(page, 'Antécédents familiaux').getByRole('button', { name: /^Changer l'ordre/ }).nth(1)
      .dragTo(group(page, 'Grossesse').getByRole('textbox', { name: 'Nom de la ligne' }));
    await expect(line(page, 'Grossesse', 'Accouchements')).toBeVisible();
    await editor(page).getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(editor(page)).toHaveCount(0);
    await expect(page.getByText('9 groupes, 39 lignes')).toBeVisible();

    // La fenêtre suit la liste ; « Autre type » reste là ; les antécédents déjà saisis n'ont pas bougé.
    await page.goto(patientUrl);
    await expect(page.locator('.pd-antecedent-cat')).toHaveText(['AVP', 'Scanner']);
    await expect(page.locator('.pd-antecedent-item').last()).toContainText('Imagerie');
    await open.click();
    await expect(dialog.getByRole('group')).toHaveCount(10);
    await expect(dialog.locator('.ac-group-title')).toHaveText([
      'Ostéopathie', 'Actuellement', 'Antécédents médicaux', 'Traumatismes', 'Chirurgie', 'Antécédents familiaux', 'Imagerie', 'Grossesse', 'Bilans', 'Autre type'
    ]);
    await expect(dialog.getByRole('checkbox', { name: 'Scanner', exact: true })).toHaveCount(0);
    await expect(dialog.getByRole('group', { name: 'Traumatismes' }).getByRole('checkbox').nth(3)).toHaveAccessibleName('Accident de la route');
    await dialog.getByRole('checkbox', { name: 'Accouchements', exact: true }).check();
    await dialog.getByRole('combobox', { name: "Type d'antécédent" }).fill('Migraines');
    await shoot(page, '-fenetre');
    await dialog.getByRole('button', { name: 'Ajouter 2 antécédents' }).click();
    await expect(page.locator('.pd-antecedent-item').filter({ hasText: 'Accouchements' })).toContainText('Grossesse');

    // Une autre ligne du cabinet enregistrée ne touche pas à la liste ; le retour à l'origine la remplace.
    await page.goto('/parametres');
    await page.getByRole('button', { name: 'Modifier : Durée d\'une séance', exact: true }).click();
    await page.locator('#office-default-duration').fill('45');
    await page.getByRole('group', { name: 'Durée d\'une séance', exact: true }).getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(page.getByText('45 minutes')).toBeVisible();
    await expect(page.getByText('9 groupes, 39 lignes')).toBeVisible();
    await openEditor(page);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await editor(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await group(page, 'Grossesse').scrollIntoViewIfNeeded();
    await shoot(page, '-tel');
    await page.setViewportSize({ width: 1280, height: 900 });
    page.once('dialog', (confirm) => void confirm.accept());
    await editor(page).getByRole('button', { name: 'Revenir à la liste d\'origine' }).click();
    await editor(page).getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(page.getByText('8 groupes, 40 lignes')).toBeVisible();
    await expect(page.getByText('Liste d\'origine')).toBeVisible();
    await context.close();
  } finally {
    instance.stop();
  }
});
