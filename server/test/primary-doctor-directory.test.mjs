import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createPrimaryDoctorDirectory, doctorNameKey } from '../lib/primary-doctor-directory.mjs';

function setup() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE directory_contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, office_id INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'person',
      first_name TEXT NOT NULL DEFAULT '', last_name TEXT NOT NULL DEFAULT '', organization TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT '', is_active INTEGER NOT NULL DEFAULT 1, created_by INTEGER, updated_by INTEGER,
      email TEXT NOT NULL DEFAULT '', mobile_phone TEXT NOT NULL DEFAULT '', landline_phone TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '',
      address_line1 TEXT NOT NULL DEFAULT '', address_line2 TEXT NOT NULL DEFAULT '', postal_code TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '');
    CREATE TABLE patients (id INTEGER PRIMARY KEY, office_id INTEGER, cipher_medical_notes TEXT, is_deleted INTEGER NOT NULL DEFAULT 0);
  `);
  const audit = [];
  const directory = createPrimaryDoctorDirectory(db, { writeAuditLog: (...args) => audit.push(args) });
  return { db, audit, directory };
}

test('doctorNameKey ignore titre, accents, casse et ordre des mots', () => {
  assert.equal(doctorNameKey('Dr. Jérôme Dupont'), doctorNameKey('DUPONT jerome'));
  assert.equal(doctorNameKey('Docteur Martin'), 'martin');
  assert.equal(doctorNameKey('Prost'), 'prost');
  assert.equal(doctorNameKey('  '), '');
});

test('ajoute un médecin absent du carnet, une seule fois par cabinet', () => {
  const { db, audit, directory } = setup();
  db.prepare("INSERT INTO directory_contacts (office_id, first_name, last_name, is_active) VALUES (1, 'Claire', 'Perrin', 0)").run();

  assert.equal(directory.addPrimaryDoctorToDirectory('Dr Claire Perrin', 1, 7), null, 'contact archivé déjà connu');
  const id = directory.addPrimaryDoctorToDirectory('Dr Paul Lemoine', 1, 7);
  assert.ok(id);
  assert.equal(directory.addPrimaryDoctorToDirectory('LEMOINE Paul', 1, 7), null);
  assert.ok(directory.addPrimaryDoctorToDirectory('Dr Paul Lemoine', 2, 7), 'autre cabinet');
  assert.equal(directory.addPrimaryDoctorToDirectory('', 1, 7), null);
  assert.equal(directory.addPrimaryDoctorToDirectory('Dr X', null, 7), null);

  const row = db.prepare('SELECT * FROM directory_contacts WHERE id = ?').get(id);
  assert.equal(row.last_name, 'Paul Lemoine');
  assert.equal(row.role, 'Médecin traitant');
  assert.equal(row.created_by, 7);
  assert.equal(audit.length, 2);
});

test('reprise des médecins traitants des patients existants', () => {
  const { db, directory } = setup();
  const insert = db.prepare('INSERT INTO patients (office_id, cipher_medical_notes, is_deleted) VALUES (?, ?, ?)');
  insert.run(1, JSON.stringify({ primaryDoctor: 'Dr Perrin' }), 0);
  insert.run(1, JSON.stringify({ primaryDoctor: 'perrin' }), 0);
  insert.run(1, JSON.stringify({ primaryDoctor: 'Dr Supprimé' }), 1);
  insert.run(1, 'illisible', 0);
  insert.run(null, JSON.stringify({ primaryDoctor: 'Dr Sans Cabinet' }), 0);

  assert.equal(directory.addAllPrimaryDoctorsToDirectory((cipher) => cipher), 1);
  assert.deepEqual(db.prepare('SELECT last_name FROM directory_contacts').all(), [{ last_name: 'Perrin' }]);
});

test('retrouve la fiche du médecin traitant dans le carnet, contact actif d abord', () => {
  const { db, directory } = setup();
  const insert = db.prepare('INSERT INTO directory_contacts (office_id, first_name, last_name, is_active, email, mobile_phone, city) VALUES (?, ?, ?, ?, ?, ?, ?)');
  insert.run(1, 'Camille', 'Martin', 0, 'ancien@exemple.test', '', '');
  insert.run(1, 'Camille', 'Martin', 1, 'camille.martin@exemple.test', '06 00 00 00 00', 'Lyon');
  insert.run(2, 'Camille', 'Martin', 1, 'autre-cabinet@exemple.test', '', '');

  const contact = directory.findPrimaryDoctorContact('Dr Camille MARTIN', 1);
  assert.deepEqual([contact.fullName, contact.email, contact.mobilePhone, contact.city], ['Martin Camille', 'camille.martin@exemple.test', '06 00 00 00 00', 'Lyon']);
  assert.equal(directory.findPrimaryDoctorContact('Dr Inconnu', 1), null);
  assert.equal(directory.findPrimaryDoctorContact('', 1), null);
});

test('doublon sans coordonnées : la fiche joignable est choisie, même créée après', () => {
  const { db, directory } = setup();
  const insert = db.prepare('INSERT INTO directory_contacts (office_id, first_name, last_name, mobile_phone) VALUES (1, ?, ?, ?)');
  insert.run('', 'Camille Martin', '');
  insert.run('Camille', 'MARTIN', '06 00 00 00 00');
  assert.equal(directory.findPrimaryDoctorContact('Dr Camille Martin', 1).mobilePhone, '06 00 00 00 00');
});
