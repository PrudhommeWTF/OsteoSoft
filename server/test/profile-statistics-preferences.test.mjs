// Préférences de statistiques d'un compte : nombre d'années, consultations gratuites et heure.
// Elles sont enregistrées, rendues à l'administrateur dans la liste des comptes, et conservées
// quand l'administrateur modifie autre chose sur ce compte.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, setupCleanInstance } from './helpers/harness.mjs';

let server;
let admin;
before(async () => {
  server = await startTestServer();
  admin = (await setupCleanInstance(server.baseUrl)).client;
});
after(async () => { await server?.stop(); });

const myProfile = async () => (await admin.get('/api/profile/me')).body.profile;

test('le nombre d’années des statistiques est enregistré, et conservé quand la requête ne le mentionne pas', async () => {
  const profile = await myProfile();
  assert.equal(profile.defaultYearsForStatistics, 5);
  const saved = await admin.put('/api/profile/me', { ...profile, password: '', defaultYearsForStatistics: 3 });
  assert.equal(saved.status, 204, saved.raw?.slice(0, 300));
  assert.equal((await myProfile()).defaultYearsForStatistics, 3);

  const { defaultYearsForStatistics: _omitted, ...withoutYears } = { ...profile, password: '' };
  assert.equal((await admin.put('/api/profile/me', withoutYears)).status, 204);
  assert.equal((await myProfile()).defaultYearsForStatistics, 3);

  assert.equal((await admin.put('/api/profile/me', { ...profile, password: '', defaultYearsForStatistics: 50 })).status, 400);
});

test('la fiche d’un compte ouverte par l’administrateur montre ses vraies préférences et ne les remet pas à zéro', async () => {
  const { id: officeId } = (await admin.get('/api/offices')).body.offices[0];
  const created = await admin.post('/api/users', {
    username: 'stats.essai', password: 'Motdepasse!Essai2026', lastName: 'ESSAI', firstName: 'Stats',
    profileId: 'super-admin', officeId, officeIds: [officeId],
    includeFreeConsultations: false, showConsultationHour: false, defaultYearsForStatistics: 10
  });
  assert.equal(created.status, 201, created.raw?.slice(0, 300));

  const read = async () => (await admin.get('/api/users')).body.users.find((user) => user.id === created.body.user.id);
  const preferences = (user) => [user.includeFreeConsultations, user.showConsultationHour, user.defaultYearsForStatistics];
  assert.deepEqual(preferences(created.body.user), [false, false, 10]);
  const listed = await read();
  assert.deepEqual(preferences(listed), [false, false, 10]);

  // L'écran renvoie la fiche entière, telle que la liste l'a donnée.
  const updated = await admin.put(`/api/users/${listed.id}`, { ...listed, password: '', mobilePhone: '0600000000' });
  assert.equal(updated.status, 204, updated.raw?.slice(0, 300));
  assert.deepEqual(preferences(await read()), [false, false, 10]);
});
