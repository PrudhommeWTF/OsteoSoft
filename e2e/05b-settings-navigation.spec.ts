import { readFileSync } from 'node:fs';

import { test, expect } from '@playwright/test';

import { OFFICE_NAME, ensureLoggedIn } from './helpers/app';

// Parcours 5b : menu des parametres range par sujet. Un cabinet s'ouvre dans
// la page (plus dans une fenetre), reste ouvert apres l'enregistrement, et ne
// se quitte pas sans confirmation quand il a ete modifie.

test('parametres : vue d ensemble, recherche, cabinet ouvert dans la page, extension Doctolib', async ({ page }) => {
  await ensureLoggedIn(page);
  await page.goto('/parametres');

  await expect(page.getByRole('heading', { name: "Vue d'ensemble", level: 2 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'À terminer' })).toBeVisible();

  // La recherche ne garde que les rubriques qui parlent du mot tape.
  const menu = page.getByRole('navigation', { name: 'Rubriques des paramètres' });
  await menu.getByRole('searchbox').fill('tarif');
  await expect(menu.getByRole('button')).toHaveText(['Factures et paiements']);
  await menu.getByRole('searchbox').fill('');

  // Le cabinet s'ouvre dans la page, sans fenetre.
  await menu.getByRole('button', { name: 'Identité et coordonnées' }).click();
  await expect(page.locator('#office-name')).toHaveValue(OFFICE_NAME);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const city = page.locator('#office-city');
  await city.fill('Rennes');
  await expect(page.getByText('Modifications non enregistrées')).toBeVisible();

  // Changer de rubrique generale avec des modifications : confirmation, refus = on reste.
  page.once('dialog', (dialog) => void dialog.dismiss());
  await menu.getByRole('button', { name: 'Sauvegardes' }).click();
  await expect(city).toHaveValue('Rennes');

  await page.getByRole('button', { name: 'Enregistrer le cabinet' }).click();
  await expect(page.getByText('Cabinet enregistré.')).toBeVisible();
  await expect(city).toHaveValue('Rennes');
  await expect(page.getByText('Modifications non enregistrées')).toHaveCount(0);

  // Les autres rubriques du cabinet et du logiciel s'ouvrent depuis le meme menu.
  for (const name of ['Horaires et agenda', 'Consultations', 'Factures et paiements', 'Courriers', 'Accès à ce cabinet', 'Mon compte', 'Équipe et accès', 'Sauvegardes', 'Import et reprise', 'Système', 'Mes cabinets']) {
    await menu.getByRole('button', { name, exact: true }).click();
    await expect(menu.getByRole('button', { name, exact: true })).toHaveAttribute('aria-current', 'page');
  }

  // La valeur enregistree est bien celle relue depuis le serveur.
  await page.reload();
  await page.getByRole('navigation', { name: 'Rubriques des paramètres' }).getByRole('button', { name: 'Identité et coordonnées' }).click();
  await expect(page.locator('#office-city')).toHaveValue('Rennes');

  // Administration d'un cabinet (comptes non administrateurs) : meme menu, sans recherche ni compte.
  await page.goto('/administration-cabinet');
  const officeMenu = page.getByRole('navigation', { name: 'Rubriques des paramètres' });
  await expect(officeMenu.getByRole('button', { name: 'Mes cabinets' })).toHaveAttribute('aria-current', 'page');
  await expect(officeMenu.getByRole('button', { name: 'Factures et paiements' })).toBeVisible();
  await expect(officeMenu.getByRole('button', { name: 'Mon compte' })).toHaveCount(0);
  await expect(officeMenu.getByRole('searchbox')).toHaveCount(0);

  // Système → Intégrations : les deux paquets de l'extension Doctolib se téléchargent, chacun avec sa procédure.
  // (Dans ce parcours pour ne pas ajouter une connexion : l'instance de test en limite le nombre.)
  await page.goto('/parametres?section=integrations');

  await expect(page.locator('#doctolib-server-url')).toHaveText(new URL(page.url()).origin);

  await expect(page.locator('#doctolib-install-chrome')).toContainText('Charger l\'extension non empaquetée');
  const chrome = page.waitForEvent('download');
  await page.getByRole('link', { name: /Télécharger l'extension pour Chrome/ }).click();
  expect((await chrome).suggestedFilename()).toBe('osteosoft-doctolib-chrome.zip');

  await page.getByText('Safari (Mac)').click();
  await expect(page.locator('#doctolib-install-safari')).toContainText('Autoriser les extensions non signées');
  const safari = page.waitForEvent('download');
  await page.getByRole('link', { name: /Télécharger l'extension pour Safari/ }).click();
  const file = await (await safari).path();
  // Un vrai zip, pas la page d'accueil renvoyée par défaut pour une adresse inconnue.
  expect(readFileSync(file).subarray(0, 2).toString()).toBe('PK');
});
