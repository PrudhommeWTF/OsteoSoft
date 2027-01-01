import { createRequire } from 'node:module';
import { join } from 'node:path';

import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

const Database = createRequire(__filename)('better-sqlite3');

// Parcours 39 : la reponse d'un enregistrement se perd et la personne quitte l'ecran ; le brouillon repris
// complete la meme seance. Puis une depense saisie par erreur est supprimee, et le journal montre son controle.

test('brouillon repris sans doublon, depense supprimee, controle du journal affiche', async ({ page }) => {
  test.setTimeout(120_000);
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des points restants');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');
    const headers = { 'x-csrf-token': (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const { patient } = await (await page.request.post(`${instance.baseUrl}/api/patients`, {
      data: { sex: 'Femme', lastName: 'Reprise', firstName: 'Alix', consentSigned: true }, headers
    })).json();

    // Seance enregistree, reponse perdue, ecran quitte.
    const newSession = `${instance.baseUrl}/patients/${patient.id}/consultations/nouvelle`;
    await page.goto(newSession);
    await page.locator('.cw-title-input').fill('Premiere saisie');
    const url = `**/api/patients/${patient.id}/consultations`;
    await page.route(url, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      expect((await route.fetch()).status()).toBe(201);
      return route.abort();
    });
    const draftSaved = page.waitForResponse((response) => response.url().endsWith('/consultation-drafts/new-consultation') && response.request().method() === 'PUT');
    await page.getByRole('button', { name: 'Enregistrer et fermer' }).click();
    await expect(page.getByText('La consultation n\'a pas pu être enregistrée.')).toBeVisible();
    await draftSaved;
    await page.unroute(url);
    await page.goto(`${instance.baseUrl}/patients/${patient.id}`);
    await expect(page.locator('.pd-consult-card')).toHaveCount(1);

    // Reprise : l'ecran previent, et l'enregistrement complete la meme seance.
    await page.goto(newSession);
    await expect(page.locator('.cw-draft-banner')).toContainText('Cette séance figure déjà dans le dossier');
    await expect(page.locator('.cw-title-input')).toHaveValue('Premiere saisie');
    await page.locator('.cw-title-input').fill('Saisie reprise');
    await page.getByRole('button', { name: 'Enregistrer et fermer' }).click();
    await expect(page).toHaveURL(/\/patients\/\d+$/);
    await expect(page.locator('.pd-consult-card')).toHaveCount(1);
    await expect(page.locator('.pd-consult-card')).toContainText('Saisie reprise');
    await page.goto(newSession);
    await expect(page.locator('.cw-title-input')).toHaveValue('');
    await expect(page.locator('.cw-draft-banner')).toHaveCount(0);

    // Depense : pointee, elle ne propose plus la suppression ; decochee, elle se supprime.
    await page.goto(`${instance.baseUrl}/facturation`);
    await page.getByRole('button', { name: 'Ajouter une dépense' }).click();
    await page.locator('#billing-expense-title').fill('Loyer en double');
    await page.locator('#billing-expense-amount').fill('450');
    await page.locator('#billing-expense-modal button[type="submit"]').click();
    await expect(page.getByText('Dépense enregistrée.')).toBeVisible();
    const remove = page.getByRole('button', { name: 'Supprimer la dépense : Loyer en double' });
    const pointed = page.getByRole('checkbox', { name: 'Pointer : Loyer en double' });
    await pointed.check();
    await expect(remove).toHaveCount(0);
    await pointed.uncheck();
    page.once('dialog', (dialog) => { expect(dialog.message()).toContain('Loyer en double'); void dialog.accept(); });
    await remove.click();
    await expect(page.getByText('Dépense supprimée.')).toBeVisible();
    await expect(page.locator('td', { hasText: 'Loyer en double' })).toHaveCount(0);

    // Journal : intact, puis une ligne changee directement dans la base se voit.
    const journal = async () => {
      await page.goto(`${instance.baseUrl}/parametres?section=audit-logs`);
      await expect(page.getByRole('heading', { name: 'Journal d\'audit' })).toBeVisible();
    };
    await journal();
    const check = page.getByRole('button', { name: 'Contrôler le journal' });
    await check.click();
    await expect(page.getByText('Journal intact.')).toBeVisible();
    const db = new Database(join(instance.dir, 'server', 'data', 'osteo.db'));
    db.prepare("UPDATE audit_logs SET metadata = '{}' WHERE action = 'DELETE' AND entity = 'billing-expense'").run();
    db.close();
    await check.click();
    await expect(page.getByText('Le journal ne correspond plus à son sceau.')).toBeVisible();
    await expect(page.getByText(/DELETE, billing-expense/)).toBeVisible();
  } finally {
    await instance.stop();
  }
});
