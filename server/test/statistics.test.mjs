// Statistiques et graphiques personnels, sur un petit jeu de données dont les totaux sont comptés à la main.

import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer, setupCleanInstance, createClient, createUser, openTestDb, downloadBackup } from './helpers/harness.mjs';

const PASSWORD = 'Motdepasse-Test-2026!';
const chart = (measure, dimension, display, extra = {}) => ({ measure, dimension, display, split: null, ...extra });

let server;
let admin;
let offices;
let ids;
/** @type {Record<string, any>} */
const people = {};

const ask = async (client, charts, extra = {}) => {
  const response = await client.post('/api/statistics/query', { from: '2025-01-01', to: '2025-12-31', officeId: offices[0], practitionerId: null, charts, ...extra });
  assert.equal(response.status, 200, response.raw);
  return response.body;
};
const one = async (client, definition, extra) => (await ask(client, [definition], extra)).charts[0];
/** Résultat d'un graphique sans second découpage, en { libellé: valeur }. */
const asObject = ({ labels, series }) => Object.fromEntries(labels.map((label, index) => [label, series[0].values[index]]));

before(async () => {
  server = await startTestServer();
  const setup = await setupCleanInstance(server.baseUrl);
  admin = setup.client;
  const second = await admin.post('/api/offices', { name: 'Second cabinet' });
  const readable = openTestDb(server);
  const db = new Database(readable.name);
  readable.close();
  offices = db.prepare('SELECT id FROM offices ORDER BY id').all().map((row) => Number(row.id));
  assert.equal(offices.length, 2, second.raw);

  // Deux ostéopathes du premier cabinet (l'un voit les chiffres des autres, l'autre non), un du second.
  const profile = async (id, permissions) => {
    const template = JSON.parse(db.prepare("SELECT rights_json FROM access_profiles WHERE id = 'super-admin'").get().rights_json);
    for (const domain of Object.values(template)) for (const key of Object.keys(domain)) domain[key] = permissions.includes(key);
    db.prepare("INSERT INTO access_profiles (id, label, description, rights_json, immutable) VALUES (?, ?, '', ?, 0)").run(id, id, JSON.stringify(template));
  };
  await profile('stats-tous', ['read-advanced-statistics', 'read-peer-statistics', 'read-patient-list']);
  await profile('stats-soi', ['read-advanced-statistics']);
  await profile('sans-stats', ['read-patient-list']);
  for (const [name, profileId, office] of [['alix', 'stats-tous', 0], ['camille', 'stats-soi', 0], ['dominique', 'stats-tous', 1], ['sacha', 'sans-stats', 0]]) {
    const id = await createUser(admin, { username: name, password: PASSWORD, profileId, officeIds: [offices[office]] });
    const client = createClient(server.baseUrl);
    assert.equal((await client.login(name, PASSWORD)).status, 200);
    people[name] = { id, client };
  }

  const patient = async (lastName, sex, birthDate) => (await admin.post('/api/patients', {
    lastName, firstName: 'Test', sex, birthDate, consentSigned: true, officeId: offices[0]
  })).body.patient.id;
  ids = { bebe: await patient('Bebe', 'Femme', '2025-03-01'), adulte: await patient('Adulte', 'Homme', '1980-06-15') };

  const consultation = db.prepare('INSERT INTO consultations (patient_id, started_at, office_id, user_id, practitioner) VALUES (?, ?, ?, ?, ?)');
  const { alix, camille } = people;
  // Adulte : une visite en 2024, puis deux en 2025 (donc des suivis). Bébé : première visite en 2025.
  consultation.run(ids.adulte, '2024-05-10T09:00:00.000Z', offices[0], alix.id, '');
  const january = Number(consultation.run(ids.adulte, '2025-01-06T09:00:00.000Z', offices[0], alix.id, '').lastInsertRowid);
  // Sans compte relié, mais au nom de Camille : reprise d'un autre logiciel.
  consultation.run(ids.adulte, '2025-06-02T09:00:00.000Z', offices[0], null, 'Test CAMILLE');
  consultation.run(ids.bebe, '2025-06-03T08:00:00.000Z', offices[0], alix.id, '');
  // Second cabinet : ne doit jamais apparaître dans le premier.
  consultation.run(ids.adulte, '2025-06-04T08:00:00.000Z', offices[1], people.dominique.id, '');
  const reason = db.prepare('INSERT INTO consultation_reason_items (consultation_id, label, value) VALUES (?, ?, ?)');
  reason.run(january, 'Lombalgie', 'depuis 3 jours');
  reason.run(january, 'Cervicalgie', '');

  const appointment = db.prepare(`INSERT INTO appointments (patient_id, starts_at, reason_cipher, status, attendance_detail, office_id, user_id, is_private)
                                  VALUES (?, ?, '', ?, ?, ?, ?, ?)`);
  for (const [status, detail, isPrivate] of [['Termine', null, 0], ['Termine', 'late', 0], ['Absent', null, 0], ['Absent', 'excused', 0], ['Annule', null, 0], ['A confirmer', null, 0], ['Absent', null, 1]]) {
    appointment.run(ids.adulte, '2025-02-03T09:00:00.000Z', status, detail, offices[0], alix.id, isPrivate);
  }
  // Noté absent, puis reçu le jour même (consultation du 6 janvier) : venu.
  appointment.run(ids.adulte, '2025-01-06T08:30:00.000Z', 'Absent', null, offices[0], alix.id, 0);

  // 60 € payés, 50 € facturés jamais payés, 70 € annulés ; 25 € de dépenses.
  const invoice = db.prepare(`INSERT INTO invoices (patient_id, invoice_number, amount_cents, status, issued_at, due_at, notes_cipher, office_id, consultation_id)
                              VALUES (?, ?, ?, ?, ?, ?, '', ?, ?)`);
  const paid = Number(invoice.run(ids.adulte, 'S-1', 6000, 'payee', '2025-01-06', '2025-01-06', offices[0], january).lastInsertRowid);
  invoice.run(ids.adulte, 'S-2', 5000, 'emise', '2025-06-02', '2025-06-02', offices[0], null);
  invoice.run(ids.adulte, 'S-3', 7000, 'annulee', '2025-06-02', '2025-06-02', offices[0], null);
  db.prepare("INSERT INTO invoice_payments (invoice_id, paid_at, amount_cents, payment_method) VALUES (?, '2025-02-01', 6000, 'Chèque')").run(paid);
  db.prepare("INSERT INTO accounting_expenses (occurred_at, office_id, owner_user_id, title, amount_cents) VALUES ('2025-02-10', ?, ?, 'Table', 2500)").run(offices[0], alix.id);
  db.close();
});

after(async () => {
  await server?.stop();
});

describe('Calculs', () => {
  test('totaux connus, comparés à un an plus tôt', async () => {
    const measures = ['consultations', 'patients', 'newPatients', 'appointments', 'missed', 'missedRate', 'cancelled', 'collected', 'billed', 'averageInvoice', 'expenses', 'profit'];
    const { charts, comparedYears } = await ask(people.alix.client, measures.map((measure) => chart(measure, 'time', 'line', { compare: true })));
    assert.deepEqual(Object.fromEntries(measures.map((measure, index) => [measure, charts[index].total])), {
      consultations: 3, patients: 2, newPatients: 1, appointments: 7, missed: 1, missedRate: 1 / 5, cancelled: 1,
      collected: 6000, billed: 11000, averageInvoice: 5500, expenses: 2500, profit: 3500
    });
    assert.equal(comparedYears, 1);
    assert.equal(charts[0].previousTotal, 1);
    assert.equal(charts[0].labels.length, 12);
    assert.deepEqual([charts[0].series[0].values[0], charts[0].series[0].values[5]], [1, 2]);
    assert.equal(charts[0].previous[4], 1, 'mai 2024 en face de mai 2025');
    for (const measure of ['consultations', 'collected', 'profit']) {
      const { series, total } = charts[measures.indexOf(measure)];
      assert.equal(series[0].values.reduce((sum, value) => sum + value, 0), total, `${measure} : la courbe et le total disent la même chose`);
    }
  });

  test('les recettes concordent avec le livre des recettes', async () => {
    const journal = await admin.get(`/api/billing/recettes?from=2025-01-01&to=2025-12-31&officeId=${offices[0]}`);
    if (journal.status === 200) assert.equal((await one(admin, chart('collected', 'time', 'bar'))).total, journal.body.totalCents);
    else assert.fail(`livre des recettes : ${journal.status}`);
  });

  test('répartitions', async () => {
    const { charts } = await ask(people.alix.client, [
      chart('consultations', 'visitType', 'list'), chart('consultations', 'reason', 'list'), chart('consultations', 'practitioner', 'list'),
      chart('appointments', 'attendance', 'list'), chart('collected', 'paymentMethod', 'donut'), chart('patients', 'age', 'bar', { split: 'sex' }),
      chart('consultations', 'weekday', 'bar'), chart('consultations', 'hour', 'bar'), chart('consultations', 'patient', 'list')
    ]);
    assert.deepEqual(asObject(charts[0]), { Suivi: 2, 'Première visite': 1 });
    assert.deepEqual(asObject(charts[1]), { Cervicalgie: 1, Lombalgie: 1, 'Non renseigné': 2 });
    assert.deepEqual(asObject(charts[2]), { 'alix Test': 2, 'camille Test': 1 });
    assert.deepEqual(asObject(charts[3]), { Absent: 1, 'Absent excusé': 1, Annulé: 1, 'Présence non notée': 1, Venu: 2, 'Venu en retard': 1 });
    assert.deepEqual(asObject(charts[4]), { Chèque: 6000 });
    const bySex = Object.fromEntries(charts[5].series.map(({ name, values }) => [name, values]));
    assert.deepEqual(bySex, { Femme: [1, 0, 0, 0, 0, 0], Homme: [0, 0, 0, 0, 1, 0] });
    assert.deepEqual(asObject(charts[6]), { Lundi: 2, Mardi: 1, Mercredi: 0, Jeudi: 0, Vendredi: 0 });
    assert.deepEqual(asObject(charts[7]), { '10 h': 2, '11 h': 1 }, 'heure du cabinet, été comme hiver');
    assert.deepEqual(charts[8].patientIds, [ids.adulte, ids.bebe]);
  });
});

describe('Droits', () => {
  test('praticien choisi, cabinet étranger, droit absent', async () => {
    const consultations = chart('consultations', 'time', 'bar');
    assert.equal((await one(people.alix.client, consultations, { practitionerId: people.camille.id })).total, 1);
    assert.equal((await one(people.alix.client, consultations, { officeId: offices[1] })).total, 0, 'cabinet d\'un autre : rien');
    assert.equal((await one(people.alix.client, consultations, { officeId: null })).total, 3, 'tous mes cabinets : les siens seulement');
    assert.equal((await people.sacha.client.post('/api/statistics/query', { from: '2025-01-01', to: '2025-12-31', officeId: offices[0], practitionerId: null, charts: [] })).status, 403);
  });

  test('sans le droit de voir les autres : ses chiffres, le reste sans nom, aucun patient nommé', async () => {
    const { client, id } = people.camille;
    const { scope, charts } = await ask(client, [chart('consultations', 'practitioner', 'list'), chart('consultations', 'patient', 'list')], { practitionerId: people.alix.id });
    assert.deepEqual(scope.practitioners.map((item) => item.id), [id]);
    assert.equal(scope.practitionerId, null, 'le filtre sur un collègue est ignoré');
    assert.deepEqual(asObject(charts[0]), { 'Autres praticiens': 2, 'camille Test': 1 });
    assert.deepEqual(charts[1], { denied: true });
  });

  test('demande mal formée refusée', async () => {
    for (const body of [{ from: '2025-13-01' }, { to: '2024-01-01' }, { charts: [chart('consultations', 'time', 'donut')] }, { from: '1900-01-01' }]) {
      const response = await people.alix.client.post('/api/statistics/query', { from: '2025-01-01', to: '2025-12-31', officeId: null, practitionerId: null, charts: [], ...body });
      assert.equal(response.status, 400, JSON.stringify(body));
    }
  });
});

describe('Graphiques personnels', () => {
  const list = async (name) => (await people[name].client.get(`/api/statistics/charts?officeId=${offices[name === 'dominique' ? 1 : 0]}`)).body.charts;
  const body = (extra = {}) => ({ title: 'Mes recettes', shared: false, officeId: offices[0], definition: chart('collected', 'time', 'bar'), ...extra });

  test('privé d\'office, partagé avec le seul cabinet choisi, modifiable par son auteur seulement', async () => {
    const { client } = people.alix;
    const created = await client.post('/api/statistics/charts', body());
    assert.equal(created.status, 201, created.raw);
    const url = `/api/statistics/charts/${created.body.id}`;
    assert.equal((await list('alix')).length, 1);
    assert.equal((await list('camille')).length, 0, 'privé');

    assert.equal((await client.put(url, body({ shared: true }))).status, 200);
    const [seen] = await list('camille');
    assert.deepEqual([seen.title, seen.author, seen.mine, seen.canDelete], ['Mes recettes', 'alix Test', false, false]);
    assert.equal((await list('dominique')).length, 0, 'autre cabinet');

    assert.equal((await people.camille.client.put(url, body({ title: 'Autre' }))).status, 404);
    assert.equal((await people.camille.client.del(url)).status, 404);
    assert.equal((await client.post('/api/statistics/charts', body({ shared: true, officeId: offices[1] }))).status, 403, 'cabinet qui n\'est pas le sien');
    assert.equal((await client.post('/api/statistics/charts', body({ shared: true, officeId: null }))).status, 400);
    assert.equal((await client.post('/api/statistics/charts', body({ title: '  ' }))).status, 400);

    const backup = await downloadBackup(admin);
    assert.equal(backup.data.statisticsCharts.length, 1, 'dans la sauvegarde');

    assert.equal((await admin.del(url)).status, 204, 'l\'administrateur retire un graphique partagé');
    assert.equal((await list('alix')).length, 0);
  });

  test('un graphique qui nomme des patients reste invisible sans le droit de voir leur liste', async () => {
    const created = await people.alix.client.post('/api/statistics/charts', body({ shared: true, definition: chart('consultations', 'patient', 'list') }));
    assert.equal(created.status, 201, created.raw);
    assert.equal((await list('camille')).length, 0);
    assert.equal((await people.alix.client.del(`/api/statistics/charts/${created.body.id}`)).status, 204);
  });
});
