import { test, expect } from '@playwright/test';

import { login } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 36 : une facture réglée par chèque demande la banque et le numéro dès la facturation, le dit à
// côté du bouton, et le PDF porte le règlement. Patient inventé, sur sa propre instance.

test.use({ actionTimeout: 8_000 });

test('facture réglée par chèque : banque et numéro demandés, puis règlement sur le PDF', async ({ browser }) => {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet du chèque');
    const context = await browser.newContext({ baseURL: instance.baseUrl, locale: 'fr-FR' });
    const page = await context.newPage();
    await login(page);
    const headers = { 'x-csrf-token': (await context.cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const { patient } = await (await page.request.post('/api/patients', { headers, data: { sex: 'Femme', lastName: 'Cheque', firstName: 'Alix', consentSigned: true } })).json();

    await page.goto(`/patients/${patient.id}/consultations/nouvelle`);
    await page.locator('.cw-title-input').fill('Séance');
    await page.getByRole('tab', { name: 'Paiement' }).click();
    await page.getByRole('button', { name: 'Facturer la consultation' }).click();
    await page.locator('input[formcontrolname="amountHt"]').fill('60');
    const method = page.getByLabel('Moyen de paiement du règlement 1');
    const bank = page.getByLabel('Banque du chèque, règlement 1');
    const number = page.getByLabel('Numéro du chèque, règlement 1');
    await method.selectOption('Espèces');
    await expect(bank).toHaveCount(0);
    await method.selectOption('Chèque');
    await page.getByLabel('Montant en euros du règlement 1').fill('60');

    // Sans banque, puis sans numéro : rien n'est enregistré, le message se voit et le curseur va au bon champ.
    const writes: string[] = [];
    page.on('request', (request) => { if (request.method() === 'POST' && /\/(consultations|invoices)$/.test(request.url())) writes.push(request.url()); });
    const generate = page.getByRole('button', { name: 'Générer la facture acquittée' });
    const alert = page.locator('#cw-panel-paiement').getByRole('alert');
    await generate.click();
    await expect(alert).toHaveText('Indiquez la banque du chèque.');
    await expect(alert).toBeInViewport();
    await expect(bank).toBeFocused();
    await bank.fill('Banque Fictive');
    await generate.click();
    await expect(alert).toHaveText('Indiquez le numéro du chèque.');
    await expect(number).toBeFocused();
    expect(writes).toEqual([]);

    // Un refus du serveur s'affiche au même endroit, une seule fois.
    await number.fill('1234567');
    await page.getByLabel('Nom sur le chèque ou commentaire, règlement 1').fill('Chèque de Mme Payeuse, sa mère');
    if (process.env['CAPTURE_DIR']) await page.screenshot({ path: `${process.env['CAPTURE_DIR']}/saisie.png` });
    await page.route('**/api/billing/invoices', (route) => route.fulfill({ status: 400, json: { message: 'Refus de test.' } }), { times: 1 });
    await generate.click();
    await expect(alert).toHaveText('Refus de test.');
    await expect(alert).toBeInViewport();
    if (process.env['CAPTURE']) await page.screenshot({ path: process.env['CAPTURE'] });

    const invoiceRequest = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/api/billing/invoices'));
    const documentRequest = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/documents'));
    await generate.click();
    expect((await invoiceRequest).postDataJSON().payments).toEqual([
      expect.objectContaining({ amountCents: 6000, paymentMethod: 'Chèque', bankName: 'Banque Fictive', chequeNumber: '1234567', notes: 'Chèque de Mme Payeuse, sa mère' })
    ]);
    const pdf = Buffer.from((await documentRequest).postDataJSON().contentBase64, 'base64').toString('latin1');
    expect(pdf).toContain('Facture acquittée');
    expect(pdf).not.toContain('Aucun paiement');
    expect(pdf).not.toContain('Payeuse');
    await expect(page.getByText('Consultation entièrement réglée.')).toBeVisible();

    // Le nom se lit sous le règlement et se corrige ensuite.
    const panel = page.locator('#cw-panel-paiement');
    await expect(panel).toContainText(/Banque Fictive · n°\s1234567 · Chèque de Mme Payeuse, sa mère/);
    await panel.getByRole('button', { name: /Modifier le paiement/ }).click();
    const comment = page.getByLabel(/Nom sur le chèque ou commentaire/);
    await expect(comment).toHaveValue('Chèque de Mme Payeuse, sa mère');
    await comment.fill('Chèque de Mme Payeuse, sa tante');
    await page.getByRole('dialog').getByRole('button', { name: 'Enregistrer' }).click();
    await expect(panel).toContainText('sa tante');
    if (process.env['CAPTURE_DIR']) await page.screenshot({ path: `${process.env['CAPTURE_DIR']}/regle.png` });

    // Le chèque attend dans les remises en banque.
    await page.goto('/facturation');
    await page.getByRole('button', { name: 'Remises en banque' }).click();
    await page.getByRole('button', { name: 'Remise de chèques' }).click();
    await page.getByRole('button', { name: 'Créer un bordereau de remise de chèques' }).click();
    await expect(page.locator('#billing-deposit-editor-modal')).toContainText('Chèque de Mme Payeuse, sa tante');
    await page.getByLabel(/^Rechercher un paiement/).fill('payeuse');
    await expect(page.locator('#billing-deposit-editor-modal')).toContainText(/CHEQUE Alix|Alix Cheque|Cheque Alix/i);
    if (process.env['CAPTURE_DIR']) await page.screenshot({ path: `${process.env['CAPTURE_DIR']}/remise.png` });
    await context.close();
  } finally {
    instance.stop();
  }
});
