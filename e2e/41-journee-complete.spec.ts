import { test, expect, type Browser, type Page } from '@playwright/test';

import { buildAccessRightsForPermissions } from '../server/lib/access.mjs';
import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 41 : une journée de Camille, qui reverse 30 % à Sophie, du dossier à la remise de chèques.
// Une séance reprend la précédente, porte un tracé, est réglée par un chèque de la mère et sans rétrocession ;
// la suivante est gratuite. Vérifie que ces réglages tiennent ensemble. Données inventées.

const PASSWORD = 'Praticienne-2026!x';
const RIGHTS = ['read-dashboard', 'read-patient-list', 'read-patient-record', 'create-patient-record', 'create-consultation', 'read-consultation-detail',
  'read-billing-kpis', 'invoice-consultation', 'mark-payment', 'export-billing', 'read-office-settings'];

async function openSession(browser: Browser, baseUrl: string, username: string, password: string) {
  const context = await browser.newContext({ baseURL: baseUrl, locale: 'fr-FR', timezoneId: 'Europe/Paris', viewport: { width: 1360, height: 1000 } });
  const page: Page = await context.newPage();
  await page.addInitScript(() => {
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (source: Blob | MediaSource) => {
      if (source instanceof Blob && source.type === 'application/pdf') {
        void source.arrayBuffer().then((buffer) => {
          document.documentElement.dataset['pdf'] = btoa(Array.from(new Uint8Array(buffer), (byte) => String.fromCharCode(byte)).join(''));
        });
      }
      return create(source);
    };
  });
  await page.goto('/login');
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await page.waitForURL('**/accueil');
  const csrf = (await context.cookies(baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '';
  const send = async (method: 'POST' | 'PUT', path: string, data: unknown) => {
    const response = await page.request.fetch(path, { method, data, headers: { 'x-csrf-token': csrf } });
    expect(response.ok(), `${path} ${await response.text()}`).toBe(true);
    return response.status() === 204 ? null : response.json();
  };
  return { page, send };
}

test.use({ actionTimeout: 8_000 });

test('journée complète : dossier, séance reprise et dessinée, chèque sans rétrocession, séance gratuite, comptabilité', async ({ browser }) => {
  test.setTimeout(90_000);
  const instance = await startInstance();
  const shoot = async (target: Page, name: string) => {
    if (process.env['CAPTURE_DIR']) await target.screenshot({ path: `${process.env['CAPTURE_DIR']}/${name}.png`, fullPage: true });
  };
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
    const { page, send } = await openSession(browser, instance.baseUrl, 'camille', PASSWORD);
    page.on('dialog', (dialog) => void dialog.accept());
    await page.goto('/mon-profil?rubrique=banque');
    await page.getByLabel('Rétrocession (%)').fill('30');
    await page.getByLabel('Reversée à').selectOption({ label: 'Sophie Lambert' });
    await page.getByRole('button', { name: /Enregistrer/ }).first().click();
    await expect(page.getByText('Votre profil est enregistré.')).toBeVisible();

    // Le dossier, avec une séance passée dessinée au crayon.
    const { patient } = await send('POST', '/api/patients', { sex: 'Femme', lastName: 'Roux', firstName: 'Alix', consentSigned: true, officeId, hobbies: 'Natation' });
    await send('POST', `/api/patients/${patient.id}/consultations`, {
      startedAt: '2026-03-04T09:00:00.000Z', title: 'Première séance', practitioner: 'camille', reasonItems: [], officeId,
      motifMainHtml: '<p>Lombalgie de mars</p>', dysfunctionHtml: '<p>Sacrum en torsion</p>',
      schemaHtml: JSON.stringify({ v: 2, model: 'adulte', zones: { lombaires: 3 }, strokes: [{ f: 'dos', c: 'rouge', p: [60, 110, 100, 170] }] })
    });

    // Fiche : deux antécédents cochés, le travail ajouté sur place, puis tout se retrouve.
    await page.goto(`/patients/${patient.id}?onglet=antecedents`);
    await page.getByRole('button', { name: 'Ajouter des antécédents' }).click();
    const checklist = page.getByRole('dialog', { name: 'Ajouter des antécédents' });
    await checklist.getByRole('checkbox', { name: 'Hernie', exact: true }).check();
    await checklist.getByRole('textbox', { name: 'Précisions : Allergie' }).fill('Pénicilline');
    await checklist.getByRole('checkbox', { name: 'Important : Allergie' }).check();
    await checklist.getByRole('button', { name: 'Ajouter 2 antécédents' }).click();
    await expect(checklist).toBeHidden();
    await page.getByRole('button', { name: 'Ajouter : Remarques sur les antécédents' }).click();
    await page.locator('#edit-antecedent-remarks').fill('À surveiller');
    await page.locator('#pd-inline-form').getByRole('button', { name: 'Enregistrer' }).click();
    await page.getByRole('button', { name: 'Ajouter : Travail' }).click();
    await page.locator('#edit-occupation').fill('Potière');
    await page.locator('#pd-inline-form').getByRole('button', { name: 'Enregistrer' }).click();
    await page.reload();
    await expect(page.locator('.pd-antecedent-item')).toHaveCount(2);
    await expect(page.getByTestId('important-antecedents')).toContainText('Pénicilline');
    await expect(page.getByTestId('antecedent-remarks')).toHaveText('À surveiller');
    await expect(page.getByTestId('habitus')).toContainText('Potière');
    await expect(page.getByTestId('habitus')).toContainText('Natation');
    // Jour et mois dans le bon ordre : le 4 mars, pas le 3 avril.
    await expect(page.locator('.pd-stat', { hasText: 'Dernière visite' })).toContainText('04/03/2026');
    await shoot(page, '1-fiche');

    // Séance du jour : textes repris, un trait de crayon, puis le compte rendu.
    await page.goto(`/patients/${patient.id}/consultations/nouvelle`);
    await page.locator('.cw-title-input').fill('Séance du jour');
    await page.getByRole('button', { name: 'Motif principal : reprendre le texte de la séance du' }).click();
    await page.getByRole('button', { name: 'Schéma dysfonctionnel : reprendre le texte de la séance du' }).click();
    await expect(page.getByRole('textbox', { name: 'Schéma dysfonctionnel', exact: true })).toHaveText('Sacrum en torsion');
    const back = page.locator('[data-figure="dos"]');
    if (!await back.isVisible()) await page.locator('.cw-schema-toggle').click();
    await page.getByRole('button', { name: 'Crayon' }).click();
    await back.scrollIntoViewIfNeeded();
    const box = (await back.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.45, { steps: 8 });
    await page.mouse.up();
    await expect(back.locator('.ink:not(.halo)')).toHaveCount(1);
    await page.getByRole('button', { name: 'Enregistrer et continuer' }).click();
    await expect(page).toHaveURL(/\/consultations\/\d+/);
    await page.reload();
    await expect(back.locator('.ink:not(.halo)')).toHaveCount(1);
    await shoot(page, '2-seance');
    await page.getByRole('button', { name: 'Compte rendu de consultation' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-pdf', /.+/);
    const report = Buffer.from(await page.locator('html').getAttribute('data-pdf') ?? '', 'base64').toString('latin1');
    for (const text of ['Habitus', 'Potière', 'Natation', 'Lombalgie de mars', 'Sacrum en torsion', '(Dos)']) expect(report).toContain(text);

    // Réglée par le chèque de sa mère, sans rétrocession : les deux partent avec la même facture.
    await page.getByRole('tab', { name: 'Paiement' }).click();
    await page.getByRole('button', { name: 'Facturer la consultation' }).click();
    await page.getByRole('group', { name: 'Rétrocession' }).getByRole('button', { name: 'Pas de rétrocession' }).click();
    await page.getByLabel('Montant HT (€)').fill('60');
    await page.getByLabel('Moyen de paiement du règlement 1').selectOption('Chèque');
    await page.getByLabel('Montant en euros du règlement 1').fill('60');
    await page.getByLabel('Banque du chèque, règlement 1').fill('Banque Fictive');
    await page.getByLabel('Numéro du chèque, règlement 1').fill('1234567');
    await page.getByLabel('Nom sur le chèque ou commentaire, règlement 1').fill('Chèque de sa mère');
    await shoot(page, '3-paiement');
    await page.getByRole('button', { name: 'Générer la facture acquittée' }).click();
    await expect(page.getByText('Consultation entièrement réglée.')).toBeVisible();
    const panel = page.locator('#cw-panel-paiement');
    await expect(panel).toContainText('Chèque de sa mère');
    await expect(panel).toContainText(/Retirée le .* par Camille Morel/);

    // Séance suivante, gratuite, avec son motif.
    await page.goto(`/patients/${patient.id}/consultations/nouvelle`);
    await page.locator('.cw-title-input').fill('Contrôle');
    await page.getByRole('tab', { name: 'Paiement' }).click();
    await page.getByRole('button', { name: 'Consultation gratuite' }).click();
    await page.getByRole('button', { name: 'Envoyé chez le médecin', exact: true }).click();
    await page.getByRole('button', { name: 'Enregistrer et fermer' }).click();
    await expect(page.locator('.pd-billing-pill--free')).toHaveText('Gratuite');

    // Comptabilité : la séance payée, sans rétrocession, et la gratuite hors totaux.
    await page.goto('/facturation');
    const rows = page.getByRole('region', { name: 'Pointage des opérations' }).locator('tbody tr');
    const paid = rows.filter({ hasText: 'Chèque' });
    await expect(paid).toHaveCount(1);
    await expect(paid).toContainText('Pas de rétrocession pour Sophie Lambert');
    await expect(rows.filter({ hasText: 'Gratuite' })).toHaveCount(1);
    await expect(page.locator('.fac-kpi-card', { has: page.getByText('Recettes patients', { exact: true }) })).toContainText('60,00');
    await expect(page.locator('.fac-kpi-card', { has: page.getByText('Résultat', { exact: true }) })).toContainText('60,00');
    await shoot(page, '4-comptabilite');

    // Le nom sur le chèque se retrouve au moment de la remise.
    await page.getByRole('button', { name: 'Remises en banque' }).click();
    await page.getByRole('button', { name: 'Remise de chèques' }).click();
    await page.getByRole('button', { name: 'Créer un bordereau de remise de chèques' }).click();
    await expect(page.locator('#billing-deposit-editor-modal')).toContainText('Chèque de sa mère');

    // Sophie voit la rétrocession retirée, sans le nom du patient ni le chèque.
    const { page: sophie } = await openSession(browser, instance.baseUrl, 'sophie', PASSWORD);
    await sophie.goto('/facturation');
    await expect(sophie.getByRole('region', { name: 'Consultations sans rétrocession' }).getByRole('row', { name: /Camille Morel/ })).toHaveCount(1);
    await expect(sophie.getByText(/Roux|sa mère|médecin/)).toHaveCount(0);
    await shoot(sophie, '5-sophie');
  } finally {
    instance.stop();
  }
});
