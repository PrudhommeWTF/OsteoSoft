import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { startTestServer, setupCleanInstance, DEFAULT_ADMIN_PASSWORD } from './helpers/harness.mjs';

/** @type {any} */
let server;
/** @type {any} */
let admin;
/** @type {number} */
let officeId;
/** @type {string} */
let token;

// Appel porteur : jeton d'intégration, SANS cookie de session ni CSRF.
async function bearer(method, path, body) {
  const headers = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${server.baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const raw = await res.text();
  let json;
  try { json = raw ? JSON.parse(raw) : undefined; } catch { json = undefined; }
  return { status: res.status, body: json, raw };
}

before(async () => {
  server = await startTestServer();
  const s = await setupCleanInstance(server.baseUrl);
  admin = s.client;
  officeId = s.officeId;
  const r = await admin.post('/api/integrations/doctolib/tokens', { label: 'Extension', officeId, password: s.adminPassword });
  assert.equal(r.status, 201, r.raw?.slice(0, 300));
  assert.ok(r.body.token?.startsWith('osteo_dl_'), 'jeton en clair renvoyé une fois');
  token = r.body.token;
});
after(async () => { await server?.stop(); });

describe('Routes intégration Doctolib (auth par jeton)', () => {
  test('le jeton donne accès à la recherche patient (pré-vérification)', async () => {
    // Patient créé côté session classique.
    const created = await admin.post('/api/patients', {
      sex: 'Homme', lastName: 'DURANDOCTO', firstName: 'Pierre', birthDate: '1980-05-01'
    });
    assert.equal(created.status, 201, created.raw?.slice(0, 300));

    const match = await bearer('GET', '/api/patients?search=durandocto');
    assert.equal(match.status, 200, match.raw?.slice(0, 300));
    const list = match.body?.patients ?? match.body ?? [];
    assert.ok(
      JSON.stringify(list).toLowerCase().includes('durandocto'),
      'le patient existant est trouvé via le jeton'
    );
  });

  test('le jeton crée un patient (bouton « Créer le patient »)', async () => {
    const r = await bearer('POST', '/api/patients', {
      sex: 'Femme', lastName: 'NOUVEAUDOCTO', firstName: 'Marie', birthDate: '1992-03-15',
      mobilePhone: '0601020304'
    });
    assert.equal(r.status, 201, r.raw?.slice(0, 300));
    assert.ok(Number.isInteger(r.body?.patient?.id), 'id patient renvoyé');
  });

  test('le jeton crée un rendez-vous lié au patient (bouton « Créer le RDV »)', async () => {
    const p = await bearer('POST', '/api/patients', {
      sex: 'Homme', lastName: 'RDVDOCTO', firstName: 'Jean', birthDate: '1975-09-09'
    });
    assert.equal(p.status, 201, p.raw?.slice(0, 300));
    const patientId = p.body.patient.id;

    const r = await bearer('POST', '/api/appointments', {
      patientId,
      startsAt: '2027-01-15T09:00:00+01:00',
      status: 'A confirmer',
      reason: 'Import Doctolib',
      officeId
    });
    assert.equal(r.status, 201, r.raw?.slice(0, 300));

    // Re-clic : même patient, même instant (écrit en UTC) -> refusé, pas de doublon.
    const again = await bearer('POST', '/api/appointments', {
      patientId,
      startsAt: '2027-01-15T08:00:00Z',
      status: 'A confirmer',
      reason: 'Import Doctolib',
      officeId
    });
    assert.equal(again.status, 409, again.raw?.slice(0, 300));

    // Pré-vérification à l'ouverture du RDV : présent à cet instant, absent une heure après.
    const q = (startsAt) => bearer('GET',
      `/api/integrations/doctolib/appointment-exists?patientId=${patientId}&startsAt=${encodeURIComponent(startsAt)}`);
    const before = await q('2027-01-15T09:00:00+01:00');
    assert.equal(before.body?.exists, true);
    assert.equal(before.body?.consultationId, null, 'pas encore de consultation');
    const agendaStatuses = async () => {
      const dashboard = await admin.get('/api/dashboard');
      const list = await admin.get('/api/appointments');
      return [dashboard.body.events, list.body.appointments].map((items) => items.find((a) => a.id === r.body.appointment.id)?.status);
    };
    assert.deepEqual(await agendaStatuses(), ['A confirmer', 'A confirmer']);
    assert.equal((await q('2027-01-15T10:00:00+01:00')).body?.exists, false);

    // Une consultation du patient ce jour-là est signalée, avec son id pour le lien direct.
    const c = await admin.post(`/api/patients/${patientId}/consultations`, {
      startedAt: '2027-01-15T08:05:00.000Z', officeId
    });
    assert.equal(c.status, 201, c.raw?.slice(0, 300));
    assert.equal((await q('2027-01-15T09:00:00+01:00')).body?.consultationId, c.body.consultation.id);
    assert.equal((await q('2027-01-16T09:00:00+01:00')).body?.consultationId, null, 'autre jour : aucune');
    // Dans l'agenda, le RDV n'est plus « À confirmer » une fois sa consultation créée.
    assert.deepEqual(await agendaStatuses(), ['Termine', 'Termine']);
  });

  test('un jeton révoqué est refusé (401)', async () => {
    const issued = await admin.post('/api/integrations/doctolib/tokens', { label: 'jetable', password: DEFAULT_ADMIN_PASSWORD });
    const tmp = issued.body.token;
    const del = await admin.del(`/api/integrations/doctolib/tokens/${issued.body.id}`);
    assert.equal(del.status, 200);

    const res = await fetch(`${server.baseUrl}/api/patients?search=x`, {
      headers: { Authorization: `Bearer ${tmp}` }
    });
    assert.equal(res.status, 401, 'jeton révoqué rejeté');
  });

  test('le jeton ne vaut que sur les routes d intégration (cloisonnement)', async () => {
    // /api/offices n utilise pas l auth alternative : le jeton y est sans effet.
    const res = await fetch(`${server.baseUrl}/api/offices`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(res.status, 401, 'jeton refusé hors périmètre');
  });
});
