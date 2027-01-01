import { test, expect, type Page } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance } from './helpers/instance';

// Parcours 12 : premier creneau disponible, du reglage du cabinet a la creation du rendez-vous.
// Sur sa propre instance, avec une seule connexion : l'instance partagee les compte (15 en 10 minutes).

// Navigateur a l'heure du cabinet, comme sur place : la fenetre de creation compte les heures dans le
// fuseau de l'ordinateur, et les machines d'integration continue sont en UTC.
test.use({ timezoneId: 'Europe/Paris' });

// Jamais aujourd'hui : le parcours ne depend pas de l'heure a laquelle il tourne.
const dayName = (inDays: number): string => {
  const name = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', timeZone: 'Europe/Paris' }).format(new Date(Date.now() + inDays * 86_400_000));
  return name.charAt(0).toUpperCase() + name.slice(1);
};
const [FIRST_DAY, SECOND_DAY, CLOSED_DAY] = [2, 3, 5].map(dayName);

async function openOfficeRow(page: Page, baseUrl: string, row: string): Promise<void> {
  await page.goto(`${baseUrl}/parametres`);
  await page.getByRole('button', { name: `Modifier : ${row}` }).click();
}

async function saveOffice(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(page.getByText('Cabinet enregistré.')).toBeVisible();
}

test('trouver un creneau : reglage du cabinet, recherche, creation, creneau pris entre-temps', async ({ page, context }) => {
  test.setTimeout(120_000);
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet des creneaux');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');

    // Samedi et dimanche affiches : lance un jeudi, le parcours place son rendez-vous un samedi, masque par defaut.
    const csrf = (await page.context().cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '';
    const preferencesUrl = `${instance.baseUrl}/api/profile/agenda-preferences`;
    const { preferences } = await (await page.request.get(preferencesUrl)).json();
    const saved = await page.request.put(preferencesUrl, { data: { ...preferences, showWeekend: true }, headers: { 'x-csrf-token': csrf } });
    expect(saved.status(), await saved.text()).toBe(200);

    const find = page.getByRole('button', { name: 'Trouver un créneau' });
    const search = page.getByRole('dialog', { name: 'Trouver un créneau' });
    const create = page.getByRole('dialog', { name: 'Nouveau rendez-vous' });
    const slots = search.locator('.ag-free-slot');

    // Aucun horaire regle : la fenetre l'explique et mene aux reglages.
    await page.goto(`${instance.baseUrl}/agenda`);
    await find.click();
    await expect(search.getByText('ne sont pas réglés')).toBeVisible();
    await search.getByRole('link', { name: 'Ouvrir les réglages du cabinet' }).click();
    await expect(page).toHaveURL(/\/parametres\?section=offices/);

    // Ouvert deux jours par semaine, de 9 h a 12 h ; cabinet sur Doctolib : pas de bouton.
    await openOfficeRow(page, instance.baseUrl, 'Horaires d\'ouverture');
    for (const day of [FIRST_DAY, SECOND_DAY]) await page.getByRole('button', { name: `Ajouter une plage horaire le ${day}` }).click();
    await saveOffice(page);
    await openOfficeRow(page, instance.baseUrl, 'Prise de rendez-vous');
    await page.getByLabel('Ce cabinet prend ses rendez-vous sur Doctolib').check();
    await saveOffice(page);
    await page.goto(`${instance.baseUrl}/agenda`);
    await page.getByRole('button', { name: 'Nouveau rendez-vous' }).click();
    await expect(create).toBeVisible();
    await expect(find).toHaveCount(0);

    // Reglage change : le bouton est la.
    await openOfficeRow(page, instance.baseUrl, 'Prise de rendez-vous');
    await page.getByLabel('Ce cabinet prend ses rendez-vous sur Doctolib').uncheck();
    await saveOffice(page);
    await page.goto(`${instance.baseUrl}/agenda`);

    // Au clavier : ouvrir, « Creneaux suivants » (le focus va sur le premier nouveau), Echap rend le focus au bouton.
    await find.focus();
    await page.keyboard.press('Enter');
    await expect(slots).toHaveCount(5);
    await expect(search).toBeFocused();
    await search.getByRole('button', { name: 'Créneaux suivants' }).focus();
    await page.keyboard.press('Enter');
    await expect(slots).toHaveCount(10);
    await expect(slots.nth(5)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(search).toBeHidden();
    await expect(find).toBeFocused();

    // Aucun resultat : la raison, et les filtres s'enlevent d'un clic.
    await find.click();
    await search.getByText('Filtres').click();
    await search.getByLabel(CLOSED_DAY).check();
    await expect(search.getByText('Aucun jour ouvert avec ces filtres')).toBeVisible();
    await search.getByRole('button', { name: 'Enlever les filtres' }).click();
    await expect(slots).toHaveCount(5);
    await expect(search.getByLabel(CLOSED_DAY)).not.toBeChecked();
    await search.getByLabel(SECOND_DAY).check();
    await expect(slots.first()).toContainText(SECOND_DAY);
    await search.getByRole('button', { name: 'Annuler' }).click();

    // Depuis la fenetre de creation : le patient et le motif saisis sont toujours la.
    await page.getByRole('button', { name: 'Nouveau rendez-vous' }).click();
    await create.getByRole('button', { name: 'C\'est un nouveau patient' }).click();
    await create.locator('#create-patient-lastname').fill('Fictif');
    await create.locator('#create-patient-firstname').fill('Camille');
    await create.locator('#create-reason').fill('Mal de dos');
    await create.getByRole('button', { name: 'Trouver un créneau' }).click();
    await expect(create).toBeHidden();
    const chosen = (await slots.first().locator('span').first().innerText()).replace(/\s/g, ' ');
    const next = (await slots.nth(1).locator('span').first().innerText()).replace(/\s/g, ' ');
    await slots.first().click();
    await expect(search).toBeHidden();
    await expect(create.locator('#create-patient-lastname')).toHaveValue('Fictif');
    await expect(create.locator('#create-reason')).toHaveValue('Mal de dos');
    const time = chosen.slice(-7).trim().replace(' h ', ':').padStart(5, '0');
    await expect(create.locator('#create-slot-time')).toHaveValue(time);
    // Libre ici aussi, et aucune seance ne deborde apres 12 h.
    await expect(create.getByRole('button', { name: `${time} — libre` })).toHaveAttribute('aria-pressed', 'true');
    await expect(create.locator('.ag-slot-btn')).toHaveCount(3);

    // Un autre onglet prend ce creneau avant la validation.
    const other = await context.newPage();
    await other.goto(`${instance.baseUrl}/agenda`);
    await other.getByRole('button', { name: 'Trouver un créneau' }).click();
    await other.locator('.ag-free-slot').first().click();
    await other.getByRole('button', { name: 'Créneau personnel' }).click();
    await other.locator('#create-private-reason').fill('Reunion');
    await other.getByRole('button', { name: 'Créer le rendez-vous' }).click();
    await expect(other.getByText('Rendez-vous créé avec succès.')).toBeVisible();
    await other.close();

    await create.getByRole('button', { name: 'Créer le rendez-vous' }).click();
    await expect(create.getByRole('alert')).toContainText('Ce créneau vient d\'être pris. Rien n\'a été créé');
    await expect(create.locator('#create-patient-lastname')).toHaveValue('Fictif');
    const takeNext = create.getByRole('button', { name: /^Prendre le suivant/ });
    expect((await takeNext.innerText()).replace(/\s/g, ' ')).toContain(next);
    await takeNext.click();
    await expect(create.locator('#create-slot-time')).toBeFocused();
    await expect(create.getByRole('button', { name: `${time} — déjà pris` })).toBeDisabled();
    await create.getByRole('button', { name: 'Créer le rendez-vous' }).click();
    await expect(create.getByText('Rendez-vous créé avec succès.')).toBeVisible();
    await expect(create).toBeHidden();

    // Annuler un rendez-vous rend son horaire libre dans la fenetre de creation.
    await page.getByRole('button', { name: 'Mois', exact: true }).click();
    const event = page.locator('.wc-month-event').filter({ hasText: 'Fictif' });
    // Le mois se charge apres le clic : attendre avant de conclure que le rendez-vous est au mois suivant.
    const inThisMonth = await event.first().waitFor({ timeout: 5_000 }).then(() => true, () => false);
    if (!inThisMonth) await page.getByRole('button', { name: 'Période suivante' }).click();
    await event.first().click();
    await page.getByRole('button', { name: 'Annuler le rendez-vous' }).click();
    await page.getByRole('button', { name: 'Confirmer l\'annulation' }).click();
    await expect(page.locator('#rdv-cancel-title')).toBeHidden();
    await page.goto(`${instance.baseUrl}/agenda`);
    await find.click();
    expect((await slots.first().locator('span').first().innerText()).replace(/\s/g, ' ')).toBe(next);
    await slots.first().click();
    await expect(create.locator('.ag-slot-btn--occupied')).toHaveCount(1);
    await expect(create.locator('.ag-slot-btn--selected')).toBeEnabled();

    // Telephone : la fenetre tient dans l'ecran, sans defilement horizontal.
    await page.setViewportSize({ width: 375, height: 700 });
    await create.getByRole('button', { name: 'Trouver un créneau' }).click();
    await expect(slots).toHaveCount(5);
    await search.getByText('Filtres').click();
    expect(await search.locator('.ag-modal-body').evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(0);
    expect((await slots.first().boundingBox())!.height).toBeGreaterThanOrEqual(44);
  } finally {
    instance.stop();
  }
});
