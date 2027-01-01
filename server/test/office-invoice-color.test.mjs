// Couleur des factures du cabinet : enregistrée, gardée quand un enregistrement n'en parle pas,
// bleu d'OsteoSoft sans choix, gris sur demande, et propre à chaque cabinet.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

let server; let ctx;
before(async () => {
  server = await startTestServer();
  ctx = await twoOffices(server, ['read-office-settings', 'update-office-settings']);
});
after(() => server?.stop());

const office = async (id) => (await ctx.admin.get('/api/offices')).body.offices.find((row) => row.id === id);

test('la couleur est propre au cabinet et ne se perd pas', async () => {
  const { invoiceColor, officeUserDelegations, ...fields } = await office(ctx.officeA);
  assert.equal(invoiceColor, '#3a68a8', 'bleu d\'OsteoSoft au départ');
  const save = async (changes) => {
    const saved = await ctx.a.put(`/api/offices/${ctx.officeA}`, { ...fields, ...changes });
    assert.equal(saved.status, 200, saved.raw);
    return saved.body.office.invoiceColor;
  };

  assert.equal(await save({ invoiceColor: '#1F4E79' }), '#1f4e79');
  assert.equal(await save({}), '#1f4e79', 'champ absent : inchangée');
  assert.equal((await office(ctx.officeA)).invoiceColor, '#1f4e79');
  assert.equal((await office(ctx.officeB)).invoiceColor, '#3a68a8');
  const reordered = await ctx.admin.post('/api/offices/reorder', { officeIds: [ctx.officeB, ctx.officeA] });
  assert.equal(reordered.body.offices.find((row) => row.id === ctx.officeA).invoiceColor, '#1f4e79');
  assert.equal((await ctx.b.put(`/api/offices/${ctx.officeA}`, { ...fields, invoiceColor: '#ff0000' })).status, 403, 'autre cabinet');
  assert.equal(await save({ invoiceColor: 'gris' }), 'gris', 'noir et gris, choisi');

  const created = await ctx.admin.post('/api/offices', { ...fields, name: 'Cabinet C', invoiceColor: '#008080' });
  assert.equal(created.status, 200, created.raw);
  assert.equal(created.body.office.invoiceColor, '#008080');
});
