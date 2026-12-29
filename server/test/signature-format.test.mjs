// Signature d'un praticien : un texte ou une image imprimable. Un autre fichier est refusé, sauf s'il
// était déjà enregistré : il ne doit pas bloquer le reste du compte.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { startTestServer } from './helpers/harness.mjs';
import { twoOffices } from './helpers/two-offices.mjs';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const SVG = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>').toString('base64')}`;
const PDF = 'data:application/pdf;base64,JVBERi0=';

test('signature : texte et image acceptés, SVG et PDF refusés, ancien fichier conservé', async () => {
  const server = await startTestServer();
  try {
    const { admin, a, userA } = await twoOffices(server, ['read-patient-list']);
    const profile = async () => (await a.get('/api/profile/me')).body.profile;
    const save = async (signatureText) => a.put('/api/profile/me', { ...(await profile()), signatureText });

    for (const signature of ['Alix Démo, ostéopathe', PNG, '']) {
      assert.equal((await save(signature)).status, 204);
      assert.equal((await profile()).signatureText, signature);
    }
    for (const signature of [SVG, PDF, 'data:text/html;base64,PGI+', 'data:image/png;base64,"><b>']) {
      const refused = await save(signature);
      assert.equal(refused.status, 400, signature.slice(0, 30));
      assert.match(refused.body.message, /image PNG, JPEG ou WebP/);
    }
    assert.equal((await profile()).signatureText, '');

    const account = { username: 'resp-a', profileId: 'secretariat', isActive: true };
    assert.equal((await admin.put(`/api/users/${userA}`, { ...account, signatureText: SVG })).status, 400);
    assert.equal((await admin.post('/api/users', { ...account, username: 'nouveau', password: 'Nouveau-A!2027x', role: 'practitioner', signatureText: PDF })).status, 400);

    const db = new Database(server.dbPath);
    db.prepare('UPDATE users SET signature_text = ? WHERE id = ?').run(PDF, userA);
    db.close();
    assert.equal((await a.put('/api/profile/me', { ...(await profile()), firstName: 'Renommé' })).status, 204);
    assert.equal((await profile()).signatureText, PDF);
  } finally {
    await server.stop();
  }
});
