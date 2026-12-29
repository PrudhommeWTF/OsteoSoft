// « Schéma dysfonctionnel » : champ de texte à part, distinct du schéma corporel. Jusqu'à la rc.59, l'import
// WebOsteo le rangeait dans le schéma corporel : aucun texte ne doit être perdu ni doublé. Données fictives.

import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestServer, setupCleanInstance, openTestDb } from './helpers/harness.mjs';
import { placeDysfunctionText } from '../lib/patients.mjs';

const TEXT = '<p>Sacrum en torsion, <b>compensation</b> C2</p>';
const ZONES = { v: 2, model: 'adulte', zones: { lombaires: 3 } };
const DRAWING = JSON.stringify({ v: 1, bg: 'adulte', drawing: 'data:image/png;base64,AAAA' });

describe('placeDysfunctionText', () => {
  const place = (/** @type {string} */ schemaHtml, dysfunctionHtml = '') => {
    const placed = placeDysfunctionText({ schemaHtml, dysfunctionHtml });
    assert.deepEqual(placeDysfunctionText(placed), placed, 'une seconde lecture ne change rien');
    return [placed.schemaHtml, placed.dysfunctionHtml];
  };

  test('texte importé : déplacé, y compris sous des zones cliquées ensuite', () => {
    assert.deepEqual(place(TEXT), ['', TEXT]);
    assert.deepEqual(place('Texte sans balise'), ['', 'Texte sans balise']);
    assert.deepEqual(place('{note entre accolades}'), ['', '{note entre accolades}']);
    assert.deepEqual(place(JSON.stringify({ ...ZONES, previous: TEXT })), [JSON.stringify(ZONES), TEXT]);
  });

  test('dessins, images et contenu inconnu : jamais touchés', () => {
    for (const schema of [DRAWING, JSON.stringify({ ...ZONES, previous: DRAWING }), JSON.stringify(ZONES), '{"objets":[1]}', '<p>Vu</p><img src="x.png">', 'data:image/png;base64,AAAA', '']) {
      assert.deepEqual(place(schema, 'Saisi'), [schema, 'Saisi']);
    }
  });

  test('texte des deux côtés : gardés tous les deux, sans doublon', () => {
    assert.deepEqual(place(TEXT, 'Écrit à la main'), ['', `Écrit à la main<br>${TEXT}`]);
    assert.deepEqual(place(TEXT, `${TEXT}<p>Suite</p>`), ['', `${TEXT}<p>Suite</p>`]);
    assert.deepEqual(place('<p><br></p>', ''), ['', '']);
  });
});

function buildWeoBase64() {
  const dir = mkdtempSync(join(tmpdir(), 'weo-schema-'));
  const p = join(dir, 'webosteo.sqlite');
  const db = new Database(p);
  db.exec(`
    CREATE TABLE patient (id INTEGER, nom TEXT, prenom TEXT, date_naissance TEXT, sexe TEXT);
    CREATE TABLE consultation (id INTEGER, patient INTEGER, date_consult TEXT, titre TEXT, tests TEXT, schemadysfonctionnel TEXT, traitement TEXT, createdby TEXT);
    INSERT INTO patient VALUES (1, 'Fictive', 'Alix', '19800203', 'f');
  `);
  db.prepare('INSERT INTO consultation VALUES (1, 1, ?, ?, ?, ?, ?, ?)').run('202401151000', 'Séance', '<p>Tests</p>', TEXT, '<p>Traitement</p>', 'Dr Test');
  db.close();
  const b64 = readFileSync(p).toString('base64');
  rmSync(dir, { recursive: true, force: true });
  return b64;
}

describe('import, enregistrement et exports', () => {
  /** @type {any} */ let server;
  /** @type {any} */ let admin;
  /** @type {any} */ let body;
  let patientId = 0;
  let id = 0;
  const list = async () => (await admin.get(`/api/patients/${patientId}/consultations`)).body.consultations;
  const read = async () => (await list()).find((/** @type {any} */ c) => c.id === id);
  const patch = async (/** @type {any} */ changes) => {
    const r = await admin.patch(`/api/consultations/${id}`, { startedAt: '2024-01-15T09:00:00.000Z', practitioner: 'Dr Test', title: 'Séance', testsHtml: '<p>Tests</p>', ...changes });
    assert.equal(r.status, 200, r.raw);
    return r.body.consultation;
  };
  const importWeo = async (mode = 'initial') => {
    const r = await admin.post('/api/data-management/webosteo-import', mode === 'complete' ? { ...body, mode } : body);
    assert.equal(r.status, 200, r.raw?.slice(0, 300));
    assert.equal(r.body.errorCount, 0, JSON.stringify(r.body.errors));
  };
  /** Remet la ligne comme la rc.59 l'écrivait (chiffrement compris). */
  const asRc59 = () => {
    const db = new Database(server.dbPath);
    db.prepare("DELETE FROM consultation_sections WHERE consultation_id = ? AND section_key = 'schemaHtml'").run(id);
    const moved = db.prepare("UPDATE consultation_sections SET section_key = 'schemaHtml' WHERE consultation_id = ? AND section_key = 'dysfunctionHtml'").run(id);
    db.close();
    assert.equal(moved.changes, 1);
  };

  before(async () => {
    server = await startTestServer();
    const setup = await setupCleanInstance(server.baseUrl);
    admin = setup.client;
    body = { officeId: setup.officeId, contentBase64: buildWeoBase64(), fileName: 'webosteo.sqlite' };
    await importWeo();
    const db = openTestDb(server);
    const row = /** @type {any} */ (db.prepare('SELECT id, patient_id FROM consultations').get());
    db.close();
    id = row.id;
    patientId = row.patient_id;
  });
  after(async () => { await server?.stop(); });

  test('import neuf : dans son champ, chiffré, schéma corporel vide', async () => {
    const c = await read();
    assert.deepEqual([c.dysfunctionHtml, c.schemaHtml, c.testsHtml, c.treatmentsHtml], [TEXT, '', '<p>Tests</p>', '<p>Traitement</p>']);
    const db = openTestDb(server);
    const raw = JSON.stringify(db.prepare('SELECT * FROM consultation_sections').all());
    db.close();
    assert.match(raw, /dysfunctionHtml/);
    assert.doesNotMatch(raw, /Sacrum/);
  });

  test('consultation importée avant : texte à sa place, « Compléter » deux fois ne perd ni ne double rien', async () => {
    asRc59();
    assert.equal((await read()).dysfunctionHtml, TEXT);
    await importWeo('complete');
    await importWeo('complete');
    const all = await list();
    assert.equal(all.length, 1);
    assert.deepEqual([all[0].dysfunctionHtml, all[0].schemaHtml], [TEXT, '']);
  });

  test('écran resté ouvert pendant la mise à jour (ancien envoi, sans le champ) : texte gardé', async () => {
    // « Compléter » n'a pas réécrit la consultation : la ligne est encore celle de la rc.59.
    assert.equal((await patch({ schemaHtml: TEXT })).dysfunctionHtml, TEXT);
    assert.equal((await patch({ schemaHtml: '' })).dysfunctionHtml, TEXT);
    const withZones = await patch({ schemaHtml: JSON.stringify({ ...ZONES, previous: TEXT }) });
    assert.equal(withZones.dysfunctionHtml, TEXT);
    const c = await read();
    assert.deepEqual([c.dysfunctionHtml, c.schemaHtml], [TEXT, JSON.stringify(ZONES)]);
  });

  test('modifier, puis vider le champ : respecté, le schéma corporel ne bouge pas', async () => {
    const schemaHtml = JSON.stringify(ZONES);
    await patch({ dysfunctionHtml: '<p>Corrigé</p>', schemaHtml });
    assert.deepEqual([(await read()).dysfunctionHtml, (await read()).schemaHtml], ['<p>Corrigé</p>', schemaHtml]);
    const exported = await admin.get(`/api/patients/${patientId}/export`);
    assert.match(exported.raw, /"dysfunction":\s*"<p>Corrigé<\/p>"/);
    await patch({ dysfunctionHtml: '', schemaHtml });
    assert.deepEqual([(await read()).dysfunctionHtml, (await read()).schemaHtml], ['', schemaHtml]);
  });

  test('nouvelle consultation et brouillon', async () => {
    const payload = { startedAt: '2026-05-04T09:00:00.000Z', practitioner: 'Dr Test', dysfunctionHtml: TEXT };
    const draftUrl = `/api/patients/${patientId}/consultation-drafts/new-consultation`;
    assert.ok((await admin.put(draftUrl, { step: 1, payload })).status < 300);
    assert.ok((await admin.get(draftUrl)).raw.includes('Sacrum en torsion'));
    const created = await admin.post(`/api/patients/${patientId}/consultations`, payload);
    assert.equal(created.status, 201, created.raw);
    assert.equal((await list()).find((/** @type {any} */ c) => c.id === created.body.consultation.id).dysfunctionHtml, TEXT);
  });
});
