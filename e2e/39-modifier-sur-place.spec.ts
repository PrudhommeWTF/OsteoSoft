import { test, expect, type Browser, type Page } from '@playwright/test';
import { login } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Sur la fiche patient, chaque information se corrige sur place avec son crayon, sans ouvrir
// « Modifier la fiche ». Seule l'information corrigée est envoyée. Personnes inventées.

type Api = {
  create: (data: Record<string, unknown>) => Promise<number>;
  update: (id: number, data: Record<string, unknown>) => Promise<void>;
  read: (id: number) => Promise<Record<string, unknown>>;
};

async function onOwnInstance(browser: Browser, scenario: (page: Page, api: Api) => Promise<void>): Promise<void> {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des Crayons');
    const context = await browser.newContext({ baseURL: instance.baseUrl, locale: 'fr-FR' });
    const page = await context.newPage();
    await login(page);
    const headers = { 'x-csrf-token': (await context.cookies()).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    await scenario(page, {
      create: async (data) => {
        const response = await page.request.post('/api/patients', { headers, data: { sex: 'Femme', firstName: 'Lou', consentSigned: true, ...data } });
        expect(response.status(), await response.text()).toBe(201);
        return (await response.json()).patient.id;
      },
      update: async (id, data) => {
        expect((await page.request.put(`/api/patients/${id}`, { headers, data })).ok()).toBe(true);
      },
      read: async (id) => {
        const body = await (await page.request.get(`/api/patients/${id}`)).json();
        return body.patient ?? body;
      }
    });
    await context.close();
  } finally {
    instance.stop();
  }
}

const form = (page: Page) => page.locator('#pd-inline-form');
const save = (page: Page) => form(page).getByRole('button', { name: 'Enregistrer' }).click();
const capture = async (page: Page, name: string) => {
  if (process.env['CAPTURE']) await page.screenshot({ path: `${process.env['CAPTURE']}/${name}.png` });
};

test('fiche patient : corriger une information sur place sans toucher au reste', ({ browser }) => onOwnInstance(browser, async (page, api) => {
  const id = await api.create({
    lastName: 'Crayon', mobilePhone: '06 00 00 00 01', address1: '1 rue des Essais', postalCode: '69000', city: 'Lyon', country: 'France',
    hobbies: 'Natation', generalRemarks: 'Préfère le matin'
  });
  await page.goto(`/patients/${id}`);
  await expect(page.getByRole('button', { name: 'Modifier le téléphone portable' })).toBeVisible();
  await capture(page, 'fiche');

  // Un autre poste corrige les remarques pendant que la fiche est ouverte : elles ne sont pas écrasées.
  await api.update(id, { generalRemarks: 'Préfère le soir' });
  await page.getByRole('button', { name: 'Modifier le téléphone portable' }).click();
  await expect(page.locator('#edit-mobile-phone')).toBeFocused();
  await page.locator('#edit-mobile-phone').fill('06 00 00 00 02');
  await capture(page, 'telephone');
  const sent = page.waitForRequest((request) => request.method() === 'PUT');
  await page.keyboard.press('Enter');
  expect((await sent).postDataJSON()).toEqual({ mobilePhone: '06 00 00 00 02' });
  await expect(form(page)).toHaveCount(0);
  await expect(page.getByRole('link', { name: '06 00 00 00 02' })).toBeVisible();
  await expect(page.getByTestId('general-remarks')).toHaveText('Préfère le soir');

  // Habitus : le sport se corrige, le travail s'ajoute, et vider un champ le retire.
  const habitus = page.getByTestId('habitus');
  await page.getByRole('button', { name: 'Modifier les loisirs et l’activité physique' }).click();
  await page.locator('#edit-hobbies').fill('Escalade');
  await save(page);
  await expect(habitus).toContainText('Escalade');
  await page.getByRole('button', { name: 'Ajouter : Travail' }).click();
  await page.locator('#edit-occupation').fill('Infirmière');
  await capture(page, 'habitus');
  await save(page);
  await expect(habitus).toContainText('Infirmière');
  await page.getByRole('button', { name: 'Modifier la profession ou la scolarité' }).click();
  await page.locator('#edit-occupation').fill('');
  await save(page);
  await expect(habitus.getByRole('button', { name: 'Ajouter : Travail' })).toBeVisible();

  // Annuler ne change rien.
  await page.getByRole('button', { name: 'Modifier les remarques générales' }).click();
  await page.locator('#edit-remarks').fill('À jeter');
  await form(page).getByRole('button', { name: 'Annuler' }).click();
  await expect(page.getByTestId('general-remarks')).toHaveText('Préfère le soir');

  // Information absente : elle s'ajoute. Serveur injoignable : la saisie reste.
  await page.getByRole('button', { name: 'Ajouter : E-mail' }).click();
  await page.locator('#edit-email').fill('lou.crayon@exemple.test');
  await page.route('**/api/patients/*', (route) => route.request().method() === 'PUT' ? route.abort() : route.continue());
  await save(page);
  await expect(form(page).getByRole('alert')).toContainText('n’a pas été enregistrée');
  await expect(page.locator('#edit-email')).toHaveValue('lou.crayon@exemple.test');
  await page.unroute('**/api/patients/*');

  // Une autre information ou le panneau complet n'effacent pas une saisie commencée.
  await page.getByRole('button', { name: 'Modifier l’adresse' }).click();
  await expect(form(page).getByRole('alert')).toContainText('Enregistrez ou annulez');
  await page.getByRole('button', { name: 'Modifier la fiche' }).click();
  await expect(page.locator('#pd-edit-panel')).toHaveCount(0);

  // Quitter la fiche demande confirmation ; refuser y laisse la saisie.
  page.once('dialog', (dialog) => void dialog.dismiss());
  await page.getByRole('link', { name: 'Tous les patients' }).click();
  await expect(page.locator('#edit-email')).toHaveValue('lou.crayon@exemple.test');
  await save(page);
  await expect(page.getByRole('link', { name: 'lou.crayon@exemple.test' })).toBeVisible();

  // Le panneau complet repart des valeurs enregistrées sur place, et les garde.
  await page.getByRole('button', { name: 'Modifier la fiche' }).click();
  await expect(page.getByRole('button', { name: 'Modifier le téléphone portable' })).toHaveCount(0);
  await expect(page.locator('#edit-mobile-phone')).toHaveValue('06 00 00 00 02');
  await page.locator('#edit-city').fill('Annulée');
  await page.locator('#pd-edit-panel').getByRole('button', { name: 'Annuler' }).click();
  await page.getByRole('button', { name: 'Modifier la fiche' }).click();
  await expect(page.locator('#edit-city')).toHaveValue('Lyon');
  const saved = page.waitForResponse((response) => response.request().method() === 'PUT' && response.ok());
  await page.locator('#pd-edit-panel').getByRole('button', { name: 'Enregistrer' }).click();
  await saved;
  expect(await api.read(id)).toMatchObject({
    lastName: 'Crayon', mobilePhone: '06 00 00 00 02', email: 'lou.crayon@exemple.test', hobbies: 'Escalade', generalRemarks: 'Préfère le soir', city: 'Lyon'
  });
}));

test('fiche patient : identité, adresse, médecin, proches et remarques sur les antécédents sur place', ({ browser }) => onOwnInstance(browser, async (page, api) => {
  await api.create({ lastName: 'Parente', firstName: 'Ana' });
  const id = await api.create({
    lastName: 'Plume', birthDate: '1990-05-04', hobbies: 'Natation',
    medicalHistory: JSON.stringify([{ datePrecision: 'year', date: '2017', category: 'Chirurgie', description: 'Appendicectomie', important: true }])
  });
  await page.goto(`/patients/${id}`);

  await page.getByRole('button', { name: 'Modifier l’identité' }).click();
  await page.locator('#edit-lastname').fill(' ');
  await save(page);
  await expect(form(page).getByRole('alert')).toContainText('obligatoires');
  await page.locator('#edit-lastname').fill('Plumier');
  await capture(page, 'identite');
  await save(page);
  await expect(page.locator('.pd-patient-name')).toContainText(/Plumier/i);

  await page.getByRole('button', { name: 'Modifier l’adresse' }).click();
  await page.locator('#edit-address1').fill('2 rue des Essais');
  await page.locator('#edit-postalcode').fill('69001');
  await page.locator('#edit-city').fill('Lyon');
  await capture(page, 'adresse');
  await save(page);
  await expect(page.locator('.pd-sidebar')).toContainText('2 rue des Essais');

  await page.getByRole('button', { name: 'Ajouter : Médecin traitant' }).click();
  await page.locator('#edit-primary-doctor').fill('Dr Paul Fictif');
  await save(page);
  await expect(page.getByRole('button', { name: /Dr Paul Fictif/ })).toBeVisible();

  await page.getByRole('button', { name: 'Ajouter : Proche' }).click();
  await page.locator('#relatedPatientSearch').fill('Parente');
  await form(page).getByRole('button', { name: /Parente/i }).click();
  await page.getByLabel(/Lien de parenté avec/).fill('sœur');
  await capture(page, 'proche');
  await save(page);
  await expect(page.locator('.pd-related-list')).toContainText('sœur');

  await page.getByRole('tab', { name: /Antécédents/ }).click();
  await page.getByRole('button', { name: 'Ajouter : Remarques sur les antécédents' }).click();
  await page.locator('#edit-antecedent-remarks').fill('Suivi dans l’enfance');
  // Changer d'onglet puis revenir garde la saisie.
  await page.getByRole('tab', { name: /Facturation/ }).click();
  await page.getByRole('tab', { name: /Antécédents/ }).click();
  await expect(page.locator('#edit-antecedent-remarks')).toHaveValue('Suivi dans l’enfance');
  await save(page);
  await expect(page.getByTestId('antecedent-remarks')).toHaveText('Suivi dans l’enfance');
  await capture(page, 'antecedents');

  await page.reload();
  await expect(page.locator('.pd-antecedent-item')).toContainText('Appendicectomie');
  expect(await api.read(id)).toMatchObject({
    lastName: 'Plumier', birthDate: '1990-05-04', address1: '2 rue des Essais', primaryDoctor: 'Dr Paul Fictif', hobbies: 'Natation',
    antecedentRemarks: 'Suivi dans l’enfance', relatedPatients: [expect.objectContaining({ relation: 'sœur' })]
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Modifier l’adresse' }).click();
  await capture(page, 'telephone-mobile');
}));

test('fiche patient : la sauvegarde automatique laisse une saisie sur place en attente', ({ browser }) => onOwnInstance(browser, async (page, api) => {
  const id = await api.create({ lastName: 'Attente', hobbies: 'Natation' });
  const { preferences } = await (await page.request.get('/api/profile/agenda-preferences')).json();
  const headers = { 'x-csrf-token': (await page.context().cookies()).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
  const response = await page.request.put('/api/profile/agenda-preferences', { headers, data: { ...preferences, patientAutoSaveFrequency: 'Toutes les 2 minutes' } });
  expect(response.ok(), await response.text()).toBe(true);
  await page.clock.install();
  await page.goto(`/patients/${id}`);

  // Témoin : dans le panneau complet, elle enregistre bien.
  await page.getByRole('button', { name: 'Modifier la fiche' }).click();
  await page.locator('#edit-occupation').fill('Infirmière');
  const autosaved = page.waitForResponse((r) => r.request().method() === 'PUT' && r.ok());
  await page.clock.runFor(125_000);
  await autosaved;
  await page.locator('#pd-edit-panel').getByRole('button', { name: 'Annuler' }).click();
  await expect(page.getByTestId('habitus')).toContainText('Infirmière');

  await page.getByRole('button', { name: 'Modifier les loisirs et l’activité physique' }).click();
  await page.locator('#edit-hobbies').fill('Saisie non validée');
  await page.clock.runFor(125_000);
  await expect(page.locator('#edit-hobbies')).toHaveValue('Saisie non validée');
  expect(await api.read(id)).toMatchObject({ occupationOrSchool: 'Infirmière', hobbies: 'Natation' });
}));
