import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 21 : le praticien se choisit dans la consultation, et la facture est a son nom, meme quand
// une autre personne l'etablit. Sur sa propre instance.

const PASSWORD = 'Praticienne-2026!x';

test.use({ actionTimeout: 8_000 });

test('facture au nom du praticien choisi, pas de la personne connectee', async ({ page }) => {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des Praticiens');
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
    for (const [username, firstName, lastName, siret] of [['nadia', 'Nadia', 'Morel', '11111111100011'], ['sophie', 'Sophie', 'Lambert', '22222222200022']]) {
      await post('/api/users', {
        username, firstName, lastName, siret, password: PASSWORD, profileId: 'super-admin', role: 'practitioner', isActive: true, officeIds: [officeId],
        invoiceMentions: `Mentions de ${firstName}`
      });
    }
    const { patient } = await post('/api/patients', { sex: 'Femme', lastName: 'Roux', firstName: 'Alix', consentSigned: true, officeId });

    // Couleur des factures, choisie dans les reglages du cabinet.
    await page.goto(`${instance.baseUrl}/parametres`);
    await page.getByRole('navigation', { name: 'Rubriques des paramètres' }).getByRole('button', { name: 'Factures et paiements' }).click();
    await page.getByRole('button', { name: 'Numérotation et présentation des factures' }).click();
    await page.getByLabel('Couleur des factures').fill('#1f4e79');
    await expect(page.getByRole('button', { name: 'Revenir au noir et gris' })).toBeVisible();
    await page.getByRole('button', { name: 'Enregistrer le cabinet' }).click();
    await expect(page.getByText('Cabinet enregistré.')).toBeVisible();
    await page.reload();
    await page.getByRole('navigation', { name: 'Rubriques des paramètres' }).getByRole('button', { name: 'Factures et paiements' }).click();
    await page.getByRole('button', { name: 'Numérotation et présentation des factures' }).click();
    await expect(page.getByLabel('Couleur des factures')).toHaveValue('#1f4e79');

    // Nouvelle consultation : la personne connectee est proposee, pas la premiere de la liste.
    await page.goto(`${instance.baseUrl}/patients/${patient.id}/consultations/nouvelle`);
    const list = page.getByLabel('Praticien', { exact: true });
    await expect(list.locator('option')).toContainText(['Nadia Morel', 'Sophie Lambert']);
    const own = await list.inputValue();
    expect(own).not.toBe('');
    expect(own).not.toMatch(/Nadia|Sophie/);

    // Consultation de Nadia, donnee a Sophie juste avant de facturer, sans enregistrer.
    const { consultation } = await post(`/api/patients/${patient.id}/consultations`, {
      startedAt: '2026-03-02T09:00:00.000Z', practitioner: 'Nadia Morel', title: 'Séance', reasonItems: [], officeId
    });
    await page.goto(`${instance.baseUrl}/patients/${patient.id}/consultations/${consultation.id}`);
    await expect(list).toHaveValue('Nadia Morel');
    await list.selectOption('Sophie Lambert');
    await page.getByRole('tab', { name: 'Paiement' }).click();
    await page.getByRole('button', { name: 'Facturer la consultation' }).click();
    await expect(page.getByLabel(/Mentions supplémentaires/)).toHaveValue('Mentions de Sophie');
    await expect(page.getByLabel('Intégrer la signature du praticien')).toBeChecked();
    await page.locator('input[formcontrolname="amountHt"]').fill('60');

    const saved = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/documents'));
    await page.getByRole('button', { name: 'Générer la facture acquittée' }).click();
    const pdf = Buffer.from((await saved).postDataJSON().contentBase64, 'base64').toString('latin1');
    expect(pdf).toContain('0.12 0.31 0.47 rg');
    expect(pdf).toContain('LAMBERT Sophie');
    expect(pdf).toContain('SIRET : 22222222200022');
    expect(pdf).toContain('Mentions de Sophie');
    expect(pdf).not.toMatch(/Morel/i);
    expect(pdf).not.toContain(own);

    // Facturee : le praticien ne se change plus, meme apres rechargement ; annuler la facture le libere.
    const consultationTab = page.getByRole('tab', { name: 'Consultation' });
    await consultationTab.click();
    await expect(list).toBeDisabled();
    await page.goto(`${instance.baseUrl}/patients/${patient.id}/consultations/${consultation.id}`);
    await expect(list).toBeDisabled();
    await expect(list).toHaveValue('Sophie Lambert');
    await expect(page.getByText('Séance facturée au nom de ce praticien')).toBeVisible();
    const { consultations } = await (await page.request.get(`${instance.baseUrl}/api/patients/${patient.id}/consultations`)).json();
    const cancelled = await page.request.delete(`${instance.baseUrl}/api/billing/invoices/${consultations[0].billingInvoiceId}`, { headers });
    expect(cancelled.ok(), await cancelled.text()).toBe(true);
    await page.reload();
    await expect(list).toBeEnabled();
    await page.getByRole('tab', { name: 'Paiement' }).click();
    await expect(page.getByRole('button', { name: 'Facturer la consultation' })).toBeVisible();
  } finally {
    instance.stop();
  }
});
