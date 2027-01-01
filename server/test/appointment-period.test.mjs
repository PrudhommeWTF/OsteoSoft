// Accueil et agenda : seuls les rendez-vous de la période demandée sont envoyés ; les chiffres et la
// mention « nouveau patient » restent calculés sur tout ce qu'il faut. Données fictives.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, setupCleanInstance } from './helpers/harness.mjs';

const DAY = 24 * 60 * 60 * 1000;
// Jour à l'heure de Paris, comme le serveur : entre minuit et 1 h ou 2 h, le jour UTC est encore la veille.
const PARIS_DAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris' });
const day = (offset) => PARIS_DAY.format(new Date(Date.now() + offset * DAY));

test('rendez-vous : période demandée seulement, chiffres inchangés', async () => {
  const server = await startTestServer();
  try {
    const { client, officeId } = await setupCleanInstance(server.baseUrl);
    const patientId = (await client.post('/api/patients', { sex: 'Femme', lastName: 'Periode', firstName: 'Anne', consentSigned: true })).body.patient.id;
    const add = async (offset, hour = '10') => {
      const r = await client.post('/api/appointments', { patientId, officeId, startsAt: `${day(offset)}T${hour}:00:00.000Z`, status: 'A confirmer', reason: '' });
      assert.equal(r.status, 201, r.raw);
      return r.body.appointment?.id ?? r.body.id;
    };
    const old = await add(-400);
    const recent = await add(-10);
    const today = await add(0, '12');
    const next = await add(40);

    const events = async (query) => {
      const r = await client.get(`/api/dashboard?officeId=${officeId}${query}`);
      assert.equal(r.status, 200, r.raw);
      return r.body.events;
    };
    const ids = (rows) => rows.map((row) => row.id);
    assert.deepEqual(ids(await events('')), [old, recent, today, next], 'sans période : tout, comme avant');
    assert.deepEqual(ids(await events(`&from=${day(-31)}`)), [recent, today, next]);
    assert.deepEqual(ids(await events(`&from=${day(-405)}&to=${day(-395)}`)), [old]);
    assert.deepEqual(ids(await events(`&from=${day(40)}&to=${day(40)}`)), [next], 'bornes comprises');
    assert.deepEqual((await events(`&from=${day(-31)}`)).map((row) => row.isNewPatient), [false, false, false], 'premier rendez-vous hors période : pas un nouveau patient');
    assert.deepEqual((await events('')).map((row) => row.isNewPatient), [true, false, false, false]);

    const all = (await client.get(`/api/appointments?officeId=${officeId}`)).body;
    const one = (await client.get(`/api/appointments?officeId=${officeId}&from=${day(40)}&to=${day(40)}`)).body;
    assert.deepEqual(ids(all.appointments), [old, recent, today, next]);
    assert.deepEqual(ids(one.appointments), [next]);
    assert.equal(all.stats.consultationsToday, 1);
    assert.deepEqual(one.stats, all.stats, 'chiffres du jour et du mois identiques');

    for (const route of ['dashboard', 'appointments']) {
      assert.equal((await client.get(`/api/${route}?from=hier`)).status, 400);
      assert.equal((await client.get(`/api/${route}?from=2026-13-45`)).status, 400);
    }
  } finally {
    await server.stop();
  }
});
