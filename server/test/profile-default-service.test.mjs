// Prestation par défaut du praticien : enregistrée par le profil, conservée quand une
// requête ne la mentionne pas, et transmise à l'écran de consultation.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, setupCleanInstance } from './helpers/harness.mjs';

let server;
let admin;
before(async () => {
  server = await startTestServer();
  admin = (await setupCleanInstance(server.baseUrl)).client;
});
after(async () => { await server?.stop(); });

test('la prestation par défaut survit à un enregistrement du profil qui ne la mentionne pas', async () => {
  const profile = (await admin.get('/api/profile/me')).body.profile;
  const saved = await admin.put('/api/profile/me', { ...profile, password: '', defaultService: 'Consultation test' });
  assert.equal(saved.status, 204, saved.raw?.slice(0, 300));
  const { defaultService: _omitted, ...withoutService } = { ...profile, password: '' };
  assert.equal((await admin.put('/api/profile/me', withoutService)).status, 204);
  assert.equal((await admin.get('/api/profile/me')).body.profile.defaultService, 'Consultation test');
  assert.equal((await admin.get('/api/consultation-context')).body.defaultService, 'Consultation test');
});
