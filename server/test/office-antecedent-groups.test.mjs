// Antécédents à cocher : liste propre à chaque cabinet, gardée quand un enregistrement n'en parle pas,
// lisible par qui voit ou crée des fiches, modifiable seulement avec le droit de régler le cabinet.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { buildAccessRightsForPermissions } from '../lib/access.mjs';
import { createClient, createUser, startTestServer } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

let server; let ctx;
before(async () => {
  server = await startTestServer();
  ctx = await twoOffices(server, ['read-office-settings', 'update-office-settings', 'read-patient-record']);
});
after(() => server?.stop());

const groupsFor = async (client, officeId) => {
  const response = await client.get(`/api/antecedent-groups${officeId ? `?officeId=${officeId}` : ''}`);
  assert.equal(response.status, 200, response.raw);
  return response.body.groups;
};

test('la liste est propre au cabinet et ne se perd pas', async () => {
  const office = (await ctx.admin.get('/api/offices')).body.offices.find((row) => row.id === ctx.officeA);
  const { antecedentGroups, officeUserDelegations, ...fields } = office;
  assert.equal(antecedentGroups, null, 'liste d\'origine au départ');
  assert.equal(await groupsFor(ctx.a, ctx.officeA), null);
  const save = async (changes) => {
    const saved = await ctx.a.put(`/api/offices/${ctx.officeA}`, { ...fields, ...changes });
    assert.equal(saved.status, 200, saved.raw);
    return saved.body.office.antecedentGroups;
  };

  const expected = [{ title: 'Grossesse', labels: ['Péridurale', 'Césarienne'] }];
  assert.deepEqual(await save({
    antecedentGroups: [{ title: ' Grossesse ', labels: [' Péridurale', '', 'Césarienne', 'peridurale'] }, { title: 'Vide', labels: [] }]
  }), expected);
  assert.deepEqual(await save({}), expected, 'champ absent : inchangée');
  const reordered = await ctx.admin.post('/api/offices/reorder', { officeIds: [ctx.officeB, ctx.officeA] });
  assert.deepEqual(reordered.body.offices.find((row) => row.id === ctx.officeA).antecedentGroups, expected);

  assert.deepEqual(await groupsFor(ctx.a), expected, 'sans cabinet demandé : le sien');
  assert.equal(await groupsFor(ctx.b, ctx.officeA), null, 'cabinet d\'un autre : on reçoit la liste du sien');
  assert.equal((await ctx.b.put(`/api/offices/${ctx.officeA}`, { ...fields, antecedentGroups: [] })).status, 403);

  assert.deepEqual(await save({ antecedentGroups: [] }), [], 'liste vidée : seule la ligne libre reste');
  assert.equal(await save({ antecedentGroups: null }), null, 'retour à la liste d\'origine');
});

test('un praticien sans accès aux réglages lit la liste, sans pouvoir la changer', async () => {
  const profile = (await ctx.admin.post('/api/access-profiles', { label: 'Praticien simple' })).body.profile.id;
  const rights = await ctx.admin.put(`/api/access-profiles/${profile}/rights`, { rights: buildAccessRightsForPermissions(['read-patient-record']) });
  assert.equal(rights.status, 204);
  await createUser(ctx.admin, { username: 'praticien', password: 'Praticien!2026x', profileId: profile, officeIds: [ctx.officeA] });
  const client = createClient(server.baseUrl);
  assert.equal((await client.login('praticien', 'Praticien!2026x')).status, 200);
  assert.equal(await groupsFor(client, ctx.officeA), null);
  assert.equal((await client.put(`/api/offices/${ctx.officeA}`, { name: 'X', antecedentGroups: [] })).status, 403);
});
