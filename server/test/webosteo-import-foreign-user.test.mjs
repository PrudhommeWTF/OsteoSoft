// Import WebOsteo (revue du 17 décembre, constat 9). Une personne qui peut importer dans le cabinet B
// fabrique une base WebOsteo dont la table « utilisateur » porte l'identifiant d'un praticien du
// cabinet A, avec son propre IBAN, un pied de lettre et une signature. L'import remplissait la fiche
// de ce praticien (champs vides) et lui attribuait les dépenses et remises du fichier. Désormais,
// seuls les comptes créés par l'import ou rattachés au cabinet cible sont touchés. Données fictives.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestServer, openTestDb } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

function craftedWebosteo() {
  const dir = mkdtempSync(join(tmpdir(), 'weo-piege-'));
  const db = new Database(join(dir, 'webosteo.sqlite'));
  db.exec(`
    CREATE TABLE patient (id TEXT);
    CREATE TABLE utilisateur (login TEXT, nom TEXT, prenom TEXT, rib_banque TEXT, rib_compte TEXT, footer TEXT, texte_after_nom TEXT, pays TEXT);
    INSERT INTO utilisateur VALUES
      ('resp-a', 'Victime', 'A', 'Banque pirate', 'FR7600000000000000000000000', 'Pied de lettre pirate', 'Titre pirate', 'FR'),
      ('resp-b', 'Importatrice', 'B', '', '', 'Pied de lettre de B', '', 'FR');
    CREATE TABLE operation (id TEXT, type_operation TEXT, date_operation TEXT, nom TEXT, createdby TEXT, paiement_moyen TEXT, paiement_comment TEXT);
    CREATE TABLE operation_prestation (operation TEXT, quantite TEXT, montant_ht TEXT, tva TEXT, libelle TEXT);
    INSERT INTO operation VALUES ('1', 'depense', '20260110', 'Achat', 'resp-a', 'CB', ''), ('2', 'depense', '20260111', 'Achat', 'resp-b', 'CB', '');
    INSERT INTO operation_prestation VALUES ('1', '1', '40', '0', 'Dépense attribuée à A'), ('2', '1', '30', '0', 'Dépense de B');
  `);
  db.close();
  const base64 = readFileSync(join(dir, 'webosteo.sqlite')).toString('base64');
  rmSync(dir, { recursive: true, force: true });
  return base64;
}

test('import WebOsteo dans B : rien n\'est écrit ni attribué au compte d\'un praticien de A', async () => {
  const server = await startTestServer();
  try {
    const { b, userA, userB, officeB } = await twoOffices(server, ['manage-data-import']);
    const imported = await b.post('/api/data-management/webosteo-import', {
      officeId: officeB, contentBase64: craftedWebosteo(), fileName: 'webosteo.sqlite', confirmReplace: true, mode: 'replace'
    });
    assert.equal(imported.status, 200, imported.raw?.slice(0, 300));

    const db = openTestDb(server);
    try {
      const account = (/** @type {number} */ id) => db.prepare('SELECT iban_cipher, bank_name_cipher, letter_footer, name_suffix_text FROM users WHERE id = ?').get(id);
      assert.deepEqual(account(userA), { iban_cipher: '', bank_name_cipher: '', letter_footer: '', name_suffix_text: '' }, 'fiche du praticien de A intacte');
      const owners = db.prepare('SELECT title, owner_user_id FROM accounting_expenses WHERE office_id = ? ORDER BY title').all(officeB);
      assert.deepEqual(owners, [
        { title: 'Dépense attribuée à A', owner_user_id: null },
        { title: 'Dépense de B', owner_user_id: userB }
      ]);
      // Le compte de B, rattaché au cabinet cible, reçoit bien ses réglages.
      assert.equal(account(userB).letter_footer, 'Pied de lettre de B');
    } finally {
      db.close();
    }
  } finally {
    await server.stop();
  }
});
