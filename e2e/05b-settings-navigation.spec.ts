import { readFileSync } from 'node:fs';

import { test, expect } from '@playwright/test';

import { ensureLoggedIn, createPatient } from './helpers/app';

// Parcours 5b : onglets et lignes de la page Paramètres. Une ligne montre la valeur enregistree et
// s'ouvre sur place ; modifiee, elle ne se quitte pas sans confirmation.

test('parametres : onglets, recherche, ligne modifiee sur place, extension Doctolib', async ({ page }) => {
  test.setTimeout(120_000);
  await ensureLoggedIn(page);
  await page.goto('/parametres');

  const tabs = page.getByRole('navigation', { name: 'Rubriques des paramètres' });
  const search = page.getByRole('searchbox', { name: 'Chercher un réglage' });
  const cityEditor = page.locator('#office-city');
  await expect(tabs.getByRole('button', { name: 'Cabinet' })).toHaveAttribute('aria-current', 'page');

  // La recherche trouve une ligne dans n'importe quel onglet et l'ouvre.
  await search.fill('gmail');
  await page.getByRole('button', { name: /^Autre messagerie \(SMTP\)/ }).click();
  await expect(tabs.getByRole('button', { name: 'Connexions' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('group', { name: 'Autre messagerie (SMTP)' })).toBeVisible();
  await search.fill('siret');
  await page.getByRole('button', { name: /^Numéros professionnels/ }).click();
  await expect(page.locator('#profile-siret')).toBeVisible();
  await search.fill('zzz');
  await expect(page.getByText('Aucun réglage ne correspond')).toBeVisible();
  await search.fill('');

  // Une ligne s'ouvre dans la page, sans fenetre.
  await tabs.getByRole('button', { name: 'Cabinet' }).click();
  await page.getByRole('button', { name: 'Modifier : Adresse' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await cityEditor.fill('Rennes');

  // Autre ligne, autre onglet, son nom en bas du menu : la saisie en cours n'est jamais perdue sans accord.
  await page.getByRole('button', { name: 'Modifier : Nom et logo' }).click();
  await expect(page.getByText('« Adresse » est modifié. Enregistrez ou annulez d\'abord.')).toBeVisible();
  await expect(cityEditor).toHaveValue('Rennes');
  page.once('dialog', (dialog) => void dialog.dismiss());
  await tabs.getByRole('button', { name: 'Données' }).click();
  await expect(cityEditor).toHaveValue('Rennes');
  const account = page.getByTitle('Ouvrir mon compte');
  page.once('dialog', (dialog) => void dialog.dismiss());
  await account.click();
  await expect(cityEditor).toHaveValue('Rennes');

  // Enregistrer referme la ligne, qui montre la nouvelle valeur.
  await page.getByRole('group', { name: 'Adresse' }).getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByText('Cabinet enregistré.')).toBeVisible();
  await expect(cityEditor).toHaveCount(0);
  await expect(page.locator('app-setting-row').filter({ hasText: 'Adresse' }).first()).toContainText('Rennes');

  // Annuler apres une modification : la valeur enregistree revient.
  await page.getByRole('button', { name: 'Modifier : Adresse' }).click();
  await cityEditor.fill('Brest');
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('group', { name: 'Adresse' }).getByRole('button', { name: 'Annuler' }).click();
  await expect(cityEditor).toHaveCount(0);
  await page.getByRole('button', { name: 'Modifier : Adresse' }).click();
  await expect(cityEditor).toHaveValue('Rennes');
  await expect(page).toHaveURL(/reglage=adresse/);

  // Rechargee, la page rouvre la meme ligne.
  await page.reload();
  await expect(cityEditor).toHaveValue('Rennes');

  // Tous les onglets s'ouvrent, et chaque ligne de chacun aussi, sans erreur.
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  for (const name of ['Équipe', 'Mon compte', 'Connexions', 'Données', 'Cabinet']) {
    await tabs.getByRole('button', { name }).click();
    await expect(tabs.getByRole('button', { name })).toHaveAttribute('aria-current', 'page');
    const rows = page.locator('app-setting-row');
    await expect(rows.first()).toBeVisible();
    for (let index = 0; index < await rows.count(); index += 1) {
      const row = rows.nth(index);
      const label = (await row.getByRole('heading').first().textContent())?.trim() ?? '';
      if (label === 'Administrateurs') continue; // ouvre la fenetre « Ajouter un utilisateur »
      await row.locator('.set-row-action').click();
      await expect(row.getByRole('group', { name: label, exact: true })).toBeVisible();
    }
  }
  expect(errors).toEqual([]);

  // Les adresses d'avant mènent toujours au bon réglage.
  for (const [address, label] of [
    ['section=data-management&onglet=import', 'Depuis WebOsteo'],
    ['section=data-management&onglet=rgpd', 'Dossier d\'un patient'],
    ['section=data-management&onglet=cleanup&correction=duplicates', 'Patients en double'],
    ['section=data-management&onglet=cleanup&correction=banks', 'Fautes de saisie'],
    ['section=data-management&onglet=backup-restore', 'Télécharger une sauvegarde'],
    ['section=audit-logs', 'Historique des actions'],
    ['section=integrations&integration=microsoft365', 'Microsoft 365']
  ]) {
    await page.goto(`/parametres?${address}`);
    await expect(page.getByRole('group', { name: label, exact: true })).toBeVisible();
  }

  // Le nom de la personne, en bas du menu, ouvre « Mon compte » ; il suit le profil enregistre.
  await account.click();
  await expect(tabs.getByRole('button', { name: 'Mon compte' })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('button', { name: 'Modifier : Identité' }).click();
  await page.locator('#profile-first-name').fill('Alix');
  await page.locator('#profile-last-name').fill('Démo');
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(account).toContainText('Alix Démo');
  await expect(account).toContainText('AD');

  // Fiche RGPD du cabinet : générée avec les coordonnées du cabinet.
  await page.goto('/parametres?section=offices&reglage=fiche-rgpd');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Télécharger le PDF' }).click();
  const pdf = await download;
  expect(pdf.suggestedFilename()).toBe('fiche_rgpd_cabinet.pdf');
  const content = readFileSync(await pdf.path()).toString('latin1');
  expect(content).toContain('Vos donn');
  expect(content).toContain('Rennes');

  // Administration d'un cabinet (comptes non administrateurs) : memes lignes, sans recherche ni compte.
  await page.goto('/administration-cabinet');
  await expect(tabs.getByRole('button', { name: 'Cabinet' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('button', { name: 'Modifier : Prestations et tarifs' })).toBeVisible();
  await expect(tabs.getByRole('button', { name: 'Mon compte' })).toHaveCount(0);
  await expect(search).toHaveCount(0);

  // Connexions : les paquets de l'extension Doctolib se téléchargent, chacun avec sa procédure.
  // (Dans ce parcours pour ne pas ajouter une connexion : l'instance de test en limite le nombre.)
  await page.goto('/parametres?section=integrations&reglage=doctolib');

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
  await page.getByRole('button', { name: 'Modifier : Microsoft 365' }).click();
  await expect(page.locator('#doctolib-server-url')).toHaveCount(0);
  await expect(page).toHaveURL(/reglage=microsoft365/);
  const ms365 = page.getByRole('group', { name: 'Microsoft 365' });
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
  await expect(page.getByText('praticien@cabinet.example', { exact: true })).toBeVisible({ timeout: 20_000 });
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
  await expect(dialog.getByLabel('Objet')).toHaveValue('Votre facture d\'ostéopathie');
  // L'objet est le même pour toutes les factures : le numéro et la date sont dans le message.
  await expect(dialog.getByLabel('Message')).toHaveValue(/ci-joint votre facture n° \S+ du \d{2}\/\d{2}\/\d{4}\.$/);
  await expect(dialog.getByText(/\.pdf$/)).toBeVisible();

  // Le patient n'a pas d'adresse enregistree : l'envoi est bloque tant qu'elle manque.
  await dialog.getByRole('button', { name: 'Envoyer', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Saisissez l\'adresse e-mail du destinataire');

  await dialog.getByLabel('Destinataire').fill('patient@exemple.fr');
  await dialog.getByRole('button', { name: 'Envoyer', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('E-mail envoyé depuis praticien@cabinet.example');
  await dialog.getByRole('button', { name: 'Fermer' }).last().click();
  await expect(dialog).toBeHidden();

  // Même objet et même message quand la facture part de la fiche patient.
  await page.goto(page.url().replace(/(\/patients\/\d+).*/, '$1'));
  await page.getByRole('tab', { name: /Facturation/ }).click();
  await expect(page.locator('.pd-invoice-num')).toHaveCount(1);
  await page.getByRole('button', { name: /^Envoyer par e-mail / }).first().click();
  await expect(dialog.getByLabel('Objet')).toHaveValue('Votre facture d\'ostéopathie');
  await expect(dialog.getByLabel('Message')).toHaveValue(/ci-joint votre facture n° \S+ du \d{2}\/\d{2}\/\d{4}\.$/);
  await dialog.getByRole('button', { name: 'Annuler' }).click();

  // Envoi d'e-mail (SMTP) : un faux serveur local (voir e2e/serve-for-e2e.mjs). Un mauvais mot de passe
  // n'enregistre rien ; le bon est verifie puis enregistre, et Microsoft 365 reste prioritaire.
  await page.goto('/parametres?section=integrations&integration=smtp');
  const smtp = page.getByRole('group', { name: 'Autre messagerie (SMTP)' });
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

  // Sur un téléphone : les onglets défilent, jamais la page ; la ligne s'ouvre au même endroit.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/parametres');
  await tabs.getByRole('button', { name: 'Données' }).click();
  await page.getByRole('button', { name: 'Modifier : Rappel de sauvegarde' }).click();
  await expect(page.getByRole('group', { name: 'Rappel de sauvegarde' })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // Un lien direct vers une rubrique (cloche des mises à jour) l'ouvre.
  await page.goto('/parametres?section=mises-a-jour');
  await expect(page.getByRole('heading', { name: 'Version', level: 3 })).toBeVisible();
});
