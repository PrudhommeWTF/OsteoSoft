import { test, expect, type Page } from '@playwright/test';

import { ACCESS_DOMAIN_DEFINITIONS, buildAccessRightsForPermissions } from '../server/lib/access.mjs';
import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 38 : facture par chèque au nom d'une remplaçante, bordereau limité à ses chèques, annulation au
// journal, puis nouvelle facture qui sort la séance de « Paiements en attente ». Sur sa propre instance.

test.use({ actionTimeout: 8_000 });

test('chèque : facture de la remplaçante, bordereau, annulation, nouvelle facture', async ({ browser }) => {
  test.setTimeout(120_000);
  const instance = await startInstance();
  const open = async (username: string, password: string) => {
    const context = await browser.newContext({ baseURL: instance.baseUrl, locale: 'fr-FR', timezoneId: 'Europe/Paris' });
    const page = await context.newPage();
    page.on('dialog', (dialog) => dialog.accept());
    await page.goto('/login');
    await page.locator('#username').fill(username);
    await page.locator('#password').fill(password);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');
    const csrf = (await context.cookies()).find((cookie) => cookie.name === 'os_csrf')?.value ?? '';
    const send = async (method: string, path: string, data: unknown) => {
      const response = await page.request.fetch(path, { method, data, headers: { 'x-csrf-token': csrf } });
      expect(response.ok(), await response.text()).toBe(true);
      return response.status() === 204 ? null : response.json();
    };
    return { page, send };
  };
  /** Facture la séance ouverte, réglée par chèque ; rend le PDF envoyé au dossier. */
  const invoiceByCheque = async (page: Page, chequeNumber: string): Promise<string> => {
    await page.getByRole('tab', { name: 'Paiement' }).click();
    await page.getByRole('button', { name: 'Facturer la consultation' }).click();
    await page.locator('input[formcontrolname="amountHt"]').fill('60');
    await page.getByLabel('Moyen de paiement du règlement 1').selectOption('Chèque');
    await page.getByLabel('Montant en euros du règlement 1').fill('60');
    await page.getByLabel('Banque du chèque, règlement 1').fill('Banque Fictive');
    await page.getByLabel('Numéro du chèque, règlement 1').fill(chequeNumber);
    const document = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/documents'));
    await page.getByRole('button', { name: 'Générer la facture acquittée' }).click();
    const pdf = Buffer.from((await document).postDataJSON().contentBase64, 'base64').toString('latin1');
    await expect(page.getByText('Consultation entièrement réglée.')).toBeVisible();
    return pdf;
  };

  try {
    await createOffice(instance, 'Cabinet des chèques');
    const { page, send } = await open(ADMIN_USERNAME, ADMIN_PASSWORD);
    const officeId = (await (await page.request.get('/api/offices')).json()).offices[0].id;
    const substitutePassword = 'Essai-Fictif-2026!x';
    // Consultations et comptabilité, sans être responsable du cabinet.
    const { profile } = await send('POST', '/api/access-profiles', { label: 'Remplaçante' });
    const domains = ACCESS_DOMAIN_DEFINITIONS;
    const rights = [...domains['patient-record'], ...domains['patients-list'], ...domains.agenda, ...domains.billing, 'read-dashboard'];
    await send('PUT', `/api/access-profiles/${profile.id}/rights`, { rights: buildAccessRightsForPermissions(rights) });
    for (const [username, lastName, siret] of [['nora', 'Titulaire', '11111111100011'], ['ines', 'Remplacante', '22222222200022']]) {
      await send('POST', '/api/users', {
        username, firstName: username === 'nora' ? 'Nora' : 'Ines', lastName, password: substitutePassword, profileId: profile.id,
        role: 'practitioner', isActive: true, officeIds: [officeId], siret, invoiceMentions: `Mentions ${lastName}`
      });
    }
    const consultation = async (lastName: string) => {
      const { patient } = await send('POST', '/api/patients', { sex: 'Femme', lastName, firstName: 'Alix', birthDate: '1980-02-03', consentSigned: true, officeId });
      await page.goto(`/patients/${patient.id}/consultations/nouvelle`);
      await page.locator('.cw-title-input').fill('Séance');
    };
    const practitioner = page.getByLabel('Praticien', { exact: true });

    // Une facture par chèque pour chacune : le PDF ne porte que les mentions de la praticienne choisie.
    await consultation('Dines');
    await practitioner.selectOption('Ines Remplacante');
    const pdf = await invoiceByCheque(page, '7000001');
    expect(pdf).toContain('22222222200022');
    expect(pdf).toContain('Mentions Remplacante');
    expect(pdf).not.toMatch(/Titulaire|11111111100011|Aucun paiement/);
    await consultation('Denora');
    await practitioner.selectOption('Nora Titulaire');
    await invoiceByCheque(page, '7000002');
    await expect(page).toHaveURL(/\/consultations\/\d+/);
    const invoiced = new URL(page.url()).pathname;

    // La remplaçante ne peut déposer que son chèque.
    const { page: substitute } = await open('ines', substitutePassword);
    await substitute.goto('/facturation');
    await substitute.getByRole('button', { name: 'Remises en banque' }).click();
    await substitute.getByRole('button', { name: 'Remise de chèques' }).click();
    await substitute.getByRole('button', { name: 'Créer un bordereau de remise de chèques' }).click();
    const editor = substitute.locator('#billing-deposit-editor-modal');
    await expect(editor).toContainText(/Dines/i);
    await expect(editor).not.toContainText(/Denora/i);
    await editor.locator('#billing-deposit-select-all').check();
    await editor.getByRole('button', { name: 'Créer le bordereau' }).click();
    await expect(editor).toBeHidden();
    await expect(substitute.locator('#billing-deposit-list-modal tbody tr')).toHaveCount(1);

    // Annuler l'autre facture : le règlement retiré est écrit au journal, et la séance revient en attente.
    await page.goto(`${invoiced}?onglet=paiement`);
    await page.getByRole('button', { name: 'Annuler la facture' }).click();
    await expect(page.getByRole('button', { name: 'Facturer la consultation' })).toBeVisible();
    await page.goto('/parametres?section=audit-logs');
    await expect(page.locator('[aria-label="Journal d\'activité"] tbody tr').filter({ hasText: '7000002' })).toContainText(/60,00\s€ Chèque n° 7000002 le \d{2}\/\d{2}\/\d{4}/);
    const pending = page.locator('.payments-list');
    await page.goto('/accueil');
    await expect(pending).toContainText(/Denora/i);

    // La facturer de nouveau la sort de la liste.
    await page.goto(invoiced);
    await invoiceByCheque(page, '7000003');
    const home = page.waitForResponse((response) => response.url().includes('/api/') && /dashboard/.test(response.url()));
    await page.goto('/accueil');
    await home;
    await expect(page.locator('main')).toContainText('Paiements en attente');
    await expect(page.locator('main')).not.toContainText(/Denora/i);
  } finally {
    instance.stop();
  }
});
