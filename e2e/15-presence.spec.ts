import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 15 : noter un retard, puis une absence excusee, la corriger, la retrouver sur la fiche.
// Au clavier, puis sur un ecran de telephone. Sur sa propre instance, avec une seule connexion.

test.use({ timezoneId: 'Europe/Paris' });

test('presence : retard, absence excusee, correction, fiche patient, clavier et telephone', async ({ page }) => {
  test.setTimeout(120_000);
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet de la presence');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');

    // Deux rendez-vous du jour, a l'instant present, et un dans deux jours : crees par l'API, avec la session de la page.
    const csrf = (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '';
    const post = async (path: string, data: unknown) => {
      const response = await page.request.post(`${instance.baseUrl}${path}`, { data, headers: { 'x-csrf-token': csrf } });
      expect(response.status(), await response.text()).toBe(201);
      return response.json();
    };
    // Samedi et dimanche affiches : le parcours ne depend pas du jour ou il tourne.
    const preferencesUrl = `${instance.baseUrl}/api/profile/agenda-preferences`;
    const { preferences } = await (await page.request.get(preferencesUrl)).json();
    const saved = await page.request.put(preferencesUrl, { data: { ...preferences, showWeekend: true }, headers: { 'x-csrf-token': csrf } });
    expect(saved.status(), await saved.text()).toBe(200);
    const patients: number[] = [];
    for (const [lastName, days] of [['Retardataire', 0], ['Excusee', 0], ['Avenir', 2]] as const) {
      const { patient } = await post('/api/patients', { sex: 'Femme', lastName, firstName: 'Alix', consentSigned: true });
      await post('/api/appointments', { patientId: patient.id, startsAt: new Date(Date.now() + days * 86_400_000).toISOString(), status: 'A confirmer', reason: 'Suivi' });
      patients.push(patient.id);
    }

    const dialog = page.getByRole('dialog');
    const choice = (name: string) => dialog.getByRole('button', { name, exact: true });
    const event = (name: RegExp) => page.locator('button.wc-day-slot-booked').and(page.getByRole('button', { name }));
    await page.goto(`${instance.baseUrl}/agenda`);
    await page.getByRole('button', { name: 'Jour', exact: true }).click();

    // Un retard, a la souris : la fenetre reste ouverte, l'agenda le dit en toutes lettres.
    await event(/Retardataire/).click();
    await choice('Venu en retard').click();
    await expect(choice('Venu en retard')).toHaveAttribute('aria-pressed', 'true');
    await expect(dialog.locator('.wc-status-badge')).toHaveText('Venu en retard');
    await page.keyboard.press('Escape');
    await expect(event(/Retardataire.*Venu en retard/)).toContainText('Venu en retard');

    // Une absence excusee, au clavier.
    await event(/Excusee/).focus();
    await page.keyboard.press('Enter');
    await expect(dialog.getByText('prévenu trop tard, ou justifié après')).toBeVisible();
    await choice('Venu').focus();
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('Tab');
    await expect(choice('Absent excusé')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(choice('Absent excusé')).toHaveAttribute('aria-pressed', 'true');
    await expect(choice('Absent excusé')).toBeFocused();

    // La corriger : effacer rend le focus au choix, puis « Absent », puis de nouveau « Absent excuse ».
    await dialog.getByRole('button', { name: 'Effacer la présence notée' }).press('Enter');
    await expect(dialog.locator('.wc-status-badge')).toHaveText('À confirmer');
    await expect(choice('Venu')).toBeFocused();
    await choice('Absent').press('Space');
    await expect(choice('Absent')).toHaveAttribute('aria-pressed', 'true');
    await choice('Absent excusé').press('Enter');
    await expect(dialog.locator('.wc-status-badge')).toHaveText('Absent excusé');
    await dialog.getByRole('link', { name: 'Voir la fiche' }).click();

    // Sur la fiche : le nombre et la date, sans ligne a zero.
    const today = await page.evaluate(() => new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date()));
    const card = page.locator('.pd-card').filter({ hasText: 'Absences, retards, annulations' });
    await expect(card).toContainText(/Absences excusées\s*:\s*1/);
    await expect(card).toContainText(today);
    await expect(card).not.toContainText('Retards');
    await expect(card).not.toContainText('sans excuse');
    await page.goto(`${instance.baseUrl}/patients/${patients[2]}`);
    await expect(page.getByRole('heading', { name: /Avenir/i })).toBeVisible();
    await expect(card).toHaveCount(0);

    // Un rendez-vous annule : sa date, et qui l'a annule.
    await page.goto(`${instance.baseUrl}/agenda?vue=mois`);
    await page.getByRole('button', { name: /Avenir/ }).or(page.getByRole('button', { name: 'Période suivante' })).first().waitFor();
    if (await page.getByRole('button', { name: /Avenir/ }).count() === 0) await page.getByRole('button', { name: 'Période suivante' }).click();
    await page.getByRole('button', { name: /Avenir/ }).click();
    await expect(dialog.getByText('La présence se note à partir du jour du rendez-vous.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Annuler le rendez-vous' }).click();
    const cancelDialog = page.getByRole('alertdialog');
    await expect(cancelDialog.getByRole('button', { name: 'Absence (sans prévenir)' })).toHaveCount(0);
    await cancelDialog.getByRole('button', { name: 'Confirmer l\'annulation' }).click();
    await expect(cancelDialog).toHaveCount(0);
    await page.goto(`${instance.baseUrl}/patients/${patients[2]}`);
    await expect(card).toContainText(/Rendez-vous annulés\s*:\s*1/);
    await expect(card).toContainText(/dans OsteoSoft, par \S+/);
    await page.screenshot({ path: test.info().outputPath('fiche.png') });

    // Liste des patients : « sans excuse notee » ecarte l'absence excusee.
    await page.goto(`${instance.baseUrl}/patients?absent=1`);
    await expect(page.getByText(/Excusee/i).first()).toBeVisible();
    await page.goto(`${instance.baseUrl}/patients?nonExcuse=1`);
    await expect(page.getByText(/Retardataire|Excusee/i)).toHaveCount(0);

    // Telephone : le choix tient dans la largeur, boutons assez grands ; pas de presence avant le jour.
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(`${instance.baseUrl}/agenda?vue=jour`);
    await event(/Retardataire/).click();
    for (const name of ['Venu', 'Venu en retard', 'Absent', 'Absent excusé']) {
      await choice(name).scrollIntoViewIfNeeded();
      const box = await choice(name).boundingBox();
      if (!box) throw new Error(`${name} introuvable`);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(360);
    }
    await page.screenshot({ path: test.info().outputPath('telephone.png') });
    await choice('Venu').click();
    await expect(dialog.locator('.wc-status-badge')).toHaveText('Terminé');
    await page.keyboard.press('Escape');

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${instance.baseUrl}/agenda?vue=mois`);
    await page.screenshot({ path: test.info().outputPath('mois.png') });
    await expect(page.getByRole('button', { name: /Excusee.*Absent excusé/ }).locator('.wc-attendance-mark')).toBeVisible();
    await page.goto(`${instance.baseUrl}/agenda?vue=semaine`);
    await expect(page.getByRole('button', { name: /Excusee.*Absent excusé/ }).locator('.wc-attendance-mark')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('semaine.png') });
  } finally {
    await instance.stop();
  }
});
