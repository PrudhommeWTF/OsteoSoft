import { test, expect } from '@playwright/test';
import { ensureLoggedIn, createPatient } from './helpers/app';

// Parcours 2 : creation d'un patient puis d'une consultation.
//
// Coeur metier du logiciel. Le premier scenario cree un patient via l'assistant
// et verifie qu'il apparait dans la liste. Le second ouvre ce patient et cree une
// consultation, puis verifie qu'elle est bien rattachee au dossier.
//
// L'instance est partagee : le patient cree au premier scenario est reutilise au
// second (describe.serial). Un suffixe unique evite les collisions entre executions.

const SUFFIX = Date.now().toString().slice(-6);
const LAST_NAME = `Test${SUFFIX}`;
const FIRST_NAME = 'Camille';

test.describe.serial('Creation patient et consultation', () => {
  test.beforeEach(async ({ page }) => {
    await ensureLoggedIn(page);
  });

  test('creer un patient l ajoute a la liste', async ({ page }) => {
    await createPatient(page, { lastName: LAST_NAME, firstName: FIRST_NAME, sex: 'Femme' });

    // La creation mene a la fiche du patient, avec la suite proposee.
    await expect(page.getByText('Que souhaitez-vous faire maintenant ?')).toBeVisible();

    // Le patient figure dans la liste, meme sans rendez-vous ni consultation.
    await page.goto('/patients');
    // Recherche par nom pour eviter la pagination, puis le patient doit apparaitre.
    await page.locator('input.pat-search-input').fill(LAST_NAME);
    await expect(page.getByRole('link', { name: new RegExp(LAST_NAME, 'i') })).toBeVisible();
  });

  test('creer une consultation la rattache au dossier patient', async ({ page }) => {
    // Ouvrir le dossier du patient cree au scenario precedent.
    await page.goto('/patients');
    await page.locator('input.pat-search-input').fill(LAST_NAME);
    await page.getByRole('link', { name: new RegExp(LAST_NAME, 'i') }).click();
    await expect(page).toHaveURL(/\/patients\/\d+$/);

    // Le dossier n'a pas encore de consultation.
    await expect(page.getByText('Aucune consultation enregistrée')).toBeVisible();

    // Nouvelle consultation : les champs obligatoires (date/heure) sont pre-remplis.
    await page.getByRole('link', { name: 'Nouvelle consultation' }).click();
    await expect(page).toHaveURL(/\/consultations\/nouvelle$/);

    await page.locator('.cw-title-input').fill('Consultation de controle');
    await page.getByRole('button', { name: 'Enregistrer et fermer' }).click();

    // Retour au dossier patient, la consultation apparait.
    await expect(page).toHaveURL(/\/patients\/\d+$/);
    await expect(page.getByText('Aucune consultation enregistrée')).toBeHidden();
    await expect(page.locator('.pd-consult-card').first()).toBeVisible();
  });

  test('une saisie de consultation quittee par erreur est retrouvee dans le brouillon', async ({ page }) => {
    await page.goto('/patients');
    await page.locator('input.pat-search-input').fill(LAST_NAME);
    await page.getByRole('link', { name: new RegExp(LAST_NAME, 'i') }).click();
    await page.getByRole('link', { name: 'Nouvelle consultation' }).click();
    await expect(page).toHaveURL(/\/consultations\/nouvelle$/);

    // Saisie, puis depart immediat SANS enregistrer (mauvaise manipulation) :
    // le brouillon doit etre ecrit en quittant l'ecran, sans attendre le minuteur.
    await page.getByRole('textbox', { name: 'Motif principal' }).click();
    await page.keyboard.type('Douleur lombaire depuis trois semaines');
    await page.getByRole('button', { name: 'Annuler' }).click();
    await expect(page).toHaveURL(/\/patients\/\d+$/);

    // Retour sur une nouvelle consultation : la saisie est la, et l'ecran le dit.
    await page.getByRole('link', { name: 'Nouvelle consultation' }).click();
    await expect(page.getByText('Votre saisie a été retrouvée.')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Motif principal' })).toContainText('Douleur lombaire depuis trois semaines');
  });

  test('enregistrer et continuer puis fermer ne cree qu une seule consultation', async ({ page }) => {
    await page.goto('/patients');
    await page.locator('input.pat-search-input').fill(LAST_NAME);
    await page.getByRole('link', { name: new RegExp(LAST_NAME, 'i') }).click();
    // Le patient a deja une consultation (test precedent) : on attend son affichage avant de compter.
    await expect(page.locator('.pd-consult-card').first()).toBeVisible();
    const before = await page.locator('.pd-consult-card').count();

    await page.getByRole('link', { name: 'Nouvelle consultation' }).click();
    await page.locator('.cw-title-input').fill('Consultation en deux temps');
    await page.getByRole('button', { name: 'Enregistrer et continuer' }).click();
    // L'ecran passe en modification de la consultation creee.
    await expect(page).toHaveURL(/\/consultations\/\d+$/);

    await page.getByRole('button', { name: 'Enregistrer et fermer' }).click();
    await expect(page).toHaveURL(/\/patients\/\d+$/);
    await expect(page.locator('.pd-consult-card')).toHaveCount(before + 1);
  });

  test('une consultation marquee gratuite le reste apres rechargement', async ({ page }) => {
    await page.goto('/patients');
    await page.locator('input.pat-search-input').fill(LAST_NAME);
    await page.getByRole('link', { name: new RegExp(LAST_NAME, 'i') }).click();
    await page.getByRole('link', { name: 'Nouvelle consultation' }).click();
    await page.locator('.cw-title-input').fill('Seance offerte');
    await page.getByRole('button', { name: 'Enregistrer et continuer' }).click();
    await expect(page).toHaveURL(/\/consultations\/\d+$/);

    // Onglet de paiement : le choix « gratuite » est enregistre sur la consultation.
    await page.goto(`${page.url()}?onglet=paiement`);
    const free = page.getByRole('button', { name: 'Consultation gratuite' });
    const saved = page.waitForResponse((r) => r.url().endsWith('/billable') && r.ok());
    await free.click();
    await saved;
    await page.reload();
    await expect(free).toHaveAttribute('aria-pressed', 'true');

    // Le dossier du patient le signale.
    await page.goto(page.url().replace(/\/consultations\/.*$/, ''));
    await expect(page.locator('.pd-billing-pill--free')).toHaveText('Gratuite');
  });
});
