import { test, expect } from '@playwright/test';

import { ADMIN_PASSWORD, ADMIN_USERNAME } from './helpers/app';
import { fakeAppointment, fakeEvent, openFakeDoctolib } from './helpers/fake-doctolib';
import { createOffice, startInstance } from './helpers/instance';

// Essai a la main : une instance OsteoSoft jetable et une fausse page Doctolib, cote a cote dans Chrome.
// Donnees inventees, aucune vraie base touchee, aucun appel vers Doctolib. Fermer Chrome termine et efface tout.
test('demonstration', async ({ context, page }) => {
  const instance = await startInstance();
  try {
    await createOffice(instance, 'Cabinet Démo');
    await page.goto(`${instance.baseUrl}/login`);
    await page.locator('#username').fill(ADMIN_USERNAME);
    await page.locator('#password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForURL('**/accueil');
    const headers = { 'x-csrf-token': (await context.cookies(instance.baseUrl)).find((cookie) => cookie.name === 'os_csrf')?.value ?? '' };
    const post = async (path: string, data: object) => {
      const response = await context.request.post(`${instance.baseUrl}${path}`, { headers, data });
      expect(response.status()).toBe(201);
      return response.json();
    };
    const { token } = await post('/api/integrations/doctolib/tokens', { label: 'Démo', password: ADMIN_PASSWORD });
    // Une fiche deja connue, et une sans date de naissance (cas « a verifier »).
    await post('/api/patients', { sex: 'Femme', lastName: 'DÉJÀ-CONNUE', firstName: 'Odette', birthDate: '1980-05-17' });
    await post('/api/patients', { sex: 'Homme', lastName: 'SANSDATE', firstName: 'Jean' });

    // Nes un 1er du mois : la meme date que dans Doctolib, puis une autre date de la meme annee (« a verifier »).
    await post('/api/patients', { sex: 'Homme', lastName: 'PREMIER', firstName: 'Jean', birthDate: '1985-03-01' });
    await post('/api/patients', { sex: 'Femme', lastName: 'MÊMEANNÉE', firstName: 'Anna', birthDate: '1985-06-14' });

    // Semaine prochaine, a l'heure de l'ordinateur.
    const now = new Date();
    const at = (day: number, hour: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7 - ((now.getDay() + 6) % 7) + day, hour);
    const local = at(0, 12);
    const monday = [local.getFullYear(), local.getMonth() + 1, local.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
    const week = (changed: boolean) => ({ meta: {}, data: [
      fakeAppointment('demo-1', at(0, 9).toISOString(), 'Deja Connue', 'Odette'),
      fakeAppointment('demo-2', at(changed ? 3 : 1, 10).toISOString(), 'Zorglub', 'Paul', {}, { birthdate: '1990-04-23' }),
      fakeAppointment('demo-3', at(2, 11).toISOString(), 'Fictif', 'Lia', { status: changed ? 'deleted' : 'confirmed' }, { birthdate: '2001-09-12' }),
      fakeAppointment('demo-4', at(4, 14).toISOString(), 'Sansdate', 'Jean'),
      fakeAppointment('demo-5', at(0, 15).toISOString(), 'Premier', 'Jean', {}, { birthdate: '1985-03-01' }),
      fakeAppointment('demo-6', at(1, 15).toISOString(), 'Juin', 'Nouvelle', {}, { birthdate: '1991-06-01' }),
      fakeAppointment('demo-7', at(2, 15).toISOString(), 'Memeannee', 'Anna', {}, { birthdate: '1985-01-01', birthdate_precision_type: 2 }),
      // Le rendez-vous suivant de la nouvelle patiente.
      ...(changed ? [fakeAppointment('demo-8', at(4, 15).toISOString(), 'Juin', 'Nouvelle', {}, { birthdate: '1991-06-01' })] : [])
    ] });
    const doctolib = await openFakeDoctolib(context, instance.baseUrl, token, { monday });
    doctolib.respond(week(false));
    const absences = (changed: boolean) => [fakeEvent(1, at(changed ? 4 : 3, 9).toISOString(), at(changed ? 4 : 3, 12).toISOString(), { title: 'Formation' })];
    doctolib.respondEvents(absences(false));
    await doctolib.page.exposeFunction('changeWeek', () => { doctolib.respond(week(true)); doctolib.respondEvents(absences(true)); });
    await doctolib.page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
      const change = document.createElement('button');
      change.textContent = 'Démo : déplacer un rendez-vous, en annuler un, en ajouter un';
      change.onclick = async () => { await (window as unknown as { changeWeek: () => Promise<void> }).changeWeek(); location.reload(); };
      const go = (label: string, path: string) => {
        const node = document.createElement('button');
        node.textContent = `Démo : ${label}`;
        node.onclick = () => location.assign(path);
        return node;
      };
      document.querySelector('header')?.append(change, go('agenda', `/calendar/${monday}/week`), go('rendez-vous de Jean Premier', '/pages/appointments/demo-5'),
        go('rendez-vous de Nouvelle Juin', '/pages/appointments/demo-6'), go('rendez-vous d\'Anna Memeannee', '/pages/appointments/demo-7'));
    }));
    await doctolib.open(`/calendar/${monday}/week`);
    if (process.env['DEMO_HEADLESS']) return;
    // eslint-disable-next-line no-console
    console.log(`\nOsteoSoft : ${instance.baseUrl} — fermez Chrome pour terminer et tout effacer.\n`);
    await new Promise<void>((resolve) => { context.on('close', () => resolve()); context.browser()?.on('disconnected', () => resolve()); });
  } finally {
    instance.stop();
  }
});
