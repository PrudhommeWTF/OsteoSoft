// Essai de l'application réelle : première installation, connexion, PDF, redémarrage, réseau.
//   node e2e/app.mjs                       application en développement (stage/)
//   node e2e/app.mjs <chemin exécutable>   application construite

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { installOffice, launch, login } from './helpers.mjs';

const executable = process.argv[2];
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'osteosoft-bureau-'));
const step = (/** @type {string} */ text) => console.log(`ok - ${text}`);
let app;
try {
  let page;
  ({ app, page } = await launch({ executable, userDir }));
  // Une version x64 émulée sur une puce ARM marcherait aussi, en plus lent : on veut la version native.
  assert.equal(await app.evaluate(() => process.arch), process.arch);
  step(`version native : ${process.platform} ${process.arch}`);
  await installOffice(page);
  step('cabinet créé, code d\'installation rempli par l\'application');
  await login(page);
  step('connexion');

  // La clé n'est pas lisible dans le dossier (sauf sous Linux, sans coffre).
  const secrets = JSON.parse(fs.readFileSync(path.join(userDir, 'secrets.json'), 'utf8'));
  if (process.platform !== 'linux') assert.equal(secrets.protection, 'system');
  step(`clé protégée : ${secrets.protection}`);

  // Un autre appareil du réseau n'atteint pas OsteoSoft.
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal);
  if (lan) {
    await assert.rejects(fetch(`http://${lan.address}:4199/api/config`, { signal: AbortSignal.timeout(3000) }));
    step(`injoignable depuis le réseau (${lan.address})`);
  }
  assert.equal((await fetch('http://127.0.0.1:4199/api/config')).status, 200);

  const created = await page.evaluate(async () => {
    const csrf = document.cookie.match(/os_csrf=([^;]+)/)?.[1] ?? '';
    const response = await fetch('/api/patients', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify({ sex: 'Femme', lastName: 'Essai', firstName: 'Bureau', birthDate: '1980-05-04' })
    });
    return { status: response.status, body: await response.text() };
  });
  assert.equal(created.status, 201, created.body);
  step('patient enregistré');

  // Même enchaînement que les factures et comptes rendus : fenêtre vide, puis PDF.
  const popup = app.waitForEvent('window');
  await page.evaluate(() => {
    const pdf = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>';
    const tab = window.open('about:blank', '_blank');
    if (!tab) throw new Error('fenêtre refusée');
    tab.location.href = URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' }));
  });
  const pdfWindow = await popup;
  await pdfWindow.waitForURL(/^blob:/);
  // Le lecteur de PDF vit dans son propre processus : c'est lui qu'on attend, pas la page qui l'entoure.
  let frames = [];
  for (let i = 0; i < 50 && !frames.some((url) => url.startsWith('chrome-extension://')); i += 1) {
    await page.waitForTimeout(200);
    frames = await app.evaluate(({ webContents }) => webContents.getAllWebContents().flatMap((c) => c.mainFrame.framesInSubtree.map((f) => f.url)));
  }
  assert.ok(frames.some((url) => url.startsWith('chrome-extension://')), `lecteur de PDF absent : ${frames.join(', ')}`);
  if (process.env.SCREENSHOT) {
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('blob:'));
      return (await win.webContents.capturePage()).toPNG().toString('base64');
    });
    fs.writeFileSync(`${process.env.SCREENSHOT}.pdf.png`, Buffer.from(png, 'base64'));
  }
  await pdfWindow.close();
  step('PDF affiché dans une fenêtre');

  // Un site extérieur ne s'ouvre jamais dans la fenêtre d'OsteoSoft.
  await app.evaluate(({ shell }) => {
    globalThis.opened = [];
    shell.openExternal = async (url) => { globalThis.opened.push(url); };
  });
  await page.evaluate(() => { window.open('https://example.test/page', '_blank'); window.location.href = 'https://example.test/autre'; });
  await page.waitForTimeout(500);
  assert.deepEqual(await app.evaluate(() => globalThis.opened), ['https://example.test/page', 'https://example.test/autre']);
  assert.match(page.url(), /^http:\/\/localhost:4199\//);
  step('liens extérieurs envoyés au navigateur');

  await app.close();
  await assert.rejects(fetch('http://127.0.0.1:4199/api/config', { signal: AbortSignal.timeout(3000) }));
  step('serveur arrêté avec la fenêtre');

  ({ app, page } = await launch({ executable, userDir }));
  if (!/accueil/.test(page.url())) await login(page);
  const found = await page.evaluate(async () => (await fetch('/api/patients')).text());
  assert.match(found, /Essai/i);
  step('patient retrouvé et lisible après redémarrage');
  if (process.env.SCREENSHOT) await page.screenshot({ path: process.env.SCREENSHOT });
  await app.close();
  app = undefined;

  // Clé perdue : l'application refuse de démarrer et ne touche à rien.
  fs.renameSync(path.join(userDir, 'secrets.json'), path.join(userDir, 'secrets.garde'));
  const { loadOrCreateSecrets } = await import('../lib/secrets.mjs');
  assert.throws(() => loadOrCreateSecrets({
    userDir, dbPath: path.join(userDir, 'data', 'osteo.db'), vault: { available: () => true, encrypt: (t) => Buffer.from(t), decrypt: String }
  }), /introuvable/);
  assert.equal(fs.existsSync(path.join(userDir, 'secrets.json')), false);
  step('clé perdue : aucune nouvelle clé créée');
  console.log('\nTout est passé.');
} catch (error) {
  console.error(error);
  try { console.error(fs.readFileSync(path.join(userDir, 'osteosoft.log'), 'utf8').slice(-4000)); } catch { /* pas de journal */ }
  process.exitCode = 1;
} finally {
  await app?.close().catch(() => undefined);
  fs.rmSync(userDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
