// Points restants de l'audit du 29 décembre 2026 : brouillon repris après une réponse perdue, dépense
// supprimée, motif d'annulation et note de déplacement chiffrés dans le journal. Données fictives.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAccessRightsForPermissions } from '../lib/access.mjs';
import { startTestServer, setupCleanInstance, createClient, createUser, openTestDb } from './helpers/harness.mjs';

const read = (server, sql, ...params) => {
  const db = openTestDb(server);
  try { return db.prepare(sql).all(...params); } finally { db.close(); }
};
const newPatient = async (client, lastName) => (await client.post('/api/patients', { sex: 'Femme', lastName, firstName: 'Anne', consentSigned: true })).body.patient.id;
const intact = async (client) => (await client.get('/api/audit-logs/integrity')).body.intact;

test('brouillon repris après une réponse perdue : la même séance, sans doublon ni retour en arrière', async () => {
  const server = await startTestServer();
  try {
    const { client, officeId } = await setupCleanInstance(server.baseUrl);
    const patientId = await newPatient(client, 'Brouillon');
    const draftUrl = `/api/patients/${patientId}/consultation-drafts/new-consultation`;
    const session = (extra) => ({
      startedAt: '2026-12-01T09:00:00.000Z', practitioner: 'Praticien', title: 'Séance', reasonItems: [], officeId, creationKey: 'seance_essai_1', ...extra
    });
    const draft = async () => (await client.get(draftUrl)).body.draft;

    assert.equal((await client.put(draftUrl, { payload: session() })).status, 204);
    assert.equal((await draft()).payload.creationKey, 'seance_essai_1');
    assert.equal((await draft()).savedConsultationId, null);

    // Le serveur enregistre, la réponse se perd : le brouillon reste, et on le reprend plus tard.
    const first = await client.post(`/api/patients/${patientId}/consultations`, session());
    const id = first.body.consultation.id;
    const resumed = await draft();
    assert.equal(resumed.savedConsultationId, id);
    const again = await client.post(`/api/patients/${patientId}/consultations`, { ...resumed.payload, title: 'Séance reprise' });
    assert.equal(again.body.consultation.id, id);
    assert.equal(read(server, 'SELECT 1 FROM consultations WHERE patient_id = ?', patientId).length, 1);

    // Un brouillon d'une autre séance n'est pas touché par une correction de celle-ci.
    const { creationKey: _key, ...correction } = session({ title: 'Séance corrigée' });
    await client.put(draftUrl, { payload: session({ creationKey: 'seance_essai_2' }) });
    assert.equal((await client.patch(`/api/consultations/${id}`, correction)).status, 200);
    assert.equal((await draft()).payload.creationKey, 'seance_essai_2');
    // Le sien, plus ancien que la correction, est retiré.
    await client.put(draftUrl, { payload: session() });
    assert.equal((await client.patch(`/api/consultations/${id}`, correction)).status, 200);
    assert.equal(await draft(), null);
  } finally {
    await server.stop();
  }
});

test('dépense saisie par erreur : supprimée des comptes, avec les droits de la comptabilité', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId } = await setupCleanInstance(server.baseUrl);
    const { id: profileId } = (await admin.post('/api/access-profiles', { label: 'Praticienne' })).body.profile;
    await admin.put(`/api/access-profiles/${profileId}/rights`, { rights: buildAccessRightsForPermissions(['read-billing-kpis', 'mark-payment', 'create-consultation']) });
    const person = async (username) => {
      const password = 'Praticienne-2026!x';
      const id = await createUser(admin, { username, password, profileId, officeIds: [officeId] });
      const client = createClient(server.baseUrl);
      assert.equal((await client.login(username, password)).status, 200);
      return { id, client };
    };
    const camille = await person('camille');
    const sophie = await person('sophie');
    const at = new Date(Date.now() - 60_000).toISOString();
    const spend = async (title, ownerUserId) => (await camille.client.post('/api/billing/expenses', { officeId, ownerUserId, title, amount: 12.5, occurredAt: at })).body.expenseId;
    const titles = async () => (await camille.client.get(`/api/billing/operations?officeId=${officeId}`)).body.operations.map((item) => item.title).sort();
    const remove = ({ client }, id) => client.del(`/api/billing/expenses/${id}`);

    const wrong = await spend('Erreur', camille.id);
    const rent = await spend('Loyer');
    assert.deepEqual(await titles(), ['Erreur', 'Loyer']);
    assert.equal((await remove(sophie, wrong)).status, 403, 'dépense d\'une collègue');
    assert.equal((await remove(sophie, rent)).status, 403, 'sans praticien indiqué : à qui l\'a saisie');
    assert.equal((await remove(camille, 9999)).status, 404);
    assert.equal((await remove(camille, 'x')).status, 400);

    const point = (pointed) => camille.client.put(`/api/billing/operations/expense:${wrong}/pointage`, { pointed });
    assert.equal((await point(true)).status, 204);
    assert.equal((await remove(camille, wrong)).status, 409, 'pointée sur le relevé');
    assert.deepEqual(await titles(), ['Erreur', 'Loyer']);
    assert.equal((await point(false)).status, 204);

    assert.equal((await remove(camille, wrong)).status, 204);
    assert.deepEqual(await titles(), ['Loyer']);
    assert.equal((await remove(camille, wrong)).status, 404, 'déjà supprimée');
    const [log] = read(server, "SELECT entity_id, metadata FROM audit_logs WHERE action = 'DELETE' AND entity = 'billing-expense'");
    assert.equal(log.entity_id, String(wrong));
    assert.deepEqual(JSON.parse(log.metadata), { officeId, amount: 12.5, occurredAt: at });
    assert.equal(await intact(admin), true);
  } finally {
    await server.stop();
  }
});

test('journal : motif d\'annulation et note de déplacement chiffrés, origine de l\'annulation toujours lue', async () => {
  const server = await startTestServer();
  try {
    const { client, officeId } = await setupCleanInstance(server.baseUrl);
    const patientId = await newPatient(client, 'Journal');
    const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString();
    const created = await client.post('/api/appointments', { patientId, startsAt: day(2), reason: '', status: 'A confirmer', officeId });
    assert.equal(created.status, 201, created.raw);
    const { id } = created.body.appointment;
    const lastMetadata = () => read(server, "SELECT metadata FROM audit_logs WHERE entity = 'appointments' AND action = 'UPDATE' ORDER BY id DESC LIMIT 1")[0].metadata;

    assert.equal((await client.patch(`/api/appointments/${id}/reschedule`, { startsAt: day(3), note: 'Hospitalisation fictive' })).status, 200);
    assert.ok(!lastMetadata().includes('Hospitalisation'));
    assert.ok(JSON.parse(lastMetadata()).noteCipher);
    assert.equal((await client.patch(`/api/appointments/${id}/reschedule`, { startsAt: day(4) })).status, 200);
    assert.ok(!('noteCipher' in JSON.parse(lastMetadata())), 'sans note : rien à écrire');

    assert.equal((await client.patch(`/api/appointments/${id}/cancel`, { reason: 'motif fictif' })).status, 200);
    assert.ok(!lastMetadata().includes('motif fictif'));
    assert.ok(JSON.parse(lastMetadata()).reasonCipher);
    const { body } = await client.get(`/api/patients/${patientId}`);
    assert.match(JSON.stringify(body), /"source":"osteosoft"/, 'la fiche dit toujours d\'où vient l\'annulation');

    // Contrôler le journal n'y ajoute rien : le nombre de lignes affiché ne bouge pas tout seul.
    const first = (await client.get('/api/audit-logs/integrity')).body;
    const second = (await client.get('/api/audit-logs/integrity')).body;
    assert.equal(first.intact, true);
    assert.equal(second.checkedRows, first.checkedRows);
  } finally {
    await server.stop();
  }
});
