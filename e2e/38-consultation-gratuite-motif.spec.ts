import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 38 : le praticien dit en un clic pourquoi la consultation est gratuite, avec un commentaire.
// Rien ne se perd, ni sur une consultation enregistree, ni avant le premier enregistrement.
// Sur sa propre instance, avec une seule connexion. Donnees inventees.

test('consultation gratuite : motif en un clic et commentaire', async ({ page }) => {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet gratuit');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');

    const headers = { 'x-csrf-token': (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const created = await page.request.post(`${instance.baseUrl}/api/patients`, {
      data: { sex: 'Femme', lastName: 'Gratuite', firstName: 'Alix', consentSigned: true }, headers
    });
    expect(created.status(), await created.text()).toBe(201);
    const { patient } = await created.json();
    const patientUrl = `${instance.baseUrl}/patients/${patient.id}`;

    const free = page.getByRole('button', { name: 'Consultation gratuite' });
    const reason = (name: string) => page.getByRole('button', { name, exact: true });
    const comment = page.locator('#cw-free-comment');
    const status = page.locator('#cw-free-help [role=status]');

    // Nouvelle consultation, pas encore enregistree : le choix survit au depart de l'ecran (brouillon).
    await page.goto(`${patientUrl}/consultations/nouvelle`);
    await page.locator('.cw-title-input').fill('Séance offerte');
    await page.getByRole('tab', { name: /Paiement/ }).click();
    await free.click();
    await reason('SAV').click();
    await comment.fill('Revue après la séance du 12');
    const draft = page.waitForResponse((r) => r.url().includes('/consultation-drafts/') && r.request().method() === 'PUT' && r.ok()
      && (r.request().postData() ?? '').includes('Revue après'));
    await draft;
    page.on('dialog', (dialog) => void dialog.accept());
    await page.goto(`${patientUrl}/consultations/nouvelle?onglet=paiement`);
    await expect(reason('SAV')).toHaveAttribute('aria-pressed', 'true');
    await expect(comment).toHaveValue('Revue après la séance du 12');

    // Premier enregistrement : le motif part avec la consultation.
    await page.getByRole('button', { name: 'Enregistrer et continuer' }).click();
    await expect(page).toHaveURL(/\/consultations\/\d+/);
    await page.reload();
    await expect(reason('SAV')).toHaveAttribute('aria-pressed', 'true');

    // Consultation enregistree : un autre motif remplace le premier, le commentaire s'enregistre seul.
    await reason('Envoyé aux urgences').click();
    await expect(reason('SAV')).toHaveAttribute('aria-pressed', 'false');
    await comment.fill('Adressée aux urgences, courrier remis');
    await expect(status).toHaveText('Enregistré.');
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    await page.reload();
    await expect(reason('Envoyé aux urgences')).toHaveAttribute('aria-pressed', 'true');
    await expect(comment).toHaveValue('Adressée aux urgences, courrier remis');

    // « Facturer » clique par erreur : le texte revient. Un second clic sur le motif le retire.
    await page.getByRole('button', { name: 'Facturer la consultation' }).click();
    await free.click();
    await expect(comment).toHaveValue('Adressée aux urgences, courrier remis');
    await reason('Envoyé aux urgences').click();
    await expect(status).toHaveText('Enregistré.');
    await page.reload();
    await expect(reason('Envoyé aux urgences')).toHaveAttribute('aria-pressed', 'false');
    await expect(comment).toHaveValue('Adressée aux urgences, courrier remis');

    // Commentaire tape puis ecran quitte aussitot : garde.
    await comment.fill('Dernière phrase');
    await page.getByRole('button', { name: 'Enregistrer et fermer' }).click();
    await expect(page).toHaveURL(/\/patients\/\d+$/);
    await expect(page.locator('.pd-billing-pill--free')).toHaveText('Gratuite');
    await expect.poll(async () => (await (await page.request.get(`${instance.baseUrl}/api/patients/${patient.id}/consultations`)).json())
      .consultations[0].freeComment).toBe('Dernière phrase');
  } finally {
    await instance.stop();
  }
});
