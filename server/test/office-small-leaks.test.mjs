// Petites fuites entre cabinets (revue du 17 décembre, constat 15). Depuis le cabinet A, on voyait :
// les comptes de tous les cabinets et leur taux de rétrocession (/api/practitioners), les comptes de
// tous les cabinets dans la recherche de personnes (/api/people/search), le nombre de nouveaux
// patients du mois d'un autre cabinet (GET /api/appointments?officeId=), et les agendas de tous les
// cabinets avec les personnes qui les voient (readAgendaSettings).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, createUser } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

const RIGHTS = ['read-dashboard', 'create-patient-record', 'read-patient-record', 'read-agenda'];

test('depuis A : ni comptes, ni taux de rétrocession, ni chiffres, ni agendas du cabinet B', async () => {
  const server = await startTestServer();
  try {
    const { a, admin, profileId, officeA, officeB } = await twoOffices(server, RIGHTS);
    const colleague = await createUser(admin, { username: 'collegue-a', password: 'Collegue-A!2026', profileId, officeIds: [officeA] });
    const colleagueRow = (await admin.get('/api/users')).body.users.find((/** @type {any} */ u) => u.id === colleague);
    assert.equal((await admin.put(`/api/users/${colleague}`, { ...colleagueRow, retrocessionPercent: 30 })).status, 204);

    // Liste des praticiens : A et les comptes sans cabinet, pas B ; aucun taux de rétrocession d'autrui.
    const practitioners = (await a.get('/api/practitioners')).body.practitioners;
    const usernames = practitioners.map((/** @type {any} */ p) => p.username);
    assert.ok(usernames.includes('resp-a') && usernames.includes('collegue-a'), JSON.stringify(usernames));
    assert.ok(!usernames.includes('resp-b'), 'compte du cabinet B listé');
    assert.ok(usernames.includes('sans-cabinet'), 'un compte sans cabinet reste listé, comme avant');
    assert.equal(practitioners.find((/** @type {any} */ p) => p.username === 'collegue-a').retrocessionPercent, 0);
    // L'administrateur, lui, voit tout le monde et les taux.
    const forAdmin = (await admin.get('/api/practitioners')).body.practitioners;
    assert.ok(forAdmin.some((/** @type {any} */ p) => p.username === 'resp-b'));
    assert.equal(forAdmin.find((/** @type {any} */ p) => p.username === 'collegue-a').retrocessionPercent, 30);

    // Recherche de personnes : pas les comptes de B.
    const people = await a.get('/api/people/search?search=resp');
    assert.equal(people.status, 200, people.raw);
    const found = JSON.stringify(people.body);
    assert.ok(found.includes('resp-a'), found);
    assert.ok(!found.includes('resp-b'), 'compte du cabinet B trouvé');

    // Nouveaux patients du mois de B : refusé (corrigé au lot S1).
    assert.equal((await a.get(`/api/appointments?officeId=${officeB}`)).status, 403);

    // Agendas : seulement ceux de A.
    const agenda = await a.get('/api/appointments');
    assert.equal(agenda.status, 200, agenda.raw);
    const calendarOffices = agenda.body.localCalendars.map((/** @type {any} */ c) => c.officeId);
    assert.ok(calendarOffices.includes(officeA), JSON.stringify(calendarOffices));
    assert.ok(!calendarOffices.includes(officeB), 'agenda du cabinet B listé');
    const dashboard = await a.get('/api/dashboard');
    assert.equal(dashboard.status, 200, dashboard.raw);
    assert.ok(!dashboard.body.localCalendars.some((/** @type {any} */ c) => c.officeId === officeB), 'agenda de B dans le tableau de bord');
  } finally {
    await server.stop();
  }
});
