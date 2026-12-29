// Rétrocession reprise de WebOsteo : le bénéficiaire habituel d'un praticien arrive avec son taux, et les
// factures importées comptent dans ce que le bénéficiaire a reçu. Données entièrement fictives.
// Le nom de la colonne du bénéficiaire (« retro_benef ») est inventé : l'import la reconnaît à son contenu.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer, setupCleanInstance, createOffice, createUser, openTestDb } from './helpers/harness.mjs';

function buildBase64(users) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE utilisateur (login TEXT, nom TEXT, prenom TEXT, retro_defaut REAL, retro_benef TEXT);
    CREATE TABLE patient (id INTEGER, nom TEXT, prenom TEXT, date_naissance TEXT, sexe TEXT);
    CREATE TABLE consultation (id INTEGER, patient INTEGER, date_consult TEXT, titre TEXT, motif TEXT, traitement TEXT, createdby TEXT);
    CREATE TABLE personne (id INTEGER, type_entite TEXT, id_entite INTEGER);
    CREATE TABLE facture (id INTEGER, personne_client INTEGER, date_facture TEXT, montant_ttc REAL, etat_paiement TEXT,
      numero_formatte TEXT, devise TEXT, id_consultation INTEGER, retro_taux REAL, retro_destinataire TEXT);
    INSERT INTO patient VALUES (1, 'Testpatient', 'Fictif', '19900101', 'f');
    INSERT INTO consultation VALUES (1, 1, '202401151000', 'Séance', '', '', 'camille');
    INSERT INTO personne VALUES (1, 'patient', 1);
    INSERT INTO facture VALUES (1, 1, '20240115', 60, 'payee', 'WEO-1', 'EUR', 1, 30, 'sophie');`);
  const insert = db.prepare('INSERT INTO utilisateur VALUES (?,?,?,?,?)');
  for (const user of users) insert.run(...user);
  const base64 = db.serialize().toString('base64');
  db.close();
  return base64;
}

const CAMILLE = ['camille', 'Exemple', 'Camille', 30, 'sophie'];
const SOPHIE = ['sophie', 'Fictive', 'Sophie', 0, ''];

test('rétrocession WebOsteo : bénéficiaire habituel et factures', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId } = await setupCleanInstance(server.baseUrl);
    const run = async (users, mode = 'replace') => {
      const r = await admin.post('/api/data-management/webosteo-import', {
        officeId, contentBase64: buildBase64(users), fileName: 'webosteo.sqlite', confirmReplace: true, mode
      });
      assert.equal(r.status, 200, r.raw?.slice(0, 200));
      return (r.body.errors ?? []).filter((e) => /rétrocession/.test(e.message)).map((e) => e.message);
    };
    const query = (sql, ...params) => { const db = openTestDb(server); try { return db.prepare(sql).get(...params); } finally { db.close(); } };
    const exec = (sql, ...params) => { const db = new Database(server.dbPath); try { db.prepare(sql).run(...params); } finally { db.close(); } };
    const card = (login) => query('SELECT id, retrocession_percent p, retrocession_user_id u, retrocession_recipient r FROM users WHERE username = ?', login);
    const invoiceMeta = () => query("SELECT retrocession_percent p, retrocession_user_id u, retrocession_recipient r FROM accounting_operation_meta WHERE source_type = 'invoice'");
    const forget = () => exec("UPDATE users SET retrocession_user_id = NULL, retrocession_recipient = '' WHERE username = 'camille'");

    // Le bénéficiaire suit le praticien dans la liste : il n'existe pas encore quand la fiche est créée.
    assert.deepEqual(await run([CAMILLE, SOPHIE]), []);
    const sophieId = card('sophie').id;
    const camille = card('camille');
    assert.deepEqual([camille.p, camille.u, camille.r], [30, sophieId, 'Sophie Fictive']);
    assert.deepEqual([card('sophie').p, card('sophie').u], [0, null]);

    // Facture importée : 18 € donnés par Camille, reçus par Sophie, même avec un homonyme ailleurs.
    assert.deepEqual(invoiceMeta(), { p: 30, u: sophieId, r: 'Sophie Fictive' });
    const otherOffice = await createOffice(admin, 'Cabinet B');
    const strangerId = await createUser(admin, { username: 'ailleurs', password: 'Praticienne-2026!x', profileId: 'secretariat', officeIds: [otherOffice] });
    exec("UPDATE users SET first_name = 'Sophie', last_name = 'Fictive' WHERE id = ?", strangerId);
    const stats = async (id) => (await admin.get(`/api/billing/operations?from=2024-01-01&to=2024-01-31&officeId=${officeId}&userId=${id}`)).body.stats;
    assert.equal((await stats(camille.id)).retrocessionGivenCents, 1800);
    assert.equal((await stats(sophieId)).retrocessionReceivedCents, 1800);

    // « Compléter » répare une reprise faite par une version antérieure, fiche et facture.
    forget();
    exec("UPDATE accounting_operation_meta SET retrocession_user_id = NULL");
    assert.deepEqual(await run([CAMILLE, SOPHIE], 'complete'), []);
    assert.equal(card('camille').u, sophieId);
    assert.equal(invoiceMeta().u, sophieId);

    // Un choix fait dans OsteoSoft est conservé : autre bénéficiaire, taux remis à zéro, facture sans rétrocession.
    const adminId = query("SELECT id FROM users WHERE id NOT IN (?, ?, ?) ORDER BY id", camille.id, sophieId, strangerId).id;
    exec('UPDATE users SET retrocession_user_id = ?, retrocession_percent = 20 WHERE id = ?', adminId, camille.id);
    exec("UPDATE accounting_operation_meta SET retrocession_user_id = NULL, retrocession_recipient = '', retrocession_percent = 0");
    await run([CAMILLE, SOPHIE], 'complete');
    assert.deepEqual([card('camille').p, card('camille').u, invoiceMeta().u], [20, adminId, null]);
    forget();
    exec('UPDATE users SET retrocession_percent = 0 WHERE id = ?', camille.id);
    assert.deepEqual(await run([CAMILLE, SOPHIE], 'complete'), []);
    assert.deepEqual([card('camille').p, card('camille').u], [0, null]);

    // Bénéficiaire absent, inconnu, soi-même ou d'un autre cabinet : rien n'est relié, et le compte rendu le dit.
    const wrong = [['p-vide', ''], ['p-inconnu', 'inconnue'], ['p-soi', 'p-soi'], ['p-ailleurs', 'ailleurs']];
    // Un nom en toutes lettres convient ; l'homonyme de l'autre cabinet ne gêne pas.
    const named = ['p-nom', 'p-nom', 'Test', 30, 'FICTIVE  Sophie'];
    const messages = await run([SOPHIE, named, ...wrong.map(([login, value]) => [login, login, 'Test', 30, value])], 'complete');
    assert.deepEqual(messages, wrong.map(([login]) => `Login ${login}: bénéficiaire de la rétrocession introuvable, à choisir sur sa fiche.`));
    assert.equal(card('p-nom').u, sophieId);
    for (const [login] of wrong) assert.deepEqual([card(login).p, card(login).u], [30, null], login);
  } finally {
    await server.stop();
  }
});
