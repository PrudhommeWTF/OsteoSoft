// Antécédents repris de WebOsteo (dates AAAA-MM-JJ ou absentes) : l'écran peut modifier la liste
// sans les perdre, et la migration les remet au format d'OsteoSoft. Données entièrement fictives.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createCipheriv, randomBytes } from 'node:crypto';
import { startTestServer, setupCleanInstance } from './helpers/harness.mjs';
import { normalizeAntecedentDate, normalizeImportedAntecedentDates, parsePatientAntecedentsFromMedicalHistory } from '../lib/patients.mjs';

test('lecture de la liste : date AAAA-MM-JJ convertie, antécédent sans date gardé', () => {
  assert.equal(normalizeAntecedentDate('2015-03-02'), '02/03/2015');
  assert.equal(normalizeAntecedentDate('02/03/2015'), '02/03/2015');
  assert.equal(normalizeAntecedentDate(''), '');
  const items = parsePatientAntecedentsFromMedicalHistory(JSON.stringify([
    { datePrecision: 'date', date: '2015-03-02', category: 'Chirurgie', description: 'Appendicectomie' },
    { datePrecision: 'date', date: '', category: 'Allergie', description: 'Pénicilline', important: true, sortKey: 7 },
    { datePrecision: 'date', date: '', category: '', description: 'Sans type' },
    { datePrecision: 'date', date: '', category: '', description: '' }
  ]));
  assert.deepEqual(items.map(({ dateDisplay, category, description, sortKey }) => ({ dateDisplay, category, description, sortKey })), [
    { dateDisplay: '02/03/2015', category: 'Chirurgie', description: 'Appendicectomie', sortKey: 20150302 },
    { dateDisplay: '', category: 'Allergie', description: 'Pénicilline', sortKey: 7 }, // place WebOsteo gardée
    { dateDisplay: '', category: 'Antécédent', description: 'Sans type', sortKey: 0 }
  ]);
});

test('migration : dates AAAA-MM-JJ remises au format JJ/MM/AAAA, le reste intact', () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE patient_antecedents (id INTEGER PRIMARY KEY, patient_id INTEGER, date_precision TEXT, date_display TEXT,
    category TEXT, description TEXT, important INTEGER, sort_key INTEGER)`);
  const add = db.prepare('INSERT INTO patient_antecedents (id, patient_id, date_precision, date_display, category, description, important, sort_key) VALUES (?, 1, ?, ?, ?, ?, 0, ?)');
  add.run(1, 'date', '2015-03-02', 'Chirurgie', 'Appendicectomie', 3); // reprise WebOsteo, triée par « ordre »
  add.run(2, 'date', '', 'Allergie', 'Pénicilline', 7); // reprise WebOsteo sans date : ordre WebOsteo gardé
  add.run(3, 'year', '2019', 'Traumatologie', 'Entorse', 20191231); // saisi dans OsteoSoft : intact
  add.run(4, 'date', 'ILLISIBLE', 'Autre', 'x', 5); // illisible : laissé tel quel
  const identity = (/** @type {string} */ value) => value;
  const decrypt = (/** @type {string} */ value) => { if (value === 'ILLISIBLE') throw new Error('illisible'); return value; };

  assert.deepEqual(normalizeImportedAntecedentDates(db, { encryptSensitiveField: identity, decryptSensitiveField: decrypt }), { converted: 1, unreadable: 1 });
  assert.deepEqual(db.prepare('SELECT id, date_display, sort_key FROM patient_antecedents ORDER BY id').all(), [
    { id: 1, date_display: '02/03/2015', sort_key: 20150302 },
    { id: 2, date_display: '', sort_key: 7 },
    { id: 3, date_display: '2019', sort_key: 20191231 },
    { id: 4, date_display: 'ILLISIBLE', sort_key: 5 }
  ]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM patient_antecedents').get().n, 4, 'rien n est supprimé');
  // Rejouée, elle ne change plus rien.
  assert.deepEqual(normalizeImportedAntecedentDates(db, { encryptSensitiveField: identity, decryptSensitiveField: decrypt }), { converted: 0, unreadable: 1 });
});

let server;
let admin;
before(async () => {
  server = await startTestServer();
  ({ client: admin } = await setupCleanInstance(server.baseUrl));
});
after(async () => { await server?.stop(); });

// Chiffre comme encryptSensitiveField (iv 12 + tag 16 + texte, en base64), pour écrire des lignes comme l'import WebOsteo.
const encrypt = (value) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(server.dataKey, 'base64'), iv);
  const data = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
};

test('écran : ajouter un antécédent garde ceux repris de WebOsteo, même sans date', async () => {
  const id = (await admin.post('/api/patients', { sex: 'Femme', lastName: 'Reprise', firstName: 'Gwen', consentSigned: true })).body.patient.id;
  const db = new Database(server.dbPath);
  try {
    // Lignes comme une ancienne reprise WebOsteo : date AAAA-MM-JJ ou vide, texte de la fiche vide.
    const insert = db.prepare(`INSERT INTO patient_antecedents (patient_id, date_precision, date_display, category, description, important, sort_key)
      VALUES (?, 'date', ?, ?, ?, ?, ?)`);
    insert.run(id, encrypt('2015-03-02'), encrypt('Chirurgie'), encrypt('Appendicectomie'), 0, 3);
    insert.run(id, encrypt(''), encrypt('Allergie'), encrypt('Pénicilline'), 1, 7);
    insert.run(id, encrypt(''), encrypt('Allergie'), encrypt('Pollen'), 0, 7); // même place WebOsteo
  } finally {
    db.close();
  }

  // Ce que fait l'écran : la liste lue (dans l'ordre affiché), un antécédent ajouté, la liste entière renvoyée.
  const read = async () => (await admin.get(`/api/patients/${id}/antecedents`)).body.antecedents;
  const toList = (items) => items.map((a) => ({ id: `db-${a.id}`, datePrecision: a.datePrecision, date: a.date, category: a.category, description: a.description, important: a.important, sortKey: a.sortKey }));
  const shownBefore = (await read()).map((a) => a.description);
  const list = [...toList(await read()), { id: 'nouveau', datePrecision: 'year', date: '2024', category: 'Traumatologie', description: 'Entorse cheville', important: false, sortKey: 20241231 }]
    .sort((a, b) => b.sortKey - a.sortKey);
  assert.equal((await admin.put(`/api/patients/${id}`, { medicalHistory: JSON.stringify(list) })).status, 204);

  const after = await read();
  assert.deepEqual(after.map(({ date, category, description, important }) => ({ date, category, description, important })), [
    { date: '2024', category: 'Traumatologie', description: 'Entorse cheville', important: false },
    { date: '02/03/2015', category: 'Chirurgie', description: 'Appendicectomie', important: false },
    ...shownBefore.filter((d) => d !== 'Appendicectomie').map((description) => ({
      date: '', category: 'Allergie', description, important: description === 'Pénicilline'
    }))
  ], 'rien n est perdu, les antécédents sans date gardent leur ordre');
  // Un second enregistrement ne change pas l'ordre affiché.
  assert.equal((await admin.put(`/api/patients/${id}`, { medicalHistory: JSON.stringify(toList(after)) })).status, 204);
  assert.deepEqual((await read()).map((a) => a.description), after.map((a) => a.description));
});
