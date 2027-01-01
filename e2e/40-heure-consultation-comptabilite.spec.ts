import { test, expect, type Browser } from '@playwright/test';

import { buildAccessRightsForPermissions } from '../server/lib/access.mjs';
import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 40 : trois patients facturés dans le désordre. La comptabilité montre l'heure de passage,
// trie dessus, et mène à la fiche et à la séance. Un comptable, sans ces droits, n'a pas les boutons.

const PASSWORD = 'Praticienne-2026!x';

async function openSession(browser: Browser, baseURL: string, username: string, password: string) {
  const page = await (await browser.newContext({ baseURL, locale: 'fr-FR', timezoneId: 'Europe/Paris', viewport: { width: 1360, height: 900 } })).newPage();
  await page.goto('/login');
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await page.waitForURL('**/accueil');
  const csrf = (await page.context().cookies(baseURL)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '';
  const post = async (method: 'POST' | 'PUT', path: string, data: unknown) => {
    const response = await page.request.fetch(path, { method, data, headers: { 'x-csrf-token': csrf } });
    expect(response.ok(), `${path} ${await response.text()}`).toBe(true);
    return response.status() === 204 ? null : response.json();
  };
  return { page, post };
}

test('comptabilite : heure de passage, tri et acces au patient et a la consultation', async ({ browser }, testInfo) => {
  test.setTimeout(50_000);
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des Tilleuls');
    const { page, post } = await openSession(browser, instance.baseUrl, ADMIN_USERNAME, ADMIN_PASSWORD);
    const officeId = (await (await page.request.get('/api/offices')).json()).offices[0].id;

    // Le 12 mars 2026 : Roux à 9 h, Moreau à 11 h 30 ; la veille : Petit à 18 h. Factures dans l'ordre inverse.
    const visits: Record<string, string> = {};
    for (const [lastName, startedAt, issuedAt] of [
      ['Roux', '2026-03-12T08:00:00.000Z', '2026-03-12T17:30:00.000Z'],
      ['Moreau', '2026-03-12T10:30:00.000Z', '2026-03-12T17:10:00.000Z'],
      ['Petit', '2026-03-11T17:00:00.000Z', '2026-03-12T17:40:00.000Z']
    ]) {
      const { patient } = await post('POST', '/api/patients', { sex: 'Femme', lastName, firstName: 'Alix', consentSigned: true, officeId });
      const { consultation } = await post('POST', `/api/patients/${patient.id}/consultations`, {
        startedAt, practitioner: ADMIN_USERNAME, title: 'Séance', reasonItems: [], officeId
      });
      await post('POST', '/api/billing/invoices', {
        patientId: patient.id, consultationId: consultation.id, officeId, amountCents: 6000, status: 'payee', issuedAt, currency: 'EUR',
        payments: [{ amountCents: 6000, paidAt: issuedAt, paymentMethod: 'Chèque', bankName: 'Banque Test', chequeNumber: '1234567' }],
        lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: 6000, vatRate: 0, displayOrder: 0 }]
      });
      visits[lastName] = `/patients/${patient.id}/consultations/${consultation.id}`;
    }

    // Même jour : une séance gratuite, une pas encore facturée, une facture non payée, une réglée en deux fois et en partie.
    for (const [lastName, startedAt, payments] of [
      ['Gratien', '2026-03-12T13:00:00.000Z', null],
      ['Nouvel', '2026-03-12T14:00:00.000Z', null],
      ['Dupuis', '2026-03-12T15:00:00.000Z', []],
      ['Faure', '2026-03-12T16:00:00.000Z', [['Chèque', 3000], ['Espèces', 1000]]]
    ] as [string, string, [string, number][] | null][]) {
      const { patient } = await post('POST', '/api/patients', { sex: 'Femme', lastName, firstName: 'Alix', consentSigned: true, officeId });
      const { consultation } = await post('POST', `/api/patients/${patient.id}/consultations`, {
        startedAt, practitioner: ADMIN_USERNAME, title: 'Séance', reasonItems: [], officeId
      });
      if (lastName === 'Gratien') await post('PUT', `/api/consultations/${consultation.id}/billable`, { notBillable: true });
      if (!payments) continue;
      await post('POST', '/api/billing/invoices', {
        patientId: patient.id, consultationId: consultation.id, officeId, amountCents: 6000, status: 'impayee', issuedAt: startedAt, currency: 'EUR',
        payments: payments.map(([paymentMethod, amountCents]) => ({
          amountCents, paidAt: startedAt, paymentMethod, ...(paymentMethod === 'Chèque' ? { bankName: 'Banque Test', chequeNumber: '7654321' } : {})
        })),
        lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: 6000, vatRate: 0, displayOrder: 0 }]
      });
    }

    const list = '/facturation?du=2026-03-12&au=2026-03-12';
    await page.goto(list);
    const rows = page.getByRole('region', { name: 'Pointage des opérations' }).locator('tbody tr');
    await expect(rows).toHaveText([/Faure/i, /Dupuis/i, /Nouvel/i, /Gratien/i, /Moreau/i, /Roux/i, /Petit/i]);
    await page.getByRole('button', { name: 'Date et heure' }).click();
    await expect(rows).toHaveText([/11\/03\/2026\s+18:00\s*facturée le 12\/03\/2026.*Petit/is, /12\/03\/2026\s+09:00.*Roux/is, /12\/03\/2026\s+11:30.*Moreau.*Chèque/is,
      /14:00.*Gratien.*Gratuite/is, /15:00.*Nouvel.*Pas encore facturée/is, /16:00.*Dupuis.*Non payée/is, /17:00.*Faure.*Chèque \+ Espèces.*reste 20,00/is]);
    await expect(rows.nth(1)).not.toContainText('facturée le');
    // Les séances sans facture n'entrent ni dans le pointage ni dans les totaux.
    await expect(page.getByText('0 sur 5 pointée.')).toBeVisible();
    await expect(page.locator('.fac-kpi-card', { has: page.getByText('Recettes patients', { exact: true }) })).toContainText('300,00');
    await expect(rows.filter({ hasText: /Gratien/i }).getByRole('checkbox')).toHaveCount(0);
    await expect(rows.filter({ hasText: /Gratien/i }).getByRole('link')).toHaveCount(2);
    await testInfo.attach('comptabilite', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
    await page.setViewportSize({ width: 390, height: 844 });
    // La page ne se remet en place qu'à l'image suivante : la mesurer tout de suite échoue de temps en temps.
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 1360, height: 900 });

    await rows.nth(1).getByRole('link', { name: /Voir la consultation/ }).click();
    await expect(page).toHaveURL(new RegExp(`${visits['Roux']}$`));
    await expect(page.getByRole('tab', { name: 'Paiement' })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/du=2026-03-12/);
    await rows.filter({ hasText: /Roux/i }).getByRole('link', { name: /Voir la fiche patient/ }).click();
    await expect(page).toHaveURL(new RegExp(`${visits['Roux'].split('/consultations')[0]}$`));
    await expect(page.getByRole('heading', { name: /Roux/i }).first()).toBeVisible();

    const { profile } = await post('POST', '/api/access-profiles', { label: 'Comptable' });
    await post('PUT', `/api/access-profiles/${profile.id}/rights`, { rights: buildAccessRightsForPermissions(['read-dashboard', 'read-billing-kpis']) });
    await post('POST', '/api/users', {
      username: 'laure', firstName: 'Laure', lastName: 'Blanc', password: PASSWORD, profileId: profile.id, role: 'practitioner', isActive: true, officeIds: [officeId]
    });
    const { page: laure } = await openSession(browser, instance.baseUrl, 'laure', PASSWORD);
    await laure.goto(list);
    await expect(laure.getByRole('row', { name: /Roux/i })).toContainText('09:00');
    await expect(laure.getByRole('link', { name: /Voir la/ })).toHaveCount(0);
  } finally {
    instance.stop();
  }
});
