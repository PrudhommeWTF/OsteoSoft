// Rétrocession : Camille reverse 30 % de ses consultations à Sophie. Camille voit ses 60 € et la part à
// reverser ; Sophie ne voit que le total reçu, sans les consultations de Camille. Le badge du mois en
// tient compte, la responsable peut regarder chacune, un taux changé ne touche pas les factures passées.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { buildAccessRightsForPermissions } from '../lib/access.mjs';
import { startTestServer, createClient, setupCleanInstance, createOffice, createUser, downloadBackup } from './helpers/harness.mjs';

const RIGHTS = ['read-patient-record', 'create-patient-record', 'create-consultation', 'read-patient-list', 'read-billing-kpis', 'invoice-consultation', 'mark-payment', 'export-billing', 'read-dashboard'];
const PASSWORD = 'Praticienne-2026!x';

test('rétrocession : chacune sa comptabilité, pointage, exception par facture', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId } = await setupCleanInstance(server.baseUrl);
    const otherOffice = await createOffice(admin, 'Cabinet B');
    const { profile } = (await admin.post('/api/access-profiles', { label: 'Praticienne' })).body;
    assert.equal((await admin.put(`/api/access-profiles/${profile.id}/rights`, { rights: buildAccessRightsForPermissions(RIGHTS) })).status, 204);
    const person = async (username, offices) => {
      const id = await createUser(admin, { username, password: PASSWORD, profileId: profile.id, officeIds: offices });
      const client = createClient(server.baseUrl);
      assert.equal((await client.login(username, PASSWORD)).status, 200);
      return { id, client, username };
    };
    const camille = await person('camille', [officeId]);
    const sophie = await person('sophie', [officeId]);
    const stranger = await person('ailleurs', [otherOffice]);

    // Le taux habituel se règle dans « Mon compte », vers un praticien du même cabinet seulement.
    const { profile: me } = (await camille.client.get('/api/profile/me')).body;
    const save = (retrocession) => camille.client.put('/api/profile/me', { ...me, password: '', retrocessionPercent: undefined, retrocessionUserId: undefined, ...retrocession });
    assert.equal((await save({ retrocessionPercent: 30, retrocessionUserId: stranger.id })).status, 400);
    assert.equal((await save({ retrocessionPercent: 30, retrocessionUserId: camille.id })).status, 400);
    const saved = await save({ retrocessionPercent: 30, retrocessionUserId: sophie.id });
    assert.ok([200, 204].includes(saved.status), saved.raw);
    await save({}); // enregistrer le reste du profil ne remet pas le taux à zéro
    assert.equal((await camille.client.get('/api/profile/me')).body.profile.retrocessionPercent, 30);

    const issuedAt = new Date(Date.now() - 60_000).toISOString();
    const invoice = async ({ client, username }, lastName, amountCents, extra = {}) => {
      const patient = await client.post('/api/patients', { sex: 'Femme', lastName, firstName: 'Test', consentSigned: true, officeId });
      const patientId = patient.body.patient.id;
      const consultation = await client.post(`/api/patients/${patientId}/consultations`, { startedAt: issuedAt, practitioner: username, title: 'Séance', reasonItems: [], officeId });
      assert.equal(consultation.status, 201, consultation.raw);
      const db = new Database(server.dbPath, { readonly: true });
      const consultationId = db.prepare('SELECT MAX(id) id FROM consultations').get().id;
      db.close();
      const created = await client.post('/api/billing/invoices', {
        patientId, consultationId, officeId, amountCents, status: 'impayee', issuedAt, currency: 'EUR', payments: [], ...extra,
        lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: amountCents, vatRate: 0, displayOrder: 0 }]
      });
      assert.equal(created.status, 201, created.raw);
      return created.body.invoiceId;
    };
    const first = await invoice(camille, 'Roux', 6000);
    const second = await invoice(camille, 'Moreau', 5000);
    await invoice(sophie, 'Petit', 6500);
    // Jour à l'heure de Paris, comme le serveur : entre minuit et 1 h ou 2 h, le jour UTC est encore la veille.
    const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris' }).format(new Date(issuedAt));
    const operations = async (client, query = '') => {
      const r = await client.get(`/api/billing/operations?from=${day}&to=${day}&officeId=${officeId}${query}`);
      return r.status === 200 ? r.body : r.status;
    };
    const badge = async (client) => (await client.get(`/api/billing/monthly-revenue?officeId=${officeId}`)).body.amountCents;

    const forCamille = await operations(camille.client);
    assert.equal(forCamille.stats.creditCents, 11000);
    assert.equal(forCamille.stats.retrocessionGivenCents, 3300);
    assert.equal(forCamille.stats.netCents, 7700);
    assert.equal(forCamille.canViewPeers, false);
    const line = forCamille.operations.find((row) => row.sourceId === first);
    assert.deepEqual([line.creditCents, line.retrocessionPercent, line.retrocessionShortName], [6000, 30, 'sophie']);
    assert.equal(await badge(camille.client), 7700);

    // Sophie : le total reçu, et rien des consultations de Camille, dans aucune lecture.
    const forSophie = await operations(sophie.client);
    assert.equal(forSophie.stats.retrocessionReceivedCents, 3300);
    assert.equal(forSophie.stats.creditCents, 6500);
    assert.equal(await badge(sophie.client), 9800);
    for (const path of ['operations', 'insights', 'forecast', 'export', 'recettes']) {
      const r = await sophie.client.get(`/api/billing/${path}?from=${day}&to=${day}&officeId=${officeId}`);
      assert.equal(r.status, 200, path);
      assert.doesNotMatch(r.raw, /Roux|Moreau/i, path);
      for (const asked of [camille.id, 'all']) {
        assert.equal((await sophie.client.get(`/api/billing/${path}?officeId=${officeId}&userId=${asked}`)).status, 403, `${path} ${asked}`);
      }
    }

    // La responsable choisit qui regarder ; tout le cabinet : les deux parts se compensent.
    assert.equal((await operations(admin, `&userId=${camille.id}`)).stats.netCents, 7700);
    assert.equal((await operations(admin, '&userId=all')).stats.netCents, 17500);

    // Pointage : chacune les siennes.
    const point = (client, id, pointed = true) => client.put(`/api/billing/operations/invoice:${id}/pointage`, { pointed });
    assert.equal((await point(sophie.client, first)).status, 404);
    assert.equal((await point(stranger.client, first)).status, 404);
    assert.equal((await point(camille.client, first)).status, 204);
    assert.equal((await operations(camille.client)).operations.find((row) => row.sourceId === first).isPointed, true);

    // Exception sur une facture ; le nouveau taux habituel ne touche pas les factures déjà émises.
    const except = (client, body) => client.put(`/api/billing/invoices/${second}/retrocession`, body);
    assert.equal((await except(sophie.client, { percent: 90, userId: sophie.id })).status, 403);
    assert.equal((await except(camille.client, { percent: 10, userId: stranger.id })).status, 400);
    assert.equal((await except(camille.client, { percent: 0, userId: null })).status, 200);
    await save({ retrocessionPercent: 50 });
    assert.equal((await operations(sophie.client)).stats.retrocessionReceivedCents, 1800);

    // Retirer la rétrocession : Sophie le voit, sans patient ni montant ; le taux prévu est gardé.
    const waivedFor = async (client) => (await operations(client)).waivedRetrocessions;
    const [byRate] = await waivedFor(sophie.client);
    assert.deepEqual([byRate.id, byRate.percent, byRate.practitionerName, byRate.waivedBy], [`invoice:${second}`, 30, 'camille Test', 'camille Test'], 'un taux mis à 0 se voit aussi');
    const waive = (client, waived, id = first) => client.put(`/api/billing/invoices/${id}/retrocession`, { waived });
    assert.equal((await waive(sophie.client, true)).status, 403);
    assert.equal((await waive(stranger.client, true)).status, 403);
    const removed = await waive(camille.client, true);
    assert.equal(removed.status, 200, removed.raw);
    assert.deepEqual([removed.body.retrocession.percent, removed.body.retrocession.userId, removed.body.retrocession.waived.by], [30, sophie.id, 'camille Test']);
    const without = await operations(sophie.client);
    assert.equal(without.stats.retrocessionReceivedCents, 0);
    assert.deepEqual(Object.keys(without.waivedRetrocessions.find((item) => item.id === `invoice:${first}`)).sort(),
      ['id', 'invoiceNumber', 'occurredAt', 'percent', 'practitionerName', 'waivedAt', 'waivedBy']);
    for (const path of ['operations', 'insights', 'forecast', 'export', 'recettes']) {
      assert.doesNotMatch((await sophie.client.get(`/api/billing/${path}?from=${day}&to=${day}&officeId=${officeId}`)).raw, /Roux|Moreau/i, path);
    }
    const mine = await operations(camille.client);
    assert.equal(mine.stats.netCents, 11000);
    assert.equal(mine.operations.find((row) => row.sourceId === first).retrocessionWaived.recipient, 'sophie Test');
    assert.deepEqual(mine.waivedRetrocessions, []);
    assert.match((await camille.client.get(`/api/billing/export?format=excel&from=${day}&to=${day}&officeId=${officeId}`)).raw, /Pas de retrocession \(sophie Test\)/);
    // Un second retrait garde l'auteur et la date ; la sauvegarde les emporte.
    const again = await waive(admin, true);
    assert.deepEqual(again.body.retrocession.waived, removed.body.retrocession.waived);
    const savedMeta = (await downloadBackup(admin)).data.accountingOperationMeta.find((row) => row.source_id === first);
    assert.deepEqual([savedMeta.retrocession_waived_by, savedMeta.retrocession_waived_at], [camille.id, removed.body.retrocession.waived.at]);
    // Remise : tout revient comme avant.
    assert.equal((await waive(camille.client, false)).body.retrocession.waived, null);
    assert.equal((await operations(sophie.client)).stats.retrocessionReceivedCents, 1800);

    // Choisie dès la facture ; sans rétrocession prévue, il n'y a rien à retirer.
    const usual = (client, id) => client.get(`/api/billing/usual-retrocession/${id}`);
    assert.deepEqual((await usual(camille.client, camille.id)).body.retrocession, { percent: 50, userId: sophie.id, recipient: 'sophie Test', waived: null });
    assert.equal((await usual(sophie.client, sophie.id)).body.retrocession.percent, 0);
    assert.equal((await usual(admin, camille.id)).body.retrocession.percent, 50);
    for (const client of [sophie.client, stranger.client]) assert.equal((await usual(client, camille.id)).status, 403);
    const third = await invoice(camille, 'Blanc', 4000, { waiveRetrocession: true });
    assert.equal((await operations(sophie.client)).stats.retrocessionReceivedCents, 1800);
    assert.ok((await waivedFor(sophie.client)).some((item) => item.id === `invoice:${third}` && item.percent === 50));
    const own = await invoice(sophie, 'Noir', 1000, { waiveRetrocession: true });
    assert.equal((await waive(sophie.client, true, own)).status, 409);

    // Bénéficiaire repris de WebOsteo : un nom sans compte relié est rapproché, un homonyme n'est jamais crédité.
    const db = new Database(server.dbPath);
    db.prepare("UPDATE accounting_operation_meta SET retrocession_user_id = NULL, retrocession_recipient = 'Sophie TEST' WHERE source_id = ?").run(first);
    assert.equal((await operations(sophie.client)).stats.retrocessionReceivedCents, 1800);
    db.prepare("UPDATE users SET first_name = 'Sophie' WHERE id = ?").run(stranger.id);
    db.close();
    assert.equal((await operations(sophie.client)).stats.retrocessionReceivedCents, 0);
    assert.equal((await operations(camille.client)).stats.retrocessionGivenCents, 1800);

    const { data } = await downloadBackup(admin);
    assert.ok(data.accountingOperationMeta.some((row) => row.source_id === first && row.pointed_at));
    assert.equal(data.users.find((row) => row.id === camille.id).retrocession_user_id, sophie.id);
  } finally {
    await server.stop();
  }
});
