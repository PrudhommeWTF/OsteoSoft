// Code d'installation : sans lui, aucune première configuration, ni connexion au compte d'amorçage.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { startTestServer, createClient, readSetupCode, setupCleanInstance, DEFAULT_ADMIN_PASSWORD } from './helpers/harness.mjs';

const SELFHOSTED = { OSTEOSOFT_DEPLOYMENT: 'selfhosted' };
const OFFICE = { name: 'Cabinet', adminPassword: DEFAULT_ADMIN_PASSWORD };
const codeFile = (server) => path.join(server.dir, 'server', 'data', '.setup-code');
const withCode = (code) => ({ headers: { 'x-setup-code': code } });

describe('code d\'installation', () => {
  for (const ALLOW_REMOTE_SETUP of ['false', 'true']) {
    test(`exigé pour créer, restaurer et installer la démo (ALLOW_REMOTE_SETUP=${ALLOW_REMOTE_SETUP})`, async () => {
      const server = await startTestServer({ env: { ...SELFHOSTED, ALLOW_REMOTE_SETUP } });
      try {
        const client = createClient(server.baseUrl);
        for (const [route, body] of [['code', {}], ['office', OFFICE], ['restore', { archiveBase64: 'AAAA' }], ['demo', {}]]) {
          for (const code of ['', 'AAAA-AAAA-AAAA']) {
            const res = await client.post(`/api/setup/${route}`, body, withCode(code));
            assert.equal(res.status, 403, `${route} : ${res.raw}`);
            assert.match(res.body.message, /Code d'installation incorrect/);
          }
        }
        assert.equal((await client.get('/api/setup/status')).body.requiresSetup, true, 'rien n\'a été créé');
      } finally {
        await server.stop();
      }
    });
  }

  test('affiché dans le journal, jamais par l\'API, lisible du seul service, puis effacé avec le cabinet créé', async () => {
    const server = await startTestServer({ env: SELFHOSTED });
    try {
      const code = readSetupCode(server.dir);
      assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      assert.ok(server.logs().includes(`Code d'installation : ${code}`));
      assert.equal(fs.statSync(codeFile(server)).mode & 0o777, 0o600);
      const client = createClient(server.baseUrl);
      assert.ok(!(await client.get('/api/setup/status')).raw.includes(code));
      // Minuscules et sans tirets : accepté.
      const typed = withCode(` ${code.toLowerCase().replaceAll('-', '')} `);
      assert.equal((await client.post('/api/setup/code', {}, typed)).status, 204);
      assert.equal((await client.post('/api/setup/office', OFFICE, typed)).status, 201);
      assert.equal(fs.existsSync(codeFile(server)), false);
      assert.equal((await client.post('/api/setup/office', OFFICE, withCode(code))).status, 403, 'ne sert qu\'une fois');
    } finally {
      await server.stop();
    }
  });

  test('avant la création du cabinet, le compte d\'amorçage ne se connecte pas', async () => {
    const server = await startTestServer({ env: SELFHOSTED });
    try {
      const login = await createClient(server.baseUrl).login('admin', 'admin');
      assert.equal(login.status, 403, login.raw);
      assert.match(login.body.message, /code d'installation/);
      const { client } = await setupCleanInstance(server.baseUrl);
      assert.equal((await client.get('/api/auth/me')).status, 200);
    } finally {
      await server.stop();
    }
  });

  test('le même code après un redémarrage, de nouveau affiché', async () => {
    const first = await startTestServer({ env: SELFHOSTED });
    const copy = fs.mkdtempSync(`${first.dir}-copie-`);
    fs.cpSync(first.dir, copy, { recursive: true });
    const code = readSetupCode(first.dir);
    await first.stop();
    const second = await startTestServer({ dir: copy, dataKey: first.dataKey, env: SELFHOSTED });
    try {
      assert.equal(readSetupCode(copy), code);
      assert.ok(second.logs().includes(code));
    } finally {
      await second.stop();
    }
  });

  test('offre hébergée : aucun code', async () => {
    const server = await startTestServer({ env: { OSTEOSOFT_DEPLOYMENT: 'hosted', OSTEOSOFT_PUBLIC_URL: 'https://cabinet-test.example.fr' } });
    try {
      assert.equal(fs.existsSync(codeFile(server)), false);
      assert.doesNotMatch(server.logs(), /Code d'installation/);
    } finally {
      await server.stop();
    }
  });
});
