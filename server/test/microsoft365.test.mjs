// Intégration Microsoft 365 (server/lib/microsoft365.mjs + routes) contre le vrai serveur,
// branché sur un FAUX Microsoft local (OSTEOSOFT_MS_LOGIN_API / OSTEOSOFT_MS_GRAPH_API).

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { startTestServer, setupCleanInstance, openTestDb } from './helpers/harness.mjs';
import { normalizeTenantId, normalizeClientId, normalizeRedirectOrigin } from '../lib/microsoft365.mjs';

const CLIENT_ID = '11111111-2222-3333-4444-555555555555';
const PDF = Buffer.from('%PDF-1.4 facture').toString('base64');

/** @type {any} */ let server;
/** @type {any} */ let admin;
/** @type {number} */ let officeId;
/** @type {number} */ let patientId;
/** @type {http.Server} */ let fake;
/** Ce que le faux Microsoft a reçu et ce qu'il doit répondre. */
const ms = { /** @type {any[]} */ calls: [], authorized: false, /** @type {any} */ lastMail: null, lastAuth: '', refreshCount: 0 };

before(async () => {
  fake = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const form = Object.fromEntries(new URLSearchParams(raw));
      ms.calls.push({ url: req.url, form });
      const json = (/** @type {number} */ status, /** @type {any} */ body) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(body === undefined ? '' : JSON.stringify(body));
      };
      if (req.url?.endsWith('/oauth2/v2.0/devicecode')) {
        return json(200, { device_code: 'DEV', user_code: 'ABCD-1234', verification_uri: 'https://microsoft.com/devicelogin', expires_in: 900, interval: 5 });
      }
      if (req.url?.endsWith('/oauth2/v2.0/token')) {
        if (form.grant_type === 'refresh_token') {
          ms.refreshCount += 1;
          if (form.refresh_token === 'REVOQUE') return json(400, { error: 'invalid_grant' });
          return json(200, { access_token: 'ACCESS-2', refresh_token: `REFRESH-${ms.refreshCount + 1}` });
        }
        if (!ms.authorized) return json(400, { error: 'authorization_pending' });
        return json(200, { access_token: 'ACCESS-1', refresh_token: 'REFRESH-1' });
      }
      if (req.url?.startsWith('/graph/me?')) return json(200, { mail: 'praticien@cabinet.example', displayName: 'Camille Martin' });
      if (req.url === '/graph/me/sendMail') {
        ms.lastAuth = String(req.headers.authorization);
        ms.lastMail = JSON.parse(raw);
        return json(202, undefined);
      }
      return json(404, { error: 'inconnu' });
    });
  });
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', () => resolve(undefined)));
  const base = `http://127.0.0.1:${/** @type {any} */ (fake.address()).port}`;

  server = await startTestServer({ env: { OSTEOSOFT_MS_LOGIN_API: `${base}/login`, OSTEOSOFT_MS_GRAPH_API: `${base}/graph` } });
  const s = await setupCleanInstance(server.baseUrl);
  admin = s.client;
  const offices = await admin.get('/api/offices');
  officeId = (offices.body?.offices ?? offices.body)[0].id;
  const created = await admin.post('/api/patients', { sex: 'Femme', lastName: 'MAILTEST', firstName: 'Alix', birthDate: '1985-02-03' });
  assert.equal(created.status, 201, created.raw?.slice(0, 300));
  patientId = created.body.id ?? created.body.patient?.id;
});
after(async () => { await server?.stop(); fake?.close(); });

const mail = (/** @type {any} */ extra = {}) => ({
  to: 'patient@exemple.fr', subject: 'Votre facture', body: 'Bonjour,\nvoici votre facture.',
  attachments: [{ fileName: 'facture-F-001.pdf', mimeType: 'application/pdf', contentBase64: PDF }], ...extra
});

describe('Validation des réglages', () => {
  test('identifiants d\'application et d\'annuaire', () => {
    assert.equal(normalizeClientId(` ${CLIENT_ID.toUpperCase()} `), CLIENT_ID);
    assert.throws(() => normalizeClientId('pas-un-guid'));
    assert.equal(normalizeTenantId(''), 'organizations');
    assert.equal(normalizeTenantId('Cabinet.onmicrosoft.com'), 'cabinet.onmicrosoft.com');
    assert.throws(() => normalizeTenantId('../common'));
  });

  test('la redirection exige HTTPS, sauf sur localhost', () => {
    assert.equal(normalizeRedirectOrigin('https://osteo.exemple.fr/settings'), 'https://osteo.exemple.fr');
    assert.equal(normalizeRedirectOrigin('http://localhost:4200'), 'http://localhost:4200');
    assert.throws(() => normalizeRedirectOrigin('http://192.168.1.20:3000'), /https_required/);
  });
});

describe('Routes Microsoft 365', () => {
  test('sans configuration : connexion et envoi refusés', async () => {
    const start = await admin.post('/api/integrations/microsoft365/device/start', { officeId });
    assert.equal(start.status, 409, start.raw);
    assert.equal(start.body.code, 'not_configured');
    const send = await admin.post(`/api/patients/${patientId}/email`, mail());
    assert.equal(send.status, 409, send.raw);
    assert.equal(send.body.code, 'not_connected');
  });

  test('un identifiant d\'application invalide est refusé', async () => {
    const r = await admin.put('/api/integrations/microsoft365/settings', { officeId, clientId: 'abc', tenantId: '' });
    assert.equal(r.status, 400, r.raw);
  });

  test('connexion par code, puis envoi depuis la boîte du praticien', async () => {
    const saved = await admin.put('/api/integrations/microsoft365/settings', { officeId, clientId: CLIENT_ID, tenantId: '' });
    assert.equal(saved.status, 200, saved.raw);
    assert.deepEqual(saved.body.settings, { clientId: CLIENT_ID, tenantId: 'organizations' });

    const start = await admin.post('/api/integrations/microsoft365/device/start', { officeId });
    assert.equal(start.status, 200, start.raw);
    assert.equal(start.body.userCode, 'ABCD-1234');
    assert.equal(start.body.deviceCode, undefined, 'le code d\'appareil reste côté serveur');

    const pending = await admin.post('/api/integrations/microsoft365/device/poll', {});
    assert.equal(pending.body.status, 'pending');

    ms.authorized = true;
    const done = await admin.post('/api/integrations/microsoft365/device/poll', {});
    assert.equal(done.body.status, 'connected', done.raw);
    assert.equal(done.body.account.email, 'praticien@cabinet.example');

    const state = await admin.get(`/api/integrations/microsoft365?officeId=${officeId}`);
    assert.equal(state.body.account.email, 'praticien@cabinet.example');
    assert.ok(!JSON.stringify(state.body).includes('REFRESH'), 'aucun jeton ne sort de l\'API');

    // Le jeton de renouvellement est chiffré au repos.
    const db = openTestDb(server);
    const row = db.prepare('SELECT refresh_token_cipher FROM microsoft365_accounts').get();
    db.close();
    assert.ok(row.refresh_token_cipher && !String(row.refresh_token_cipher).includes('REFRESH'));

    const send = await admin.post(`/api/patients/${patientId}/email`, mail());
    assert.equal(send.status, 200, send.raw);
    assert.equal(send.body.from, 'praticien@cabinet.example');
    assert.equal(ms.lastAuth, 'Bearer ACCESS-2');
    assert.equal(ms.lastMail.message.toRecipients[0].emailAddress.address, 'patient@exemple.fr');
    assert.equal(ms.lastMail.message.attachments[0].name, 'facture-F-001.pdf');
    assert.equal(ms.lastMail.message.attachments[0].contentBytes, PDF);
    assert.equal(ms.lastMail.saveToSentItems, true);
    assert.equal(ms.lastMail.message.body.contentType, 'HTML');
    assert.ok(ms.lastMail.message.body.content.includes('voici votre facture.'));
    assert.ok(ms.lastMail.message.body.content.includes('facture-F-001.pdf'));

    // Rotation : le second envoi présente le jeton reçu au premier.
    await admin.post(`/api/patients/${patientId}/email`, mail());
    const refreshes = ms.calls.filter((c) => c.form.grant_type === 'refresh_token');
    assert.equal(refreshes.at(-1).form.refresh_token, 'REFRESH-2');
  });

  test('envois invalides refusés avant tout appel à Microsoft', async () => {
    const before = ms.calls.length;
    for (const bad of [
      mail({ to: 'pas-une-adresse' }),
      mail({ to: 'a@b.fr, c@d.fr' }),
      mail({ subject: '' }),
      mail({ attachments: [] }),
      mail({ attachments: [{ fileName: 'x.pdf', mimeType: 'application/pdf', contentBase64: 'pas du base64 !' }] })
    ]) {
      const r = await admin.post(`/api/patients/${patientId}/email`, bad);
      assert.equal(r.status, 400, r.raw);
    }
    const missing = await admin.post('/api/patients/999999/email', mail());
    assert.equal(missing.status, 404);
    assert.equal(ms.calls.length, before);
  });

  test('pièces jointes au-delà de 3 Mo refusées', async () => {
    const big = Buffer.alloc(3 * 1024 * 1024 + 10, 1).toString('base64');
    const r = await admin.post(`/api/patients/${patientId}/email`, mail({ attachments: [{ fileName: 'gros.pdf', mimeType: 'application/pdf', contentBase64: big }] }));
    assert.equal(r.status, 413, r.raw?.slice(0, 200));
  });

  test('jeton révoqué chez Microsoft : le compte est déconnecté et il faut se reconnecter', async () => {
    const db = openTestDb(server);
    const other = db.prepare('SELECT refresh_token_cipher FROM microsoft365_accounts').get();
    db.close();
    assert.ok(other);
    // Le faux Microsoft refuse désormais tout renouvellement.
    const original = fake.listeners('request')[0];
    fake.removeAllListeners('request');
    fake.on('request', (req, res) => {
      if (req.url?.endsWith('/oauth2/v2.0/token')) {
        req.resume();
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'invalid_grant' }));
      }
      return /** @type {any} */ (original)(req, res);
    });
    const r = await admin.post(`/api/patients/${patientId}/email`, mail());
    assert.equal(r.status, 409, r.raw);
    assert.equal(r.body.code, 'reconnect');
    const state = await admin.get(`/api/integrations/microsoft365?officeId=${officeId}`);
    assert.equal(state.body.account, null);
  });

  test('déconnexion', async () => {
    const r = await admin.del('/api/integrations/microsoft365/account');
    assert.equal(r.status, 204);
  });
});
