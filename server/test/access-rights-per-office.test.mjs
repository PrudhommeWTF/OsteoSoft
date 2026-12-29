// Droits par cabinet (revue du 17 décembre, constat 4 et « À vérifier » n° 8). Dans un cabinet, une
// personne a les droits de sa délégation dans CE cabinet, à défaut ceux de son profil de base. Avant,
// les droits de toutes ses délégations étaient fusionnés et valaient partout, et son profil de base
// était ignoré dès qu'elle avait une délégation.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { buildAccessRightsForPermissions, mergeAccessRights, normalizeAccessRights } from '../lib/access.mjs';
import { startTestServer, createClient, setupCleanInstance, createOffice, createUser, openTestDb, detachUser } from './helpers/harness.mjs';

const TITULAIRE = [
  'read-office-settings', 'update-office-settings', 'manage-data-rgpd', 'cancel-invoice', 'read-billing-kpis',
  'read-patient-list', 'search-patient-list', 'read-patient-record', 'create-consultation', 'read-agenda', 'create-appointment'
];
const PASSWORD_X = 'Dr-X!Titulaire2026';

/** @param {any} admin @param {string} label @param {string[]} permissions */
async function createProfile(admin, label, permissions) {
  const created = await admin.post('/api/access-profiles', { label });
  assert.equal(created.status, 201, created.raw);
  const id = created.body.profile.id;
  assert.equal((await admin.put(`/api/access-profiles/${id}/rights`, { rights: buildAccessRightsForPermissions(permissions) })).status, 204);
  return id;
}

/** @param {any} admin @param {number} officeId @param {number} userId @param {string} profileId */
async function delegate(admin, officeId, userId, profileId) {
  const r = await admin.post(`/api/offices/${officeId}/delegations`, { userId, profileId });
  assert.equal(r.status, 201, r.raw);
}

/** @param {string} baseUrl @param {string} username @param {string} password */
async function login(baseUrl, username, password) {
  const client = createClient(baseUrl);
  const r = await client.login(username, password);
  assert.equal(r.status, 200, r.raw);
  return client;
}

/**
 * Patient rangé dans un cabinet (la création le range dans le premier cabinet de la personne qui le crée).
 * @param {any} server @param {any} admin @param {string} lastName @param {number} officeId
 */
async function createPatient(server, admin, lastName, officeId) {
  const r = await admin.post('/api/patients', { sex: 'Femme', lastName, firstName: 'Test', consentSigned: true });
  assert.equal(r.status, 201, r.raw);
  const id = r.body.patient?.id ?? r.body.id;
  const db = new Database(server.dbPath);
  try {
    db.prepare('UPDATE patients SET office_id = ? WHERE id = ?').run(officeId, id);
  } finally {
    db.close();
  }
  return id;
}

/** @param {any} admin @param {number} patientId @param {number} officeId */
async function createInvoice(admin, patientId, officeId) {
  const r = await admin.post('/api/billing/invoices', {
    patientId, officeId, amountCents: 5000, status: 'impayee', issuedAt: new Date().toISOString(), currency: 'EUR',
    lineItems: [{ label: 'Consultation', quantity: 1, unitAmountHtCents: 5000, vatRate: 0, displayOrder: 0 }], payments: []
  });
  assert.equal(r.status, 201, r.raw);
  return r.body.invoice?.id ?? r.body.invoiceId ?? r.body.id;
}

/** @param {any} client @param {number} officeId */
async function officeRow(client, officeId) {
  const body = (await client.get('/api/offices')).body;
  return (body.offices ?? body).find((/** @type {any} */ o) => o.id === officeId);
}

test('titulaire dans A, assistante dans B : ses droits de titulaire ne valent que dans A', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId: officeA } = await setupCleanInstance(server.baseUrl);
    const officeB = await createOffice(admin, 'Cabinet B');
    const titulaire = await createProfile(admin, 'Titulaire', TITULAIRE);
    const drX = await createUser(admin, { username: 'dr-x', password: PASSWORD_X, profileId: 'cabinet-member', officeIds: [officeA, officeB] });
    await delegate(admin, officeA, drX, titulaire);
    await delegate(admin, officeB, drX, 'assistant');
    const patientA = await createPatient(server, admin, 'Patiente-A', officeA);
    const patientB = await createPatient(server, admin, 'Patiente-B', officeB);
    // Numéros de facture distincts entre A et B (sinon le deuxième cabinet bute sur l'unicité du numéro).
    assert.equal((await admin.put(`/api/offices/${officeB}`, { ...(await officeRow(admin, officeB)), invoiceNumberFormat: 'AAAAMM-XXXXXX' })).status, 200);
    const invoiceA = await createInvoice(admin, patientA, officeA);
    const invoiceB = await createInvoice(admin, patientB, officeB);
    const x = await login(server.baseUrl, 'dr-x', PASSWORD_X);

    // Dans A : tous ses droits de titulaire.
    const rowA = await officeRow(admin, officeA);
    assert.equal((await x.put(`/api/offices/${officeA}`, { ...rowA, city: 'Ville A' })).status, 200);
    assert.equal((await x.get(`/api/offices/${officeA}/delegations`)).status, 200);
    assert.equal((await x.post('/api/data-management/anonymize-expired', { patientIds: [patientA] })).status, 200);
    assert.equal((await x.get(`/api/billing/invoices/${invoiceA}`)).status, 200);

    // Dans B, l'attaque de la revue : réglages, délégations, factures, RGPD de B refusés.
    const rowB = await officeRow(admin, officeB);
    const putB = await x.put(`/api/offices/${officeB}`, { ...rowB, city: 'Piratée' });
    assert.equal(putB.status, 403, putB.raw);
    assert.equal((await x.get(`/api/offices/${officeB}/delegations`)).status, 403);
    assert.equal((await x.post(`/api/offices/${officeB}/delegations`, { userId: drX, profileId: 'assistant' })).status, 403);
    assert.equal((await x.del(`/api/billing/invoices/${invoiceB}`)).status, 403);
    assert.equal((await x.get(`/api/billing/invoices/${invoiceB}`)).status, 403);
    assert.equal((await x.post('/api/data-management/anonymize-expired', { patientIds: [patientB] })).status, 403);
    assert.ok(!((await x.get('/api/offices')).body.offices ?? []).some((/** @type {any} */ o) => o.id === officeB),
      'les réglages de B ne lui sont pas listés');
    assert.equal((await admin.get(`/api/billing/invoices/${invoiceB}`)).body.invoice.status, 'impayee');
    assert.equal((await officeRow(admin, officeB)).city ?? null, rowB.city ?? null);

    // La session décrit ses droits cabinet par cabinet (l'interface suit le cabinet en cours).
    const me = (await x.get('/api/auth/me')).body.user;
    assert.equal(me.rightsByOffice?.[officeA]?.['office-management']?.['update-office-settings'], true);
    assert.equal(me.rightsByOffice?.[officeB]?.['office-management']?.['update-office-settings'], false);
    assert.equal(me.rightsByOffice?.[officeB]?.agenda?.['read-agenda'], true);
    assert.equal(me.rightsByOffice?.[officeB]?.['patient-record']?.['cancel-invoice'], false);

    // Dans B, ses droits d'assistante restent : agenda et dossiers du cabinet.
    assert.equal((await x.get(`/api/appointments?officeId=${officeB}`)).status, 200);
    assert.equal((await x.get(`/api/patients/${patientB}`)).status, 200);
  } finally {
    await server.stop();
  }
});

test('sans délégation dans un cabinet, le profil de base s\'applique dans ce cabinet', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId: officeA } = await setupCleanInstance(server.baseUrl);
    const officeB = await createOffice(admin, 'Cabinet B');
    // Secrétaire dans A (profil de base, sans délégation), simple membre dans B (délégation sans droit).
    const secretary = await createUser(admin, { username: 'secretaire', password: PASSWORD_X, profileId: 'secretariat', officeIds: [officeA, officeB] });
    await delegate(admin, officeB, secretary, 'cabinet-member');
    const s = await login(server.baseUrl, 'secretaire', PASSWORD_X);

    // Avant : la délégation « Cabinet uniquement » de B effaçait son profil de secrétaire partout.
    assert.equal((await s.get(`/api/appointments?officeId=${officeA}`)).status, 200);
    assert.equal((await s.get(`/api/appointments?officeId=${officeB}`)).status, 403);

    // Sans filtre, son agenda ne montre que A : les rendez-vous de B restent hors de sa vue.
    // Chaque rendez-vous est pris par une personne de son cabinet, dans l'agenda de ce cabinet.
    await createUser(admin, { username: 'accueil-b', password: PASSWORD_X, profileId: 'secretariat', officeIds: [officeB] });
    const startsAt = '2027-03-15T09:00:00.000Z';
    for (const [client, officeId, lastName] of [[s, officeA, 'Rdv-A'], [await login(server.baseUrl, 'accueil-b', PASSWORD_X), officeB, 'Rdv-B']]) {
      const r = await client.post('/api/appointments', { startsAt, status: 'A confirmer', reason: '', patientLastName: lastName, patientFirstName: 'Test', officeId });
      assert.equal(r.status, 201, r.raw);
    }
    const agenda = await s.get('/api/appointments');
    assert.equal(agenda.status, 200, agenda.raw);
    const names = agenda.body.appointments.map((/** @type {any} */ a) => String(a.patient));
    assert.ok(names.some((name) => name.includes('Rdv-A')), JSON.stringify(names));
    assert.ok(!names.some((name) => name.includes('Rdv-B')), JSON.stringify(names));
  } finally {
    await server.stop();
  }
});

test('délégations : comparées aux droits du cabinet visé, pas de main sur plus fort que soi, PUT sans le champ ne les efface plus', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId: officeA } = await setupCleanInstance(server.baseUrl);
    const officeB = await createOffice(admin, 'Cabinet B');
    const titulaire = await createProfile(admin, 'Titulaire', TITULAIRE);
    const gestion = await createProfile(admin, 'Gestion du cabinet', ['read-office-settings', 'update-office-settings']);
    const forB = await createProfile(admin, 'Annulation de factures', ['cancel-invoice']);
    const drX = await createUser(admin, { username: 'dr-x', password: PASSWORD_X, profileId: 'cabinet-member', officeIds: [officeA, officeB] });
    const strong = await createUser(admin, { username: 'comptable', password: 'Comptable!2026x', profileId: 'cabinet-member', officeIds: [officeA, officeB] });
    const weak = await createUser(admin, { username: 'membre', password: 'Membre!2026xx', profileId: 'cabinet-member', officeIds: [officeA, officeB] });
    await delegate(admin, officeA, drX, titulaire);
    await delegate(admin, officeB, drX, gestion);
    await delegate(admin, officeA, strong, 'comptabilite');
    await delegate(admin, officeB, strong, 'comptabilite');
    await delegate(admin, officeA, weak, 'cabinet-member');
    const x = await login(server.baseUrl, 'dr-x', PASSWORD_X);
    const list = async (/** @type {number} */ officeId) =>
      (await admin.get(`/api/offices/${officeId}/delegations`)).body.delegations.map((/** @type {any} */ d) => [d.userId, d.profileId]);

    // Dans B, elle ne peut pas déléguer « annuler une facture » : elle ne l'a que dans A.
    const grantB = await x.post(`/api/offices/${officeB}/delegations`, { userId: weak, profileId: forB });
    assert.equal(grantB.status, 403, grantB.raw);
    // Dans A, si.
    assert.equal((await x.put(`/api/offices/${officeA}/delegations/${weak}`, { profileId: forB })).status, 200);

    // La comptable a, dans A comme dans B, des droits que Dr X n'a pas : sa délégation ne se touche pas.
    assert.equal((await x.put(`/api/offices/${officeA}/delegations/${strong}`, { profileId: 'cabinet-member' })).status, 403);
    assert.equal((await x.del(`/api/offices/${officeA}/delegations/${strong}`)).status, 403);
    assert.equal((await x.del(`/api/offices/${officeB}/delegations/${strong}`)).status, 403);
    const rowA = await officeRow(admin, officeA);
    const wipe = await x.put(`/api/offices/${officeA}`, { ...rowA, officeUserDelegations: [{ userId: drX, profileId: titulaire }] });
    assert.equal(wipe.status, 403, wipe.raw);
    assert.deepEqual((await list(officeA)).find(([userId]) => userId === strong), [strong, 'comptabilite']);

    // Retirer la délégation de quelqu'un qui a moins de droits qu'elle reste possible.
    assert.equal((await x.del(`/api/offices/${officeA}/delegations/${weak}`)).status, 200);

    // Enregistrer les réglages sans le champ des délégations les laisse en place.
    const before = await list(officeA);
    const { officeUserDelegations: _ignored, ...withoutDelegations } = rowA;
    const saved = await x.put(`/api/offices/${officeA}`, { ...withoutDelegations, city: 'Ville A' });
    assert.equal(saved.status, 200, saved.raw);
    assert.deepEqual(await list(officeA), before);
    assert.ok(before.length >= 2);

    // Une délégation reçue dans A ne donne rien dans B : le membre, devenu « Gestion » dans A, ne lit pas les réglages de B.
    assert.equal((await admin.put(`/api/offices/${officeA}/delegations/${drX}`, { profileId: titulaire })).status, 200);
    await delegate(admin, officeA, weak, gestion);
    const w = await login(server.baseUrl, 'membre', 'Membre!2026xx');
    assert.equal((await w.get(`/api/offices/${officeA}/delegations`)).status, 200);
    assert.equal((await w.get(`/api/offices/${officeB}/delegations`)).status, 403);
  } finally {
    await server.stop();
  }
});

test('installation à un seul cabinet : les droits sont exactement ceux d\'avant', async () => {
  const server = await startTestServer();
  try {
    const { client: admin, officeId } = await setupCleanInstance(server.baseUrl);
    const titulaire = await createProfile(admin, 'Titulaire', TITULAIRE);
    // Profil de base seul ; profil de base et délégation ; délégation seule ; aucun cabinet.
    const cases = [
      { username: 'base-seule', profileId: 'secretariat', officeIds: [officeId], delegation: null },
      { username: 'base-et-delegation', profileId: 'secretariat', officeIds: [officeId], delegation: titulaire },
      { username: 'delegation-seule', profileId: 'cabinet-member', officeIds: [], delegation: 'assistant' },
      { username: 'sans-cabinet', profileId: 'comptabilite', officeIds: [], delegation: null }
    ];
    const db = openTestDb(server);
    const profileRights = (/** @type {string} */ id) =>
      normalizeAccessRights(JSON.parse(db.prepare('SELECT rights_json FROM access_profiles WHERE id = ?').get(id).rights_json), false);
    try {
      for (const c of cases) {
        const userId = await createUser(admin, { username: c.username, password: PASSWORD_X, profileId: c.profileId, officeIds: c.officeIds });
        if (c.delegation) await delegate(admin, officeId, userId, c.delegation);
        // Compte d'une ancienne installation : l'application n'en crée plus sans cabinet.
        else if (c.officeIds.length === 0) detachUser(server.dbPath, userId);
        // Ancienne règle : les délégations fusionnées si la personne en a, sinon son profil de base.
        const expected = mergeAccessRights([profileRights(c.delegation ?? c.profileId)]);
        const me = (await (await login(server.baseUrl, c.username, PASSWORD_X)).get('/api/auth/me')).body.user;
        assert.deepEqual(me.rights, expected, c.username);
        const hasOffice = c.officeIds.length > 0 || c.delegation !== null;
        assert.deepEqual(me.officeIds, hasOffice ? [officeId] : [], c.username);
        // (rightsByOffice n'existe que depuis les droits par cabinet : ce test passe avant comme après.)
        if (hasOffice && me.rightsByOffice) {
          assert.deepEqual(me.rightsByOffice[officeId], expected, c.username);
        }
      }
    } finally {
      db.close();
    }
  } finally {
    await server.stop();
  }
});
