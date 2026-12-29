import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 30 : remarques générales et remarques sur les antécédents, comme dans WebOsteo. Les secondes se
// lisent juste avant la liste des antécédents, se modifient à part, et une fusion de doublons garde les deux.

test('fiche patient : remarques sur les antécédents avant la liste, modifiables, gardées par une fusion', async ({ page }) => {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des remarques');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');

    const headers = { 'x-csrf-token': (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const create = async (data: Record<string, unknown>): Promise<number> => {
      const response = await page.request.post(`${instance.baseUrl}/api/patients`, {
        data: { sex: 'Femme', lastName: 'Fictive', firstName: 'Alix', birthDate: '1980-02-03', consentSigned: true, ...data }, headers
      });
      expect(response.status(), await response.text()).toBe(201);
      return (await response.json()).patient.id;
    };
    const kept = await create({
      mobilePhone: '06 00 00 00 01',
      generalRemarks: 'Préfère les rendez-vous le matin.',
      antecedentRemarks: 'Chute de cheval dans l’enfance.\nSuivi orthodontique.',
      medicalHistory: JSON.stringify([
        { datePrecision: 'year', date: '2019', category: 'Traumatologie', description: 'Entorse de la cheville droite' },
        { datePrecision: 'year', date: '2008', category: 'Chirurgie', description: 'Appendicectomie' }
      ])
    });

    await page.goto(`${instance.baseUrl}/patients/${kept}?onglet=antecedents`);
    const general = page.getByTestId('general-remarks');
    const antecedent = page.getByTestId('antecedent-remarks');
    await expect(general).toHaveText('Préfère les rendez-vous le matin.');
    await expect(antecedent).toContainText('Suivi orthodontique.');
    const remarkBox = await antecedent.boundingBox();
    const listBox = await page.locator('.pd-antecedent-list').boundingBox();
    expect(remarkBox!.y + remarkBox!.height).toBeLessThanOrEqual(listBox!.y);
    if (process.env['CAPTURE']) await page.screenshot({ path: process.env['CAPTURE'], fullPage: true });

    // Modifier la remarque sur les antécédents ne touche ni aux remarques générales ni à la liste.
    await page.getByRole('button', { name: /^Modifier( la fiche)?$/ }).first().click();
    await expect(page.locator('#edit-remarks')).toHaveValue('Préfère les rendez-vous le matin.');
    await page.locator('#edit-antecedent-remarks').fill('Chute de cheval à 8 ans.');
    await page.getByRole('button', { name: /^Enregistrer/ }).first().click();
    await expect(antecedent).toHaveText('Chute de cheval à 8 ans.');
    await expect(general).toHaveText('Préfère les rendez-vous le matin.');
    await expect(page.locator('.pd-antecedent-item')).toHaveCount(2);

    // Doublon : les textes des deux fiches sont mis bout à bout.
    await create({ generalRemarks: 'Vient avec sa fille.', antecedentRemarks: 'Migraines anciennes.' });
    await page.goto(`${instance.baseUrl}/parametres?section=data-management&reglage=doublons`);
    await page.getByRole('button', { name: /^Fusionner/ }).first().click();
    await expect(page.getByText('Remarques sur les antécédents')).toBeVisible();
    await page.getByRole('button', { name: 'Fusionner 2 fiches' }).click();
    await expect(page.getByText(/2 fiches fusionnées/)).toBeVisible();
    const patients = (await (await page.request.get(`${instance.baseUrl}/api/patients?search=Fictive`)).json()).patients;
    expect(patients).toHaveLength(1);
    const { patient } = await (await page.request.get(`${instance.baseUrl}/api/patients/${patients[0].id}`)).json();
    for (const text of ['Préfère les rendez-vous le matin.', 'Vient avec sa fille.']) expect(patient.generalRemarks).toContain(text);
    for (const text of ['Chute de cheval à 8 ans.', 'Migraines anciennes.']) expect(patient.antecedentRemarks).toContain(text);
  } finally {
    instance.stop();
  }
});
