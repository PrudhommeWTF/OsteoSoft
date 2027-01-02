// Agenda sur le téléphone : fichier .ics et lien privé. Ce qui part chez Apple ou Google ne doit
// contenir ni nom, ni motif, ni libellé, et le lien n'ouvre que le calendrier de sa propriétaire.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import Database from 'better-sqlite3';

import { startTestServer, createClient, setupCleanInstance, createUser, downloadBackup, ADMIN_USERNAME } from './helpers/harness.mjs';
import { twoOffices, PASSWORD_A, PASSWORD_B } from './helpers/two-offices.mjs';
import { buildIcs, patientInitials } from '../lib/calendar-feed.mjs';
import { buildAccessRightsForPermissions } from '../lib/access.mjs';

const HTTPS = { OSTEOSOFT_PUBLIC_URL: 'https://agenda-test.example.fr' };
const PERMISSIONS = ['read-agenda', 'create-appointment', 'edit-appointment', 'delete-appointment', 'read-patient-list', 'read-patient-record', 'create-patient-record'];
const ROUTE = '/api/agenda/phone-calendar';
const DAY = 86_400_000;

/** Instant à `days` jours d'ici, à la minute. */
const inDays = (days) => new Date(Math.floor((Date.now() + days * DAY) / 60_000) * 60_000).toISOString();
const stamp = (iso) => iso.replace(/[-:]|\.\d{3}/g, '');
const events = (ics) => ics.split('BEGIN:VEVENT').slice(1).map((block) => Object.fromEntries(
  block.split('\r\n').filter((line) => line.includes(':')).map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1)])
));

function withDb(server, run) {
  const db = new Database(server.dbPath);
  try { return run(db); } finally { db.close(); }
}

/** Lecture comme le ferait un téléphone : sans session, avec la seule adresse. */
const read = (server, url) => fetch(`${server.baseUrl}${new URL(url).pathname}`);

async function createLink(client, password, showInitials = false) {
  const created = await client.post(`${ROUTE}/link`, { password, showInitials });
  assert.equal(created.status, 201, created.raw);
  return created.body.url;
}

async function appointment(client, body) {
  const created = await client.post('/api/appointments', { status: 'A confirmer', reason: '', ...body });
  assert.equal(created.status, 201, created.raw);
  return created.body.appointment.id;
}

describe('Fichier iCalendar', () => {
  test('heures en UTC, lignes CRLF, titre et identifiant', () => {
    const ics = buildIcs([{ uid: 'a@osteosoft', start: Date.parse('2027-07-07T08:00:00Z'), end: Date.parse('2027-07-07T08:45:00Z'), title: 'Rendez-vous' }], new Date('2027-01-01T00:00:00Z'));
    assert.match(ics, /^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\n/);
    assert.match(ics, /UID:a@osteosoft\r\nDTSTAMP:20270101T000000Z\r\nDTSTART:20270707T080000Z\r\nDTEND:20270707T084500Z\r\nSUMMARY:Rendez-vous\r\n/);
    assert.match(ics, /END:VCALENDAR\r\n$/);
    assert.doesNotMatch(ics.replaceAll('\r\n', ''), /[\r\n]/);
  });

  test('initiales : lettres seulement, même avec des caractères spéciaux', () => {
    assert.equal(patientInitials("D'ARTAGNAN Élodie", {}), 'DÉ');
    assert.equal(patientInitials(';\r\nBEGIN:VEVENT, "Zoé"', { lastName: ';\r\nBEGIN:VEVENT,', firstName: '"Zoé"' }), 'BZ');
    assert.equal(patientInitials('DE LA FONTAINE Jean', { lastName: 'DE LA FONTAINE', firstName: 'Jean' }), 'DJ');
    assert.equal(patientInitials('', {}), '');
  });
});

test('contenu : ses rendez-vous seulement, sans nom, motif ni libellé ; déplacement, annulation, heures', async () => {
  const server = await startTestServer({ env: HTTPS });
  try {
    const { admin, officeA, officeB, a, b, userA } = await twoOffices(server, PERMISSIONS);
    const patient = await a.post('/api/patients', {
      sex: 'Femme', lastName: 'ZYGOMATIQUE;,\\', firstName: 'Élodie', officeId: officeA, consentSigned: true,
      mobilePhone: '0611223344', email: 'elodie.fictive@example.fr'
    });
    assert.equal(patient.status, 201, patient.raw);
    const patientId = patient.body.patient.id;
    withDb(server, (db) => {
      db.prepare('UPDATE offices SET default_session_duration_minutes = 45 WHERE id = ?').run(officeA);
      db.prepare("INSERT INTO local_calendars (name, color_hex, office_id) VALUES ('Agenda B', '#336699', ?)").run(officeB);
    });
    const mine = { practitioner: 'resp-a Test', officeId: officeA };

    const start = inDays(5);
    const personal = inDays(6);
    const visit = await appointment(a, { ...mine, patientId, startsAt: start, reason: 'Lombalgie secrète' });
    await appointment(a, { ...mine, isPrivate: true, privateReason: 'Chez le notaire', startsAt: personal });
    const past = inDays(-10);
    const far = inDays(400);
    await appointment(a, { ...mine, patientId, startsAt: past });
    await appointment(a, { ...mine, patientId, startsAt: inDays(-40) });
    await appointment(a, { ...mine, patientId, startsAt: far });
    // Un collègue du même cabinet, puis l'autre cabinet.
    const colleague = inDays(7);
    await appointment(admin, { practitioner: 'resp-b Test', officeId: officeA, patientId, startsAt: colleague });
    const elsewhere = inDays(9);
    await appointment(b, { practitioner: 'resp-b Test', officeId: officeB, isPrivate: true, privateReason: 'Autre cabinet', startsAt: elsewhere });
    // Mon nom, mais dans un cabinet auquel je n'ai pas accès.
    const forbidden = inDays(11);
    withDb(server, (db) => db.prepare("INSERT INTO appointments (patient_id, starts_at, reason_cipher, status, office_id, user_id) VALUES (?, ?, '', 'A confirmer', ?, ?)")
      .run(patientId, forbidden, officeB, userA));

    const url = await createLink(a, PASSWORD_A);
    const response = await read(server, url);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/calendar; charset=utf-8/);
    assert.match(response.headers.get('cache-control'), /no-store/);
    const ics = await response.text();
    const list = events(ics);
    assert.deepEqual(list.map((e) => [e.DTSTART, e.SUMMARY]), [
      [stamp(past), 'Rendez-vous'], [stamp(start), 'Rendez-vous'], [stamp(personal), 'Indisponible']
    ]);
    assert.doesNotMatch(ics, /ZYGO|lodie|Lombalgie|notaire|Autre cabinet|0611223344|example\.fr|http/i);
    for (const other of [colleague, elsewhere, forbidden]) assert.ok(!ics.includes(stamp(other)));

    assert.equal(list[1].DTEND, stamp(new Date(Date.parse(start) + 45 * 60_000).toISOString()), 'durée des réglages du cabinet');

    // Fichier : à venir seulement, y compris au-delà d'un an, jamais les anciens.
    const file = await a.get(`${ROUTE}/file`);
    assert.equal(file.status, 200);
    assert.deepEqual(events(file.raw).map((e) => e.DTSTART), [stamp(start), stamp(personal), stamp(far)]);
    assert.doesNotMatch(file.raw, /SUMMARY:Rendez-vous ./);
    assert.match((await a.get(`${ROUTE}/file?initials=1`)).raw, /SUMMARY:Rendez-vous ZÉ\r\n/);

    // Déplacé : même identifiant, nouvelle heure, un seul exemplaire. Annulé : disparu.
    const moved = inDays(12);
    const rescheduled = await a.patch(`/api/appointments/${visit}/reschedule`, { startsAt: moved });
    assert.ok(rescheduled.status < 300, rescheduled.raw);
    const after = events(await (await read(server, url)).text());
    assert.deepEqual(after.filter((e) => e.UID === list[1].UID).map((e) => e.DTSTART), [stamp(moved)]);
    const cancelled = await a.patch(`/api/appointments/${visit}/cancel`, { reason: 'Empêchement' });
    assert.ok(cancelled.status < 300, cancelled.raw);
    assert.ok(!events(await (await read(server, url)).text()).some((e) => e.UID === list[1].UID));

    // Initiales : seulement si l'option est active, et jamais sur un créneau personnel.
    const withInitials = await (await read(server, await createLink(a, PASSWORD_A, true))).text();
    assert.match(withInitials, /SUMMARY:Rendez-vous ZÉ\r\n/);
    assert.match(withInitials, /SUMMARY:Indisponible\r\n/);
    assert.doesNotMatch(withInitials, /ZYGO|lodie/i);

    // 10 h à Paris, été comme hiver, même pour une heure enregistrée sans fuseau.
    const year = new Date().getFullYear() + 1;
    withDb(server, (db) => {
      const add = db.prepare("INSERT INTO appointments (patient_id, starts_at, reason_cipher, status, office_id, user_id) VALUES (?, ?, '', 'A confirmer', ?, ?)");
      add.run(patientId, `${year}-01-20T10:00`, officeA, userA);
      add.run(patientId, `${year}-07-20T10:00`, officeA, userA);
    });
    const seasons = events((await a.get(`${ROUTE}/file`)).raw).map((e) => e.DTSTART);
    assert.ok(seasons.includes(`${year}0120T090000Z`), 'hiver : 10 h = 9 h UTC');
    assert.ok(seasons.includes(`${year}0720T080000Z`), 'été : 10 h = 8 h UTC');
  } finally {
    await server.stop();
  }
});

test('rendez-vous sans praticien : le sien si on est seul dans le cabinet, sinon annoncé comme absent', async () => {
  const server = await startTestServer({ env: HTTPS });
  try {
    const { client, officeId } = await setupCleanInstance(server.baseUrl);
    await appointment(client, { isPrivate: true, privateReason: 'Sans praticien', startsAt: inDays(3), officeId });
    await appointment(client, { isPrivate: true, privateReason: 'Ancien collègue', startsAt: inDays(4), officeId, practitioner: 'Personne Inconnue' });
    assert.equal(events((await client.get(`${ROUTE}/file`)).raw).length, 1);
    assert.equal((await client.get(ROUTE)).body.unassigned, 1);

    await createUser(client, { username: 'collegue', password: 'Collegue-2026!xy', profileId: 'super-admin', officeIds: [officeId] });
    assert.equal(events((await client.get(`${ROUTE}/file`)).raw).length, 0);
    assert.equal((await client.get(ROUTE)).body.unassigned, 2);
  } finally {
    await server.stop();
  }
});

test('lien : mot de passe, un seul par personne, refus identiques, aucune autre route, aucune trace du jeton', async () => {
  const server = await startTestServer({ env: HTTPS });
  try {
    const { admin, adminPassword, a, userA, profileId, officeA } = await twoOffices(server, PERMISSIONS);
    assert.equal((await a.get(ROUTE)).body.link, null, 'désactivé par défaut');
    assert.equal((await a.post(`${ROUTE}/link`, {})).status, 403);
    assert.equal((await a.post(`${ROUTE}/link`, { password: 'Faux-2026!xyz' })).status, 403);
    assert.equal((await createClient(server.baseUrl).get(ROUTE)).status, 401);

    const first = await createLink(a, PASSWORD_A);
    assert.match(first, /^https:\/\/agenda-test\.example\.fr\/api\/calendar-feed\/osteo_cal_[0-9a-f]{64}\.ics$/);
    assert.equal((await a.get(ROUTE)).body.link.lastReadAt, null);
    assert.equal((await read(server, first)).status, 200);
    const state = (await a.get(ROUTE));
    assert.ok(state.body.link.lastReadAt, 'dernière lecture visible');
    assert.ok(!state.raw.includes('osteo_cal_'), 'adresse jamais redonnée');

    // Un nouveau lien annule l'ancien ; faux, remplacé ou mal écrit : la même réponse.
    const second = await createLink(a, PASSWORD_A);
    const token = /osteo_cal_[0-9a-f]+/.exec(second)[0];
    const refusal = async (path, options) => {
      const response = await fetch(`${server.baseUrl}${path}`, options);
      return `${response.status} ${response.headers.get('cache-control')} ${await response.text()}`;
    };
    const expected = await refusal(new URL(first).pathname);
    assert.match(expected, /^404 private, no-store/);
    for (const path of [`/api/calendar-feed/osteo_cal_${'0'.repeat(64)}.ics`, '/api/calendar-feed/', '/api/calendar-feed/%E0%A4%A.ics', `/api/calendar-feed/${token}`, `/api/calendar-feed/${token}.ics/x`]) {
      assert.equal(await refusal(path), expected, path);
    }
    assert.equal(await refusal(new URL(second).pathname, { method: 'POST' }), expected);

    // Le jeton n'ouvre aucune autre route.
    for (const path of ['/api/appointments', '/api/patients', '/api/auth/me', ROUTE, `${ROUTE}/file`, '/api/integrations/doctolib/appointment-exists?patientId=1&startsAt=2027-01-01']) {
      for (const headers of [{ Authorization: `Bearer ${token}` }, { Cookie: `osteosoft_session=${token}` }]) {
        assert.equal((await fetch(`${server.baseUrl}${path}`, { headers })).status, 401, path);
      }
    }

    // Droit retiré : le lien cesse de marcher ; rendu : il remarche.
    const rights = (list) => admin.put(`/api/access-profiles/${profileId}/rights`, { rights: buildAccessRightsForPermissions(list) });
    assert.equal((await rights(['read-patient-list'])).status, 204);
    assert.equal(await refusal(new URL(second).pathname), expected);
    assert.equal((await rights(PERMISSIONS)).status, 204);
    assert.equal((await read(server, second)).status, 200);
    // Cabinet retiré : ses rendez-vous disparaissent.
    await appointment(a, { practitioner: 'resp-a Test', officeId: officeA, isPrivate: true, privateReason: 'x', startsAt: inDays(2) });
    assert.equal(events(await (await read(server, second)).text()).length, 1);
    withDb(server, (db) => {
      db.prepare('DELETE FROM user_offices WHERE user_id = ?').run(userA);
      db.prepare('UPDATE users SET office_id = NULL WHERE id = ?').run(userA);
    });
    assert.equal(events(await (await read(server, second)).text()).length, 0);

    // Compte désactivé directement en base : refus à la lecture, sans attendre une révocation.
    withDb(server, (db) => db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(userA));
    assert.equal(await refusal(new URL(second).pathname), expected);
    withDb(server, (db) => db.prepare('UPDATE users SET is_active = 1 WHERE id = ?').run(userA));

    // Mêmes règles que les jetons Doctolib : sessions fermées, suppression, restauration.
    const revoked = await createLink(admin, adminPassword);
    assert.equal((await admin.post('/api/auth/sessions/revoke-others', {})).status, 200);
    assert.equal(await refusal(new URL(revoked).pathname), expected);
    const removed = await createLink(admin, adminPassword);
    assert.equal((await admin.del(`${ROUTE}/link`)).status, 204);
    assert.equal(await refusal(new URL(removed).pathname), expected);
    assert.equal((await admin.get(ROUTE)).body.link, null);

    const last = await createLink(admin, adminPassword);
    const stored = withDb(server, (db) => db.prepare('SELECT token_sha256 FROM calendar_feed_tokens').all().map((row) => row.token_sha256));
    assert.ok(stored.length > 0 && stored.every((hash) => /^[0-9a-f]{64}$/.test(hash) && !last.includes(hash)));
    const backup = await downloadBackup(admin);
    const backupText = JSON.stringify(backup);
    assert.ok(!backupText.includes('osteo_cal_') && stored.every((hash) => !backupText.includes(hash)), 'ni jeton ni empreinte dans la sauvegarde');
    const audit = withDb(server, (db) => JSON.stringify(db.prepare('SELECT * FROM audit_logs').all()));
    assert.match(audit, /calendar_feed_tokens/, 'création journalisée');
    assert.ok(!audit.includes('osteo_cal_') && !audit.includes('/api/calendar-feed'), 'jeton absent du journal d\'audit');
    assert.ok(!server.logs().includes('osteo_cal_') && !server.logs().includes('calendar-feed'), 'jeton absent des journaux du serveur');

    assert.equal((await admin.post('/api/data-management/restore', backup)).status, 200);
    assert.equal(await refusal(new URL(last).pathname), expected, 'lien tombé avec la restauration');
  } finally {
    await server.stop();
  }
});

test('lien : tombe quand le mot de passe change ou que le compte est désactivé puis réactivé', async () => {
  const server = await startTestServer({ env: HTTPS });
  try {
    const { admin, a, b, userB } = await twoOffices(server, PERMISSIONS);
    const urlA = await createLink(a, PASSWORD_A);
    const { profile } = (await a.get('/api/profile/me')).body;
    const changed = await a.put('/api/profile/me', { ...profile, password: 'Nouv3au!MotDePasse', currentPassword: PASSWORD_A });
    assert.ok(changed.status < 300, changed.raw);
    assert.equal((await read(server, urlA)).status, 404);

    const urlB = await createLink(b, PASSWORD_B);
    const user = (await admin.get('/api/users')).body.users.find((entry) => entry.id === userB);
    for (const isActive of [false, true]) {
      const updated = await admin.put(`/api/users/${userB}`, { ...user, isActive });
      assert.ok(updated.status < 300, updated.raw);
      assert.equal((await read(server, urlB)).status, 404);
    }
  } finally {
    await server.stop();
  }
});

test('lien : nombre d\'essais limité', async () => {
  const server = await startTestServer({ env: HTTPS });
  try {
    const statuses = [];
    for (let i = 0; i < 61; i += 1) statuses.push((await fetch(`${server.baseUrl}/api/calendar-feed/osteo_cal_${i}.ics`)).status);
    assert.equal(statuses[59], 404);
    assert.equal(statuses[60], 429);
  } finally {
    await server.stop();
  }
});

/** Connexion par l'adresse `host`, comme derrière un reverse proxy qui annonce `proto`. */
function loginThrough(server, { host, proto }, username, password) {
  const payload = JSON.stringify({ username, password });
  return new Promise((resolve, reject) => {
    const req = request(new URL('/api/auth/login', server.baseUrl), {
      method: 'POST',
      headers: { Host: host, 'X-Forwarded-Proto': proto, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

test('sans OSTEOSOFT_PUBLIC_URL : le lien prend l\'adresse de la dernière connexion d\'un administrateur', async () => {
  const server = await startTestServer({ env: { OSTEOSOFT_PUBLIC_URL: '', TRUST_PROXY: 'true' } });
  try {
    const { admin, adminPassword } = await twoOffices(server, PERMISSIONS);
    assert.equal((await admin.get(ROUTE)).body.linkProblem, 'insecure');

    assert.equal(await loginThrough(server, { host: 'cabinet.example', proto: 'https' }, ADMIN_USERNAME, adminPassword), 200);
    assert.equal((await admin.get(ROUTE)).body.linkProblem, null);
    const url = await createLink(admin, adminPassword);
    assert.match(url, /^https:\/\/cabinet\.example\/api\/calendar-feed\/osteo_cal_[0-9a-f]{64}\.ics$/);

    // Un compte qui n'est pas administrateur ne change pas l'adresse des liens.
    assert.equal(await loginThrough(server, { host: 'piege.example', proto: 'https' }, 'resp-a', PASSWORD_A), 200);
    assert.match(await createLink(admin, adminPassword), /^https:\/\/cabinet\.example\//);

    // Administrateur revenu en http : plus de nouveau lien, mais l'ancien reste lisible, visible et supprimable.
    const current = await createLink(admin, adminPassword);
    assert.equal(await loginThrough(server, { host: '192.0.2.10:4199', proto: 'http' }, ADMIN_USERNAME, adminPassword), 200);
    const state = (await admin.get(ROUTE)).body;
    assert.equal(state.linkProblem, 'insecure');
    assert.ok(state.link);
    assert.equal((await admin.post(`${ROUTE}/link`, { password: adminPassword })).status, 409);
    assert.equal((await read(server, current)).status, 200);
    assert.equal((await admin.del(`${ROUTE}/link`)).status, 204);
    assert.equal((await read(server, current)).status, 404);
  } finally {
    await server.stop();
  }
});

test('OSTEOSOFT_PUBLIC_URL réglée : elle passe avant l\'adresse de connexion', async () => {
  const server = await startTestServer({ env: { ...HTTPS, TRUST_PROXY: 'true' } });
  try {
    const { client: admin, adminPassword } = await setupCleanInstance(server.baseUrl);
    assert.equal(await loginThrough(server, { host: 'cabinet.example', proto: 'https' }, ADMIN_USERNAME, adminPassword), 200);
    assert.ok((await createLink(admin, adminPassword)).startsWith(`${HTTPS.OSTEOSOFT_PUBLIC_URL}/`));
  } finally {
    await server.stop();
  }
});

for (const [name, url, problem] of [['inconnue', '', 'missing'], ['en http', 'http://192.0.2.10:4199', 'insecure']]) {
  test(`adresse ${name} : pas de lien, le fichier reste disponible`, async () => {
    const server = await startTestServer({ env: { OSTEOSOFT_PUBLIC_URL: url } });
    try {
      const { client, adminPassword } = await setupCleanInstance(server.baseUrl);
      withDb(server, (db) => db.prepare("DELETE FROM config WHERE key = 'public_origin'").run());
      assert.equal((await client.get(ROUTE)).body.linkProblem, problem);
      assert.equal((await client.post(`${ROUTE}/link`, { password: adminPassword })).status, 409);
      assert.equal((await client.get(`${ROUTE}/file`)).status, 200);
    } finally {
      await server.stop();
    }
  });
}
