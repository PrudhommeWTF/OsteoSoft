import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 33 : « Courrier » sur la fiche ouvre un courrier dans la dernière consultation, « Aperçu » le montre
// sans rien enregistrer, et le destinataire est imprimé. Patient inventé.

test.use({ actionTimeout: 8_000 });

test('courrier depuis la fiche patient, aperçu sans enregistrement, destinataire imprimé', async ({ page }) => {
  const instance = await startInstance();
  try {
    const base = instance.baseUrl;
    await createOffice(instance, 'Cabinet du Test');
    await page.goto(`${base}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');
    const headers = { 'x-csrf-token': (await page.context().cookies(base)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const officeId = (await (await page.request.get(`${base}/api/offices`)).json()).offices[0].id;
    const { patient } = await (await page.request.post(`${base}/api/patients`, {
      headers, data: { sex: 'Homme', lastName: 'Martin', firstName: 'Sacha', birthDate: '1990-05-06', address1: '2 place Fictive', postalCode: '69000', city: 'Lyon', consentSigned: true, officeId }
    })).json();

    // Sans consultation, pas de bouton qui ne mènerait nulle part.
    const letterLink = page.getByRole('link', { name: 'Courrier', exact: true });
    await page.goto(`${base}/patients/${patient.id}`);
    await expect(page.getByRole('link', { name: 'Nouvelle consultation' }).first()).toBeVisible();
    await expect(letterLink).toHaveCount(0);

    const ids: number[] = [];
    for (const startedAt of ['2026-05-04T09:00:00.000Z', '2026-03-02T09:00:00.000Z']) {
      const { consultation } = await (await page.request.post(`${base}/api/patients/${patient.id}/consultations`, {
        headers, data: { startedAt, practitioner: 'Camille Démo', title: 'Séance', reasonItems: [], officeId }
      })).json();
      ids.push(consultation.id);
    }
    await page.reload();
    await letterLink.click();
    await page.waitForURL(`**/patients/${patient.id}/consultations/${ids[0]}?*`);

    const posts: string[] = [];
    page.on('request', (request) => { if (request.method() === 'POST' && request.url().endsWith('/documents')) posts.push(request.postDataJSON().contentBase64); });
    // Destinataire proposé : l'adresse postale du patient, depuis la fiche comme depuis « Nouveau courrier ».
    const recipient = page.locator('#cw-letter-recipient');
    await expect(recipient).toHaveValue('MARTIN Sacha\n2 place Fictive\n69000 Lyon');
    await page.locator('.cw-letter-compose').getByRole('button', { name: 'Annuler' }).click();
    await page.getByRole('button', { name: 'Nouveau courrier' }).click();
    await expect(recipient).toHaveValue('MARTIN Sacha\n2 place Fictive\n69000 Lyon');
    await recipient.fill('Dr Dominique Exemple\n1 rue Inventée\n75000 Paris');
    await page.locator('#cw-letter-subject').fill('Compte rendu');
    await page.locator('#cw-letter-content').fill('Bonjour,\nTexte du courrier.');

    // Aperçu : un onglet avec le PDF, le courrier reste ouvert, le dossier ne change pas.
    // Sans lecteur de PDF (navigateur des contrôles GitHub), l'onglet télécharge le fichier au lieu de l'afficher.
    let downloaded = '';
    page.once('popup', (tab) => tab.on('download', (download) => { downloaded = download.url(); }));
    const popup = page.waitForEvent('popup');
    await page.getByRole('button', { name: 'Aperçu' }).click();
    const preview = await popup;
    await expect.poll(() => downloaded || preview.url()).toMatch(/^blob:/);
    await expect(page.getByRole('button', { name: 'Aperçu' })).toBeEnabled();
    await expect(page.locator('#cw-letter-content')).toHaveValue(/Texte du courrier/);
    expect(posts).toEqual([]);
    expect((await (await page.request.get(`${base}/api/patients/${patient.id}/documents`)).json()).documents).toEqual([]);

    await page.getByRole('button', { name: 'Enregistrer en PDF' }).click();
    await expect(page.locator('.cw-doc-item')).toHaveCount(1);
    expect(posts).toHaveLength(1);
    const pdf = Buffer.from(posts[0], 'base64').toString('latin1');
    for (const line of ['Dr Dominique Exemple', '1 rue Inventée', '75000 Paris', 'Compte rendu', 'Texte du courrier.']) expect(pdf).toContain(line);
  } finally {
    instance.stop();
  }
});
