// Intégration Google Business Profile (server/lib/google-business.mjs + routes) contre le vrai
// serveur, branché sur un FAUX Google local (OSTEOSOFT_GOOGLE_*).

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { startTestServer, setupCleanInstance, openTestDb } from './helpers/harness.mjs';
import { openingHoursToGooglePeriods, googlePeriodsToOpeningHours } from '../lib/google-business.mjs';

const CLIENT_ID = '123456789012-abcdefghijklmnop.apps.googleusercontent.com';
const ORIGIN = 'https://osteo.exemple.fr';
const HOURS = {
  monday: [{ start: '09:00', end: '12:30' }, { start: '14:00', end: '19:00' }],
  tuesday: [], wednesday: [{ start: '08:30', end: '18:00' }], thursday: [], friday: [], saturday: [], sunday: []
};

/** @type {any} */ let server;
/** @type {any} */ let admin;
/** @type {number} */ let officeId;
/** @type {number} */ let emptyOfficeId;
/** @type {http.Server} */ let fake;
const google = { /** @type {any[]} */ calls: [], /** @type {any} */ patch: null, revoked: false, quota: false };

before(async () => {
  fake = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const url = String(req.url);
      google.calls.push({ method: req.method, url, raw, auth: req.headers.authorization });
      const json = (/** @type {number} */ status, /** @type {any} */ body) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (url === '/token') {
        const form = Object.fromEntries(new URLSearchParams(raw));
        if (form.client_secret !== 'SECRET-1') return json(401, { error: 'invalid_client' });
        if (form.grant_type === 'authorization_code') return json(200, { access_token: 'ACCESS', refresh_token: 'REFRESH-1' });
        if (google.revoked) return json(400, { error: 'invalid_grant' });
        return json(200, { access_token: 'ACCESS' });
      }
      if (google.quota) return json(429, { error: { message: 'Quota exceeded' } });
      if (url === '/accounts/accounts') return json(200, { accounts: [{ name: 'accounts/11', accountName: 'Cabinet' }] });
      if (url.startsWith('/business/accounts/11/locations?')) {
        return json(200, { locations: [{ name: 'locations/777', title: 'Cabinet d\'ostéopathie', storefrontAddress: { addressLines: ['1 rue des Lilas'], postalCode: '35000', locality: 'Rennes' } }] });
      }
      if (url.startsWith('/business/locations/777?readMask=') && req.method === 'GET') {
        // Google omet les zéros : 09:00 arrive sans « minutes ».
        return json(200, { title: 'Cabinet', regularHours: { periods: [{ openDay: 'MONDAY', openTime: { hours: 9 }, closeDay: 'MONDAY', closeTime: { hours: 18 } }] } });
      }
      if (url === '/business/locations/777?updateMask=regularHours' && req.method === 'PATCH') {
        google.patch = JSON.parse(raw);
        return json(200, {});
      }
      return json(404, { error: { message: 'inconnu' } });
    });
  });
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', () => resolve(undefined)));
  const base = `http://127.0.0.1:${/** @type {any} */ (fake.address()).port}`;

  server = await startTestServer({ env: {
    OSTEOSOFT_GOOGLE_AUTH_URL: `${base}/auth`, OSTEOSOFT_GOOGLE_TOKEN_URL: `${base}/token`,
    OSTEOSOFT_GOOGLE_ACCOUNTS_API: `${base}/accounts`, OSTEOSOFT_GOOGLE_BUSINESS_API: `${base}/business`
  } });
  admin = (await setupCleanInstance(server.baseUrl)).client;
  const offices = await admin.get('/api/offices');
  emptyOfficeId = (offices.body?.offices ?? offices.body)[0].id;
  const created = await admin.post('/api/offices', { name: 'Cabinet avec horaires', openingHours: HOURS });
  assert.ok([200, 201].includes(created.status), created.raw?.slice(0, 300));
  officeId = created.body?.office?.id ?? created.body?.officeId ?? created.body?.id;
  assert.ok(Number.isInteger(officeId), created.raw?.slice(0, 300));
});
after(async () => { await server?.stop(); fake?.close(); });

/** Connecte un cabinet : réglages, adresse d'autorisation, puis retour de Google. @param {number} id */
async function connect(id) {
  const saved = await admin.put('/api/integrations/google-business/settings', { officeId: id, clientId: CLIENT_ID, clientSecret: 'SECRET-1' });
  assert.equal(saved.status, 200, saved.raw);
  const authorize = await admin.post('/api/integrations/google-business/authorize', { officeId: id, origin: ORIGIN });
  assert.equal(authorize.status, 200, authorize.raw);
  const url = new URL(authorize.body.url);
  await admin.get(`/api/integrations/google-business/callback?code=CODE&state=${url.searchParams.get('state')}`);
  return url;
}

describe('Conversion des horaires', () => {
  test('OsteoSoft vers Google : une période par plage, jours fermés absents', () => {
    assert.deepEqual(openingHoursToGooglePeriods(HOURS), [
      { openDay: 'MONDAY', openTime: { hours: 9, minutes: 0 }, closeDay: 'MONDAY', closeTime: { hours: 12, minutes: 30 } },
      { openDay: 'MONDAY', openTime: { hours: 14, minutes: 0 }, closeDay: 'MONDAY', closeTime: { hours: 19, minutes: 0 } },
      { openDay: 'WEDNESDAY', openTime: { hours: 8, minutes: 30 }, closeDay: 'WEDNESDAY', closeTime: { hours: 18, minutes: 0 } }
    ]);
  });

  test('Google vers OsteoSoft : aller-retour, zéros omis et fermeture le lendemain', () => {
    assert.deepEqual(googlePeriodsToOpeningHours(openingHoursToGooglePeriods(HOURS)), HOURS);
    const hours = googlePeriodsToOpeningHours([
      { openDay: 'FRIDAY', openTime: { hours: 20 }, closeDay: 'SATURDAY', closeTime: { hours: 2 } },
      { openDay: 'FRIDAY', openTime: {}, closeDay: 'FRIDAY', closeTime: { hours: 12 } }
    ]);
    assert.deepEqual(hours.friday, [{ start: '00:00', end: '12:00' }, { start: '20:00', end: '24:00' }]);
    assert.deepEqual(googlePeriodsToOpeningHours(undefined).monday, []);
  });
});

describe('Routes Google Business', () => {
  test('réglages : identifiant vérifié, secret jamais renvoyé et chiffré au repos', async () => {
    const bad = await admin.put('/api/integrations/google-business/settings', { officeId, clientId: 'pas-un-client', clientSecret: 'x' });
    assert.equal(bad.status, 400, bad.raw);
    const noSecret = await admin.put('/api/integrations/google-business/settings', { officeId, clientId: CLIENT_ID, clientSecret: '' });
    assert.equal(noSecret.status, 400, noSecret.raw);
    const saved = await admin.put('/api/integrations/google-business/settings', { officeId, clientId: CLIENT_ID, clientSecret: 'SECRET-1' });
    assert.deepEqual(saved.body, { clientId: CLIENT_ID, connected: false, location: null, lastPublishedAt: null });
    const db = openTestDb(server);
    const row = db.prepare('SELECT client_secret_cipher FROM google_business_connections WHERE office_id = ?').get(officeId);
    db.close();
    assert.ok(row.client_secret_cipher && !String(row.client_secret_cipher).includes('SECRET'));
  });

  test('avant connexion : rien ne part vers Google', async () => {
    const before = google.calls.length;
    const locations = await admin.get(`/api/integrations/google-business/locations?officeId=${officeId}`);
    assert.equal(locations.body.code, 'not_connected');
    const publish = await admin.post('/api/integrations/google-business/hours/publish', { officeId });
    assert.equal(publish.status, 409, publish.raw);
    const http = await admin.post('/api/integrations/google-business/authorize', { officeId, origin: 'http://192.168.1.20:3000' });
    assert.equal(http.body.code, 'https_required');
    assert.equal(google.calls.length, before);
  });

  test('connexion, choix de la fiche, aperçu puis publication des horaires', async () => {
    const url = await connect(officeId);
    assert.equal(url.searchParams.get('redirect_uri'), `${ORIGIN}/api/integrations/google-business/callback`);
    assert.equal(url.searchParams.get('scope'), 'https://www.googleapis.com/auth/business.manage');
    assert.equal(url.searchParams.get('access_type'), 'offline');

    // Un « state » déjà utilisé ne reconnecte rien.
    await admin.get(`/api/integrations/google-business/callback?code=CODE&state=${url.searchParams.get('state')}`);
    assert.equal(google.calls.filter((c) => c.url === '/token' && c.raw.includes('authorization_code')).length, 1);

    const locations = await admin.get(`/api/integrations/google-business/locations?officeId=${officeId}`);
    assert.deepEqual(locations.body.locations, [{ name: 'locations/777', title: 'Cabinet d\'ostéopathie', address: '1 rue des Lilas, 35000 Rennes' }]);

    const other = await admin.put('/api/integrations/google-business/location', { officeId, locationName: 'locations/999' });
    assert.equal(other.body.code, 'unknown_location');
    const chosen = await admin.put('/api/integrations/google-business/location', { officeId, locationName: 'locations/777' });
    assert.equal(chosen.body.location.title, 'Cabinet d\'ostéopathie');

    const preview = await admin.get(`/api/integrations/google-business/hours?officeId=${officeId}`);
    assert.deepEqual(preview.body.published.monday, [{ start: '09:00', end: '18:00' }]);
    assert.deepEqual(preview.body.office, HOURS);
    assert.equal(google.patch, null, 'l\'aperçu ne modifie rien');

    const published = await admin.post('/api/integrations/google-business/hours/publish', { officeId });
    assert.equal(published.status, 200, published.raw);
    assert.ok(published.body.lastPublishedAt);
    assert.deepEqual(google.patch, { regularHours: { periods: openingHoursToGooglePeriods(HOURS) } });
    assert.equal(google.calls.at(-1).auth, 'Bearer ACCESS');
    assert.ok(!JSON.stringify(published.body).includes('REFRESH'));
  });

  test('un cabinet sans horaires ne vide pas la fiche Google', async () => {
    await connect(emptyOfficeId);
    await admin.put('/api/integrations/google-business/location', { officeId: emptyOfficeId, locationName: 'locations/777' });
    google.patch = null;
    const r = await admin.post('/api/integrations/google-business/hours/publish', { officeId: emptyOfficeId });
    assert.equal(r.status, 400, r.raw);
    assert.equal(r.body.code, 'no_hours');
    assert.equal(google.patch, null);
  });

  test('projet Google non approuvé (quota à zéro) : message explicite', async () => {
    google.quota = true;
    const r = await admin.get(`/api/integrations/google-business/locations?officeId=${officeId}`);
    google.quota = false;
    assert.equal(r.status, 502);
    assert.equal(r.body.code, 'quota');
  });

  test('accès révoqué chez Google : le cabinet est déconnecté', async () => {
    google.revoked = true;
    const r = await admin.post('/api/integrations/google-business/hours/publish', { officeId });
    google.revoked = false;
    assert.equal(r.body.code, 'reconnect');
    const state = await admin.get(`/api/integrations/google-business?officeId=${officeId}`);
    assert.equal(state.body.connected, false);
    assert.equal(state.body.location, null);
  });
});
