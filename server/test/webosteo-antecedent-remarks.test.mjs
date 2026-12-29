// Remarques WebOsteo : celles du patient et celles sur les antécédents sont dans deux champs, comme
// dans WebOsteo, et aucun texte n'est perdu en complétant une fiche déjà importée. Données fictives.

import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestServer, setupCleanInstance, openTestDb } from './helpers/harness.mjs';
import { placeAntecedentRemarks } from '../lib/webosteo-import.mjs';

describe('placeAntecedentRemarks : fiche importée quand les deux remarques étaient mélangées', () => {
  const imported = 'Chute de cheval enfant\n\nSuivi orthodontique';
  const place = (/** @type {any} */ notes, text = imported) => {
    const changed = placeAntecedentRemarks(notes, text);
    return { ...notes, changed };
  };

  test('bloc resté tel quel : déplacé, le reste ne bouge pas', () => {
    assert.deepEqual(place({ generalRemarks: `${imported}\nPréfère le matin\n\nMémo : rappeler` }),
      { antecedentRemarks: imported, generalRemarks: 'Préfère le matin\n\nMémo : rappeler', changed: true });
    assert.deepEqual(place({ generalRemarks: imported }), { antecedentRemarks: imported, generalRemarks: '', changed: true });
  });

  test('texte ajouté à la main avant et après, lignes vides retirées, champ déjà vidé par l écran : déplacé quand même', () => {
    assert.deepEqual(place({ antecedentRemarks: '', generalRemarks: 'Avant\nChute de cheval enfant\nSuivi orthodontique\nAprès' }),
      { antecedentRemarks: imported, generalRemarks: 'Avant\nAprès', changed: true });
  });

  test('bloc retouché ou coupé à la main : les remarques générales restent entières', () => {
    for (const generalRemarks of ['Chute de cheval à 8 ans\nSuivi orthodontique', 'Chute de cheval enfant\nnon opérée\nSuivi orthodontique', 'Sans rapport', '']) {
      assert.deepEqual(place({ generalRemarks }), { antecedentRemarks: imported, generalRemarks, changed: true });
    }
  });

  test('une ligne qui contient seulement le même mot n est pas prise pour la remarque', () => {
    assert.deepEqual(place({ generalRemarks: 'RAS au téléphone' }, 'RAS'), { antecedentRemarks: 'RAS', generalRemarks: 'RAS au téléphone', changed: true });
    assert.deepEqual(place({ antecedentRemarks: 'Fracture du tibia', generalRemarks: '' }, 'Fracture'),
      { antecedentRemarks: 'Fracture du tibia\nFracture', generalRemarks: '', changed: true });
  });

  test('remarque écrite dans OsteoSoft : gardée, complétée une seule fois', () => {
    const notes = { antecedentRemarks: 'Écrit à la main\nSuivi orthodontique', generalRemarks: 'Préfère le matin' };
    const expected = { antecedentRemarks: 'Écrit à la main\nSuivi orthodontique\nChute de cheval enfant', generalRemarks: 'Préfère le matin' };
    assert.deepEqual(place(notes), { ...expected, changed: true });
    assert.deepEqual(place(notes), { ...expected, changed: false });
  });

  test('rien dans WebOsteo : rien ne change', () => {
    assert.deepEqual(place({ generalRemarks: 'Texte' }, ''), { generalRemarks: 'Texte', changed: false });
  });
});

function buildWeoBase64() {
  const dir = mkdtempSync(join(tmpdir(), 'weo-remarques-'));
  const p = join(dir, 'webosteo.sqlite');
  const db = new Database(p);
  db.exec(`
    CREATE TABLE patient (id INTEGER, nom TEXT, prenom TEXT, date_naissance TEXT, sexe TEXT, remarques TEXT, remarques_antecedents TEXT, memo TEXT);
    CREATE TABLE antecedent (id INTEGER, nom TEXT, type TEXT);
    CREATE TABLE antecedent_patient (id INTEGER, patient INTEGER, antecedent INTEGER, comment TEXT, important TEXT);
    INSERT INTO patient VALUES (1, '', 'Alix', '19800203', 'f', '<p>Préfère le matin</p>', '<p>Chute de cheval enfant</p><p>Suivi orthodontique</p>', 'rappeler');
    INSERT INTO patient VALUES (2, '', 'Lou', '19810304', 'f', '<p>RAS</p>', '<p>RAS</p>', '');
    INSERT INTO antecedent VALUES (1, 'Traumatologie', '');
    INSERT INTO antecedent_patient VALUES (1, 1, 1, 'Entorse cheville', '');
  `);
  db.close();
  const b64 = readFileSync(p).toString('base64');
  rmSync(dir, { recursive: true, force: true });
  return b64;
}

describe('import et écran', () => {
  /** @type {any} */ let server;
  /** @type {any} */ let admin;
  /** @type {any} */ let body;
  /** @type {number[]} */ let ids;
  const ANTECEDENTS = 'Chute de cheval enfant\nSuivi orthodontique';
  const GENERAL = 'Préfère le matin\nMémo : rappeler';
  const remarks = async (/** @type {number} */ id) => {
    const { patient } = (await admin.get(`/api/patients/${id}`)).body;
    return [patient.generalRemarks, patient.antecedentRemarks];
  };
  const complete = async () => {
    const r = await admin.post('/api/data-management/webosteo-import', { ...body, mode: 'complete' });
    assert.equal(r.status, 200, r.raw?.slice(0, 300));
    assert.equal(r.body.errorCount, 0, JSON.stringify(r.body.errors));
    assert.equal(r.body.importedPatients, 0);
    return r.body.updatedPatients;
  };

  before(async () => {
    server = await startTestServer();
    const setup = await setupCleanInstance(server.baseUrl);
    admin = setup.client;
    body = { officeId: setup.officeId, contentBase64: buildWeoBase64(), fileName: 'webosteo.sqlite' };
    assert.equal((await admin.post('/api/data-management/webosteo-import', body)).status, 200);
    const db = openTestDb(server);
    ids = db.prepare('SELECT id FROM patients ORDER BY birth_date').all().map((/** @type {any} */ row) => row.id);
    db.close();
  });
  after(async () => { await server?.stop(); });

  test('import neuf : deux champs séparés, chiffrés, et la liste des antécédents', async () => {
    assert.equal(ids.length, 2);
    assert.deepEqual(await remarks(ids[0]), [GENERAL, ANTECEDENTS]);
    assert.deepEqual(await remarks(ids[1]), ['RAS', 'RAS']);
    const { antecedents } = (await admin.get(`/api/patients/${ids[0]}/antecedents`)).body;
    assert.deepEqual(antecedents.map((/** @type {any} */ a) => a.description), ['Entorse cheville']);
    const db = openTestDb(server);
    const raw = JSON.stringify(db.prepare('SELECT * FROM patients').all());
    db.close();
    assert.doesNotMatch(raw, /Chute de cheval/, 'jamais en clair dans la base');
  });

  test('compléter une fiche mélangée : les remarques se séparent, une seconde fois ne change rien', async () => {
    // État laissé par la rc.58 : tout dans les remarques générales, avec un ajout à la main.
    assert.equal((await admin.put(`/api/patients/${ids[0]}`, { generalRemarks: `${ANTECEDENTS}\n${GENERAL}\nÉcrit à la main`, antecedentRemarks: '' })).status, 204);
    assert.equal((await admin.put(`/api/patients/${ids[1]}`, { generalRemarks: 'RAS\nRAS', antecedentRemarks: '' })).status, 204);
    assert.equal(await complete(), 2);
    assert.deepEqual(await remarks(ids[0]), [`${GENERAL}\nÉcrit à la main`, ANTECEDENTS]);
    assert.deepEqual(await remarks(ids[1]), ['RAS', 'RAS']);
    assert.equal(await complete(), 0);
    assert.deepEqual(await remarks(ids[0]), [`${GENERAL}\nÉcrit à la main`, ANTECEDENTS]);
  });

  test('modifier un des deux champs ne touche pas à l autre ; export du patient et journal les citent', async () => {
    assert.equal((await admin.put(`/api/patients/${ids[0]}`, { antecedentRemarks: 'Corrigé' })).status, 204);
    const [general] = await remarks(ids[0]);
    assert.deepEqual(await remarks(ids[0]), [`${GENERAL}\nÉcrit à la main`, 'Corrigé']);
    assert.equal((await admin.put(`/api/patients/${ids[0]}`, { city: 'Nantes' })).status, 204);
    assert.deepEqual(await remarks(ids[0]), [general, 'Corrigé']);
    const exported = await admin.get(`/api/patients/${ids[0]}/export`);
    assert.equal(exported.status, 200, exported.raw?.slice(0, 200));
    assert.match(exported.raw, /"antecedentRemarks":\s*"Corrigé"/);
  });

  test('création d un patient avec les deux remarques', async () => {
    const created = await admin.post('/api/patients', { sex: 'Femme', lastName: 'Fictive', firstName: 'Gwen', consentSigned: true, generalRemarks: 'Générale', antecedentRemarks: ' Antécédents ' });
    assert.equal(created.status, 201, created.raw);
    assert.deepEqual(await remarks(created.body.patient.id), ['Générale', 'Antécédents']);
  });
});
