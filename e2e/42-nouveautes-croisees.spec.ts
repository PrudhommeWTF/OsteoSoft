import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 42 : une seance gratuite est enregistree mais la reponse se perd. Le brouillon repris, avec les
// elements de la consultation dans un ordre choisi, complete la meme seance : texte de la seance precedente,
// choix de facturation change compris. Donnees inventees.

test('brouillon repris avec un ordre choisi : textes a leur place, choix de facturation suivi', async ({ page }) => {
  test.setTimeout(120_000);
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des croisements');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');
    const headers = { 'x-csrf-token': (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const api = `${instance.baseUrl}/api`;
    const { patient } = await (await page.request.post(`${api}/patients`, {
      data: { sex: 'Femme', lastName: 'Croisee', firstName: 'Alix', consentSigned: true }, headers
    })).json();
    const previous = await page.request.post(`${api}/patients/${patient.id}/consultations`, {
      data: { startedAt: '2024-06-10T09:00:00.000Z', title: 'Suivi', practitioner: 'Praticien', treatmentsHtml: '<p>Travail du bassin</p>' }, headers
    });
    expect(previous.status(), await previous.text()).toBe(201);

    const { preferences } = await (await page.request.get(`${api}/profile/agenda-preferences`)).json();
    const ordered = await page.request.put(`${api}/profile/agenda-preferences`, {
      data: { ...preferences, consultationBlockOrder: ['remarksHtml', 'treatmentsHtml', 'motifMainHtml', 'schemaHtml', 'testsHtml', 'dysfunctionHtml'] }, headers
    });
    expect(ordered.ok(), await ordered.text()).toBe(true);

    page.on('dialog', (dialog) => void dialog.accept());
    const field = (name: string) => page.getByRole('textbox', { name, exact: true });
    const payment = page.getByRole('tab', { name: /Paiement/ });
    const free = page.getByRole('button', { name: 'Consultation gratuite' });
    const bill = page.getByRole('button', { name: 'Facturer la consultation' });
    const saved = async () => {
      const { consultations } = await (await page.request.get(`${api}/patients/${patient.id}/consultations`)).json();
      expect(consultations).toHaveLength(2);
      return consultations.find((consultation: { title: string }) => consultation.title !== 'Suivi');
    };

    // Seance gratuite enregistree, reponse perdue, ecran quitte.
    const newSession = `${instance.baseUrl}/patients/${patient.id}/consultations/nouvelle`;
    await page.goto(newSession);
    await page.locator('.cw-title-input').fill('Seance du jour');
    await field('Remarques').fill('Revoir dans un mois');
    await field('Motif principal').fill('Douleur lombaire');
    await page.getByRole('button', { name: 'Techniques réalisées : reprendre le texte de la séance du' }).click();
    await payment.click();
    await free.click();
    await page.getByRole('button', { name: 'SAV', exact: true }).click();
    const url = `**/api/patients/${patient.id}/consultations`;
    await page.route(url, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      expect((await route.fetch()).status()).toBe(201);
      return route.abort();
    });
    const draft = (text: string) => page.waitForResponse((r) => r.url().endsWith('/consultation-drafts/new-consultation')
      && r.request().method() === 'PUT' && r.ok() && (r.request().postData() ?? '').includes(text));
    const freeDraft = draft('"freeReason":"sav"');
    await page.getByRole('button', { name: 'Enregistrer et fermer' }).click();
    await expect(page.getByText('La consultation n\'a pas pu être enregistrée.')).toBeVisible();
    await freeDraft;
    await page.unroute(url);
    expect(await saved()).toMatchObject({ notBillable: true, freeReason: 'sav' });

    // Reprise : chaque texte est dans son champ, l'ordre choisi est suivi, la gratuite est retrouvee.
    await page.goto(newSession);
    await expect(page.locator('.cw-draft-banner')).toContainText('Cette séance figure déjà dans le dossier');
    await expect(page.locator('.cw-col-left .cw-editor-label').first()).toHaveText('Remarques');
    await expect(field('Remarques')).toHaveText('Revoir dans un mois');
    await expect(field('Motif principal')).toHaveText('Douleur lombaire');
    await expect(field('Techniques réalisées')).toHaveText('Travail du bassin');
    await payment.click();
    await expect(free).toHaveAttribute('aria-pressed', 'true');

    // Finalement payante, ecran quitte une seconde fois, puis enregistree : la gratuite ne revient pas.
    const billDraft = draft('"notBillable":false');
    await bill.click();
    await billDraft;
    await page.goto(newSession);
    await payment.click();
    await expect(bill).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('tab', { name: 'Consultation', exact: true }).click();
    await page.getByRole('button', { name: 'Enregistrer et fermer' }).click();
    await expect(page).toHaveURL(/\/patients\/\d+$/);
    await expect(page.locator('.pd-billing-pill--free')).toHaveCount(0);
    expect(await saved()).toMatchObject({ notBillable: false, freeReason: '', motifMainHtml: expect.stringContaining('Douleur lombaire') });
  } finally {
    await instance.stop();
  }
});
