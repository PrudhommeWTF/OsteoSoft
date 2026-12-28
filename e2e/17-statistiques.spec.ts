import { test, expect, type Browser } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 17 : un praticien cree un graphique (prive), puis le partage ; son collegue du cabinet le voit alors, sans pouvoir le modifier.

test.use({ timezoneId: 'Europe/Paris' });

test('statistiques : graphique personnel, prive puis partage avec le cabinet', async ({ browser }) => {
  test.setTimeout(120_000);
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des chiffres');
    const signIn = async (from: Browser, username: string, password: string) => {
      const page = await (await from.newContext()).newPage();
      await page.goto(`${instance.baseUrl}/login`);
      await page.locator('#username').fill(username);
      await page.locator('#password').fill(password);
      await page.getByRole('button', { name: 'Se connecter' }).click();
      return page;
    };
    const page = await signIn(browser, ADMIN_USERNAME, ADMIN_PASSWORD);
    await page.waitForURL('**/accueil');
    const csrf = (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '';
    const post = async (path: string, data: unknown) => {
      const response = await page.request.post(`${instance.baseUrl}${path}`, { data, headers: { 'x-csrf-token': csrf } });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    const { offices } = await (await page.request.get(`${instance.baseUrl}/api/offices`)).json();
    const { patient } = await post('/api/patients', { sex: 'Femme', lastName: 'Chiffree', firstName: 'Alix', consentSigned: true, officeId: offices[0].id });
    await post('/api/appointments', { patientId: patient.id, startsAt: new Date().toISOString(), status: 'A confirmer', reason: 'Suivi' });
    const colleaguePassword = 'Motdepasse-Test-2026!';
    await post('/api/users', { username: 'collegue', firstName: 'Camille', lastName: 'Collegue', password: colleaguePassword, role: 'practitioner', profileId: 'super-admin', isActive: true, officeIds: [offices[0].id] });

    // Un clic sur un indicateur change la grande courbe ; l'adresse garde le choix.
    await page.goto(`${instance.baseUrl}/statistiques`);
    const revenue = page.getByRole('button', { name: /^Recettes encaissées/ });
    await revenue.click();
    await expect(revenue).toHaveAttribute('aria-pressed', 'true');
    await expect(page).toHaveURL(/indicateur=collected/);

    // Creation au clavier : Echap ferme, Entree enregistre.
    const create = page.getByRole('button', { name: 'Créer un graphique' });
    const dialog = page.getByRole('dialog');
    await create.press('Enter');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await create.press('Enter');
    await dialog.getByLabel(/Que voulez-vous compter/).selectOption({ label: 'Rendez-vous pris' });
    await dialog.getByLabel(/Réparti selon quoi/).selectOption({ label: 'Jour de la semaine' });
    await expect(dialog.getByRole('table')).toContainText('1');
    await expect(dialog.getByText('Visible par vous seul.')).toBeVisible();
    await dialog.getByLabel('Titre').fill('Mes jours pleins');
    await page.keyboard.press('Enter');
    const card = page.getByRole('region', { name: 'Mes jours pleins' });
    await expect(card).toBeVisible();
    await expect(card.getByText('Partagé')).toHaveCount(0);

    // Le collegue, sur telephone, ne le voit pas tant qu'il est prive.
    const other = await signIn(browser, 'collegue', colleaguePassword);
    await other.setViewportSize({ width: 375, height: 812 });
    await other.waitForURL('**/accueil');
    await other.goto(`${instance.baseUrl}/statistiques`);
    await expect(other.getByRole('region', { name: 'Motifs de consultation' })).toBeVisible();
    await expect(other.getByRole('region', { name: 'Mes jours pleins' })).toHaveCount(0);

    await card.getByRole('button', { name: /^Modifier/ }).click();
    await dialog.getByLabel('Partager avec les praticiens du cabinet').check();
    await dialog.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(card.getByText('Partagé')).toBeVisible();

    await other.reload();
    const seen = other.getByRole('region', { name: 'Mes jours pleins' });
    await expect(seen).toBeVisible();
    await expect(seen.getByRole('button', { name: /^Modifier/ })).toHaveCount(0);
    expect(await other.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    page.on('dialog', (confirmation) => void confirmation.accept());
    await card.getByRole('button', { name: /^Supprimer/ }).click();
    await expect(card).toHaveCount(0);
  } finally {
    instance.stop();
  }
});
