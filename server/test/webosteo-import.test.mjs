// Import WebOsteo : import initial correct, puis idempotence (aucun doublon au
// second passage). Utilise un fichier SQLite WebOsteo SYNTHÉTIQUE, données
// entièrement fictives (aucune donnée patient réelle).

import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import JSZip from 'jszip';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestServer, setupCleanInstance, openTestDb } from './helpers/harness.mjs';
import { expandWeoRecurrence } from '../lib/webosteo-import.mjs';

// Construit une base WebOsteo minimale (patient, consultation, facture, paiement,
// remise chèque) et renvoie son contenu en base64.
function buildWebosteoBase64(mutate = null) {
  const dir = mkdtempSync(join(tmpdir(), 'weo-fixture-'));
  const p = join(dir, 'webosteo.sqlite');
  const db = new Database(p);
  db.exec(`
    CREATE TABLE patient (id INTEGER, nom TEXT, prenom TEXT, date_naissance TEXT, sexe TEXT);
    CREATE TABLE consultation (id INTEGER, patient INTEGER, date_consult TEXT, titre TEXT, motif TEXT, traitement TEXT, createdby TEXT);
    CREATE TABLE agenda (id INTEGER, patient INTEGER, start_rdv TEXT, libelle TEXT, statut TEXT, absent TEXT, createdby TEXT);
    CREATE TABLE personne (id INTEGER, type_entite TEXT, id_entite INTEGER);
    CREATE TABLE facture (id INTEGER, personne_client INTEGER, date_facture TEXT, montant_ttc REAL, etat_paiement TEXT, numero_formatte TEXT, devise TEXT, id_consultation INTEGER);
    CREATE TABLE facture_ligne (id_facture INTEGER, libelle TEXT, quantite REAL, montant_ht_unitaire REAL, taux_tva REAL, ordre INTEGER);
    CREATE TABLE paiement (id INTEGER, date_paiement TEXT, montant REAL, moyen_paiement TEXT, paiement_banque TEXT, cheque_emetteur TEXT, id_remise_cheque INTEGER);
    CREATE TABLE paiement_facture (id_facture INTEGER, id_paiement INTEGER);
    CREATE TABLE remise_cheque (id INTEGER, montant_cheques REAL, date_remise TEXT, banque TEXT, reference TEXT);
    CREATE TABLE remise_especes (id INTEGER, montant REAL, date_remise TEXT);
    CREATE TABLE operation (id INTEGER, type_operation TEXT, date_operation TEXT, nom TEXT, createdby TEXT, paiement_moyen TEXT, paiement_comment TEXT);
    CREATE TABLE operation_prestation (operation INTEGER, libelle TEXT, quantite REAL, montant_ht REAL, tva REAL, ordre INTEGER);
  `);
  // Paramètres du cabinet : en-tête du cabinet 1 (les clés sans suffixe sont les exemples d'usine), lettres, tarifs.
  db.exec(`CREATE TABLE config (nom TEXT, valeur TEXT);
           CREATE TABLE prestation (id TEXT, libelle TEXT, montant_ht REAL, tva REAL, ordre INTEGER, deleted INTEGER);
           CREATE TABLE utilisateur (login TEXT, cabinet INTEGER);`);
  db.prepare('INSERT INTO utilisateur VALUES (?,?)').run('Dr Test', 1);
  // Préférences du praticien, listes de référence et courrier sortant.
  db.exec(`ALTER TABLE utilisateur ADD COLUMN rib_banque TEXT; ALTER TABLE utilisateur ADD COLUMN rib_compte TEXT;
           ALTER TABLE utilisateur ADD COLUMN footer TEXT; ALTER TABLE utilisateur ADD COLUMN texte_after_nom TEXT;
           ALTER TABLE utilisateur ADD COLUMN agenda_vue TEXT; ALTER TABLE utilisateur ADD COLUMN pays TEXT;
           ALTER TABLE utilisateur ADD COLUMN signature_url TEXT; UPDATE utilisateur SET signature_url = '/documents/signature/tampon.png';
           ALTER TABLE utilisateur ADD COLUMN prestations_defaut TEXT; UPDATE utilisateur SET prestations_defaut = 'base';
           UPDATE utilisateur SET rib_banque = 'Banque Test', rib_compte = '00012345678', footer = 'Pied de page test',
             texte_after_nom = 'Ostéopathe D.O.', agenda_vue = '3jours', pays = 'FR';
           CREATE TABLE pays (id TEXT, label TEXT);
           INSERT INTO pays VALUES ('FR', 'France'), ('GF', 'Guyane française');
           CREATE TABLE moyen_paiement (libelle TEXT, enabled TEXT, ordre INTEGER);
           INSERT INTO moyen_paiement VALUES ('Chèque', '1', 0), ('CB', '1', 1), ('Espèces', '1', 2), ('Acte gratuit', '1', 3),
             ('Virement', '', 6), ('Avoir', '0', 99);
           CREATE TABLE type_antecedent (nom TEXT, ordre INTEGER);
           INSERT INTO type_antecedent VALUES ('Imagerie test', 1);
           CREATE TABLE courrier_sortant (id INTEGER, date_courrier TEXT, titre TEXT, contenu TEXT, consultation INTEGER);
           INSERT INTO courrier_sortant VALUES (1, '20240115', 'Lettre test', 'Bonjour', 1);`);
  for (const [nom, valeur] of [
    ['entete_ville', 'Votre ville'], ['entete_ville_1', 'Ville WebOsteo'], ['entete_cp_1', '75001'],
    ['entete_adresse1_1', '1 rue du Test'], ['entete_site_1', 'exemple.test'],
    ['objet_lettre_relance_1', 'Relance WebOsteo'], ['contenu_lettre_relance_1', 'Bonjour {$CIVILITE}'],
    ['objet_lettre_relance_2', '2ème relance'], ['contenu_lettre_relance_2', 'Deuxième relance'],
    ['objet_lettre_patient_1', 'Exemple de lettre type'], ['contenu_lettre_patient_1', 'Modèle de démonstration'],
    ['agenda_duree_defaut', '45'], ['facture_force_secu', '1'], ['format_num_facture', 'AAAAMM'], ['devise', 'EUR'],
    ['agenda_duree_creneau', '20'], ['consult_tri_decroissant', '0'], ['group_consult', '7'], ['agenda_weekend', '1'], ['agenda_remarques_patient', 'write']
  ]) db.prepare('INSERT INTO config VALUES (?,?)').run(nom, valeur);
  db.prepare('INSERT INTO prestation VALUES (?,?,?,?,?,?)').run('base', 'Consultation WebOsteo', 60, 0, 0, 0);
  db.prepare('INSERT INTO prestation VALUES (?,?,?,?,?,?)').run('enf', 'Consultation WebOsteo pour enfant', 55, 0, 1, 0);
  db.prepare('INSERT INTO prestation VALUES (?,?,?,?,?,?)').run('old', 'Ancien tarif', 40, 0, 2, 1);
  // Deux dépenses (libellé saisi / libellé d'exemple laissé par WebOsteo) et une opération d'un autre type.
  db.prepare('INSERT INTO operation VALUES (?,?,?,?,?,?,?)').run(10, 'depense', '20240109', 'Prlv Sepa Assurance', 'Dr Test', 'cb', '');
  db.prepare('INSERT INTO operation_prestation VALUES (?,?,?,?,?,?)').run(10, 'Assurance pro', 1, 100, 20, 0);
  db.prepare('INSERT INTO operation VALUES (?,?,?,?,?,?,?)').run(11, 'depense', '20240110', 'Prlv Sepa Logiciel', 'Dr Test', 'cheque', '');
  db.prepare('INSERT INTO operation_prestation VALUES (?,?,?,?,?,?)').run(11, "Libellé de l'opération", 1, 77.75, 0, 0);
  db.prepare('INSERT INTO operation VALUES (?,?,?,?,?,?,?)').run(12, 'recette', '20240111', 'Autre', 'Dr Test', 'cb', '');
  db.prepare('INSERT INTO operation_prestation VALUES (?,?,?,?,?,?)').run(12, 'Autre', 1, 10, 0, 0);
  db.prepare('INSERT INTO patient VALUES (?,?,?,?,?)').run(1, 'Testpatient', 'Fictif', '19900101', 'f');
  db.prepare('INSERT INTO consultation VALUES (?,?,?,?,?,?,?)').run(1, 1, '202401151000', 'Consultation test', 'Motif fictif', 'Traitement fictif', 'Dr Test');
  // Agenda : deux RDV le jour de la consultation 1 (le plus proche en heure est rattaché),
  // un RDV supprimé (ignoré) ; la consultation 2 n'a aucun RDV (il est créé).
  db.prepare('INSERT INTO consultation VALUES (?,?,?,?,?,?,?)').run(2, 1, '202402201400', 'Suivi sans RDV', '', '', 'Dr Test');
  const rdv = db.prepare('INSERT INTO agenda VALUES (?,?,?,?,?,?,?)');
  rdv.run(1, 1, '202401151700', 'Loin', '', '', 'Dr Test');
  rdv.run(2, 1, '202401150930', 'Proche', '', '', 'Dr Test');
  rdv.run(3, 1, '202403010900', 'Supprimé', 'deleted', '', 'Dr Test');
  // Créneau personnel sans patient, sur la journée entière, répété trois jours.
  db.exec(`ALTER TABLE agenda ADD COLUMN allday TEXT; ALTER TABLE agenda ADD COLUMN rrule TEXT; ALTER TABLE agenda ADD COLUMN comment TEXT;
           INSERT INTO agenda (id, patient, start_rdv, libelle, statut, createdby, allday, rrule)
             VALUES (4, '', '202405060000', 'Congés', '', 'Dr Test', '1', 'FREQ=DAILY;INTERVAL=1;UNTIL=20240508T220000Z');`);
  // Profils et motifs : la consultation 1 est « Nourrisson », avec un motif coché et commenté.
  db.exec(`CREATE TABLE type_motif (id TEXT, nom TEXT, ordre INTEGER);
           CREATE TABLE motif (id TEXT, nom TEXT, ordre INTEGER, type TEXT);
           CREATE TABLE motif_consultation (consultation INTEGER, motif TEXT, comment TEXT, important TEXT);
           ALTER TABLE consultation ADD COLUMN type_motifs TEXT;
           INSERT INTO type_motif VALUES ('1', 'Adulte', 1), ('3', 'Nourrisson', 2);
           INSERT INTO motif VALUES ('m1', 'Lombalgie WebOsteo', 1, '1'), ('m2', 'Coliques', 1, '3'), ('m3', 'Sommeil', 2, '3');
           INSERT INTO motif_consultation VALUES (1, 'm2', 'depuis la naissance', '1'), (1, 'm3', '', '');
           UPDATE consultation SET type_motifs = '3' WHERE id = 1;
           ALTER TABLE patient ADD COLUMN preference_manuelle TEXT;
           UPDATE patient SET preference_manuelle = 'g';
           ALTER TABLE patient ADD COLUMN pays TEXT;
           UPDATE patient SET pays = 'FR';
           ALTER TABLE patient ADD COLUMN statut_marital_comment TEXT;
           ALTER TABLE patient ADD COLUMN nombre_enfant_comment TEXT;
           UPDATE patient SET statut_marital_comment = 'en instance de divorce', nombre_enfant_comment = 'jumeaux de 4 ans';
           ALTER TABLE patient ADD COLUMN assurance TEXT;
           ALTER TABLE patient ADD COLUMN memo TEXT;
           ALTER TABLE patient ADD COLUMN decede_date TEXT;
           UPDATE patient SET assurance = 'Assurance fictive 123', memo = 'rappeler', decede_date = '20240301';
           ALTER TABLE personne ADD COLUMN numero_secu TEXT;
           ALTER TABLE personne ADD COLUMN numero_mutuelle TEXT;
           ALTER TABLE personne ADD COLUMN created TEXT;
           ALTER TABLE personne ADD COLUMN updated TEXT;
           INSERT INTO personne VALUES (90, 'patient', 1, '1 90 01 75 000 000 00', 'Ancienne mutuelle', '20230101', ''),
                                       (91, 'patient', 1, '', 'Mutuelle fictive 456', '20240101', '');
           ALTER TABLE consultation ADD COLUMN etat_facturation TEXT;
           UPDATE consultation SET etat_facturation = 'facturee' WHERE id = 1;
           UPDATE consultation SET etat_facturation = 'non_facturable' WHERE id = 2;`);
  db.prepare('INSERT INTO personne (id, type_entite, id_entite) VALUES (?,?,?)').run(1, 'patient', 1);
  db.prepare('INSERT INTO facture VALUES (?,?,?,?,?,?,?,?)').run(1, 1, '20240115', 50.0, 'paye', 'WEO-0001', 'EUR', 1);
  db.prepare('INSERT INTO facture_ligne VALUES (?,?,?,?,?,?)').run(1, 'Consultation', 1, 50.0, 0, 0);
  // Cas réels : état « payee », date avec heure (14 chiffres) et numéro en double.
  db.prepare('INSERT INTO facture VALUES (?,?,?,?,?,?,?,?)').run(2, 1, '20240116103000', 60.0, 'payee', 'WEO-0001', 'EUR', null);
  db.prepare('INSERT INTO paiement VALUES (?,?,?,?,?,?,?)').run(1, '20240115', 50.0, 'cheque', 'Banque Test', '12345', 1);
  db.prepare('INSERT INTO paiement_facture VALUES (?,?)').run(1, 1);
  db.prepare('INSERT INTO remise_cheque VALUES (?,?,?,?,?)').run(1, 50.0, '20240116', 'Banque Test', 'REM-0001');
  // Avoir, rétrocession, commentaire interne, n° de chèque, facture d'un patient supprimé, facture sans date.
  db.exec(`ALTER TABLE facture ADD COLUMN etat TEXT; ALTER TABLE facture ADD COLUMN famille TEXT;
           ALTER TABLE facture ADD COLUMN id_facture_origine INTEGER; ALTER TABLE facture ADD COLUMN commentaire_interne TEXT;
           ALTER TABLE facture ADD COLUMN retro_taux REAL; ALTER TABLE facture ADD COLUMN retro_destinataire TEXT;
           ALTER TABLE facture ADD COLUMN date_consultation TEXT;
           ALTER TABLE paiement ADD COLUMN reference TEXT;
           UPDATE paiement SET reference = 'CHQ-777', cheque_emetteur = 'M. Payeur';
           UPDATE facture SET retro_taux = 30, retro_destinataire = 'Dr Test', commentaire_interne = 'note interne' WHERE id = 1;
           INSERT INTO facture (id, personne_client, date_facture, montant_ttc, etat_paiement, numero_formatte, etat)
             VALUES (3, 1, '20240201', 70, 'attente', 'WEO-0003', 'annulee');
           INSERT INTO facture (id, personne_client, date_facture, montant_ttc, numero_formatte, etat, famille, id_facture_origine)
             VALUES (4, 1, '20240202', -70, 'AV-0001', 'finalisee', 'avoirs', 3);
           INSERT INTO personne (id, type_entite, id_entite) VALUES (50, 'patient', 999);
           INSERT INTO facture (id, personne_client, date_facture, montant_ttc, etat_paiement, numero_formatte)
             VALUES (5, 50, '20200303', 45, 'payee', 'WEO-0005');
           INSERT INTO facture (id, personne_client, date_facture, montant_ttc, etat_paiement, numero_formatte, date_consultation)
             VALUES (6, 1, '', 40, 'payee', 'WEO-0006', '202404041000');`);
  // remise_especes reste vide, mais doit exister pour l'approche deux-tables.
  mutate?.(db);
  db.close();
  const b64 = readFileSync(p).toString('base64');
  rmSync(dir, { recursive: true, force: true });
  return b64;
}

let server;
let admin;
let officeId;
let weoBase64;

function importWebosteo(extra = {}) {
  return admin.post('/api/data-management/webosteo-import', {
    officeId,
    contentBase64: weoBase64,
    fileName: 'webosteo.sqlite',
    confirmReplace: true,
    ...extra
  });
}

function tableCounts() {
  const db = openTestDb(server);
  const one = (sql) => db.prepare(sql).get().n;
  const counts = {
    patients: one('SELECT COUNT(*) n FROM patients'),
    consultations: one('SELECT COUNT(*) n FROM consultations'),
    reasonItems: one('SELECT COUNT(*) n FROM consultation_reason_items'),
    appointments: one('SELECT COUNT(*) n FROM appointments'),
    linkedAppointments: one('SELECT COUNT(*) n FROM appointments WHERE consultation_id IS NOT NULL'),
    invoices: one('SELECT COUNT(*) n FROM invoices'),
    invoicePayments: one('SELECT COUNT(*) n FROM invoice_payments'),
    accountingDeposits: one('SELECT COUNT(*) n FROM accounting_deposits'),
    accountingExpenses: one('SELECT COUNT(*) n FROM accounting_expenses'),
    serviceTypes: one('SELECT COUNT(*) n FROM service_types')
  };
  db.close();
  return counts;
}

before(async () => {
  server = await startTestServer();
  const s = await setupCleanInstance(server.baseUrl);
  admin = s.client;
  officeId = s.officeId;
  weoBase64 = buildWebosteoBase64();
});

after(async () => {
  await server?.stop();
});

describe('Import WebOsteo', () => {
  test('le premier import crée les entités attendues', async () => {
    const officeBefore = (() => {
      const db = openTestDb(server);
      const row = db.prepare('SELECT * FROM offices WHERE id = ?').get(officeId);
      const services = db.prepare('SELECT COUNT(*) n FROM service_types WHERE office_id = ?').get(officeId).n;
      db.close();
      return { row, services };
    })();
    const r = await importWebosteo();
    assert.equal(r.status, 200, `import échoué: ${r.raw?.slice(0, 200)}`);
    assert.ok(r.body.importedPatients >= 1, 'au moins un patient importé');
    assert.ok(r.body.importedConsultations >= 1, 'au moins une consultation importée');
    assert.ok(r.body.importedInvoices >= 1, 'au moins une facture importée');
    assert.ok(r.body.importedDeposits >= 1, 'au moins une remise importée');
    assert.equal((r.body.errors ?? []).length, 0, 'aucune erreur d import');

    // Factures : la seconde garde son numéro, suffixé, et les deux sont réglées.
    const dbf = openTestDb(server);
    const invoices = dbf.prepare('SELECT invoice_number, status, substr(issued_at, 1, 10) AS day FROM invoices ORDER BY id').all();
    dbf.close();
    assert.deepEqual(invoices.map((i) => [i.invoice_number, i.status, i.day]), [
      ['WEO-0001', 'payee', '2024-01-15'], ['WEO-0001-2', 'payee', '2024-01-16'],
      ['WEO-0003', 'annulee', '2024-02-01'], ['AV-0001', 'annulee', '2024-02-02'],
      ['WEO-0005', 'payee', '2020-03-03'], // patient supprimé dans WebOsteo
      ['WEO-0006', 'payee', '2024-04-04'] // sans date de facture : date de la consultation
    ]);

    // Dépenses : seules les opérations « depense » sont reprises, montant TTC, titre lisible.
    assert.equal(r.body.importedExpenses, 2);
    const db = openTestDb(server);
    const expenses = db.prepare('SELECT title, amount_cents, payment_method, notes, occurred_at FROM accounting_expenses ORDER BY occurred_at').all();
    db.close();
    assert.deepEqual(expenses.map((e) => [e.title, e.amount_cents, e.payment_method, e.notes, e.occurred_at.slice(0, 10)]), [
      ['Assurance pro', 12000, 'cb', 'Prlv Sepa Assurance', '2024-01-09'],
      ['Prlv Sepa Logiciel', 7775, 'cheque', '', '2024-01-10']
    ]);

    // Paramètres du cabinet : un champ vide est rempli, un champ déjà réglé est conservé.
    const db2 = openTestDb(server);
    const office = db2.prepare('SELECT * FROM offices WHERE id = ?').get(officeId);
    const services = db2.prepare('SELECT label, amount_ht_cents, is_child FROM service_types WHERE office_id = ? ORDER BY id').all(officeId);
    db2.close();
    const expected = {
      city: 'Ville WebOsteo', postal_code: '75001', address_line1: '1 rue du Test', website: 'exemple.test',
      payment_reminder_letter_title: 'Relance WebOsteo', payment_reminder_letter_content: 'Bonjour {$CIVILITE}'
    };
    let filled = 0;
    for (const [column, value] of Object.entries(expected)) {
      const before = String(officeBefore.row[column] ?? '').trim();
      assert.equal(office[column], before || value, column);
      if (!before) filled += 1;
    }
    assert.ok(filled >= 1, 'au moins un champ vide a été rempli');
    assert.equal(office.phone_mobile, officeBefore.row.phone_mobile, 'aucune valeur WebOsteo : champ intact');
    // Lettres : la 2e relance est reprise, le modèle de démonstration non.
    assert.deepEqual(JSON.parse(office.patient_letters_json), [{ title: '2ème relance', content: 'Deuxième relance' }]);
    // Tarifs : les deux prestations actives sont ajoutées, la supprimée non ; un seul tarif enfant.
    assert.deepEqual(services.slice(officeBefore.services).map((s) => [s.label, s.amount_ht_cents]), [
      ['Consultation WebOsteo', 6000], ['Consultation WebOsteo pour enfant', 5500]
    ]);
    assert.equal(services.filter((s) => s.is_child === 1).length, 1);
    assert.equal(r.body.importedSettings, filled + 1 + 2 + 1 + 3); // + « Virement », + durée, assurance et format de numéro
  });

  test('profils, motifs du profil et motifs cochés sont repris', async () => {
    const db = openTestDb(server);
    const consultations = db.prepare('SELECT id, patient_id, profile FROM consultations ORDER BY started_at').all();
    const items = db.prepare(
      'SELECT label, important FROM consultation_reason_items WHERE consultation_id = ? ORDER BY display_order'
    ).all(consultations[0].id);
    const profiles = JSON.parse(db.prepare('SELECT consultation_profiles_json j FROM offices WHERE id = ?').get(officeId).j);
    db.close();
    assert.deepEqual(consultations.map((c) => c.profile), ['Nourrisson', 'Adulte']);
    // Latéralité du patient (« g » dans WebOsteo).
    const patient = await admin.get(`/api/patients/${consultations[0].patient_id}`);
    assert.match(JSON.stringify(patient.body), /"manualPreference":"Gaucher"/);
    // Commentaires familiaux, rangés dans les remarques avec leur intitulé.
    assert.match(JSON.stringify(patient.body), /Situation familiale : en instance de divorce\\nEnfants : jumeaux de 4 ans/);
    // Assurance, mutuelle la plus récente, décès et mémo dans les remarques ; n° de sécurité sociale repris de la fiche de facturation.
    assert.match(JSON.stringify(patient.body), /Assurance : Assurance fictive 123\\nDécès : 01\/03\/2024\\nMémo : rappeler/);
    assert.match(JSON.stringify(patient.body), /"insuranceNumber":"Mutuelle fictive 456"/);
    // Le champ se modifie comme les autres champs de la fiche.
    const edited = await admin.put(`/api/patients/${consultations[0].patient_id}`, { insuranceNumber: 'Mutuelle modifiée 789' });
    assert.ok(edited.status < 300, edited.raw?.slice(0, 200));
    assert.match(JSON.stringify((await admin.get(`/api/patients/${consultations[0].patient_id}`)).body), /"insuranceNumber":"Mutuelle modifiée 789"/);
    assert.match(JSON.stringify(patient.body), /"socialSecurityNumber":"1 90 01 75 000 000 00"/);
    assert.match(JSON.stringify(patient.body), /"isDeceased":true/);
    assert.deepEqual(items.map((i) => [i.label, i.important]), [['Coliques', 1], ['Sommeil', 0]]);
    assert.deepEqual(profiles.find((p) => p.name === 'Nourrisson')?.reasons, ['Coliques', 'Sommeil']);
    // Le profil « Adulte » existe une seule fois, complété du motif WebOsteo.
    const adults = profiles.filter((p) => p.name === 'Adulte');
    assert.equal(adults.length, 1);
    assert.ok(adults[0].reasons.includes('Lombalgie WebOsteo'));
    // La précision du motif coché est relue en clair par l'API.
    const r = await admin.get(`/api/patients/${consultations[0].patient_id}/consultations`);
    assert.match(JSON.stringify(r.body), /depuis la naissance/);
  });

  test('une consultation non facturable n est pas listée parmi les paiements en attente', async () => {
    const db = openTestDb(server);
    const rows = db.prepare('SELECT id, patient_id, not_billable FROM consultations ORDER BY started_at').all();
    db.close();
    assert.deepEqual(rows.map((r) => r.not_billable), [0, 1]);
    const free = rows[1];
    const pending = async () => (await admin.get('/api/dashboard')).body.pendingPayments.map((p) => p.invoiceNumber);
    assert.ok(!(await pending()).includes(`CONS-${free.id}`));
    const list = await admin.get(`/api/patients/${free.patient_id}/consultations`);
    assert.equal(list.body.consultations.find((c) => c.id === free.id).notBillable, true);
    // La case de l'écran de consultation : remise « à facturer », puis de nouveau gratuite.
    assert.equal((await admin.put(`/api/consultations/${free.id}/billable`, { notBillable: false })).status, 200);
    assert.ok((await pending()).includes(`CONS-${free.id}`));
    assert.equal((await admin.put(`/api/consultations/${free.id}/billable`, { notBillable: true })).status, 200);
    assert.ok(!(await pending()).includes(`CONS-${free.id}`));
    assert.equal((await admin.put(`/api/consultations/${free.id}/billable`, { notBillable: 'oui' })).status, 400);
  });

  test('avoirs, rétrocession, commentaire interne, chèque et factures de patients supprimés sont repris', async () => {
    const db = openTestDb(server);
    const id = (number) => db.prepare('SELECT id FROM invoices WHERE invoice_number = ?').get(number).id;
    const meta = db.prepare("SELECT retrocession_percent p, retrocession_recipient r FROM accounting_operation_meta WHERE source_type = 'invoice'").all();
    const payment = db.prepare('SELECT cheque_number, reference, notes FROM invoice_payments WHERE invoice_id = ?').get(id('WEO-0001'));
    const holders = db.prepare('SELECT COUNT(*) n FROM patients p JOIN invoices i ON i.patient_id = p.id WHERE i.invoice_number = ?').get('WEO-0005').n;
    const ids = { first: id('WEO-0001'), cancelled: id('WEO-0003'), creditNote: id('AV-0001') };
    db.close();
    assert.equal(meta.length, 1);
    assert.equal(meta[0].p, 30);
    assert.deepEqual([payment.cheque_number, payment.reference, payment.notes], ['CHQ-777', 'CHQ-777', 'Émetteur : M. Payeur']);
    assert.equal(holders, 1);
    const notes = async (invoiceId) => JSON.stringify((await admin.get(`/api/billing/invoices/${invoiceId}`)).body);
    assert.match(await notes(ids.first), /note interne/);
    assert.match(await notes(ids.cancelled), /Annulée par l'avoir AV-0001/);
    assert.match(await notes(ids.creditNote), /Avoir annulant la facture WEO-0003/);
  });

  test('préférences du praticien, pays, listes de référence et courrier sortant sont repris', async () => {
    const db = openTestDb(server);
    const user = db.prepare("SELECT letter_footer, name_suffix_text, default_agenda_view, country, bank_name_cipher <> '' AS bank, iban_cipher <> '' AS iban FROM users WHERE username = 'Dr Test'").get();
    const methods = db.prepare('SELECT label, is_active FROM payment_methods WHERE office_id = ? ORDER BY id').all(officeId);
    const type = db.prepare("SELECT COUNT(*) n FROM antecedent_types WHERE label = 'Imagerie test'").get().n;
    const letter = db.prepare("SELECT file_name, mime_type, size_bytes FROM patient_documents WHERE document_ref = 'doc-weo-sortant-1'").get();
    const patientId = db.prepare('SELECT id FROM patients ORDER BY id LIMIT 1').get().id;
    db.close();
    const dbs = openTestDb(server);
    const office = dbs.prepare('SELECT default_session_duration_minutes d, invoice_show_insurance_fields s, invoice_hide_vat_mention v, invoice_number_format f FROM offices WHERE id = ?').get(officeId);
    const prefs = dbs.prepare("SELECT slot_duration_minutes s, consultation_order o, group_consultations_by_year_from g, show_weekend w, patient_remarks_display r FROM user_preference WHERE user_id = (SELECT id FROM users WHERE username = 'Dr Test')").get();
    const service = dbs.prepare("SELECT default_service s FROM users WHERE username = 'Dr Test'").get().s;
    dbs.close();
    assert.deepEqual({ ...office }, { d: 45, s: 1, v: 0, f: 'AAAAMM-XXXX : RAZ mensuelle (déconseillé)' });
    assert.deepEqual({ ...prefs }, { s: 20, o: 'Antichronologique', g: 7, w: 1, r: 'edit' });
    assert.equal(service, 'Consultation WebOsteo');
    assert.deepEqual({ ...user }, {
      letter_footer: 'Pied de page test', name_suffix_text: 'Ostéopathe D.O.', default_agenda_view: '3 jours', country: 'France', bank: 1, iban: 1
    });
    // Seul « Virement » est nouveau : chèque, CB et espèces existent déjà, les pseudo-moyens sont ignorés.
    assert.deepEqual(methods.filter((m) => /virement|gratuit|avoir/i.test(m.label)).map((m) => [m.label, m.is_active]), [['Virement', 0]]);
    assert.equal(methods.filter((m) => /ch[eè]que/i.test(m.label)).length, 1);
    assert.equal(type, 1);
    assert.deepEqual({ ...letter }, { file_name: 'Lettre test.txt', mime_type: 'text/plain', size_bytes: 7 });
    assert.match(JSON.stringify((await admin.get(`/api/patients/${patientId}`)).body), /"country":"France"/);
  });

  test('les consultations sont rattachées à l agenda, ou y reçoivent un rendez-vous', () => {
    const db = openTestDb(server);
    const rows = db.prepare(
      `SELECT a.starts_at, a.status, c.started_at AS consultation FROM appointments a
       LEFT JOIN consultations c ON c.id = a.consultation_id ORDER BY a.starts_at`
    ).all().map((r) => [r.starts_at.slice(0, 16), r.status, r.consultation?.slice(0, 16) ?? null]);
    db.close();
    assert.deepEqual(rows, [
      // Heures en UTC : WebOsteo note l'heure de Paris (09:30 en janvier = 08:30 UTC, 08:00 en mai = 06:00 UTC).
      ['2024-01-15T08:30', 'Termine', '2024-01-15T09:00'],
      ['2024-01-15T16:00', 'Confirme', null],
      ['2024-02-20T13:00', 'Termine', '2024-02-20T13:00'],
      ['2024-03-01T08:00', 'Annule', null], // supprimé dans WebOsteo
      // Créneau personnel sur la journée entière, répété jusqu'au 8 mai : un rendez-vous privé par jour.
      ['2024-05-06T06:00', 'Confirme', null], ['2024-05-07T06:00', 'Confirme', null], ['2024-05-08T06:00', 'Confirme', null]
    ]);
    const dbp = openTestDb(server);
    assert.equal(dbp.prepare('SELECT COUNT(*) n FROM appointments WHERE is_private = 1').get().n, 3);
    dbp.close();
    // Récurrences : hebdomadaire sur deux jours, une semaine sur deux, limitée par COUNT.
    assert.deepEqual(expandWeoRecurrence('2024-01-01T09:00:00.000Z', 'FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=2;COUNT=4').map((d) => d.slice(0, 10)),
      ['2024-01-01', '2024-01-03', '2024-01-15', '2024-01-17']);
    assert.deepEqual(expandWeoRecurrence('2024-01-31T09:00:00.000Z', 'FREQ=YEARLY;COUNT=2').map((d) => d.slice(0, 4)), ['2024', '2025']);
    assert.deepEqual(expandWeoRecurrence('2024-01-01T09:00:00.000Z', 'illisible'), ['2024-01-01T09:00:00.000Z']);
  });

  test('le motif d un rendez-vous créé pour une consultation est lisible', async () => {
    const reasons = (await admin.get('/api/appointments')).body.appointments.map((a) => a.reason);
    assert.ok(reasons.length > 0);
    // Un motif chiffré deux fois ressortirait en base64 (iv + tag = 28 octets au moins).
    for (const reason of reasons) assert.doesNotMatch(reason, /^[A-Za-z0-9+/]{38,}={0,2}$/);
  });

  test('un second import du même fichier ne crée aucun doublon', async () => {
    const profilesBefore = (() => {
      const db = openTestDb(server);
      const json = db.prepare('SELECT consultation_profiles_json j FROM offices WHERE id = ?').get(officeId).j;
      db.close();
      return json;
    })();
    const before = tableCounts();
    // Mode « compléter » : rien n'est effacé, chaque entité doit être reconnue comme déjà là.
    const r = await importWebosteo({ mode: 'complete' });
    assert.equal(r.status, 200);
    assert.equal(r.body.errorCount, 0, JSON.stringify(r.body.errors));
    assert.equal(r.body.updatedPatients, 0);
    const after = tableCounts();
    assert.deepEqual(after, before, 'les effectifs doivent être identiques après un second import (idempotence)');
    const db = openTestDb(server);
    assert.equal(db.prepare('SELECT consultation_profiles_json j FROM offices WHERE id = ?').get(officeId).j, profilesBefore);
    db.close();
  });

  test('une archive .bck apporte la signature du praticien et le bordereau d origine des remises', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    const zip = new JSZip();
    zip.file('webosteo.data', Buffer.from(weoBase64, 'base64'));
    zip.file('signature/tampon.png', png);
    zip.file('remises-cheques/bordereau-remise-1.pdf', Buffer.from('%PDF-1.4 bordereau de test'));
    const r = await importWebosteo({ fileName: 'backup.bck', contentBase64: (await zip.generateAsync({ type: 'nodebuffer' })).toString('base64') });
    assert.equal(r.status, 200);
    const db = openTestDb(server);
    const signature = db.prepare("SELECT signature_text s FROM users WHERE username = 'Dr Test'").get().s;
    db.close();
    assert.equal(signature, `data:image/png;base64,${png.toString('base64')}`);
    const deposits = (await admin.get(`/api/billing/deposits?type=cheque&officeId=${officeId}`)).body.deposits;
    assert.deepEqual(deposits.map((d) => d.hasSourceDocument), [true]);
    const file = await admin.get(`/api/billing/deposits/${deposits[0].id}/source-document`);
    assert.deepEqual([file.status, file.raw], [200, '%PDF-1.4 bordereau de test']);
  });

  test('un cabinet déjà peuplé refuse l import sans confirmReplace (409), sans rien effacer', async () => {
    const before = tableCounts();
    const r = await importWebosteo({ confirmReplace: undefined });
    assert.equal(r.status, 409, `attendu 409, reçu ${r.status}`);
    assert.equal(r.body.requiresConfirmation, true);
    assert.ok(r.body.existingPatients >= 1, 'le nombre de patients existants est renvoyé');
    assert.deepEqual(tableCounts(), before, 'aucune donnée ne doit être supprimée quand l import est refusé');
  });

  test('compléter depuis WebOsteo ajoute ce qui a été saisi depuis, sans rien effacer ni écraser', async () => {
    // WebOsteo a continué à servir : médecin et situation renseignés, un nouveau patient,
    // une séance et une facture réglée ; WEO-0006, impayée au premier import, a été réglée depuis.
    const drifted = buildWebosteoBase64((w) => w.exec(`
      ALTER TABLE patient ADD COLUMN medecin TEXT; ALTER TABLE patient ADD COLUMN statut_marital TEXT;
      UPDATE patient SET medecin = 'Dr Camille Martin', statut_marital = 'couple' WHERE id = 1;
      INSERT INTO patient (id, nom, prenom, date_naissance, sexe) VALUES (2, 'x', 'Lou', '20000202', 'f');
      INSERT INTO agenda (id, patient, start_rdv, libelle, statut, absent, createdby) VALUES (9, 2, '202406010900', 'NOUVEAU Lou', '', '', 'Dr Test');
      INSERT INTO consultation (id, patient, date_consult, titre, createdby) VALUES (3, 2, '202406010900', 'Première séance', 'Dr Test');
      INSERT INTO personne (id, type_entite, id_entite) VALUES (2, 'patient', 2);
      INSERT INTO facture (id, personne_client, date_facture, montant_ttc, etat_paiement, numero_formatte, id_consultation)
        VALUES (7, 2, '20240601', 55, 'payee', 'WEO-0007', 3);
    `));
    const patientId = openTestDb(server).prepare('SELECT id FROM patients ORDER BY id LIMIT 1').get().id;
    // Saisi dans OsteoSoft depuis le premier import : ne doit pas être écrasé.
    assert.ok((await admin.put(`/api/patients/${patientId}`, { insuranceNumber: 'Mutuelle saisie OsteoSoft' })).status < 300);
    // Nom de famille saisi à la main (cas d'un nom illisible) : la fiche reste reconnue par son
    // numéro WebOsteo, au lieu d'être recréée en double avec ses séances.
    assert.ok((await admin.put(`/api/patients/${patientId}`, { lastName: 'DE LA FONTAINE', firstName: 'Jean' })).status < 300);
    const dbu = new Database(server.dbPath); // écriture : simule une facture restée impayée au premier import
    const unpaid = dbu.prepare("SELECT id FROM invoices WHERE invoice_number = 'WEO-0006'").get().id;
    dbu.prepare("UPDATE invoices SET status = 'impayee' WHERE id = ?").run(unpaid);
    dbu.prepare('DELETE FROM invoice_payments WHERE invoice_id = ?').run(unpaid);
    dbu.close();
    const before = tableCounts();
    // Sans confirmReplace : le mode « compléter » n'efface rien, il n'a pas à être confirmé.
    const r = await importWebosteo({ contentBase64: drifted, confirmReplace: undefined, mode: 'complete' });
    assert.equal(r.status, 200, r.raw?.slice(0, 200));
    assert.equal(r.body.errorCount, 0, JSON.stringify(r.body.errors));
    const after = tableCounts();
    assert.equal(after.patients, before.patients + 1);
    assert.equal(after.consultations, before.consultations + 1);
    assert.equal(after.invoices, before.invoices + 1);
    // Règlements : celui de la nouvelle facture et celui, reconstitué, de WEO-0006 réglée depuis.
    assert.equal(after.invoicePayments, before.invoicePayments + 2);
    assert.deepEqual([after.accountingDeposits, after.accountingExpenses, after.serviceTypes], [before.accountingDeposits, before.accountingExpenses, before.serviceTypes]);
    assert.equal(r.body.updatedPatients, 1);

    const patient = JSON.stringify((await admin.get(`/api/patients/${patientId}`)).body);
    assert.match(patient, /"primaryDoctor":"Dr Camille Martin"/, 'champ vide rempli');
    assert.match(patient, /Situation familiale : en couple/, 'ligne ajoutée aux remarques');
    assert.match(patient, /"insuranceNumber":"Mutuelle saisie OsteoSoft"/, 'champ saisi dans OsteoSoft conservé');
    assert.match(patient, /"lastName":"DE LA FONTAINE","firstName":"Jean"/, 'nom saisi conservé');
    const db = openTestDb(server);
    assert.equal(db.prepare("SELECT status FROM invoices WHERE invoice_number = 'WEO-0006'").get().status, 'payee');
    db.close();

  });

});
