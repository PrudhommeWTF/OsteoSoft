// Délégations : le responsable d'un cabinet ne peut ni se déléguer de droits, ni déléguer le
// profil super administrateur ou un profil plus large que le sien, ni agir sur un autre cabinet.
// L'ajout d'une délégation depuis les Paramètres fonctionne (il échouait avec une erreur 500).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, createUser } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

const RESPONSABLE = ['read-office-settings', 'update-office-settings', 'read-patient-list', 'read-patient-record'];

test('délégations : refus pour soi-même, pour le profil super administrateur, pour un profil plus large et pour un autre cabinet', async () => {
  const server = await startTestServer();
  try {
    const ctx = await twoOffices(server, RESPONSABLE);
    const { a, admin, officeA, officeB } = ctx;
    const colleague = await createUser(admin, { username: 'collegue-a', password: 'Collegue-A!2026', profileId: 'cabinet-member', officeIds: [officeA] });
    const newcomer = await createUser(admin, { username: 'nouveau-a', password: 'Nouveau-A!2026', profileId: 'cabinet-member', officeIds: [officeA] });
    const list = async () => (await admin.get(`/api/offices/${officeA}/delegations`)).body.delegations;

    // Ajout normal : un profil dont le responsable a tous les droits (« Cabinet uniquement » n'en a aucun).
    const added = await a.post(`/api/offices/${officeA}/delegations`, { userId: colleague, profileId: 'cabinet-member' });
    assert.equal(added.status, 201, added.raw);
    assert.deepEqual((await list()).map((d) => [d.userId, d.profileId]), [[colleague, 'cabinet-member']]);

    // Création : profil super administrateur, profil plus large (Comptabilité : droits que le responsable n'a pas), soi-même.
    for (const body of [
      { userId: newcomer, profileId: 'super-admin' },
      { userId: newcomer, profileId: 'comptabilite' },
      { userId: ctx.userA, profileId: 'cabinet-member' }
    ]) {
      const r = await a.post(`/api/offices/${officeA}/delegations`, body);
      assert.equal(r.status, 403, JSON.stringify(body));
    }
    const self = await a.post(`/api/offices/${officeA}/delegations`, { userId: ctx.userA, profileId: 'super-admin' });
    assert.equal(self.status, 403);

    // Modification d'une délégation existante : mêmes règles.
    assert.equal((await a.put(`/api/offices/${officeA}/delegations/${colleague}`, { profileId: 'super-admin' })).status, 403);
    assert.equal((await a.put(`/api/offices/${officeA}/delegations/${colleague}`, { profileId: 'comptabilite' })).status, 403);
    assert.deepEqual((await list()).map((d) => d.profileId), ['cabinet-member']);

    // Même chose par l'enregistrement des Paramètres du cabinet, qui remplace toutes les délégations.
    const office = (await a.get('/api/offices')).body;
    const officeRow = (office.offices ?? office).find((o) => o.id === officeA);
    for (const delegations of [
      [{ userId: colleague, profileId: 'super-admin' }],
      [{ userId: colleague, profileId: 'cabinet-member' }, { userId: ctx.userA, profileId: 'super-admin' }]
    ]) {
      const r = await a.put(`/api/offices/${officeA}`, { ...officeRow, officeUserDelegations: delegations });
      assert.equal(r.status, 403, JSON.stringify(delegations));
    }
    assert.deepEqual((await list()).map((d) => [d.userId, d.profileId]), [[colleague, 'cabinet-member']]);
    // Enregistrer les Paramètres sans toucher aux délégations reste possible.
    const unchanged = await a.put(`/api/offices/${officeA}`, { ...officeRow, officeUserDelegations: [{ userId: colleague, profileId: 'cabinet-member' }] });
    assert.equal(unchanged.status, 200, unchanged.raw);

    // Cabinet B : aucun accès, ni en lecture ni en écriture.
    assert.equal((await a.get(`/api/offices/${officeB}/delegations`)).status, 403);
    assert.equal((await a.post(`/api/offices/${officeB}/delegations`, { userId: colleague, profileId: 'cabinet-member' })).status, 403);

    // Compte sans cabinet : aucun accès.
    assert.equal((await ctx.orphan.post(`/api/offices/${officeA}/delegations`, { userId: ctx.orphanId, profileId: 'super-admin' })).status, 403);

    // Le super administrateur global, lui, peut tout déléguer ; modifier et retirer fonctionnent.
    assert.equal((await admin.put(`/api/offices/${officeA}/delegations/${colleague}`, { profileId: 'comptabilite' })).status, 200);
    assert.equal((await admin.del(`/api/offices/${officeA}/delegations/${colleague}`)).status, 200);
    assert.deepEqual(await list(), []);
  } finally {
    await server.stop();
  }
});
