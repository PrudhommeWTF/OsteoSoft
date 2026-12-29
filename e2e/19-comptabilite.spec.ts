import { test, expect, type Browser, type Page } from '@playwright/test';

import { buildAccessRightsForPermissions } from '../server/lib/access.mjs';
import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 19 : Camille reverse 30 % a Sophie. Chacune voit sa propre comptabilite, Camille pointe ses
// operations et fait une exception sur une consultation. Sur sa propre instance.

const PASSWORD = 'Praticienne-2026!x';
const RIGHTS = ['read-dashboard', 'read-patient-list', 'read-patient-record', 'create-patient-record', 'create-consultation', 'read-consultation-detail',
  'read-billing-kpis', 'invoice-consultation', 'mark-payment', 'export-billing'];

async function openSession(browser: Browser, baseUrl: string, username: string, password: string) {
  const page: Page = await (await browser.newContext({ baseURL: baseUrl, locale: 'fr-FR', viewport: { width: 1360, height: 900 } })).newPage();
  await page.goto('/login');
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await page.waitForURL('**/accueil');
  const csrf = (await page.context().cookies(baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '';
  const send = async (method: 'POST' | 'PUT', path: string, data: unknown) => {
    const response = await page.request.fetch(path, { method, data, headers: { 'x-csrf-token': csrf } });
    expect(response.ok(), `${path} ${await response.text()}`).toBe(true);
    return response.status() === 204 ? null : response.json();
  };
  return { page, send };
}

test.use({ actionTimeout: 8_000 });

test('comptabilite : retrocession, pointage et exception par consultation', async ({ browser }, testInfo) => {
  test.setTimeout(50_000);
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des Tilleuls');
    const admin = await openSession(browser, instance.baseUrl, ADMIN_USERNAME, ADMIN_PASSWORD);
    const officeId = (await (await admin.page.request.get('/api/offices')).json()).offices[0].id;
    const { profile } = await admin.send('POST', '/api/access-profiles', { label: 'Praticienne' });
    await admin.send('PUT', `/api/access-profiles/${profile.id}/rights`, { rights: buildAccessRightsForPermissions(RIGHTS) });
    for (const [username, firstName, lastName] of [['camille', 'Camille', 'Morel'], ['sophie', 'Sophie', 'Lambert']]) {
      await admin.send('POST', '/api/users', {
        username, firstName, lastName, password: PASSWORD, profileId: profile.id, role: 'practitioner', isActive: true, officeIds: [officeId]
      });
    }

    // Camille regle son taux dans « Mon profil ».
    const { page: camille, send } = await openSession(browser, instance.baseUrl, 'camille', PASSWORD);
    await camille.goto('/mon-profil?rubrique=banque');
    await camille.getByLabel('Rétrocession (%)').fill('30');
    await camille.getByLabel('Reversée à').selectOption({ label: 'Sophie Lambert' });
    await camille.getByRole('button', { name: /Enregistrer/ }).first().click();
    await expect(camille.getByText('Votre profil est enregistré.')).toBeVisible();

    // Deux consultations facturees.
    const issuedAt = new Date(Date.now() - 60_000).toISOString();
    const visits: { patientId: number; consultationId: number }[] = [];
    for (const [lastName, amountCents] of [['Roux', 6000], ['Moreau', 5000]] as const) {
      const { patient } = await send('POST', '/api/patients', { sex: 'Femme', lastName, firstName: 'Alix', consentSigned: true, officeId });
      const { consultation } = await send('POST', `/api/patients/${patient.id}/consultations`, {
        startedAt: issuedAt, practitioner: 'camille', title: 'Séance', reasonItems: [], officeId
      });
      const consultationId = consultation.id;
      await send('POST', '/api/billing/invoices', {
        patientId: patient.id, consultationId, officeId, amountCents, status: 'impayee', issuedAt, currency: 'EUR', payments: [],
        lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: amountCents, vatRate: 0, displayOrder: 0 }]
      });
      visits.push({ patientId: patient.id, consultationId });
    }

    const tile = (page: Page, label: string) => page.locator('.fac-kpi-card', { has: page.getByText(label, { exact: true }) });
    await camille.getByRole('link', { name: /Comptabilité/ }).click();
    await expect(camille.getByRole('heading', { level: 1, name: 'Comptabilité' })).toBeVisible();
    await expect(tile(camille, 'Recettes patients')).toContainText('110,00');
    await expect(tile(camille, 'Rétrocession à reverser')).toContainText('33,00');
    await expect(tile(camille, 'Rétrocession à reverser')).toContainText(/30\s%\spour Sophie/);
    await expect(tile(camille, 'Résultat')).toContainText('77,00');
    await expect(camille.getByLabel('Praticien', { exact: true })).toHaveCount(0);

    // Le pointage reste apres rechargement.
    const row = camille.getByRole('region', { name: 'Pointage des opérations' }).getByRole('row', { name: /Roux/ });
    await expect(row).toContainText(/30\s%\spour Sophie/);
    const saved = camille.waitForResponse((r) => r.url().endsWith('/pointage') && r.status() === 204);
    await row.getByRole('checkbox').check();
    await saved;
    await camille.reload();
    await expect(row.getByRole('checkbox')).toBeChecked();
    await expect(camille.getByText('1 sur 2 pointée.')).toBeVisible();
    await camille.getByRole('button', { name: 'À pointer (1)' }).click();
    await expect(row).toHaveCount(0);
    await camille.getByRole('button', { name: 'Toutes', exact: true }).click();
    await testInfo.attach('camille', { body: await camille.screenshot({ fullPage: true }), contentType: 'image/png' });

    // Exception : rien a reverser sur la seconde consultation.
    await camille.goto(`/patients/${visits[1].patientId}/consultations/${visits[1].consultationId}`);
    await camille.getByRole('tab', { name: 'Paiement' }).click();
    const card = camille.locator('.cw-card', { has: camille.getByRole('heading', { name: 'Rétrocession' }) });
    await expect(card).toContainText(/30\s%\spour Sophie Lambert/);
    await testInfo.attach('paiement', { body: await camille.screenshot(), contentType: 'image/png' });
    await card.getByRole('button', { name: 'Modifier' }).click();
    await card.getByLabel('Taux (%)').fill('0');
    await card.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(card).toContainText('Aucune pour cette consultation.');

    // Sophie ne voit que le total recu : 30 % de 60 €.
    const { page: sophie } = await openSession(browser, instance.baseUrl, 'sophie', PASSWORD);
    await sophie.goto('/facturation');
    await expect(tile(sophie, 'Rétrocessions reçues')).toContainText('18,00');
    await expect(tile(sophie, 'Rétrocession à reverser')).toHaveCount(0);
    await expect(tile(sophie, 'Résultat')).toContainText('18,00');
    await expect(sophie.getByText('Roux')).toHaveCount(0);
    await testInfo.attach('sophie', { body: await sophie.screenshot({ fullPage: true }), contentType: 'image/png' });
  } finally {
    instance.stop();
  }
});
