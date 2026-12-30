import { test, expect, type Page } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { createOffice, startInstance, type Instance } from './helpers/instance';
import { DOCTOLIB, fakeAppointment, fakeEvent, openFakeDoctolib, type FakeDoctolib } from './helpers/fake-doctolib';

// Parcours 13 : extension Doctolib sur une fausse page, reliee a une vraie instance OsteoSoft.
// Donnees inventees, semaine du 1er janvier 2035. Aucun appel ne sort vers le vrai Doctolib.

test.use({ timezoneId: 'Europe/Paris' });

let instance: Instance;
let token = '';
let headers: Record<string, string> = {};

test.beforeAll(async ({ playwright }) => {
  instance = await startInstance();
  await createOffice(instance, 'Cabinet Doctolib');
  const api = await playwright.request.newContext();
  expect((await api.post(`${instance.baseUrl}/api/auth/login`, { data: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } })).status()).toBe(200);
  const { cookies } = await api.storageState();
  headers = { cookie: cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; '), 'x-csrf-token': cookies.find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
  await api.dispose();
});
test.beforeEach(async () => {
  // Un jeton par test : le rythme des demandes est limite par jeton.
  const issued = await fetch(`${instance.baseUrl}/api/integrations/doctolib/tokens`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ label: 'Extension', password: ADMIN_PASSWORD })
  });
  expect(issued.status).toBe(201);
  token = (await issued.json()).token;
});
test.afterAll(() => instance?.stop());

const appointments = async (): Promise<Array<{ startsAt: string; status: string }>> =>
  (await (await fetch(`${instance.baseUrl}/api/appointments`, { headers })).json()).appointments;

const addPatient = async (lastName: string, firstName: string, birthDate: string): Promise<number> => {
  const res = await fetch(`${instance.baseUrl}/api/patients`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ sex: 'Femme', lastName, firstName, birthDate })
  });
  expect(res.status).toBe(201);
  return (await res.json()).patient.id;
};

const button = (page: Page) => page.getByRole('button', { name: 'Mettre à jour OsteoSoft' });
const dialog = (page: Page) => page.getByRole('dialog');
const loaded = (page: Page, count: number) => expect(page.locator('body')).toHaveAttribute('data-loaded', String(count));

async function openWeek(doctolib: FakeDoctolib, path = '/calendar/2035-01-01/week'): Promise<void> {
  await doctolib.open(path);
  await loaded(doctolib.page, 1);
}

/** Relie l'agenda Doctolib affiche au seul agenda du cabinet. */
async function chooseAgenda(page: Page): Promise<void> {
  await expect(dialog(page).getByText('Quel agenda OsteoSoft')).toBeVisible();
  await dialog(page).getByRole('combobox').selectOption({ index: 1 });
  await dialog(page).getByRole('button', { name: 'Continuer' }).click();
}

test('premier usage, resume, confirmation, relance ; clavier ; aucun appel vers Doctolib', async ({ context }) => {
  const doctolib = await openFakeDoctolib(context, instance.baseUrl, token);
  const { page } = doctolib;
  doctolib.respond({ data: [
    fakeAppointment('a1', '2035-01-01T09:00:00.000+01:00', 'Zorglub', 'Odette'),
    fakeAppointment('a2', '2035-01-02T09:00:00.000+01:00', 'Zorglub', 'Odette'),
    fakeAppointment('a3', '2035-01-03T09:00:00.000+01:00', 'Fictif', 'Paul', {}, { birthdate: '1990-04-23' }),
    { id: 'a4', agenda_id: 11, type: 'appt', status: 'confirmed', start_date: 'plus tard', patient: { first_name: 'X', last_name: 'Y' } }
  ], meta: {} });
  await openWeek(doctolib);
  const before = (await appointments()).length;
  const calls = doctolib.calls.length;

  await button(page).focus();
  await page.keyboard.press('Enter');
  await chooseAgenda(page);
  await expect(dialog(page)).toContainText('Semaine du 1er janvier : 3 à créer, dont 2 nouveaux patients.');
  await expect(dialog(page)).toContainText('1 élément de l\'agenda Doctolib n\'a pas pu être lu');
  await expect(dialog(page).getByRole('heading', { name: 'Mettre à jour OsteoSoft' })).toBeFocused();
  await dialog(page).getByText('Voir le détail').click();
  await expect(dialog(page)).toContainText('Zorglub Odette : à créer (nouveau patient)');
  expect(await appointments()).toHaveLength(before);
  // Echap : rien n'est ecrit, le focus revient au bouton.
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(button(page)).toBeFocused();
  expect(await appointments()).toHaveLength(before);

  await button(page).click();
  await dialog(page).getByRole('button', { name: 'Confirmer' }).dblclick();
  await expect(dialog(page).getByRole('heading', { name: 'OsteoSoft est à jour' })).toBeVisible();
  await expect(dialog(page)).toContainText('3 créés, dont 2 nouveaux patients');
  await expect(dialog(page).getByRole('link', { name: 'Ouvrir l\'agenda OsteoSoft' })).toHaveAttribute('href', `${instance.baseUrl}/agenda`);
  expect(await appointments()).toHaveLength(before + 3);
  await dialog(page).getByRole('button', { name: 'Fermer' }).click();

  await button(page).click();
  await expect(dialog(page).getByRole('heading', { name: 'Rien à mettre à jour' })).toBeVisible();
  await expect(dialog(page)).toContainText('3 déjà à jour');
  await expect(dialog(page).getByRole('button', { name: 'Confirmer' })).toHaveCount(0);

  expect(doctolib.calls.slice(calls), 'l\'extension n\'appelle jamais Doctolib').toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { __shadowModes: string[] }).__shadowModes)).toEqual(['closed', 'closed']);
  const stored = await doctolib.storage();
  expect(Object.keys(stored).sort()).toEqual(['agendaLinks', 'baseUrl', 'consent', 'token']);
  expect(JSON.stringify(stored)).not.toMatch(/zorglub|odette/i);
});

test('quatre vues, changement de periode, de vue et d\'agenda', async ({ context }) => {
  const doctolib = await openFakeDoctolib(context, instance.baseUrl, token);
  const { page } = doctolib;
  await openWeek(doctolib);
  await button(page).click();
  await chooseAgenda(page);
  const title = async (text: string): Promise<void> => {
    await expect(dialog(page)).toContainText(text);
    await page.keyboard.press('Escape');
  };
  await title('Semaine du 1er janvier');
  let count = 1;
  for (const [name, text] of [['Jour', 'Journée du 1er janvier'], ['3 jours', 'Du 1er janvier au 3 janvier'], ['Mois', 'Du 1er janvier au 4 février'], ['Semaine', 'Semaine du 1er janvier']]) {
    await page.getByRole('button', { name, exact: true }).click();
    await loaded(page, count += 1);
    await button(page).click();
    await title(text);
  }
  await page.getByRole('button', { name: 'Suivant' }).click();
  await loaded(page, count += 1);
  await button(page).click();
  await title('Semaine du 8 janvier');

  // Periode et vue deja lues, reaffichees par Doctolib sans appel : leur propre lecture sert.
  const calls = doctolib.calls.length;
  await page.getByRole('button', { name: 'Précédent' }).click();
  await loaded(page, count += 1);
  await button(page).click();
  await title('Semaine du 1er janvier');
  await page.getByRole('button', { name: 'Jour', exact: true }).click();
  await loaded(page, count += 1);
  await button(page).click();
  await title('Journée du 1er janvier');
  expect(doctolib.calls.slice(calls)).toEqual([]);

  // Vue jamais lue : rien n'est devine, meme si d'autres periodes sont en memoire.
  await page.getByRole('button', { name: 'Suivant' }).click();
  await loaded(page, count += 1);
  await page.evaluate(() => history.pushState({}, '', '/calendar/2035-03-01/week'));
  await button(page).click();
  await expect(dialog(page)).toContainText('Rechargez la page Doctolib');
  await page.keyboard.press('Escape');

  // Hors de l'agenda : pas de bouton.
  await page.getByRole('button', { name: 'Patients' }).click();
  await expect(button(page)).toBeHidden();
});

test('plusieurs agendas affiches : celui qui n\'est pas relie est ignore et signale', async ({ context }) => {
  const doctolib = await openFakeDoctolib(context, instance.baseUrl, token);
  const { page } = doctolib;
  doctolib.respond({ data: [fakeAppointment('c1', '2035-01-04T15:00:00+01:00', 'Collegue', 'Patient', { agenda_id: 12 })], meta: {} });
  await openWeek(doctolib, '/calendar/2035-01-01/week?ids=11,12');
  await button(page).click();
  await expect(dialog(page)).toContainText('Affichez un seul agenda');
  await page.keyboard.press('Escape');
  doctolib.respond({ data: [], meta: {} });
  await openWeek(doctolib);
  await button(page).click();
  await chooseAgenda(page);
  await expect(dialog(page)).toContainText('Rien à mettre à jour');
  doctolib.respond({ data: [fakeAppointment('c1', '2035-01-04T15:00:00+01:00', 'Collegue', 'Patient', { agenda_id: 12 })], meta: {} });
  await openWeek(doctolib, '/calendar/2035-01-01/week?ids=11,12');
  await button(page).click();
  await expect(dialog(page)).toContainText('1 agenda Doctolib affiché n\'est pas relié');
  await expect(dialog(page)).not.toContainText('Collegue');
});

test('adresse « today », comme a l\'ouverture de Doctolib : semaine lue, puis retrouvee apres la vue mois', async ({ context }) => {
  const monday = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date());
  const doctolib = await openFakeDoctolib(context, instance.baseUrl, token, { monday });
  const { page } = doctolib;
  await openWeek(doctolib, '/calendar/today/week');
  await button(page).click();
  await chooseAgenda(page);
  await expect(dialog(page)).toContainText('Semaine du');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Mois', exact: true }).click();
  await loaded(page, 2);
  await page.evaluate(() => history.pushState({}, '', '/calendar/today/week'));
  await button(page).click();
  await expect(dialog(page)).toContainText('Semaine du');
});

test('un appel par agenda : les deux sont repris, meme si celui du collegue repond en dernier', async ({ context }) => {
  const doctolib = await openFakeDoctolib(context, instance.baseUrl, token, { monday: '2035-03-05' });
  const { page } = doctolib;
  await openWeek(doctolib, '/calendar/2035-03-05/week');
  await button(page).click();
  await chooseAgenda(page);
  await expect(dialog(page)).toContainText('Rien à mettre à jour');
  doctolib.respond({ data: [
    fakeAppointment('g1', '2035-03-06T15:00:00+01:00', 'Mienne', 'Lia'),
    fakeAppointment('g2', '2035-03-06T16:00:00+01:00', 'Collegue', 'Patient', { agenda_id: 12 })
  ], meta: {} });
  // L'appel du collegue repond apres : la fenetre attend au lieu de montrer un agenda incomplet.
  let release = (): void => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await context.route('**/calendar_display/appointments?agenda_ids=12*', async (route) => { await held; await route.fallback(); });
  await doctolib.open('/calendar/2035-03-05/week?ids=11,12');
  await expect.poll(() => doctolib.calls.filter((call) => call.endsWith('/calendar_display/appointments')).length).toBe(2);
  await button(page).click();
  await expect(dialog(page)).toContainText('Doctolib charge encore');
  await page.keyboard.press('Escape');
  release();
  await loaded(page, 1);
  await button(page).click();
  await expect(dialog(page)).toContainText('Semaine du 5 mars : 1 à créer');
  await expect(dialog(page)).toContainText('1 agenda Doctolib affiché n\'est pas relié');
});

test('reponse trop vieille, sans detail, inconnue ; clic simule ; ancien serveur', async ({ context }) => {
  const doctolib = await openFakeDoctolib(context, instance.baseUrl, token);
  const { page } = doctolib;
  await page.clock.install();
  await openWeek(doctolib);
  // Clic simule par un script de la page : sans effet.
  await page.evaluate(() => (document.querySelector('#osteosoft-doctolib-agenda')?.shadowRoot?.querySelector('.osd-toggle') as HTMLElement).click());
  await expect(dialog(page)).toHaveCount(0);

  await page.clock.fastForward('10:30');
  await button(page).click();
  await expect(dialog(page)).toContainText('trop ancienne');

  for (const [body, text] of [
    [{ data: [{ date: '2035-01-01', count: 4 }], meta: {} }, 'ne donne pas le détail'],
    [{ rendezvous: [] }, 'Doctolib a changé'],
    [{ data: [{ ...fakeAppointment('d1', '2035-01-01T09:00:00+01:00', 'A', 'B'), type: 'nouveau' }] }, 'Doctolib a changé'],
    ['du texte', 'Doctolib a changé']
  ] as const) {
    doctolib.respond(body);
    await openWeek(doctolib);
    await button(page).click();
    await expect(dialog(page)).toContainText(text);
  }

  doctolib.respond({ data: [], meta: {} });
  await context.route('**/api/integrations/doctolib/agenda/**', (route) => route.fulfill({ status: 404, body: 'Cannot POST' }));
  await openWeek(doctolib);
  await button(page).click();
  await expect(dialog(page)).toContainText('mettez à jour OsteoSoft');
});

test('situation changee entre le resume et la confirmation : nouveau resume', async ({ context }) => {
  const doctolib = await openFakeDoctolib(context, instance.baseUrl, token);
  const { page } = doctolib;
  doctolib.respond({ data: [fakeAppointment('e1', '2035-01-05T17:00:00+01:00', 'Entretemps', 'Lia')], meta: {} });
  await openWeek(doctolib);
  await button(page).click();
  await chooseAgenda(page);
  await expect(dialog(page)).toContainText('dont 1 nouveau patient');
  await addPatient('ENTRETEMPS', 'Lia', '1980-05-17');
  const before = (await appointments()).length;
  await dialog(page).getByRole('button', { name: 'Confirmer' }).click();
  await expect(dialog(page)).toContainText('La situation a changé');
  await expect(dialog(page)).not.toContainText('nouveau patient');
  expect(await appointments()).toHaveLength(before);
  // Reponse perdue apres l'ecriture : message honnete, et la relance ne cree rien en double.
  await context.route('**/agenda/apply', async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
  await dialog(page).getByRole('button', { name: 'Confirmer' }).click();
  await expect(dialog(page)).toContainText('a peut-être été faite');
  await page.keyboard.press('Escape');
  await button(page).click();
  await expect(dialog(page)).toContainText('1 déjà à jour');
  expect(await appointments()).toHaveLength(before + 1);
});

test('petit ecran : le bouton ne couvre aucune commande et la fenetre tient dans l\'ecran', async ({ context }) => {
  const doctolib = await openFakeDoctolib(context, instance.baseUrl, token);
  const { page } = doctolib;
  await page.setViewportSize({ width: 340, height: 560 });
  await openWeek(doctolib);
  const clear = async (): Promise<boolean> => {
    const mine = (await button(page).boundingBox())!;
    for (const command of await page.locator('body button').all()) {
      const box = await command.boundingBox();
      if (!box || (await command.evaluate((node) => node.getRootNode() !== document))) continue;
      if (mine.x < box.x + box.width && box.x < mine.x + mine.width && mine.y < box.y + box.height && box.y < mine.y + mine.height) return false;
    }
    return mine.x >= 0 && mine.x + mine.width <= 340;
  };
  await expect.poll(clear).toBe(true);
  await page.locator('#help').click({ trial: true });
  await button(page).click();
  const box = (await dialog(page).boundingBox())!;
  expect(box.x >= 0 && box.x + box.width <= 340 && box.height <= 560).toBe(true);
});

test('menu d\'un rendez-vous : toujours la, sans choisir au hasard entre homonymes', async ({ context }) => {
  for (const birthDate of ['1950-05-17', '']) await addPatient('HOMONYME', 'Jean', birthDate);
  const detail = fakeAppointment('rdv1', '2035-01-06T09:00:00+01:00', 'Homonyme', 'Jean');
  const doctolib = await openFakeDoctolib(context, instance.baseUrl, token, { detail });
  const { page } = doctolib;
  const menu = page.getByRole('button', { name: /^OsteoSoft/ });
  await doctolib.open('/pages/appointments/rdv1');
  await menu.click();
  await expect(page.getByRole('menu')).toContainText('À vérifier dans OsteoSoft');
  // Rien a creer, mais de quoi chercher la fiche, sans le nom du patient dans l'adresse.
  await expect(page.getByRole('menuitem')).toHaveCount(1);
  await expect(page.getByRole('menuitem', { name: 'Chercher ce patient dans OsteoSoft' })).toHaveAttribute('href', `${instance.baseUrl}/patients`);
  await expect(button(page)).toBeHidden();

  (detail.patient as Record<string, unknown>)['birthdate'] = '1950-05-17';
  await doctolib.open('/pages/appointments/rdv1');
  await menu.click();
  await page.getByRole('menuitem', { name: 'Créer le RDV dans OsteoSoft' }).click();
  await expect(page.getByText('Rendez-vous créé dans OsteoSoft.')).toBeVisible();
  expect(doctolib.calls.every((call) => call.startsWith('GET '))).toBe(true);
  expect(page.url().startsWith(DOCTOLIB)).toBe(true);
});

test('ne un 1er du mois, menu : meme date reconnue, autre jour de la meme annee a verifier', async ({ context }) => {
  const id = await addPatient('PREMIER', 'Jean', '1985-03-01');
  const detail = fakeAppointment('rdv2', '2035-01-06T11:00:00+01:00', 'Premier', 'Jean', {}, { birthdate: '1985-03-01', birthdate_precision_type: 0 });
  const doctolib = await openFakeDoctolib(context, instance.baseUrl, token, { detail });
  const { page } = doctolib;
  const openMenu = async (): Promise<void> => {
    await doctolib.open('/pages/appointments/rdv2');
    await page.getByRole('button', { name: /^OsteoSoft/ }).click();
  };
  await openMenu();
  await expect(page.getByRole('menuitem', { name: 'Ouvrir la fiche OsteoSoft' })).toHaveAttribute('href', `${instance.baseUrl}/patients/${id}`);
  await expect(page.getByRole('menuitem', { name: 'Créer le RDV dans OsteoSoft' })).toBeVisible();

  const patient = detail.patient as Record<string, unknown>;
  patient['birthdate'] = '1985-01-01';
  await openMenu();
  await expect(page.getByRole('menu')).toContainText('À vérifier dans OsteoSoft');
  patient['birthdate'] = '1986-01-01';
  await openMenu();
  await expect(page.getByRole('menuitem', { name: 'Créer le patient dans OsteoSoft' })).toBeVisible();
});

test('nee un 1er du mois, agenda : date gardee, rendez-vous suivant reconnu, puis menu du rendez-vous relie', async ({ context }) => {
  // Sa propre semaine : les autres tests remplissent celle du 1er janvier.
  const birth = { birthdate: '1991-06-01', birthdate_precision_type: 0 };
  const detail = fakeAppointment('f1', '2035-02-08T18:00:00+01:00', 'Juin', 'Nouvelle', {}, { ...birth, birthdate: null });
  const doctolib = await openFakeDoctolib(context, instance.baseUrl, token, { detail, monday: '2035-02-05' });
  const { page } = doctolib;
  // Un seul rendez-vous : rien d'autre dans la reponse ne prouve que la date est complete.
  const first = fakeAppointment('f1', '2035-02-08T18:00:00+01:00', 'Juin', 'Nouvelle', {}, birth);
  doctolib.respond({ data: [first], meta: {} });
  await openWeek(doctolib, '/calendar/2035-02-05/week');
  await button(page).click();
  await chooseAgenda(page);
  await expect(dialog(page)).toContainText('1 à créer, dont 1 nouveau patient.');
  await dialog(page).getByRole('button', { name: 'Confirmer' }).click();
  await expect(dialog(page).getByRole('heading', { name: 'OsteoSoft est à jour' })).toBeVisible();
  const { patients } = await (await fetch(`${instance.baseUrl}/api/patients?search=Juin`, { headers })).json();
  expect(patients).toHaveLength(1);
  const { patient } = await (await fetch(`${instance.baseUrl}/api/patients/${patients[0].id}`, { headers })).json();
  expect(patient.birthDate).toBe('1991-06-01');

  doctolib.respond({ data: [first, fakeAppointment('f2', '2035-02-09T18:00:00+01:00', 'Juin', 'Nouvelle', {}, birth)], meta: {} });
  await openWeek(doctolib, '/calendar/2035-02-05/week');
  await button(page).click();
  await expect(dialog(page)).toContainText('Semaine du 5 février : 1 à créer, 1 déjà à jour.');

  // Date absente de la fiche Doctolib : le rendez-vous est deja relie, son patient s'ouvre quand meme.
  await doctolib.open('/pages/appointments/f1');
  await page.getByRole('button', { name: /^OsteoSoft/ }).click();
  await expect(page.getByRole('menuitem', { name: 'Ouvrir la fiche OsteoSoft' })).toHaveAttribute('href', `${instance.baseUrl}/patients/${patients[0].id}`);
  await expect(page.getByRole('menu')).toContainText('RDV déjà dans OsteoSoft');
});

test('sans accord dans les reglages : rien ne part, ni a l\'ouverture d\'un rendez-vous ni depuis l\'agenda', async ({ context }) => {
  const detail = fakeAppointment('rdv9', '2035-01-06T15:00:00+01:00', 'Sansaccord', 'Lia');
  const doctolib = await openFakeDoctolib(context, instance.baseUrl, token, { detail, consent: false });
  const { page } = doctolib;
  const sent: string[] = [];
  context.on('request', (request) => { if (request.url().includes('/api/integrations/') || request.url().includes('/api/patients')) sent.push(request.url()); });
  await doctolib.open('/pages/appointments/rdv9');
  await page.getByRole('button', { name: /^OsteoSoft/ }).click();
  await expect(page.getByRole('menu')).toContainText('donnez votre accord');
  await expect(page.getByRole('menuitem', { name: 'Ouvrir les réglages de l\'extension' })).toBeVisible();
  await openWeek(doctolib);
  await button(page).click();
  await expect(dialog(page)).toContainText('Votre accord est nécessaire');
  expect(sent).toEqual([]);
});

test('absences : creees avec leur note, repetees, deplacees, retirees ; note masquee par le cabinet', async ({ context }) => {
  const doctolib = await openFakeDoctolib(context, instance.baseUrl, token, { monday: '2035-06-04' });
  const { page } = doctolib;
  const bodies: string[] = [];
  context.on('request', (request) => { if (request.url().includes('/doctolib/agenda/')) bodies.push(request.postData() ?? ''); });
  const slots = async () => ((await (await fetch(`${instance.baseUrl}/api/dashboard?from=2035-06-01&to=2035-07-01`, { headers })).json()).events as Array<{ start: string; isPrivate: boolean; privateReason: string }>)
    .filter((row) => row.isPrivate && row.start.startsWith('2035-06-')).map((row) => `${row.start.slice(8, 16)} ${row.privateReason}`).sort();
  const sync = async () => {
    await openWeek(doctolib, '/calendar/2035-06-04/week');
    await button(page).click();
    const confirm = dialog(page).getByRole('button', { name: 'Confirmer' });
    const choice = dialog(page).getByText('Quel agenda OsteoSoft');
    await expect(confirm.or(choice)).toBeVisible();
    if (await choice.isVisible()) await chooseAgenda(page);
    await confirm.click();
    await expect(dialog(page).getByRole('heading', { name: 'OsteoSoft est à jour' })).toBeVisible();
  };
  const lunch = (day: string) => fakeEvent(502, `${day}T12:00:00.000+02:00`, `${day}T13:00:00.000+02:00`, { recurring: true, on: ['1', '2'], first_start_date: '2034-01-02T12:00:00.000+01:00', first_end_date: '2034-01-02T13:00:00.000+01:00' });
  const opening = fakeEvent(503, '2035-06-04T09:00:00.000+02:00', '2035-06-04T18:00:00.000+02:00', { kind: 'open', type: 'open', recurring: true, title: 'Ouverture' });
  const training = (start: string, end: string) => fakeEvent(501, start, end, { title: 'Formation  Rennes' });
  const wholeDay = fakeEvent(504, '2035-06-08T00:00:00.000+02:00', '2035-06-08T23:59:59.000+02:00', { all_day: true, title: 'Congé' });

  doctolib.respond({ data: [fakeAppointment('abs-rdv', '2035-06-05T10:00:00.000+02:00', 'Pendant', 'Lise')], meta: {} });
  doctolib.respondEvents([opening, training('2035-06-05T09:00:00.000+02:00', '2035-06-05T12:00:00.000+02:00'), lunch('2035-06-04'), lunch('2035-06-05')]);
  await sync();
  await expect(dialog(page)).toContainText('Absences : 3 créées.');
  await expect(dialog(page)).toContainText('rendez-vous pendant une absence : il est gardé');
  expect(await slots()).toEqual(['04T10:00 Absence Doctolib', '05T07:00 Formation Rennes', '05T09:00 Formation Rennes', '05T10:00 Absence Doctolib']);
  await dialog(page).screenshot({ path: test.info().outputPath('absences.png') });

  // Deplacee, une repetition supprimee, une journee entiere ajoutee.
  doctolib.respondEvents([opening, training('2035-06-06T09:00:00.000+02:00', '2035-06-06T10:00:00.000+02:00'), lunch('2035-06-04'), wholeDay]);
  await sync();
  await expect(dialog(page)).toContainText('Absences : 1 créée, 1 mise à jour, 1 retirée, 1 déjà à jour.');
  const friday = (await slots()).filter((slot) => slot.startsWith('08'));
  expect(friday.length).toBeGreaterThan(6);
  expect(friday.every((slot) => slot.endsWith(' Congé') && slot.slice(3, 5) >= '05')).toBe(true);
  expect((await slots()).filter((slot) => !slot.startsWith('08'))).toEqual(['04T10:00 Absence Doctolib', '06T07:00 Formation Rennes']);

  // Plage illisible : rien n'est retire. Appel inconnu : les absences ne bougent pas.
  doctolib.respondEvents([{ ...opening, type: 'autre' }]);
  await openWeek(doctolib, '/calendar/2035-06-04/week');
  await button(page).click();
  await expect(dialog(page).getByRole('heading', { name: 'Rien à mettre à jour' })).toBeVisible();
  await expect(dialog(page)).toContainText('aucune absence n\'est retirée');
  doctolib.respondEvents({ erreur: true });
  await openWeek(doctolib, '/calendar/2035-06-04/week');
  await button(page).click();
  await expect(dialog(page)).toContainText('Les absences n\'ont pas été lues');

  const { offices } = await (await fetch(`${instance.baseUrl}/api/offices`, { headers })).json();
  const saved = await fetch(`${instance.baseUrl}/api/offices/${offices[0].id}`, { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...offices[0], hideDoctolibAbsenceNotes: true }) });
  expect(saved.status).toBe(200);
  expect((await slots()).every((slot) => slot.endsWith(' Absence Doctolib'))).toBe(true);
  bodies.length = 0;
  doctolib.respondEvents([training('2035-06-07T09:00:00.000+02:00', '2035-06-07T10:00:00.000+02:00')]);
  await sync();
  expect(bodies.length).toBeGreaterThan(1);
  expect(bodies.join()).not.toContain('Formation');
  expect(await slots()).toEqual(['07T07:00 Absence Doctolib']);
});
