// RGPD : les listes de dossiers échus et de consentements périmés ne montrent que les patients des
// cabinets de la personne, et l'anonymisation (irréversible) d'un dossier du cabinet B est refusée
// depuis le cabinet A. Un compte sans cabinet ne voit et n'anonymise rien.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

const RIGHTS = ['manage-data-rgpd', 'read-patient-record', 'create-patient-record'];

test('RGPD : dossiers du cabinet B ni listés ni anonymisables depuis A ou sans cabinet', async () => {
  const server = await startTestServer();
  try {
    const { a, b, orphan } = await twoOffices(server, RIGHTS);
    const created = await b.post('/api/patients', { sex: 'Femme', lastName: 'Echue', firstName: 'Berthe', consentSigned: true });
    assert.equal(created.status, 201, created.raw);
    const patientB = created.body.patient?.id ?? created.body.id;
    const db = new Database(server.dbPath);
    try {
      db.prepare("UPDATE patients SET retention_until = '2000-01-01', consent_form_version = 'v0' WHERE id = ?").run(patientB);
    } finally {
      db.close();
    }

    const ids = async (client) => {
      const retention = (await client.get('/api/data-management/retention-status')).body;
      const consent = (await client.get('/api/data-management/consent-status')).body;
      return [...retention.expiringSoon, ...retention.eligibleForAnonymization, ...consent.outdated].map((row) => row.id);
    };

    // Contrôle : le cabinet B voit son dossier échu, au consentement périmé.
    assert.deepEqual(await ids(b), [patientB, patientB, patientB]);

    for (const [who, client] of [['A', a], ['sans cabinet', orphan]]) {
      assert.deepEqual(await ids(client), [], `listes (${who})`);
      const refused = await client.post('/api/data-management/anonymize-expired', { patientIds: [patientB] });
      assert.equal(refused.status, 403, `anonymisation (${who})`);
    }
    assert.equal((await b.get(`/api/patients/${patientB}`)).status, 200, 'le dossier est intact');
  } finally {
    await server.stop();
  }
});
