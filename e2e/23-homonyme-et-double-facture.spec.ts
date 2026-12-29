import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME, pickCalendarDay } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 23 : un nouveau patient au nom deja connu demande un choix, et une seance ne se facture
// qu'une fois, meme quand l'enregistrement du PDF echoue. Sur sa propre instance.

test.use({ actionTimeout: 8_000 });

test('homonyme a l agenda, puis facture dont le PDF echoue', async ({ page }) => {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des Homonymes');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');
    const headers = { 'x-csrf-token': (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const post = async (path: string, data: unknown) => {
      const response = await page.request.post(`${instance.baseUrl}${path}`, { data, headers });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    const officeId = (await (await page.request.get(`${instance.baseUrl}/api/offices`)).json()).offices[0].id;
    const { patient } = await post('/api/patients', {
      sex: 'Femme', lastName: 'Roux', firstName: 'Alix', birthDate: '1980-02-03', mobilePhone: '06 00 00 00 01', consentSigned: true, officeId
    });
    const patientCount = async () => (await (await page.request.get(`${instance.baseUrl}/api/patients?search=Roux`)).json()).patients.length;

    const bookAsNewPatient = async (time: string) => {
      await page.getByRole('button', { name: 'Nouveau rendez-vous' }).click();
      await page.getByRole('button', { name: 'C\'est un nouveau patient' }).click();
      await page.locator('#create-patient-lastname').fill('ROUX');
      await page.locator('#create-patient-firstname').fill('alix');
      await pickCalendarDay(page, 'create-slot-date');
      await page.locator('#create-slot-time').fill(time);
      await page.getByRole('button', { name: 'Créer le rendez-vous' }).click();
      await expect(page.getByText('Une fiche existe déjà à ce nom.')).toBeVisible();
    };
    await page.goto(`${instance.baseUrl}/agenda`);
    await bookAsNewPatient('10:00');
    await page.getByRole('button', { name: /C’est cette personne.*né\(e\) le 03\/02\/1980, 06 00 00 00 01/ }).click();
    await expect(page.getByText('Rendez-vous créé avec succès.')).toBeVisible();
    await expect(page.locator('#create-appointment-modal-title')).toBeHidden();
    expect(await patientCount()).toBe(1);
    await bookAsNewPatient('11:00');
    await page.getByRole('button', { name: /C’est une autre personne/ }).click();
    await expect(page.getByText('Rendez-vous créé avec succès.')).toBeVisible();
    expect(await patientCount()).toBe(2);

    // Le PDF ne s'enregistre pas : la facture reste affichee, et le bouton de facturation a disparu.
    const { consultation } = await post(`/api/patients/${patient.id}/consultations`, {
      startedAt: '2026-03-02T09:00:00.000Z', practitioner: '', title: 'Séance', reasonItems: [], officeId
    });
    const url = `${instance.baseUrl}/patients/${patient.id}/consultations/${consultation.id}`;
    const fillInvoice = async (target: typeof page) => {
      await target.goto(url);
      await target.getByLabel('Praticien', { exact: true }).selectOption({ index: 1 });
      await target.getByRole('tab', { name: 'Paiement' }).click();
      await target.getByRole('button', { name: 'Facturer la consultation' }).click();
      await target.locator('input[formcontrolname="amountHt"]').fill('60');
    };
    const generate = (target: typeof page) => target.getByRole('button', { name: 'Générer la facture acquittée' });
    // Un second ecran, ouvert avant la facturation.
    const other = await page.context().newPage();
    await fillInvoice(other);
    await page.route('**/documents', (route) => route.request().method() === 'POST' ? route.abort() : route.continue());
    await fillInvoice(page);
    await generate(page).click();
    await expect(page.getByRole('alert').filter({ hasText: 'est enregistrée, mais son PDF' })).toBeVisible();
    await expect(generate(page)).toHaveCount(0);
    // Le PDF se reconstruit depuis la facture.
    await page.locator('[aria-controls="cw-invoice-menu"]').click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Télécharger la facture' }).click();
    expect((await download).suggestedFilename()).toMatch(/\.pdf$/);

    // L'autre ecran ne refacture pas : il affiche la facture existante.
    await generate(other).click();
    await expect(other.getByRole('alert').filter({ hasText: 'Cette séance a déjà une facture' })).toBeVisible();
    await expect(generate(other)).toHaveCount(0);
  } finally {
    instance.stop();
  }
});
