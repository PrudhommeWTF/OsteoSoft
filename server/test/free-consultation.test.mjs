// Pourquoi une consultation est gratuite : motif et commentaire chiffrés, gardés par la sauvegarde,
// absents du journal et de la comptabilité. Données fictives.

import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, setupCleanInstance, openTestDb } from './helpers/harness.mjs';

const COMMENT = 'Douleur thoracique fictive, adressé au 15';

describe('consultation gratuite : motif et commentaire', () => {
  /** @type {any} */ let server;
  /** @type {any} */ let admin;
  let patientId = 0;
  let id = 0;
  const create = async (/** @type {any} */ extra = {}) => {
    const r = await admin.post(`/api/patients/${patientId}/consultations`, { startedAt: '2026-03-02T09:00:00.000Z', title: 'Séance', ...extra });
    assert.equal(r.status, 201, r.raw);
    return r.body.consultation.id;
  };
  const read = async (consultationId = id) => {
    const r = await admin.get(`/api/patients/${patientId}/consultations`);
    const { notBillable, freeReason, freeComment } = r.body.consultations.find((/** @type {any} */ c) => c.id === consultationId);
    return [notBillable, freeReason, freeComment];
  };
  const put = async (/** @type {any} */ body) => (await admin.put(`/api/consultations/${id}/billable`, body)).status;

  before(async () => {
    server = await startTestServer();
    admin = (await setupCleanInstance(server.baseUrl)).client;
    const r = await admin.post('/api/patients', { sex: 'Femme', lastName: 'Fictive', firstName: 'Alix', consentSigned: true });
    assert.equal(r.status, 201, r.raw);
    patientId = r.body.patient.id;
    id = await create();
  });
  after(async () => { await server?.stop(); });

  test('facultatif, relu, et gardé quand un ancien écran ne l envoie pas', async () => {
    assert.deepEqual(await read(), [false, '', '']);
    assert.equal(await put({ notBillable: true }), 200);
    assert.deepEqual(await read(), [true, '', '']);
    assert.equal(await put({ notBillable: true, freeReason: 'urgences', freeComment: COMMENT }), 200);
    assert.equal(await put({ notBillable: true }), 200);
    assert.deepEqual(await read(), [true, 'urgences', COMMENT]);
    assert.equal(await put({ notBillable: true, freeReason: 'inconnu' }), 400);
    assert.equal(await put({ notBillable: true, freeComment: 'x'.repeat(1001) }), 400);
  });

  test('chiffré en base, absent du journal et de la comptabilité, présent dans l export du patient', async () => {
    const db = openTestDb(server);
    const row = JSON.stringify(db.prepare('SELECT * FROM consultations').all());
    const logs = JSON.stringify(db.prepare('SELECT * FROM audit_logs').all());
    db.close();
    assert.doesNotMatch(row, /urgences|thoracique/);
    assert.match(logs, /UPDATE_CONSULTATION_BILLABLE/);
    assert.doesNotMatch(logs, /urgences|thoracique/);
    const operations = await admin.get('/api/billing/operations');
    assert.equal(operations.status, 200, operations.raw);
    assert.doesNotMatch(operations.raw, /urgences|thoracique/);
    assert.match((await admin.get(`/api/patients/${patientId}/export`)).raw, /thoracique/);
  });

  test('remise à facturer : la note est effacée', async () => {
    assert.equal(await put({ notBillable: false }), 200);
    assert.deepEqual(await read(), [false, '', '']);
  });

  test('choisie avant le premier enregistrement : brouillon, puis création', async () => {
    const free = { notBillable: true, freeReason: 'sav', freeComment: 'Revu sous 8 jours' };
    const url = `/api/patients/${patientId}/consultation-drafts/new-consultation`;
    assert.equal((await admin.put(url, { step: 1, payload: { startedAt: '2026-03-09T09:00:00.000Z', ...free } })).status, 204);
    const { payload } = (await admin.get(url)).body.draft;
    assert.deepEqual([payload.notBillable, payload.freeReason, payload.freeComment], [true, 'sav', free.freeComment]);
    assert.deepEqual(await read(await create(free)), [true, 'sav', free.freeComment]);
  });
});
