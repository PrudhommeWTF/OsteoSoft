// Doublons de fiches patients : liste par l'API, puis fusion (séances et liens de parenté repris par
// la fiche gardée, les autres fiches retirées de la liste). Données entièrement fictives.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createCipheriv, randomBytes } from 'node:crypto';
import { startTestServer, setupCleanInstance, decryptField } from './helpers/harness.mjs';

let server;
let admin;

const create = async (lastName, extra = {}) => {
  const r = await admin.post('/api/patients', { sex: 'Femme', lastName, firstName: 'Maëlys', birthDate: '1975-09-12', consentSigned: true, ...extra });
  assert.equal(r.status, 201, r.raw?.slice(0, 200));
  return r.body.patient.id;
};
const consult = async (patientId, startedAt) => {
  const r = await admin.post(`/api/patients/${patientId}/consultations`, {
    startedAt, title: 'Séance', practitioner: 'Dr Test', reasonItems: [], heightCm: null, weightKg: null, evaBefore: 3, evaAfter: 1,
    profile: 'Adulte', important: false, motifMainHtml: '', testsHtml: '', schemaHtml: '', treatmentsHtml: '', remarksHtml: ''
  });
  assert.ok(r.status < 300, r.raw?.slice(0, 200));
};

// Chiffre comme encryptSensitiveField (iv 12 + tag 16 + texte, en base64), pour écrire des lignes comme l'import WebOsteo.
const encrypt = (value) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(server.dataKey, 'base64'), iv);
  const data = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
};

before(async () => {
  server = await startTestServer();
  ({ client: admin } = await setupCleanInstance(server.baseUrl));
});
after(async () => { await server?.stop(); });

test('liste les doublons et fusionne un triplon sans perdre de séance', async () => {
  const keep = await create('Le Goff', { city: 'Quimper' });
  const typo = await create('LEGOFF', { city: 'QUIMPER' });
  const noCity = await create('le  goff');
  const other = await create('Le Goff', { city: 'Quimper', birthDate: '1975-09-13' }); // autre date de naissance
  const parent = await create('Parent', { firstName: 'Yann' });
  await consult(keep, '2025-01-10T09:00:00.000Z');
  await consult(typo, '2026-03-02T09:00:00.000Z');
  assert.ok((await admin.put(`/api/patients/${noCity}`, { relatedPatients: [{ id: parent, relation: 'père' }] })).status < 300);

  const list = await admin.get('/api/data-management/duplicates');
  assert.equal(list.status, 200);
  assert.equal(list.body.groups.length, 1);
  assert.deepEqual(list.body.groups[0].patients.map((p) => p.id), [keep, typo, noCity]);
  assert.equal(list.body.groups[0].missingCity, true);
  assert.ok(!list.body.groups[0].patients.some((p) => p.id === other));

  // Garde-fous : la fiche gardée ne peut pas être aussi dans la liste à retirer.
  assert.equal((await admin.post('/api/data-management/duplicates/merge', { keepId: keep, mergeIds: [keep] })).status, 400);

  const merged = await admin.post('/api/data-management/duplicates/merge', { keepId: keep, mergeIds: [typo, noCity] });
  assert.equal(merged.status, 200, merged.raw?.slice(0, 200));
  assert.equal(merged.body.moved.consultations, 1);
  assert.equal(merged.body.moved.patient_relations, 1);

  const consultations = (await admin.get(`/api/patients/${keep}/consultations`)).body;
  assert.equal((consultations.consultations ?? consultations).length, 2);
  const kept = (await admin.get(`/api/patients/${keep}`)).body.patient;
  assert.equal(kept.lastVisit, '02/03/2026');
  assert.deepEqual(kept.relatedPatients.map(({ id, relation }) => ({ id, relation })), [{ id: parent, relation: 'père' }]);
  const parentLinks = (await admin.get(`/api/patients/${parent}`)).body.patient.relatedPatients.map((p) => p.id);
  assert.deepEqual(parentLinks, [keep]);
  assert.equal((await admin.get(`/api/patients/${typo}`)).status, 404);
  assert.equal((await admin.get('/api/data-management/duplicates')).body.groups.length, 0);
  // Une fiche déjà fusionnée ne peut plus l'être une seconde fois.
  assert.equal((await admin.post('/api/data-management/duplicates/merge', { keepId: keep, mergeIds: [typo] })).status, 404);
});

test('fusion : les antécédents des deux fiches sont réunis, sans doublon exact ni perte', async () => {
  const create2 = (lastName, extra = {}) => create(lastName, { firstName: 'Soizic', birthDate: '1990-02-20', city: 'Lorient', ...extra });
  // Fiche gardée : antécédents saisis dans OsteoSoft (liste écrite dans la fiche, rangée en lignes).
  const keep = await create2('Tanguy', {
    medicalHistory: JSON.stringify([
      { datePrecision: 'year', date: '2015', category: 'Chirurgie', description: 'Appendicectomie' },
      { datePrecision: 'year', date: '2020', category: 'Traumatologie', description: 'Entorse cheville' }
    ])
  });
  await consult(keep, '2025-05-05T09:00:00.000Z');
  // Fiche en double : antécédents repris de WebOsteo (lignes seulement, texte de la fiche vide).
  const twin = await create2('TANGUY');
  const db = new Database(server.dbPath);
  try {
    const insert = db.prepare(`INSERT INTO patient_antecedents (patient_id, date_precision, date_display, category, description, important, sort_key)
      VALUES (?, 'date', ?, ?, ?, ?, 99)`);
    insert.run(twin, encrypt('2015'), encrypt('Chirurgie'), encrypt('Appendicectomie'), 0); // doublon exact
    insert.run(twin, encrypt(''), encrypt('Allergie'), encrypt('Pénicilline'), 1); // sans date
    insert.run(twin, encrypt('2020'), encrypt('Traumatologie'), encrypt('Entorse poignet'), 0); // même date, autre description
    const totalBefore = db.prepare('SELECT COUNT(*) AS n FROM patient_antecedents').get().n;
    // Fiche en double venue de WebOsteo (numéro W-77), notée décédée.
    const notesOf = (id) => JSON.parse(decryptField(server.dataKey, db.prepare('SELECT cipher_medical_notes FROM patients WHERE id = ?').get(id).cipher_medical_notes));
    db.prepare('UPDATE patients SET cipher_medical_notes = ? WHERE id = ?').run(encrypt(JSON.stringify({ ...notesOf(twin), webosteoId: 'W-77', webosteoAliases: ['W-12'], isDeceased: true })), twin);

    // Comme l'écran : la fiche gardée est enregistrée avec les champs choisis, puis la fusion.
    assert.equal((await admin.put(`/api/patients/${keep}`, { lastName: 'Tanguy', city: 'Lorient', relatedPeople: '' })).status, 204);
    const merged = await admin.post('/api/data-management/duplicates/merge', { keepId: keep, mergeIds: [twin] });
    assert.equal(merged.status, 200, merged.raw?.slice(0, 200));

    const antecedents = (await admin.get(`/api/patients/${keep}/antecedents`)).body.antecedents
      .map((a) => `${a.date}|${a.category}|${a.description}`).sort();
    assert.deepEqual(antecedents, [
      '2015|Chirurgie|Appendicectomie',
      '2020|Traumatologie|Entorse cheville',
      '2020|Traumatologie|Entorse poignet',
      '|Allergie|Pénicilline'
    ].sort());
    // Journal : le nombre d'éléments déplacés par type, sans donnée médicale.
    const audit = db.prepare("SELECT metadata FROM audit_logs WHERE entity = 'patient' AND entity_id = ? ORDER BY id DESC LIMIT 1").get(String(keep)).metadata;
    assert.deepEqual(JSON.parse(audit), {
      action: 'merge-duplicates', mergedPatientIds: [twin], duplicateAntecedents: 1,
      moved: { consultations: 0, appointments: 0, invoices: 0, patient_documents: 0, patient_payment_credits: 0, patient_relations: 0, patient_antecedents: 2 }
    });
    assert.ok(!/Appendicectomie|Pénicilline|Entorse|Chirurgie|Allergie/.test(audit));
    const keptNotes = notesOf(keep);
    assert.deepEqual(keptNotes.webosteoAliases, ['W-77', 'W-12'], 'un nouvel import WebOsteo retrouve la fiche gardée');
    assert.equal(keptNotes.isDeceased, true);
    assert.equal(keptNotes.city, 'Lorient', 'le reste de la fiche est intact');
    // Rien n'est effacé : le doublon reste rattaché à la fiche retirée.
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM patient_antecedents').get().n, totalBefore);
    const left = db.prepare('SELECT description FROM patient_antecedents WHERE patient_id = ?').all(twin).map((r) => decryptField(server.dataKey, r.description));
    assert.deepEqual(left, ['Appendicectomie']);
  } finally {
    db.close();
  }
});

test('fusion refusée pour une fiche technique', async () => {
  const keep = await create('Technique', { firstName: 'Paul' });
  const other = await create('Technique', { firstName: 'Paul' });
  const db = new Database(server.dbPath);
  try {
    db.prepare('UPDATE patients SET cipher_medical_notes = ? WHERE id = ?').run(encrypt(JSON.stringify({ systemPlaceholder: 'private-appointment' })), other);
  } finally {
    db.close();
  }
  assert.equal((await admin.post('/api/data-management/duplicates/merge', { keepId: keep, mergeIds: [other] })).status, 400);
});

test('fusion refusée pour une fiche au nom illisible (à nommer avec la réconciliation)', async () => {
  const keep = await create('Illisible', { firstName: 'Nina' });
  const other = await create('[Non dechiffre]', { firstName: 'Nina' });
  assert.equal((await admin.post('/api/data-management/duplicates/merge', { keepId: keep, mergeIds: [other] })).status, 400);
  assert.equal((await admin.get(`/api/patients/${other}`)).status, 200, 'la fiche reste dans la liste');
});
