import { expect, test, type Page } from '@playwright/test';

import { login } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 5c : la page Paramètres enregistre une ligne à la fois, mais le serveur reçoit le cabinet
// (ou le profil) entier. On règle donc TOUT une première fois, puis on modifie chaque ligne l'une après
// l'autre : après chaque enregistrement, seuls les champs de cette ligne ont changé côté serveur.

type Json = Record<string, unknown>;

async function read(page: Page, path: string): Promise<Json> {
  const response = await page.request.get(`/api${path}`);
  expect(response.ok()).toBe(true);
  return response.json() as Promise<Json>;
}

const readOffice = async (page: Page): Promise<Json> => ((await read(page, '/offices')) as { offices: Json[] }).offices[0];
const readProfile = async (page: Page): Promise<Json> => ({
  ...(await read(page, '/profile/agenda-preferences'))['preferences'] as Json,
  ...(await read(page, '/profile/me'))['profile'] as Json
});

/** Clés dont la valeur a changé, à plat (« address.city »). */
function changedKeys(before: Json, after: Json): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => !['updatedAt'].includes(key) && JSON.stringify(before[key]) !== JSON.stringify(after[key]))
    .sort();
}

async function openRow(page: Page, label: string): Promise<void> {
  await page.getByRole('button', { name: `Modifier : ${label}`, exact: true }).click();
  await expect(page.getByRole('group', { name: label, exact: true })).toBeVisible();
}

async function saveRow(page: Page, label: string): Promise<void> {
  const editor = page.getByRole('group', { name: label, exact: true });
  await editor.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(editor).toHaveCount(0);
}

/** Donne une valeur différente à un champ, quel que soit son type. */
async function change(page: Page, selector: string, value: string): Promise<void> {
  const field = page.locator(selector);
  const kind = await field.evaluate((element) => element.tagName === 'SELECT' ? 'select' : element.tagName === 'BUTTON' ? 'button' : (element as HTMLInputElement).type);
  if (kind === 'select') {
    const other = await field.evaluate((element) => {
      const select = element as HTMLSelectElement;
      return [...select.options].findIndex((option) => !option.selected && !option.disabled);
    });
    await field.selectOption({ index: other });
  } else if (kind === 'checkbox' || kind === 'button') {
    await field.click();
  } else if (kind === 'range' || kind === 'color') {
    await field.evaluate((element, next) => {
      (element as HTMLInputElement).value = next;
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
  } else {
    await field.fill(value);
  }
}

// Ligne → champs de l'écran, et champs du serveur qui ont le droit de changer.
const OFFICE_ROWS: Array<[label: string, fields: Array<[string, string]>, keys: string[]]> = [
  ['Durée d\'une séance', [['#office-default-duration', '45']], ['defaultSessionDurationMinutes']],
  ['Prise de rendez-vous', [['#office-uses-doctolib', ''], ['#office-hide-absence-notes', '']], ['hideDoctolibAbsenceNotes', 'usesDoctolib']],
  ['Numéros de facture', [['#office-invoice-number-format', ''], ['#office-numbering-configuration', '']], ['invoiceNumberFormat', 'invoiceNumberingConfiguration', 'numberingConfiguration']],
  ['Présentation des factures', [['#office-vat-number', 'FR12345678901'], ['#office-show-insurance-fields', ''], ['#office-invoice-color-other', ''], ['#office-invoice-color', '#225588'], ['#office-hide-vat-mention', '']], ['alwaysShowSocialSecurityAndMutuelle', 'hideVatMention', 'invoiceColor', 'invoiceHideVatMention', 'invoiceShowInsuranceFields', 'vatNumber']],
  ['Relance de paiement', [['#office-payment-reminder-title', 'Votre règlement'], ['#office-payment-reminder-content', 'Bonjour, merci de régler votre séance.']], ['paymentReminderLetterTemplate']],
  ['Adresse', [['#office-address-line1', '1 rue des Essais'], ['#office-address-line2', 'Bâtiment B'], ['#office-postal-code', '35000'], ['#office-city', 'Quimper']], ['addressLine1', 'addressLine2', 'city', 'postalCode']],
  ['Téléphones, e-mail et site', [['#office-phone-mobile', '0600000000'], ['#office-phone-landline', '0200000000'], ['#office-phone-fax', '0200000001'], ['#office-email', 'cabinet@exemple.fr'], ['#office-website', 'https://exemple.fr']], ['email', 'phoneFax', 'phoneLandline', 'phoneMobile', 'website']]
];

const ACCOUNT_ROWS: Array<[label: string, fields: Array<[string, string]>, keys: string[]]> = [
  ['Identité', [['#profile-first-name', 'Prénom modifié'], ['#profile-last-name', 'Essai'], ['#profile-mobile', '0611111111'], ['#profile-name-suffix', 'Ostéopathe D.O.'], ['#profile-color-other', ''], ['#profile-color', '#336699']], ['colorHex', 'firstName', 'lastName', 'mobilePhone', 'nameSuffixText']],
  ['Numéros professionnels', [['#profile-siret', '12345678901234'], ['#profile-adeli', '350000001'], ['#profile-rpps', '10000000001'], ['#profile-ape', '8690E']], ['adeliCode', 'apeNafCode', 'rppsCode', 'siret']],
  ['Vos courriers et factures', [['#profile-letter-header', 'En-tête'], ['#profile-letter-footer', 'Pied'], ['#profile-signature', 'Alix Démo'], ['#profile-invoice-mentions', 'Mention']], ['invoiceMentions', 'letterFooter', 'letterHeader', 'signatureText']],
  ['Banque et rétrocession', [['#profile-bank', 'Banque Essai'], ['#profile-iban', 'FR7630006000011234567890189'], ['#profile-retro-percent', '20']], ['bankName', 'iban', 'retrocessionPercent']],
  ['Votre agenda', [['#profile-default-agenda-view', ''], ['#profile-slot-duration', '20'], ['#profile-display-height', '20'], ['#profile-appointment-color-mode', ''], ['#profile-show-weekend', ''], ['#profile-show-sex', ''], ['#profile-show-mobile', ''], ['#profile-show-landline', ''], ['#profile-show-comment', '']], ['appointmentColorMode', 'defaultAgendaView', 'displayHeight', 'showAppointmentComment', 'showPatientLandlinePhone', 'showPatientMobilePhone', 'showPatientSex', 'showWeekend', 'slotDurationMinutes']],
  ['Consultations', [['#profile-consultation-order', ''], ['#profile-group-by-year', '12'], ['#profile-patient-auto-save', '']], ['consultationOrder', 'groupConsultationsByYearFrom', 'patientAutoSaveFrequency']],
  ['Statistiques', [['#profile-include-free-consultations', ''], ['#profile-show-consultation-hour', ''], ['#profile-default-years-statistics', '']], ['defaultYearsForStatistics', 'includeFreeConsultations', 'showConsultationHour']],
  ['Couleurs et remarques', [['#profile-theme-mode', ''], ['#profile-patient-remarks-display', '']], ['patientRemarksDisplay', 'themeMode']]
];

test('parametres : chaque enregistrement ne change que ses propres réglages, motifs compris', async ({ browser }) => {
  test.setTimeout(150_000);
  // Sa propre instance : l'instance partagée limite le nombre de connexions.
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet E2E');
    const context = await browser.newContext({ baseURL: instance.baseUrl, locale: 'fr-FR' });
    await checkEveryRow(await context.newPage());
  } finally {
    instance.stop();
  }
});

async function checkEveryRow(page: Page): Promise<void> {
  await login(page);
  await page.goto('/parametres');

  // Cabinet tout neuf : la lettre de relance proposée à l'écran est enregistrée telle quelle au premier enregistrement.
  await openRow(page, 'Relance de paiement');
  await saveRow(page, 'Relance de paiement');

  // ── Horaires, prestations, paiements, lettres, nom : des listes, réglées à la main ──
  let before = await readOffice(page);
  await openRow(page, 'Horaires d\'ouverture');
  await page.getByRole('button', { name: 'Ajouter une plage horaire le Lundi' }).click();
  await saveRow(page, 'Horaires d\'ouverture');
  let after = await readOffice(page);
  expect(changedKeys(before, after)).toEqual(['openingHours']);

  before = after;
  await openRow(page, 'Prestations et tarifs');
  for (const [label, amount] of [['Séance adulte', '60'], ['Séance nourrisson', '50']]) {
    await page.getByRole('button', { name: 'Ajouter une prestation' }).click();
    await page.locator('#service-type-label').fill(label);
    await page.locator('#service-type-amount').fill(amount);
    await page.getByRole('button', { name: 'Ajouter la prestation' }).click();
  }
  await saveRow(page, 'Prestations et tarifs');
  after = await readOffice(page);
  expect(changedKeys(before, after)).toEqual(['serviceTypes']);

  before = after;
  await openRow(page, 'Moyens de paiement');
  await page.getByRole('button', { name: 'Ajouter un moyen de paiement' }).click();
  await page.locator('[data-row="paiements"] input[type="text"]:not([readonly])').fill('Virement');
  await saveRow(page, 'Moyens de paiement');
  after = await readOffice(page);
  expect(changedKeys(before, after)).toEqual(['paymentMethods']);

  // ── Motifs : une colonne par profil de patient, prestation liée, ordre, suppression ──
  before = after;
  await openRow(page, 'Motifs de consultation');
  await page.getByRole('button', { name: 'Ajouter un profil' }).click();
  await page.getByRole('button', { name: 'Ajouter un profil' }).click();
  const columns = page.locator('[data-row="motifs"] .card');
  await expect(columns).toHaveCount(2);
  const fillColumn = async (index: number, name: string, service: string, reasons: string[]): Promise<void> => {
    const column = columns.nth(index);
    await column.getByLabel('Nom du profil de patient').fill(name);
    await column.getByLabel('Prestation proposée par défaut').selectOption({ label: service });
    for (const [position, reason] of reasons.entries()) {
      await column.getByRole('button', { name: 'Ajouter un motif à ce profil' }).click();
      await column.getByLabel('Nom du motif').nth(position).fill(reason);
    }
  };
  await fillColumn(0, 'Adulte', 'Séance adulte', ['Lombalgie', 'Cervicalgie', 'À supprimer']);
  await fillColumn(1, 'Nourrisson', 'Séance nourrisson', ['Coliques', 'Plagiocéphalie']);
  await columns.nth(0).getByRole('button', { name: /^Changer l'ordre de ce motif/ }).nth(1).press('ArrowUp');
  page.once('dialog', (dialog) => void dialog.accept());
  await columns.nth(0).getByRole('button', { name: 'Supprimer ce motif' }).nth(2).click();
  await saveRow(page, 'Motifs de consultation');
  after = await readOffice(page);
  expect(changedKeys(before, after)).toEqual(['consultationProfiles']);
  expect((after['consultationProfiles'] as Json[]).map((profile) => [profile['name'], profile['serviceLabel'], profile['reasons']])).toEqual([
    ['Adulte', 'Séance adulte', ['Cervicalgie', 'Lombalgie']],
    ['Nourrisson', 'Séance nourrisson', ['Coliques', 'Plagiocéphalie']]
  ]);

  before = after;
  await openRow(page, 'Lettres types');
  await page.locator('[data-row="lettres"]').getByRole('button', { name: 'Nouvelle lettre' }).click();
  await page.locator('#office-patient-letter-title').fill('Courrier au médecin');
  await page.locator('#office-patient-letter-content').fill('Cher confrère,');
  await saveRow(page, 'Lettres types');
  after = await readOffice(page);
  expect(changedKeys(before, after)).toEqual(['patientLetterTemplates']);

  // ── Les autres lignes du cabinet ──
  for (const [label, fields, keys] of OFFICE_ROWS) {
    await test.step(`Cabinet : ${label}`, async () => {
      before = await readOffice(page);
      await openRow(page, label);
      for (const [selector, value] of fields) {
        await change(page, selector, value);
      }
      await saveRow(page, label);
      after = await readOffice(page);
      expect.soft(changedKeys(before, after)).toEqual(keys);
    });
  }

  // L'agenda du cabinet a son propre enregistrement : le cabinet ne bouge pas.
  await openRow(page, 'Agenda');
  await page.locator('#office-agenda-description').fill('Agenda de la salle 1');
  await page.getByRole('button', { name: 'Enregistrer l\'agenda' }).click();
  await expect(page.getByRole('group', { name: 'Agenda', exact: true })).toHaveCount(0);
  expect(changedKeys(after, await readOffice(page))).toEqual([]);
  expect(JSON.stringify(await read(page, '/settings/agenda'))).toContain('Agenda de la salle 1');

  // ── Mon compte ──
  await page.goto('/parametres?section=account');
  for (const [label, fields, keys] of ACCOUNT_ROWS) {
    await test.step(`Mon compte : ${label}`, async () => {
      const profileBefore = await readProfile(page);
      await openRow(page, label);
      for (const [selector, value] of fields) {
        await change(page, selector, value);
      }
      await saveRow(page, label);
      expect.soft(changedKeys(profileBefore, await readProfile(page))).toEqual(keys);
    });
  }

  // Après rechargement, rien n'a bougé et les colonnes de motifs s'affichent sans ouvrir la ligne.
  const saved = await readOffice(page);
  await page.goto('/parametres');
  await expect(page.locator('.set-reasons .card')).toHaveCount(2);
  await expect(page.locator('.set-reasons li')).toHaveText(['Cervicalgie', 'Lombalgie', 'Coliques', 'Plagiocéphalie']);
  expect(changedKeys(saved, await readOffice(page))).toEqual([]);
}
