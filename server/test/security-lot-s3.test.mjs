// Lot S3 de la revue de sécurité : robustesse et finitions.
//  - gros envois : jamais lus avant le contrôle d'accès, petite limite avant la connexion ;
//  - archives piégées (WebOsteo, Excel, sauvegarde) : tailles contrôlées avant et pendant l'extraction ;
//  - mot de passe actuel redemandé : ses échecs bloquent le compte comme à la connexion ;
//  - droits « fiches protégées » retirés, sans erreur sur les profils qui les ont encore ;
//  - assistant de premier démarrage fermé sur une base pleine sans cabinet ;
//  - rendez-vous sans agenda : jamais dans l'agenda d'un autre cabinet.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import argon2 from 'argon2';
import Database from 'better-sqlite3';
import JSZip from 'jszip';
import { startTestServer, createClient, setupCleanInstance, downloadBackup, openTestDb, DEFAULT_ADMIN_PASSWORD, hostedExclusion, ADMIN_USERNAME } from './helpers/harness.mjs';
import { twoOffices, PASSWORD_A } from './helpers/two-offices.mjs';
import { computeBackupDataSha256 } from '../lib/backup.mjs';
import {
  ArchiveTooLargeError,
  assertDeclaredZipSize,
  assertZipExtractsWithinLimit,
  createExtractionBudget,
  declaredZipEntries,
  extractZipEntryLimited
} from '../lib/zip-limits.mjs';

const MIB = 1024 * 1024;

/**
 * Envoie l'en-tête d'un corps de `announced` octets, puis seulement 64 Kio : la réponse doit arriver
 * sans que le reste soit attendu. Échoue au bout de 5 s si le serveur attend la suite.
 * @param {string} baseUrl @param {string} path @param {number} announced @param {Record<string, string>} [headers]
 * @returns {Promise<{ status: number, sent: number, body: string, connection: string | undefined }>}
 */
function sendPartialBody(baseUrl, path, announced, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, baseUrl);
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': String(announced), ...headers }
    });
    const timer = setTimeout(() => { req.destroy(); reject(new Error('le serveur attend la suite du corps')); }, 5000);
    let sent = 0;
    req.on('response', (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        clearTimeout(timer);
        req.destroy();
        resolve({ status: res.statusCode ?? 0, sent, body: Buffer.concat(chunks).toString('utf8'), connection: res.headers.connection });
      });
    });
    req.on('error', () => { /* connexion fermée par le serveur après sa réponse */ });
    const head = Buffer.from('{"archiveBase64":"');
    const chunk = Buffer.alloc(64 * 1024, 0x41);
    req.write(head);
    req.write(chunk);
    sent = head.length + chunk.length;
  });
}

/** Archive zip dont un fichier, très compressible, fait `size` octets une fois décompressé. */
async function zipWith(entries) {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
}

/** Réécrit, dans le répertoire central, la taille décompressée annoncée de chaque fichier. */
function forgeDeclaredSize(buffer, size) {
  const forged = Buffer.from(buffer);
  for (let i = 0; i + 46 <= forged.length; i += 1) {
    if (forged.readUInt32LE(i) === 0x02014b50) forged.writeUInt32LE(size, i + 24);
  }
  return forged;
}

describe('gros envois : lus seulement après le contrôle d\'accès', () => {
  test('un envoi de 5 Mo sans session est refusé sans être lu en entier', async () => {
    const server = await startTestServer();
    try {
      await setupCleanInstance(server.baseUrl);
      // Route d'envoi de fichier : refus de la session avant toute lecture, connexion fermée.
      const restore = await sendPartialBody(server.baseUrl, '/api/data-management/restore', 5 * MIB);
      assert.equal(restore.status, 401, restore.body);
      assert.ok(restore.sent < 5 * MIB);
      assert.equal(restore.connection, 'close');
      // Route ordinaire avant connexion : petite limite, refus sur la taille annoncée.
      const login = await sendPartialBody(server.baseUrl, '/api/auth/login', 5 * MIB);
      assert.equal(login.status, 413, login.body);
      assert.equal(login.connection, 'close');
      // Assistant déjà fait : la restauration de premier démarrage ne lit rien.
      const setup = await sendPartialBody(server.baseUrl, '/api/setup/restore', 5 * MIB);
      assert.equal(setup.status, 403, setup.body);
    } finally {
      await server.stop();
    }
  });

  test('avec une session, la limite ordinaire reste celle de l\'API', async () => {
    const server = await startTestServer();
    try {
      const { client } = await setupCleanInstance(server.baseUrl);
      const big = { label: 'x'.repeat(400 * 1024) };
      // 400 Ko : refusé sans session (taille), lu avec session (la route répond sur le contenu).
      assert.equal((await createClient(server.baseUrl).post('/api/auth/password-reset/request', big)).status, 413);
      assert.notEqual((await client.post('/api/integrations/doctolib/tokens', big)).status, 413);
    } finally {
      await server.stop();
    }
  });
});

describe('archives piégées', () => {
  test('tailles annoncées : un document de plus de 15 Mo ou un total de plus de 500 Mo est refusé avant extraction', async () => {
    const archive = await zipWith({ 'webosteo.data': 'base', 'patients/scan.pdf': Buffer.alloc(16 * MIB) });
    assert.ok(archive.length < MIB, 'archive petite, contenu énorme');
    assert.equal(declaredZipEntries(archive)?.find((e) => e.name === 'patients/scan.pdf')?.size, 16 * MIB);
    assert.throws(
      () => assertDeclaredZipSize(archive, { label: 'Archive WebOsteo', maxEntry: 15 * MIB, entryFilter: (n) => n.startsWith('patients/') }),
      (error) => error instanceof ArchiveTooLargeError && /scan\.pdf.*15 Mo/.test(error.message)
    );
    const total = forgeDeclaredSize(await zipWith({ 'a.txt': 'a', 'b.txt': 'b' }), 300 * MIB);
    assert.throws(() => assertDeclaredZipSize(total, { label: 'Archive WebOsteo' }), /plus de 500 Mo au total/);
  });

  test('en-tête menteur : l\'extraction s\'arrête dès que le plafond est dépassé', async () => {
    const lying = forgeDeclaredSize(await zipWith({ 'patients/scan.pdf': Buffer.alloc(16 * MIB) }), 1024);
    assert.doesNotThrow(() => assertDeclaredZipSize(lying, { label: 'Archive WebOsteo', maxEntry: 15 * MIB }));
    const zip = await JSZip.loadAsync(lying);
    await assert.rejects(
      extractZipEntryLimited(zip.file('patients/scan.pdf'), { budget: createExtractionBudget({ label: 'Archive WebOsteo' }), label: 'Archive WebOsteo', maxEntry: 15 * MIB }),
      (error) => error instanceof ArchiveTooLargeError
    );
    // Plafond total recompté pendant l'extraction (Excel : exceljs décompresse lui-même ensuite).
    await assert.rejects(
      assertZipExtractsWithinLimit(JSZip, forgeDeclaredSize(await zipWith({ 'xl/sheet.xml': Buffer.alloc(3 * MIB) }), 10), { label: 'Fichier Excel', maxTotal: 2 * MIB }),
      /Fichier Excel : contenu trop volumineux/
    );
  });

  test('import WebOsteo : petite archive qui se décompresse au-delà du plafond, refusée avec un message clair', async () => {
    const server = await startTestServer();
    try {
      const { client, officeId } = await setupCleanInstance(server.baseUrl);
      const archive = await zipWith({ 'webosteo.data': 'base', 'patients/scan.pdf': Buffer.alloc(16 * MIB) });
      const res = await client.post('/api/data-management/webosteo-import', {
        officeId, fileName: 'sauvegarde.bck', contentBase64: archive.toString('base64'), confirmReplace: true
      });
      assert.equal(res.status, 413, res.raw);
      assert.match(res.body.message, /Archive WebOsteo : le document « scan\.pdf » est trop volumineux \(plus de 15 Mo\)/);
    } finally {
      await server.stop();
    }
  });

  test('restauration au premier démarrage : data.json limité pendant la décompression', { skip: hostedExclusion('assistant-restauration-decompression') }, async () => {
    const server = await startTestServer({ env: { MAX_BACKUP_RESTORE_PAYLOAD_BYTES: String(MIB), ALLOW_REMOTE_SETUP: 'true' } });
    try {
      const archive = await zipWith({ 'data.json': `{"x":"${' '.repeat(3 * MIB)}"}`, 'manifest.json': '{}' });
      const res = await createClient(server.baseUrl).post('/api/setup/restore', { archiveBase64: archive.toString('base64') });
      assert.equal(res.status, 400, res.raw);
      assert.match(res.body.message, /Sauvegarde trop volumineuse.*MAX_BACKUP_RESTORE_PAYLOAD_BYTES/);
      // Même archive, en-tête menteur : arrêtée pendant la décompression.
      const lying = forgeDeclaredSize(archive, 10);
      const again = await createClient(server.baseUrl).post('/api/setup/restore', { archiveBase64: lying.toString('base64') });
      assert.equal(again.status, 400, again.raw);
      assert.match(again.body.message, /Sauvegarde trop volumineuse/);
    } finally {
      await server.stop();
    }
  });
});

test('mot de passe actuel : le 11e essai est refusé, même juste, et le compte est bloqué', async () => {
  const server = await startTestServer();
  try {
    const { a } = await twoOffices(server, ['read-patient-list', 'create-appointment']);
    const current = (await a.get('/api/profile/me')).body.profile;
    const change = { ...current, password: 'Nouveau-A!2027x' };
    for (let i = 1; i <= 10; i += 1) {
      const wrong = await a.put('/api/profile/me', { ...change, currentPassword: `Faux-${i}-2026!` });
      assert.equal(wrong.status, 403, `essai ${i}`);
    }
    const eleventh = await a.put('/api/profile/me', { ...change, currentPassword: PASSWORD_A });
    assert.equal(eleventh.status, 429, eleventh.raw);
    assert.match(eleventh.body.message, /bloqué 15 minutes/);
    // Même blocage pour les autres vérifications et pour la connexion.
    assert.equal((await a.post('/api/integrations/doctolib/tokens', { password: PASSWORD_A, label: 'x' })).status, 429);
    assert.equal((await createClient(server.baseUrl).login('resp-a', PASSWORD_A)).status, 401);
  } finally {
    await server.stop();
  }
});

test('droits « fiches patients protégées » : retirés, ignorés sans erreur s\'ils sont encore en base', async () => {
  const server = await startTestServer();
  try {
    const { admin, profileId, a } = await twoOffices(server, ['read-patient-list']);
    const db = new Database(server.dbPath);
    try {
      const row = db.prepare('SELECT rights_json FROM access_profiles WHERE id = ?').get(profileId);
      const rights = JSON.parse(row.rights_json);
      rights['patient-record'] = { ...rights['patient-record'], 'read-protected-patient-record': true, 'protect-patient-record': true };
      db.prepare('UPDATE access_profiles SET rights_json = ? WHERE id = ?').run(JSON.stringify(rights), profileId);
    } finally {
      db.close();
    }
    const list = await admin.get('/api/access-profiles');
    assert.equal(list.status, 200, list.raw);
    assert.doesNotMatch(list.raw, /protected-patient-record|protect-patient-record/);
    const me = await a.get('/api/auth/me');
    assert.equal(me.status, 200, me.raw);
    assert.doesNotMatch(me.raw, /protected-patient-record|protect-patient-record/);
  } finally {
    await server.stop();
  }
});

describe('assistant de premier démarrage', () => {
  test('base pleine sans cabinet : l\'assistant reste fermé et ne redonne pas de mot de passe', async () => {
    const server = await startTestServer({ env: { ALLOW_REMOTE_SETUP: 'true' } });
    try {
      const { client } = await setupCleanInstance(server.baseUrl);
      assert.equal((await client.post('/api/patients', { sex: 'Femme', lastName: 'Dossier', firstName: 'Plein', consentSigned: true })).status, 201);
      const db = new Database(server.dbPath);
      try {
        db.pragma('foreign_keys = OFF');
        db.exec('DELETE FROM user_offices; UPDATE users SET office_id = NULL; DELETE FROM local_calendars; DELETE FROM offices;');
      } finally {
        db.close();
      }
      const anonymous = createClient(server.baseUrl);
      assert.equal((await anonymous.get('/api/setup/status')).body.requiresSetup, false);
      const setup = await anonymous.post('/api/setup/office', { name: 'Repris', adminPassword: 'Pirate!Passw0rd2026' });
      assert.equal(setup.status, 403, setup.raw);
      assert.equal((await createClient(server.baseUrl).login(ADMIN_USERNAME, 'Pirate!Passw0rd2026')).status, 401);
      assert.equal((await createClient(server.baseUrl).login(ADMIN_USERNAME, DEFAULT_ADMIN_PASSWORD)).status, 200, 'mot de passe d\'origine gardé');
    } finally {
      await server.stop();
    }
  });

  test('compte admin d\'amorçage déjà pris en main : l\'assistant ne change pas son mot de passe', { skip: hostedExclusion('assistant-compte-admin') }, async () => {
    const server = await startTestServer({ env: { ALLOW_REMOTE_SETUP: 'true' } });
    try {
      const db = new Database(server.dbPath);
      try {
        const hash = await argon2.hash('Deja-Choisi!2026', { type: argon2.argon2id });
        db.prepare("UPDATE users SET password_hash = ? WHERE username = 'admin'").run(hash);
      } finally {
        db.close();
      }
      const setup = await createClient(server.baseUrl).post('/api/setup/office', { name: 'Cabinet', adminPassword: 'Autre!Passw0rd2026' });
      assert.equal(setup.status, 403, setup.raw);
      assert.equal((await createClient(server.baseUrl).post('/api/setup/demo', {})).status, 403);
      assert.equal((await createClient(server.baseUrl).login('admin', 'Deja-Choisi!2026')).status, 200);
    } finally {
      await server.stop();
    }
  });

  test('clé de chiffrement : seule la forme exacte d\'une clé de 32 octets est acceptée', { skip: hostedExclusion('assistant-saisie-cle') }, async () => {
    const server = await startTestServer({ dataKey: '', env: { ALLOW_REMOTE_SETUP: 'true', OSTEOSOFT_DATA_KEY: '' } });
    try {
      const status = (await createClient(server.baseUrl).get('/api/setup/status')).body;
      if (status.hasEncryptionKey) return; // clé fournie par l'environnement de test : rien à saisir
      const good = Buffer.alloc(32, 7).toString('base64');
      const injected = `${good}\nOSTEOSOFT_GITHUB_REPO=pirate/depot`;
      const res = await createClient(server.baseUrl).post('/api/setup/office', { name: 'Cabinet', adminPassword: DEFAULT_ADMIN_PASSWORD, encryptionKey: injected });
      assert.equal(res.status, 400, res.raw);
    } finally {
      await server.stop();
    }
  });

  test('restauration d\'une sauvegarde sans cabinet mais avec des dossiers : refusée', async () => {
    const server = await startTestServer();
    try {
      const { client } = await setupCleanInstance(server.baseUrl);
      assert.equal((await client.post('/api/patients', { sex: 'Homme', lastName: 'Orphelin', firstName: 'Paul', consentSigned: true })).status, 201);
      const { manifest, data } = await downloadBackup(client);
      data.offices = [];
      manifest.dataSha256 = computeBackupDataSha256(data);
      const res = await client.post('/api/data-management/restore', { manifest, data });
      assert.equal(res.status, 400, res.raw);
      assert.match(res.body.message, /aucun cabinet/);
      const db = openTestDb(server);
      try {
        assert.equal(db.prepare('SELECT COUNT(*) n FROM offices').get().n, 1, 'rien n\'a été modifié');
      } finally {
        db.close();
      }
    } finally {
      await server.stop();
    }
  });
});

describe('rendez-vous sans agenda', () => {
  const RIGHTS = ['read-patient-record', 'create-patient-record', 'read-patient-list', 'read-agenda', 'create-appointment', 'read-dashboard'];
  const names = async (client) => ({
    agenda: ((await client.get('/api/appointments')).body.appointments ?? []).map((row) => row.patient).join('|'),
    dashboard: JSON.stringify((await client.get('/api/dashboard')).body ?? {})
  });

  test('un rendez-vous sans agenda du cabinet B n\'apparaît jamais dans un agenda du cabinet A', async () => {
    const server = await startTestServer();
    try {
      const { a, b, officeB } = await twoOffices(server, RIGHTS);
      const created = await b.post('/api/patients', { sex: 'Femme', lastName: 'Sansagenda', firstName: 'Berthe', consentSigned: true });
      const patientB = created.body.patient?.id ?? created.body.id;
      // Pris sans agenda : rangé dans le premier agenda du cabinet B.
      const appointment = await b.post('/api/appointments', { patientId: patientB, startsAt: '2027-03-15T09:00:00.000Z', status: 'A confirmer', reason: '' });
      assert.equal(appointment.status, 201, appointment.raw);
      const db = new Database(server.dbPath);
      try {
        const calendarB = db.prepare('SELECT id FROM local_calendars WHERE office_id = ? ORDER BY display_order, id LIMIT 1').get(officeB).id;
        assert.equal(db.prepare('SELECT local_calendar_id FROM appointments ORDER BY id DESC LIMIT 1').get().local_calendar_id, calendarB);
        // Ancien rendez-vous du cabinet B enregistré sans agenda.
        db.prepare("UPDATE appointments SET local_calendar_id = NULL, office_id = ? WHERE patient_id = ?").run(officeB, patientB);
      } finally {
        db.close();
      }
      const seenByA = await names(a);
      assert.doesNotMatch(seenByA.agenda, /Sansagenda/);
      assert.doesNotMatch(seenByA.dashboard, /Sansagenda/);
      const seenByB = await names(b);
      assert.match(seenByB.agenda, /Sansagenda/, 'contrôle : B le voit dans son agenda');
      assert.match(seenByB.dashboard, /Sansagenda/);

      // Cabinet sans aucun agenda : le rendez-vous est refusé avec un message clair.
      const noCalendar = new Database(server.dbPath);
      try {
        noCalendar.pragma('foreign_keys = OFF');
        noCalendar.prepare('DELETE FROM local_calendars WHERE office_id = ?').run(officeB);
      } finally {
        noCalendar.close();
      }
      const refused = await b.post('/api/appointments', { patientId: patientB, startsAt: '2027-03-16T09:00:00.000Z', status: 'A confirmer', reason: '' });
      assert.equal(refused.status, 400, refused.raw);
      assert.match(refused.body.message, /Aucun agenda disponible pour ce cabinet/);
    } finally {
      await server.stop();
    }
  });

  test('un seul cabinet : rien ne change, le rendez-vous sans agenda reste visible', async () => {
    const server = await startTestServer();
    try {
      const { client } = await setupCleanInstance(server.baseUrl);
      const created = await client.post('/api/patients', { sex: 'Homme', lastName: 'Seul', firstName: 'Cabinet', consentSigned: true });
      const patientId = created.body.patient?.id ?? created.body.id;
      assert.equal((await client.post('/api/appointments', { patientId, startsAt: '2027-03-15T09:00:00.000Z', status: 'A confirmer', reason: '' })).status, 201);
      // Donnée ancienne : ni agenda, ni cabinet sur le rendez-vous et son patient.
      const db = new Database(server.dbPath);
      try {
        db.prepare('UPDATE appointments SET local_calendar_id = NULL, office_id = NULL').run();
        db.prepare('UPDATE patients SET office_id = NULL WHERE id = ?').run(patientId);
      } finally {
        db.close();
      }
      const seen = await names(client);
      assert.match(seen.agenda, /Seul/);
      assert.match(seen.dashboard, /Seul/);
    } finally {
      await server.stop();
    }
  });
});
