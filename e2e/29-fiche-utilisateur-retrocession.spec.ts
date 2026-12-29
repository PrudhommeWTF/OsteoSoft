import { expect, test } from '@playwright/test';

import { login } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 29 : la fiche d'un utilisateur (Paramètres, Équipe) n'annonce une modification que s'il y en a
// une, et annuler l'onglet Facturation puis enregistrer ne touche pas à la rétrocession.

test('fiche utilisateur : rien de « Modifié » à l\'ouverture, la rétrocession survit à une annulation', async ({ browser }) => {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet E2E');
    const context = await browser.newContext({ baseURL: instance.baseUrl, locale: 'fr-FR' });
    const page = await context.newPage();
    page.on('dialog', (dialog) => void dialog.accept());
    await login(page);

    const { offices } = await (await page.request.get('/api/offices')).json() as { offices: Array<{ id: number }> };
    const csrf = (await context.cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '';
    const create = async (username: string, extra: Record<string, unknown> = {}): Promise<number> => {
      const response = await page.request.post('/api/users', {
        headers: { 'x-csrf-token': csrf },
        data: {
          username, password: 'Praticienne-2026!x', profileId: 'cabinet-member', role: 'practitioner', isActive: true,
          lastName: 'Fictive', firstName: username, officeIds: [offices[0].id], ...extra
        }
      });
      expect(response.status(), await response.text()).toBe(201);
      return ((await response.json()) as { user: { id: number } }).user.id;
    };
    const sophie = await create('sophie');
    await create('camille', { retrocessionPercent: 30, retrocessionUserId: sophie });
    const retrocession = async (): Promise<unknown[]> => {
      const { users } = await (await page.request.get('/api/users')).json() as { users: Array<Record<string, unknown>> };
      const user = users.find((item) => item['username'] === 'camille');
      return [user?.['retrocessionPercent'], user?.['retrocessionUserId'], user?.['bankName']];
    };

    await page.goto('/parametres');
    await page.getByRole('button', { name: /^Équipe/ }).click();
    const edit = page.getByRole('button', { name: 'Modifier le compte camille', exact: true });
    const dialog = page.getByRole('dialog');
    const save = dialog.getByRole('button', { name: 'Enregistrer les modifications' });
    await edit.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('Modifié', { exact: true })).toHaveCount(0);
    await expect(save).toBeDisabled();

    // Taux et bénéficiaire changés, puis annulés : la fiche redevient comme enregistrée.
    await dialog.getByRole('tab', { name: 'Facturation' }).click();
    await page.locator('#user-retro-percent').fill('50');
    await page.locator('#user-retro-user').selectOption({ index: 0 });
    await expect(dialog.getByText('Modifié', { exact: true })).toHaveCount(1);
    await dialog.getByRole('button', { name: 'Annuler les modifications de cet onglet' }).click();
    await expect(page.locator('#user-retro-percent')).toHaveValue('30');
    await expect(dialog.getByText('Modifié', { exact: true })).toHaveCount(0);

    await page.locator('#user-bank-name').fill('Banque Essai');
    await save.click();
    await expect.poll(retrocession).toEqual([30, sophie, 'Banque Essai']);
  } finally {
    instance.stop();
  }
});
