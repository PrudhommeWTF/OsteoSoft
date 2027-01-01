// Passage d'un cabinet du serveur (Proxmox, Docker) à l'application de bureau : sauvegarde chiffrée faite sur le
// serveur, restaurée par l'écran de premier démarrage de l'application. Données inventées.
//   node e2e/transfer.mjs [exécutable]      à lancer depuis desktop/, après npm ci à la racine

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SEED_DOCUMENT_TEXT, changeTemporaryPassword, seedBackupData } from '../../server/test/helpers/backup-seed.mjs';
import { brokenAuditLinks, openArchive, plainBackupData } from '../../server/test/helpers/backup-tools.mjs';
import { createClient, createUser, setupCleanInstance, startTestServer } from '../../server/test/helpers/harness.mjs';
import { totp } from '../../server/test/helpers/mfa.mjs';
import { ADMIN_PASSWORD, launch } from './helpers.mjs';

const PASSPHRASE = 'phrase de passe inventée 2027';
const PATIENTS = 40;
const step = (/** @type {string} */ text) => console.log(`ok - ${text}`);
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'osteosoft-transfert-'));

/** Facture émise au cabinet, numéro attribué par OsteoSoft. */
async function invoice(/** @type {any} */ client, /** @type {number} */ patientId, issuedAt = '2027-01-05') {
  const created = await client.post('/api/billing/invoices', {
    patientId, invoiceNumber: 'X', amountCents: 6000, status: 'payee', issuedAt, currency: 'EUR', paymentMethod: 'Espèces',
    lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: 6000, vatRate: 0, displayOrder: 0 }],
    payments: [{ amountCents: 6000, paidAt: issuedAt, currency: 'EUR', paymentMethod: 'Espèces' }]
  });
  assert.equal(created.status, 201, created.raw);
  return created.body.invoiceNumber;
}

async function encryptedBackup(/** @type {any} */ client) {
  const { status, buffer } = await client.postBinary('/api/data-management/backup/encrypted', { passphrase: PASSPHRASE });
  assert.equal(status, 200);
  const { data, key } = await openArchive(buffer, PASSPHRASE);
  return { buffer, data, plain: plainBackupData(data, key.dataKey), key: key.dataKey };
}

/** Jeton de l'extension Doctolib, créé dans Paramètres. */
async function doctolibToken(/** @type {any} */ client) {
  const { status, body, raw } = await client.post('/api/integrations/doctolib/tokens', { label: 'Extension', officeId: 1, password: ADMIN_PASSWORD });
  assert.equal(status, 201, raw);
  return body.token;
}

/** Même appel que l'extension : jeton, sans cookie, depuis l'origine d'une extension Safari. */
async function askAsExtension(/** @type {string} */ base, /** @type {string} */ token) {
  return (await fetch(`${base}/api/patients?search=invente`, { headers: { Authorization: `Bearer ${token}`, Origin: 'safari-web-extension://essai' } })).status;
}

const server = await startTestServer();
let app;
try {
  const { client } = await setupCleanInstance(server.baseUrl, { officeName: 'Cabinet inventé', adminPassword: ADMIN_PASSWORD });
  await createUser(client, { username: 'remplacante', password: 'Rempla!2027xyz', profileId: 'cabinet-member', officeIds: [1] });
  const ids = [];
  for (let i = 0; i < PATIENTS; i += 1) {
    const patient = await client.post('/api/patients', { sex: 'Femme', lastName: `Inventé${i}`, firstName: 'Élodie', birthDate: '1980-05-04', consentSigned: true });
    assert.equal(patient.status, 201, patient.raw);
    ids.push(patient.body.patient.id);
    await invoice(client, patient.body.patient.id);
  }
  const { patientId, totpSecret } = await seedBackupData(client, ADMIN_PASSWORD);
  const oldToken = await doctolibToken(client);
  assert.equal(await askAsExtension(server.baseUrl, oldToken), 200);
  const source = await encryptedBackup(client);
  const file = path.join(work, 'cabinet.osteobackup');
  fs.writeFileSync(file, source.buffer);
  // Le numéro que le serveur donnerait ensuite : l'application doit donner exactement le même.
  const expected = await invoice(client, ids[0]);
  step(`sauvegarde chiffrée faite sur le serveur (${source.plain.patients.length} patients, ${source.plain.invoices.length} factures)`);

  let page;
  ({ app, page } = await launch({ executable: process.argv[2], userDir: path.join(work, 'application') }));
  await page.waitForFunction(() => /** @type {HTMLInputElement} */ (document.querySelector('#setup-code'))?.value.length === 14);
  await page.getByRole('button', { name: 'Continuer' }).click();
  await page.getByRole('button', { name: 'Restaurer' }).click();
  await page.locator('#setup-restore-file').setInputFiles(file);
  await page.locator('#setup-restore-passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: 'Restaurer le cabinet' }).click();
  await page.getByText('Sauvegarde restaurée').waitFor({ timeout: 60_000 });
  const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name: 'admin', exact: true }) });
  const temporary = await row.locator('code').innerText();
  assert.equal(await page.getByRole('row').count(), 3);
  step('restaurée par l\'écran de l\'application, un mot de passe temporaire par compte');

  const local = createClient('http://127.0.0.1:4199');
  const first = await local.login('admin', temporary);
  assert.equal(first.status, 200, first.raw);
  const second = await local.post('/api/auth/mfa/verify', { pendingToken: first.body.pendingToken, method: 'totp', code: totp(totpSecret, 1) });
  assert.equal(second.status, 200, second.raw);
  await changeTemporaryPassword(local, temporary, ADMIN_PASSWORD);
  step('connexion avec la double authentification d\'avant');

  const target = await encryptedBackup(local);
  assert.notEqual(target.key, source.key);
  const changed = Object.keys(source.plain).filter((name) => name !== 'auditLogs' && JSON.stringify(source.plain[name]) !== JSON.stringify(target.plain[name]));
  console.log(`   collections identiques : ${Object.keys(source.plain).length - 1 - changed.length} ; différentes : ${changed.join(', ') || 'aucune'}`);
  for (const name of ['patients', 'consultations', 'appointments', 'invoices', 'patientDocuments', 'offices']) {
    assert.ok(source.plain[name].length > 0, `${name} vide dans l'essai`);
    assert.deepEqual(target.plain[name], source.plain[name], name);
  }
  assert.deepEqual(brokenAuditLinks(target.data.auditLogs, target.key), []);
  step('patients, consultations, rendez-vous, factures et documents identiques, avec la clé de cet ordinateur');

  assert.equal(await invoice(local, ids[0]), expected);
  step(`numérotation des factures reprise sans trou ni doublon (${expected})`);

  const { documents } = (await local.get(`/api/patients/${patientId}/documents`)).body;
  const { document } = (await local.get(documents[0].link)).body;
  assert.equal(Buffer.from(document.contentBase64, 'base64').toString(), SEED_DOCUMENT_TEXT);
  step('document joint lisible');

  assert.equal(await askAsExtension('http://localhost:4199', oldToken), 401);
  assert.equal(await askAsExtension('http://localhost:4199', await doctolibToken(local)), 200);
  step('extension Doctolib : ancien jeton refusé, un nouveau jeton marche avec http://localhost:4199');

  // Sauvegarde depuis l'écran : le fichier doit vraiment arriver sur l'ordinateur.
  const saved = path.join(work, 'depuis-application.osteobackup');
  await app.evaluate(({ session }, target) => {
    session.defaultSession.once('will-download', (_event, item) => item.setSavePath(target));
  }, saved);
  await page.context().addCookies([...local.cookies].map(([name, value]) => ({ name, value, domain: 'localhost', path: '/' })));
  await page.goto('http://localhost:4199/parametres?section=data-management&reglage=sauvegarde');
  await page.locator('#backup-passphrase').fill(PASSPHRASE);
  await page.locator('#backup-passphrase').press('Enter');
  for (let i = 0; i < 60 && !fs.existsSync(saved); i += 1) await new Promise((done) => { setTimeout(done, 500); });
  await new Promise((done) => { setTimeout(done, 1000); });
  assert.equal((await openArchive(fs.readFileSync(saved), PASSPHRASE)).data.patients.length, source.plain.patients.length);
  step('sauvegarde chiffrée faite depuis l\'application et relue');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await app?.close().catch(() => undefined);
  await server.stop();
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}
process.exit();
