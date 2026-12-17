import { readFileSync } from 'node:fs';

import { test, expect } from '@playwright/test';

import { OFFICE_NAME, ensureLoggedIn, createPatient } from './helpers/app';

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

  // Fiche RGPD du cabinet : générée avec les coordonnées du cabinet.
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Télécharger le PDF' }).click();
  const pdf = await download;
  expect(pdf.suggestedFilename()).toBe('fiche_rgpd_cabinet.pdf');
  const content = readFileSync(await pdf.path()).toString('latin1');
  expect(content).toContain('Vos donn');
  expect(content).toContain('Rennes');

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

  await page.getByText('Firefox', { exact: true }).click();
  await expect(page.locator('#doctolib-install-firefox')).toContainText('Charger un module complémentaire temporaire');
  const firefox = page.waitForEvent('download');
  await page.getByRole('link', { name: /Télécharger l'extension pour Firefox/ }).click();
  expect((await firefox).suggestedFilename()).toBe('osteosoft-doctolib-firefox.zip');

  await page.getByText('Safari (Mac)').click();
  await expect(page.locator('#doctolib-install-safari')).toContainText('Autoriser les extensions non signées');
  const safari = page.waitForEvent('download');
  await page.getByRole('link', { name: /Télécharger l'extension pour Safari/ }).click();
  const file = await (await safari).path();
  // Un vrai zip, pas la page d'accueil renvoyée par défaut pour une adresse inconnue.
  expect(readFileSync(file).subarray(0, 2).toString()).toBe('PK');

  // Microsoft 365 : envoi d'une facture depuis la boite du praticien. Le serveur de test est
  // branche sur un FAUX Microsoft local (voir e2e/serve-for-e2e.mjs) : aucun appel reseau reel.
  // (Dans ce parcours aussi, pour la meme raison : ne pas ajouter une connexion.)
  // Les intégrations se choisissent dans le menu vertical : une seule est affichée à la fois.
  const integrations = page.getByRole('navigation', { name: 'Intégrations' });
  await integrations.getByRole('button', { name: 'Microsoft 365' }).click();
  await expect(page.locator('#doctolib-server-url')).toHaveCount(0);
  await expect(page).toHaveURL(/integration=microsoft365/);
  await expect(page.getByRole('heading', { name: 'Microsoft 365' })).toBeVisible();
  const ms365 = page.locator('section[aria-labelledby="ms365-card-title"]');
  await expect(page.getByText('La connexion sera possible une fois l\'application du cabinet enregistrée.')).toBeVisible();

  // 1. Application du cabinet : un identifiant mal forme est refuse, un identifiant valide est enregistre.
  await page.locator('#ms365-client-id').fill('pas-un-identifiant');
  await ms365.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Identifiant d\'application invalide' })).toBeVisible();

  await page.locator('#ms365-client-id').fill('11111111-2222-3333-4444-555555555555');
  await ms365.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(page.getByText('Application Microsoft 365 enregistrée pour ce cabinet.')).toBeVisible();

  // 2. Compte du praticien : connexion par code (l'instance de test est en HTTP).
  await page.getByRole('button', { name: 'Se connecter avec un code' }).click();
  await expect(page.getByText('E2E-CODE')).toBeVisible();
  await expect(page.getByText('praticien@cabinet.example')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Déconnecter ce compte' })).toBeVisible();

  // 3. Une facture, puis son envoi au patient.
  await createPatient(page, { lastName: `Courriel${Date.now().toString().slice(-6)}`, firstName: 'Alix' });
  await page.getByRole('link', { name: 'Nouvelle consultation' }).click();
  await page.locator('.cw-title-input').fill('Consultation a envoyer');
  await page.getByRole('tab', { name: 'Paiement' }).click();
  await page.getByRole('button', { name: 'Facturer la consultation' }).click();
  await page.locator('input[formcontrolname="amountHt"]').fill('60');
  await page.getByRole('button', { name: 'Générer la facture acquittée' }).click();
  await expect(page.getByText(/Facture n°/)).toBeVisible();

  await page.getByRole('button', { name: 'Envoyer la facture par e-mail' }).click();
  const dialog = page.getByRole('dialog', { name: 'Envoyer par e-mail' });
  await expect(dialog.getByText('Envoyé depuis praticien@cabinet.example')).toBeVisible();
  await expect(dialog.getByLabel('Objet')).toHaveValue('Votre facture');
  await expect(dialog.getByText(/\.pdf$/)).toBeVisible();

  // Le patient n'a pas d'adresse enregistree : l'envoi est bloque tant qu'elle manque.
  await dialog.getByRole('button', { name: 'Envoyer', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Saisissez l\'adresse e-mail du destinataire');

  await dialog.getByLabel('Destinataire').fill('patient@exemple.fr');
  await dialog.getByRole('button', { name: 'Envoyer', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('E-mail envoyé depuis praticien@cabinet.example');
  await dialog.getByRole('button', { name: 'Fermer' }).last().click();
  await expect(dialog).toBeHidden();

  // Envoi d'e-mail (SMTP) : un faux serveur local (voir e2e/serve-for-e2e.mjs). Un mauvais mot de passe
  // n'enregistre rien ; le bon est verifie puis enregistre, et Microsoft 365 reste prioritaire.
  await page.goto('/parametres?section=integrations&integration=smtp');
  const smtp = page.locator('section[aria-labelledby="smtp-card-title"]');
  await expect(smtp.getByText('Gmail refuse votre mot de passe habituel')).toBeVisible();
  await smtp.getByLabel('Fournisseur').selectOption('other');
  await smtp.getByLabel('Serveur d\'envoi (SMTP)').fill('127.0.0.1');
  await smtp.getByLabel('Port').selectOption('2525');
  await smtp.getByLabel('Identifiant').fill('praticien@cabinet.example');
  await smtp.getByLabel('Mot de passe').fill('mauvais');
  await smtp.getByLabel('Adresse d\'expédition').fill('praticien@cabinet.example');
  await smtp.getByRole('button', { name: 'Vérifier et enregistrer' }).click();
  await expect(smtp.getByRole('alert')).toContainText('mot de passe d\'application');
  await smtp.getByLabel('Mot de passe').fill('mot-de-passe-e2e');
  await smtp.getByRole('button', { name: 'Vérifier et enregistrer' }).click();
  await expect(smtp.getByRole('status')).toContainText('Microsoft 365 étant connecté');
  await expect(smtp.getByRole('button', { name: 'Supprimer ces réglages' })).toBeVisible();

  // Fiche Google du cabinet : les horaires d'OsteoSoft sont publies sur la fiche, apres comparaison.
  // Le serveur de test est branche sur un FAUX Google local (voir e2e/serve-for-e2e.mjs).
  await page.goto('/parametres');
  await page.getByRole('navigation', { name: 'Rubriques des paramètres' }).getByRole('button', { name: 'Horaires et agenda', exact: true }).click();
  await page.getByRole('button', { name: 'Ajouter une plage horaire le Mardi' }).click();
  await page.getByRole('button', { name: 'Enregistrer le cabinet' }).click();
  await expect(page.getByText('Cabinet enregistré.')).toBeVisible();

  await page.goto('/parametres?section=integrations&integration=google');
  const google = page.locator('section[aria-labelledby="google-card-title"]');
  await expect(google.getByText('La connexion sera possible une fois le projet Google enregistré.')).toBeVisible();
  await google.locator('#google-client-id').fill('123456789012-abcdefghijklmnop.apps.googleusercontent.com');
  await google.locator('#google-client-secret').fill('secret-e2e');
  await google.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(google.getByText('Projet Google enregistré pour ce cabinet.')).toBeVisible();

  // Aller-retour chez (le faux) Google, puis choix de la fiche.
  await google.getByRole('button', { name: 'Se connecter avec Google' }).click();
  await expect(google.getByText('Compte Google connecté. Choisissez maintenant la fiche du cabinet.')).toBeVisible();
  await google.getByRole('button', { name: 'Choisir la fiche' }).click();
  await google.getByLabel('Fiche à mettre à jour').selectOption('locations/42');
  await google.getByRole('button', { name: 'Utiliser cette fiche' }).click();
  await expect(google.getByText('Cabinet E2E sur Google', { exact: true })).toBeVisible();

  // Rien n'est publie avant la comparaison : Google affiche le lundi, OsteoSoft apporte le mardi.
  await google.getByRole('button', { name: 'Comparer avec la fiche Google' }).click();
  await expect(google.getByRole('row', { name: /Lundi/ })).toContainText('09:00 – 18:00');
  const tuesday = google.getByRole('row', { name: /Mardi/ });
  await expect(tuesday).toContainText('Fermé');
  await expect(tuesday).toContainText('09:00 – 12:00');
  await expect(tuesday).toContainText('Modifié');

  await google.getByRole('button', { name: 'Publier ces horaires sur Google' }).click();
  await expect(google.getByText(/Horaires publiés sur la fiche Google/)).toBeVisible();
  await expect(google.getByText(/Dernière publication depuis OsteoSoft/)).toBeVisible();

  // La fiche (du faux Google) porte maintenant les horaires d'OsteoSoft : plus aucun ecart.
  await google.getByRole('button', { name: 'Comparer avec la fiche Google' }).click();
  await expect(google.getByRole('row', { name: /Mardi/ })).toContainText('09:00 – 12:00');
  await expect(google.getByText('Modifié')).toHaveCount(0);

  // Sur un téléphone, le menu et la rubrique ne tiennent pas côte à côte : la rubrique choisie
  // remplace le menu (au lieu de s'afficher sous un long menu), et un bouton ramène au menu.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/parametres');

  const phoneMenu = page.getByRole('navigation', { name: 'Rubriques des paramètres' });
  const back = page.getByRole('button', { name: 'Toutes les rubriques' });
  await expect(phoneMenu).toBeVisible();
  await expect(back).toBeHidden();

  await phoneMenu.getByRole('button', { name: 'Sauvegardes', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sauvegardes', level: 2 })).toBeInViewport();
  await expect(phoneMenu).toBeHidden();

  await back.click();
  await expect(phoneMenu).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sauvegardes', level: 2 })).toBeHidden();

  // Un lien direct vers une rubrique (cloche des mises à jour) l'ouvre sans passer par le menu.
  await page.goto('/parametres?section=mises-a-jour');
  await expect(back).toBeVisible();
  await expect(phoneMenu).toBeHidden();

  // Sur ordinateur, menu et rubrique restent côte à côte, sans bouton de retour.
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(phoneMenu).toBeVisible();
  await expect(back).toBeHidden();
});
