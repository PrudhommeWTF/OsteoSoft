import { createRequire } from 'node:module';

import { test, expect, type Page } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance, type Instance } from './helpers/instance';

const Database = createRequire(__filename)('better-sqlite3');
const JSZip = createRequire(__filename)('jszip');

// Parcours 14 : reprise WebOsteo avec la sauvegarde et l'export « base dechiffree » (WebOsteo 3.9.0),
// depuis les parametres. Donnees fictives, sur sa propre instance.

function buildBase(clear: boolean): Buffer {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE config (id INTEGER, nom TEXT, valeur TEXT);
    CREATE TABLE patient (id INTEGER, nom TEXT, prenom TEXT, date_naissance TEXT, sexe TEXT, telephone1 TEXT, telephone2 TEXT, email TEXT, code_postal TEXT, ville TEXT, secu TEXT, created TEXT);
    INSERT INTO config VALUES (1, 'version', '3.9.0')${clear ? '' : ", (2, 'crypted', '1')"};
    CREATE TABLE courrier_entrant (id INTEGER, patient INTEGER, consultation TEXT, titre TEXT, created TEXT);
    INSERT INTO courrier_entrant VALUES (1, 1, '', 'courrier.txt', '20240110');
    INSERT INTO patient VALUES (1, '${clear ? 'ZORGLUB' : 'KioqKioqKioqKioqKioq'}', 'Odette', '19800517', 'f', '${clear ? '0600000001' : 'KioqKioqKioqKioqKioqKioqKio='}', '', '', '', '', '', '20200101');
  `);
  const buffer = db.serialize();
  db.close();
  return buffer;
}

const file = (name: string, buffer: Buffer) => ({ name, mimeType: 'application/octet-stream', buffer });

async function openImport(page: Page, instance: Instance): Promise<void> {
  await page.goto(`${instance.baseUrl}/login`);
  await page.locator('#username').fill(ADMIN_USERNAME);
  await page.locator('#password').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await page.waitForURL('**/accueil');

  await page.goto(`${instance.baseUrl}/parametres`);
  await page.getByRole('navigation', { name: 'Rubriques des paramètres' }).getByRole('button', { name: 'Données' }).click();
  await page.getByRole('button', { name: 'Ouvrir : Depuis WebOsteo' }).click();
  await page.locator('#webosteo-import-office').selectOption({ label: 'Cabinet de reprise' });
}

test('import WebOsteo : la base dechiffree donne les noms en clair', async ({ page }) => {
  test.setTimeout(120_000);
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet de reprise');
    await openImport(page, instance);
    await page.locator('#webosteo-import-file').setInputFiles({ name: 'webosteo.data', mimeType: 'application/octet-stream', buffer: buildBase(false) });
    await page.locator('#webosteo-listing-file').setInputFiles({ name: 'webosteo-dechiffree.sqlite', mimeType: 'application/octet-stream', buffer: buildBase(true) });
    await page.locator('#webosteo-mode-complete').check();
    await page.getByRole('button', { name: 'Compléter depuis WebOsteo' }).click();
    await expect(page.getByText('1/1 fiche(s) rapprochée(s).')).toBeVisible();

    await page.goto(`${instance.baseUrl}/patients`);
    await expect(page.getByText('ZORGLUB').first()).toBeVisible();
  } finally {
    await instance.stop();
  }
});

test('import WebOsteo : documents effaces seulement apres une seconde confirmation, envoi trop gros refuse', async ({ page }) => {
  test.setTimeout(120_000);
  const instance = await startInstance({ API_LARGE_BODY_LIMIT: '200kb' });
  try {
    await createOffice(instance, 'Cabinet de reprise');
    await openImport(page, instance);
    const backup = page.locator('#webosteo-import-file');
    const result = page.getByText("Résultat de l'import WebOsteo");
    const documentsDialog = page.getByRole('dialog', { name: 'Des documents seraient effacés' });
    const replace = async () => {
      await page.getByRole('button', { name: "Lancer l'import WebOsteo" }).click();
      await page.getByRole('dialog', { name: 'Confirmer le remplacement des données' }).getByRole('button', { name: 'Confirmer et importer' }).click();
    };

    const zip = new JSZip();
    zip.file('webosteo.data', buildBase(false));
    zip.file('patients/courrier.txt', 'Texte fictif');
    await backup.setInputFiles(file('webosteo.bck', await zip.generateAsync({ type: 'nodebuffer' })));
    await replace();
    await expect(page.getByText('Documents: 1 —')).toBeVisible();

    // Base seule : la confirmation du remplacement ne suffit pas.
    await backup.setInputFiles(file('webosteo-dechiffree.sqlite', buildBase(true)));
    await replace();
    await expect(documentsDialog).toContainText('1 document(s)');
    await page.keyboard.press('Escape');
    await expect(documentsDialog).toHaveCount(0);
    await expect(result).toHaveCount(0);
    await replace();
    await documentsDialog.getByRole('button', { name: 'Effacer les documents et importer' }).click();
    await expect(page.getByText('Documents: 0 —')).toBeVisible();

    // Chaque fichier passe seul, pas les deux ensemble : refus avant l'envoi.
    let sent = 0;
    page.on('request', (request) => { if (request.url().endsWith('/webosteo-import')) sent += 1; });
    await backup.setInputFiles(file('webosteo.bck', Buffer.alloc(100 * 1024)));
    await page.locator('#webosteo-listing-file').setInputFiles(file('webosteo-dechiffree.sqlite', Buffer.alloc(100 * 1024)));
    await page.getByRole('button', { name: "Lancer l'import WebOsteo" }).click();
    await expect(page.getByText('Les deux fichiers sont trop volumineux pour un seul envoi')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(sent).toBe(0);
  } finally {
    await instance.stop();
  }
});
