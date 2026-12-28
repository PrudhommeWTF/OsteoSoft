// Import WebOsteo avec l'export « base déchiffrée » (WebOsteo 3.9.0) : l'identité en clair est lue
// par numéro de patient, sans rapprochement. Données entièrement fictives.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Database from 'better-sqlite3';
import { startTestServer, setupCleanInstance, createOffice, openTestDb, decryptField } from './helpers/harness.mjs';
import { isClearDatabase, openWebosteoDatabase } from '../lib/webosteo-clear-database.mjs';

const JSZip = createRequire(import.meta.url)('jszip');

// Faux champ chiffré WebOsteo : 2 octets par octet du clair.
const fakeCipher = (plain) => (plain ? Buffer.alloc(Buffer.byteLength(plain, 'utf8') * 2, 0x2a).toString('base64') : '');

// Deux Lou nées le même jour : des homonymes, que la liste Excel ne départage pas toujours.
const PATIENTS = [
  { id: 101, nom: 'BERNARD', prenom: 'Lou', naissance: '19800203', tel: '0600000001', email: 'lou.b@example.org', ville: 'Quimper' },
  { id: 102, nom: 'MARTINET', prenom: 'Lou', naissance: '19800203', tel: '0600000002', email: '', ville: 'Brest' },
  // Un nom court et sans accent a l'allure d'un champ chiffré : il doit quand même être repris.
  { id: 103, nom: 'ABRY', prenom: 'Paul', naissance: '19900423', tel: '', email: '', ville: '' }
];

function buildBase({ clear, patients = PATIENTS, wal = false, letter = 0 }) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE config (id INTEGER, nom TEXT, valeur TEXT);
    CREATE TABLE patient (id INTEGER, nom TEXT, prenom TEXT, date_naissance TEXT, sexe TEXT, telephone1 TEXT, telephone2 TEXT, email TEXT, code_postal TEXT, ville TEXT, secu TEXT, created TEXT);
    CREATE TABLE consultation (id INTEGER, patient INTEGER, date_consult TEXT, titre TEXT, createdby TEXT, paiement_nom TEXT, paiement_adresse TEXT, paiement_secu TEXT, created TEXT);
    CREATE TABLE courrier_entrant (id INTEGER, patient INTEGER, consultation TEXT, titre TEXT, created TEXT);
    INSERT INTO config VALUES (1, 'version', '${clear ? '3.9.0' : '3.8.0'}');
    INSERT INTO consultation VALUES (1, 101, '202401100900', 'Lombalgie', 'Dr Test', '', '', '', '');
    INSERT INTO consultation VALUES (2, 103, '202402100900', 'Cervicalgie', 'Dr Test', '', '3 rue des Tests 29000 Quimper', '', '');
    INSERT INTO courrier_entrant VALUES (1, 101, '', 'courrier.txt', '20240110');
  `);
  if (letter) {
    db.exec(`CREATE TABLE courrier_sortant (id INTEGER, consultation INTEGER, titre TEXT, contenu TEXT, date_courrier TEXT); INSERT INTO courrier_sortant VALUES (1, ${letter}, 'Compte rendu', 'Texte fictif', '20240110')`);
  }
  if (!clear) db.exec("INSERT INTO config VALUES (2, 'crypted', '1'), (3, 'cryptedv2', '1')");
  const f = clear ? (v) => v : fakeCipher;
  for (const p of patients) {
    db.prepare('INSERT INTO patient VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(p.id, f(p.nom), p.prenom, p.naissance, 'f', f(p.tel), '', f(p.email), '', f(p.ville), '', '20200101');
  }
  const buffer = db.serialize();
  db.close();
  if (wal) buffer.fill(2, 18, 20);
  return buffer;
}

async function buildBck() {
  const zip = new JSZip();
  zip.file('webosteo.data', buildBase({ clear: false }));
  zip.file('patients/courrier.txt', 'Compte rendu fictif');
  return zip.generateAsync({ type: 'base64' });
}

let server, admin;
before(async () => {
  server = await startTestServer();
  ({ client: admin } = await setupCleanInstance(server.baseUrl));
});
after(async () => { await server?.stop(); });

const importInto = (officeId, body, client = admin) => client.post('/api/data-management/webosteo-import', { officeId, ...body });
const clearFile = (options) => ({ listingBase64: buildBase({ clear: true, ...options }).toString('base64'), listingFileName: 'webosteo-dechiffree.sqlite' });

function readPatients(officeId) {
  const db = openTestDb(server);
  const rows = db.prepare('SELECT id, cipher_full_name, cipher_phone, cipher_medical_notes FROM patients WHERE office_id = ? AND is_deleted = 0 ORDER BY id').all(officeId);
  const documents = db.prepare('SELECT COUNT(*) AS n FROM patient_documents d JOIN patients p ON p.id = d.patient_id WHERE p.office_id = ?').get(officeId).n;
  db.close();
  return {
    documents,
    patients: rows.map((r) => ({
      id: r.id, name: decryptField(server.dataKey, r.cipher_full_name), phone: decryptField(server.dataKey, r.cipher_phone),
      notes: JSON.parse(decryptField(server.dataKey, r.cipher_medical_notes))
    }))
  };
}

test('sauvegarde .bck et base déchiffrée : identité par numéro, homonymes compris, documents repris', async () => {
  const office = await createOffice(admin, 'Cabinet deux fichiers');
  const r = await importInto(office, { contentBase64: await buildBck(), fileName: 'webosteo.bck', ...clearFile({ wal: true }) });
  assert.equal(r.status, 200, r.raw?.slice(0, 300));
  assert.equal(r.body.listing.matched, 3);
  assert.equal(r.body.importedConsultations, 2);

  const { patients, documents } = readPatients(office);
  assert.deepEqual(patients.map((p) => p.name), ['BERNARD Lou', 'MARTINET Lou', 'ABRY Paul']);
  assert.equal(patients[0].phone, '0600000001');
  assert.equal(patients[0].notes.email, 'lou.b@example.org');
  assert.equal(patients[1].notes.city, 'Brest');
  assert.equal(patients[2].notes.city, 'Quimper', 'adresse absente de la fiche : celle du paiement est gardée');
  assert.equal(documents, 1);
});

test('base déchiffrée donnée seule : tout est repris sauf les documents', async () => {
  const office = await createOffice(admin, 'Cabinet base seule');
  const r = await importInto(office, { contentBase64: buildBase({ clear: true }).toString('base64'), fileName: 'webosteo-dechiffree.sqlite' });
  assert.equal(r.status, 200, r.raw?.slice(0, 300));
  const { patients, documents } = readPatients(office);
  assert.deepEqual(patients.map((p) => p.name), ['BERNARD Lou', 'MARTINET Lou', 'ABRY Paul']);
  assert.equal(documents, 0);
});

test('compléter : les noms restés illisibles sont remplis, un nom corrigé est gardé', async () => {
  const office = await createOffice(admin, 'Cabinet à compléter');
  const contentBase64 = buildBase({ clear: false }).toString('base64');
  assert.equal((await importInto(office, { contentBase64, fileName: 'webosteo.data' })).status, 200);
  const [lou, , paul] = readPatients(office).patients;
  assert.match(lou.name, /Non dechiffre/);
  const named = await admin.post('/api/data-management/webosteo-reconciliation', { officeId: office, names: [{ patientId: paul.id, lastName: 'CORRIGÉ' }] });
  assert.equal(named.status, 200);

  const r = await importInto(office, { contentBase64, fileName: 'webosteo.data', mode: 'complete', ...clearFile() });
  assert.equal(r.status, 200, r.raw?.slice(0, 300));
  assert.equal(r.body.importedPatients, 0);
  assert.equal(r.body.importedConsultations, 0);
  const { patients } = readPatients(office);
  assert.deepEqual(patients.map((p) => p.name), ['BERNARD Lou', 'MARTINET Lou', 'CORRIGÉ Paul']);
  assert.equal(patients[0].notes.lastName, 'BERNARD');
  assert.equal(patients[0].phone, '0600000001');
});

/** Serveur à part : les imports sont limités à 5 par 10 minutes. */
async function ownServer(t, options) {
  const own = await startTestServer(options);
  t.after(() => own.stop());
  const { client, officeId } = await setupCleanInstance(own.baseUrl);
  const query = (sql) => { const db = openTestDb(own); try { return db.prepare(sql).all(); } finally { db.close(); } };
  return {
    client,
    send: (body) => importInto(officeId, body, client),
    names: () => query('SELECT cipher_full_name FROM patients ORDER BY id').map((r) => decryptField(own.dataKey, r.cipher_full_name)),
    documents: () => query('SELECT file_name FROM patient_documents ORDER BY id').map((r) => r.file_name),
    count: (table) => query(`SELECT COUNT(*) AS n FROM ${table}`)[0].n
  };
}
const clearAlone = (options) => ({ contentBase64: buildBase({ clear: true, ...options }).toString('base64'), fileName: 'webosteo-dechiffree.sqlite' });

test('base seule sur un cabinet qui a des documents : refus chiffré, puis confirmation à part', async (t) => {
  const { send, documents, names } = await ownServer(t);
  assert.equal((await send(clearAlone())).status, 200);
  assert.equal((await send({ ...clearAlone(), confirmReplace: true })).status, 200, 'cabinet sans document : rien de plus à confirmer');
  assert.equal((await send({ contentBase64: await buildBck(), fileName: 'webosteo.bck', confirmReplace: true })).status, 200, 'une sauvegarde avec documents ne demande rien');
  assert.deepEqual(documents(), ['courrier.txt']);

  const refused = await send({ ...clearAlone(), confirmReplace: true });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.requiresDocumentConfirmation, true);
  assert.equal(refused.body.existingDocuments, 1);
  assert.match(refused.body.message, /1 document\(s\).*\.bck.*Compléter/);
  assert.deepEqual(documents(), ['courrier.txt']);

  assert.equal((await send({ ...clearAlone(), confirmReplace: true, confirmDocumentLoss: true })).status, 200);
  assert.deepEqual(documents(), []);
  assert.equal(names().length, 3);
});

test('courrier écrit dans WebOsteo : il est dans la base elle-même, seul un courrier non remis en place est une perte', async (t) => {
  const { send, documents } = await ownServer(t);
  assert.equal((await send(clearAlone({ letter: 1 }))).status, 200);
  assert.deepEqual(documents(), ['Compte rendu.txt']);
  assert.equal((await send({ ...clearAlone({ letter: 1 }), confirmReplace: true })).status, 200, 'ce courrier est remis en place : pas une perte');
  // Séance supprimée depuis dans WebOsteo : ce courrier ne serait pas remis en place.
  assert.equal((await send({ ...clearAlone({ letter: 99 }), confirmReplace: true })).body.existingDocuments, 1);
});

test('import en deux temps : sauvegarde seule, puis base déchiffrée seule en « Compléter »', async (t) => {
  const { send, documents, names, count } = await ownServer(t);
  assert.equal((await send({ contentBase64: await buildBck(), fileName: 'webosteo.bck' })).status, 200);
  assert.ok(names().every((name) => name.includes('Non dechiffre')));
  const second = await send({ ...clearAlone(), mode: 'complete' });
  assert.equal(second.status, 200, second.raw?.slice(0, 300));
  assert.deepEqual(names(), ['BERNARD Lou', 'MARTINET Lou', 'ABRY Paul']);
  assert.deepEqual(documents(), ['courrier.txt']);
  assert.equal(count('consultations'), 2);
});

test('envoi trop gros : le message parle des fichiers WebOsteo, pas de pièces jointes', async (t) => {
  const { client, send } = await ownServer(t, { env: { API_LARGE_BODY_LIMIT: '4mb' } });
  assert.equal((await client.get('/api/config')).body.large_body_limit_bytes, 4 * 1024 * 1024);
  const refused = await send({ contentBase64: 'A'.repeat(5 * 1024 * 1024), fileName: 'webosteo.bck' });
  assert.equal(refused.status, 413);
  assert.match(refused.body.message, /environ 3 Mo.*sauvegarde seule.*Compléter/);
  assert.doesNotMatch(refused.body.message, /pi[eè]ces jointes/);
});

test('fichiers refusés : le cabinet garde ses données', async (t) => {
  const { send, count } = await ownServer(t);
  const contentBase64 = buildBase({ clear: false }).toString('base64');
  assert.equal((await send({ contentBase64, fileName: 'webosteo.data', ...clearFile() })).status, 200);
  const base = { contentBase64, fileName: 'webosteo.data', confirmReplace: true };

  const ciphered = await send({ ...base, listingBase64: contentBase64, listingFileName: 'webosteo.sqlite' });
  assert.equal(ciphered.status, 400);
  assert.match(ciphered.body.message, /encore chiffrée/);

  const otherPractice = PATIENTS.map((p) => ({ ...p, prenom: 'Zoé', naissance: '19700101' }));
  const mismatch = await send({ ...base, ...clearFile({ patients: otherPractice }) });
  assert.equal(mismatch.status, 400);
  assert.match(mismatch.body.message, /mêmes patients/);

  const notADatabase = Buffer.from('pas une base').toString('base64');
  const unreadable = await send({ ...base, listingBase64: notADatabase, listingFileName: 'x.sqlite' });
  assert.equal(unreadable.status, 400);
  assert.match(unreadable.body.message, /illisible/);
  assert.equal((await send({ ...base, contentBase64: notADatabase })).status, 400);

  assert.equal(count('patients'), 3);
});

test('une base sans marqueur mais aux noms chiffrés n\'est pas prise pour une base en clair', () => {
  const patients = PATIENTS.map((p) => ({ ...p, nom: fakeCipher(`${p.nom}-LONG`) }));
  const db = openWebosteoDatabase(buildBase({ clear: true, patients }));
  assert.equal(isClearDatabase(db), false);
  db.close();
});
