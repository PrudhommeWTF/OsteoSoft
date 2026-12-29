// Praticien d'une consultation : la liste ne propose que les comptes actifs qui consultent dans le
// cabinet demandé, et modifier la séance d'un praticien désactivé ne la détache pas de son compte.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer, setupCleanInstance, createUser } from './helpers/harness.mjs';

const password = 'Praticienne-2026!x';
let server;
let admin;
let officeId;
let db;
before(async () => {
  server = await startTestServer();
  ({ client: admin, officeId } = await setupCleanInstance(server.baseUrl));
  db = new Database(server.dbPath);
});
after(async () => { db?.close(); await server?.stop(); });

test('liste : praticiens actifs du cabinet, sans le secrétariat', async () => {
  await createUser(admin, { username: 'nadia', password, profileId: 'super-admin', officeIds: [officeId] });
  await createUser(admin, { username: 'accueil', password, profileId: 'secretariat', officeIds: [officeId] });
  await createUser(admin, { username: 'ailleurs', password, profileId: 'super-admin', officeIds: [] });
  const parti = await createUser(admin, { username: 'parti', password, profileId: 'super-admin', officeIds: [officeId] });
  db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(parti);

  const names = (await admin.get(`/api/consultation-context?officeId=${officeId}`)).body.practitioners.map((p) => p.username);
  assert.ok(names.includes('nadia'));
  for (const absent of ['accueil', 'ailleurs', 'parti']) assert.ok(!names.includes(absent), `${absent} ne doit pas être proposé`);
});

test('séance d\'un praticien désactivé : la modifier garde son compte, changer de praticien le remplace', async () => {
  const sophie = await createUser(admin, { username: 'sophie', password, profileId: 'super-admin', officeIds: [officeId] });
  const patientId = (await admin.post('/api/patients', { sex: 'Femme', lastName: 'Roux', firstName: 'Alix', consentSigned: true, officeId })).body.patient.id;
  const seance = { startedAt: '2026-03-02T09:00:00.000Z', practitioner: 'sophie Test', title: 'Séance', reasonItems: [] };
  const created = await admin.post(`/api/patients/${patientId}/consultations`, { ...seance, officeId });
  assert.equal(created.status, 201, created.raw);
  const { id } = created.body.consultation;
  const userId = () => db.prepare('SELECT user_id FROM consultations WHERE id = ?').get(id).user_id;
  assert.equal(userId(), sophie);

  db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(sophie);
  const edit = async (changes) => {
    const r = await admin.patch(`/api/consultations/${id}`, { ...seance, important: false, heightCm: null, weightKg: null, evaBefore: 0, evaAfter: 0, profile: 'Adulte', motifMainHtml: '', testsHtml: '', schemaHtml: '', treatmentsHtml: '', remarksHtml: '', ...changes });
    assert.equal(r.status, 200, r.raw);
  };
  await edit({ title: 'Séance relue' });
  assert.equal(userId(), sophie);
  await edit({ practitioner: 'Quelqu\'un d\'autre' });
  assert.equal(userId(), null);
});
