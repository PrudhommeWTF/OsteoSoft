// Import WebOsteo : deux patients distincts au même prénom, à la même date de naissance
// (l'import Excel de WebOsteo met souvent une date factice) et au nom illisible ne sont jamais
// fusionnés. Données entièrement fictives.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestServer, setupCleanInstance, openTestDb } from './helpers/harness.mjs';

let server;
let admin;
let officeId;

function buildBase64() {
  const dir = mkdtempSync(join(tmpdir(), 'weo-homonymes-'));
  const db = new Database(join(dir, 'webosteo.sqlite'));
  db.exec(`
    CREATE TABLE patient (id TEXT, nom TEXT, prenom TEXT, date_naissance TEXT, sexe TEXT);
    CREATE TABLE consultation (id TEXT, patient TEXT, date_consult TEXT, titre TEXT, createdby TEXT);
    INSERT INTO patient VALUES ('A', 'illisible-a', 'Lou', '19990716', 'f'), ('B', 'illisible-b', 'lou', '19990716', 'f');
    INSERT INTO consultation VALUES ('1', 'A', '201609071000', 'Séance A', 'Dr Test'), ('2', 'B', '201306191100', 'Séance B', 'Dr Test');
  `);
  db.close();
  const base64 = readFileSync(join(dir, 'webosteo.sqlite')).toString('base64');
  rmSync(dir, { recursive: true, force: true });
  return base64;
}

before(async () => {
  server = await startTestServer();
  ({ client: admin, officeId } = await setupCleanInstance(server.baseUrl));
});
after(async () => { await server?.stop(); });

test('deux homonymes WebOsteo gardent chacun leur fiche et leurs séances, aux bonnes heures', async () => {
  const contentBase64 = buildBase64();
  for (const mode of ['replace', 'complete']) { // le second passage ne doit rien fusionner ni doubler
    const r = await admin.post('/api/data-management/webosteo-import', { officeId, contentBase64, fileName: 'webosteo.sqlite', confirmReplace: true, mode });
    assert.equal(r.status, 200, r.raw?.slice(0, 200));
  }
  const db = openTestDb(server);
  const rows = db.prepare(
    `SELECT p.id, COUNT(c.id) AS n, MIN(c.started_at) AS at FROM patients p
     LEFT JOIN consultations c ON c.patient_id = p.id WHERE p.is_deleted = 0 GROUP BY p.id ORDER BY at`
  ).all();
  db.close();
  assert.deepEqual(rows.map((r) => [r.n, r.at]), [
    [1, '2013-06-19T09:00:00.000Z'], // 11:00 à Paris (été)
    [1, '2016-09-07T08:00:00.000Z'] // 10:00 à Paris (été)
  ]);
});
