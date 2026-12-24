// Générateur de démonstration (server/scripts/seed-demo.mjs) : garde-fous, reproductibilité,
// sauvegarde et restauration sans perte, aucun secret dans les journaux.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { startTestServer, createClient, setupCleanInstance, downloadBackup, openTestDb, decryptField, prepareDemoInstance, hostedExclusion } from './helpers/harness.mjs';

const SCRIPTS = join(import.meta.dirname, '..', 'scripts');

/** Lance le générateur dans le dossier et avec la clé du serveur, comme dans le conteneur. */
function seed(server, args = [], env = {}) {
  return spawnSync(process.execPath, [join(SCRIPTS, 'seed-demo.mjs'), '--patients', '12', ...args], {
    cwd: server.dir,
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'development', OSTEOSOFT_DATA_KEY: server.dataKey, OSTEOSOFT_DEMO: '1', ...server.modeEnv, ...env }
  });
}

const tableCount = (server, table) => {
  const db = openTestDb(server);
  try { return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n); } finally { db.close(); }
};
const isDemo = async (server) => (await createClient(server.baseUrl).get('/api/setup/status')).body.demoInstance === true;
/** Comptes affichés à la fin : [identifiant, mot de passe]. */
const accounts = (stdout) => [...stdout.matchAll(/identifiant : (\S+)\n\s+mot de passe : (\S+)/g)].map((m) => [m[1], m[2]]);

/** Contenu métier de la base, déchiffré et sans identifiants techniques : pour comparer deux jeux. */
function snapshot(server) {
  const db = openTestDb(server);
  try {
    const name = (cipher) => decryptField(server.dataKey, cipher);
    return {
      patients: db.prepare('SELECT cipher_full_name, cipher_phone, birth_date, sex FROM patients').all()
        .map((row) => `${name(row.cipher_full_name)}|${row.cipher_phone ? name(row.cipher_phone) : ''}|${row.birth_date}|${row.sex}`).sort(),
      consultations: db.prepare('SELECT started_at AS t, practitioner FROM consultations').all().map((row) => `${row.t}|${row.practitioner}`).sort(),
      invoices: db.prepare('SELECT amount_cents, status FROM invoices').all().map((row) => `${row.amount_cents}|${row.status}`).sort(),
      counts: ['users', 'patient_antecedents', 'patient_relations', 'appointments', 'invoice_payments', 'accounting_deposits',
        'directory_contacts', 'patient_documents', 'user_mfa_totp'].map((table) => `${table}:${db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n}`)
    };
  } finally {
    db.close();
  }
}

test('refusé sans OSTEOSOFT_DEMO=1 : rien n\'est écrit', async () => {
  const server = await startTestServer();
  try {
    for (const value of ['', '0', 'true']) {
      const run = seed(server, [], { OSTEOSOFT_DEMO: value });
      assert.equal(run.status, 1);
      assert.match(run.stderr, /qu'avec OSTEOSOFT_DEMO=1/);
    }
    assert.equal(tableCount(server, 'offices'), 0);
    assert.equal(await isDemo(server), false);
  } finally {
    await server.stop();
  }
});

test('auto-hébergé : refusé sur une base qui contient des données sans marqueur, --reset aussi', { skip: hostedExclusion('demo-base-reelle') }, async () => {
  const server = await startTestServer();
  try {
    const { client } = await setupCleanInstance(server.baseUrl);
    assert.equal((await client.post('/api/patients', { sex: 'Femme', lastName: 'Réelle', firstName: 'Anne', consentSigned: true })).status, 201);
    const run = seed(server);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /contient des données et n'est pas une instance de démonstration/);
    const reset = seed(server, ['--reset']);
    assert.equal(reset.status, 1);
    assert.match(reset.stderr, /--reset refusé/);
    assert.equal(tableCount(server, 'patients'), 1);
    assert.equal(tableCount(server, 'users'), 1);
    assert.equal(await isDemo(server), false);
  } finally {
    await server.stop();
  }

  // Un cabinet créé par l'assistant, même sans patient, est une instance réelle.
  const office = await startTestServer();
  try {
    await setupCleanInstance(office.baseUrl);
    assert.equal(seed(office).status, 1);
    assert.equal(tableCount(office, 'patients'), 0);
    assert.equal(await isDemo(office), false);
  } finally {
    await office.stop();
  }
});

test('auto-hébergé : --reset refusé sur une base vide sans marqueur', async () => {
  const server = await startTestServer();
  try {
    const run = seed(server, ['--reset']);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /--reset refusé/);
    assert.equal(await isDemo(server), false);
  } finally {
    await server.stop();
  }
});

test('auto-hébergé : base vide → démo ; seconde génération refusée sans --reset, régénérée avec', { skip: hostedExclusion('demo-base-vide') }, async () => {
  const server = await startTestServer();
  try {
    const first = seed(server);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(await isDemo(server), true);
    assert.equal(tableCount(server, 'patients'), 12);
    const [[adminUser, adminPassword], ...others] = accounts(first.stdout);
    assert.equal(adminUser, 'admin');
    assert.equal(others.length, 6);
    assert.ok(others.every(([username]) => username.endsWith('@example.com')));
    assert.match(first.stdout, /clé TOTP \(à saisir dans une application d'authentification\) : [A-Z2-7]{32}/);

    // Le compte admin/admin d'avant l'installation n'existe plus : son mot de passe a été remplacé.
    assert.equal((await createClient(server.baseUrl).login('admin', 'admin')).status, 401);
    const admin = createClient(server.baseUrl);
    assert.equal((await admin.login(adminUser, adminPassword)).status, 200);
    // Le compte à double authentification demande son code.
    const claire = await createClient(server.baseUrl).login(others[0][0], others[0][1]);
    assert.equal(claire.body.mfaRequired, true);

    // Données fictives : e-mails @example.com, téléphones des plages de fiction de l'Arcep.
    const patients = (await admin.get('/api/patients')).body;
    const text = JSON.stringify(patients);
    for (const email of text.match(/[\w.+-]+@[\w.-]+/g) ?? []) assert.match(email, /@example\.com$/);
    for (const phone of text.match(/0\d(?: \d\d){4}/g) ?? []) assert.match(phone, /^0(1 99 00|2 61 91|3 53 01|4 65 71|5 36 49|6 39 98)/);

    const again = seed(server);
    assert.equal(again.status, 1);
    assert.match(again.stderr, /--reset/);
    assert.equal(tableCount(server, 'patients'), 12);

    const reset = seed(server, ['--reset']);
    assert.equal(reset.status, 0, reset.stderr);
    assert.equal(tableCount(server, 'patients'), 12);
    assert.equal(tableCount(server, 'users'), 7);
    assert.equal(tableCount(server, 'user_mfa_totp'), 1);
    assert.equal(await isDemo(server), true);
    assert.equal((await createClient(server.baseUrl).login(adminUser, adminPassword)).status, 401, 'nouveau mot de passe après --reset');
  } finally {
    await server.stop();
  }
});

test('même graine = même jeu de données ; autre graine = autre jeu', async () => {
  const servers = await Promise.all([startTestServer(), startTestServer(), startTestServer()]);
  try {
    await Promise.all(servers.map(prepareDemoInstance));
    const runs = [seed(servers[0], ['--seed', 'essai']), seed(servers[1], ['--seed', 'essai']), seed(servers[2], ['--seed', 'autre'])];
    for (const run of runs) assert.equal(run.status, 0, run.stderr);
    const fingerprint = (run) => run.stdout.match(/empreinte ([0-9a-f]{16})/)[1];
    assert.equal(fingerprint(runs[0]), fingerprint(runs[1]));
    assert.notEqual(fingerprint(runs[0]), fingerprint(runs[2]));
    const [a, b, c] = servers.map(snapshot);
    assert.deepEqual(a, b);
    assert.notDeepEqual(a.patients, c.patients);
    // Les mots de passe, eux, ne sont jamais rejoués.
    assert.notDeepEqual(accounts(runs[0].stdout), accounts(runs[1].stdout));
  } finally {
    await Promise.all(servers.map((server) => server.stop()));
  }
});

test('offre hébergée : génération sur une instance --demo, refus sur une instance normale', async () => {
  const hostedEnv = { OSTEOSOFT_DEPLOYMENT: 'hosted' };
  const provision = (server, extra) => spawnSync(process.execPath, [join(SCRIPTS, 'provision-office.mjs'),
    '--cabinet', 'Cabinet Démo', '--prenom', 'Camille', '--nom', 'Démo', '--email', 'camille@example.com', ...extra], {
    cwd: server.dir, encoding: 'utf8', env: { ...process.env, NODE_ENV: 'development', OSTEOSOFT_DATA_KEY: server.dataKey, ...hostedEnv }
  });

  const demo = await startTestServer({ env: hostedEnv });
  try {
    assert.equal(provision(demo, ['--demo']).status, 0);
    const run = seed(demo, [], hostedEnv);
    assert.equal(run.status, 0, run.stderr);
    const [[adminUser, adminPassword]] = accounts(run.stdout);
    assert.equal(adminUser, 'direction@example.com');
    const direction = createClient(demo.baseUrl);
    assert.equal((await direction.login(adminUser, adminPassword)).status, 200);
    assert.equal(tableCount(demo, 'patients'), 12);
    // La réinitialisation des Paramètres (compte « admin » de l'auto-hébergé) est fermée ici : rien n'est effacé.
    const inApp = await direction.post('/api/data-management/reset-demo', {});
    assert.equal(inApp.status, 403);
    assert.match(inApp.body.message, /seed:demo --reset/);
    assert.equal(tableCount(demo, 'users'), 8);
    assert.equal(tableCount(demo, 'patients'), 12);
    assert.equal(tableCount(demo, 'offices'), 1, 'le cabinet créé par provision-office est rempli');
    // Jamais de compte « admin » dans l'offre hébergée.
    const db = openTestDb(demo);
    try { assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE username = 'admin'").get().n, 0); } finally { db.close(); }

    const reset = seed(demo, ['--reset'], hostedEnv);
    assert.equal(reset.status, 0, reset.stderr);
    assert.equal(tableCount(demo, 'offices'), 1);
    assert.equal(tableCount(demo, 'patients'), 12);
    assert.equal(await isDemo(demo), true);
  } finally {
    await demo.stop();
  }

  const normal = await startTestServer({ env: hostedEnv });
  try {
    assert.equal(provision(normal, []).status, 0);
    for (const args of [[], ['--reset']]) {
      const run = seed(normal, args, hostedEnv);
      assert.equal(run.status, 1);
      assert.match(run.stderr, args.length ? /--reset refusé/ : /créée sans --demo/);
    }
    assert.equal(tableCount(normal, 'patients'), 0);
    assert.equal(tableCount(normal, 'users'), 1);
    assert.equal(await isDemo(normal), false);
  } finally {
    await normal.stop();
  }

  // Instance hébergée encore vierge (sans provision-office) : refusée aussi.
  const blank = await startTestServer({ env: hostedEnv });
  try {
    assert.equal(seed(blank, [], hostedEnv).status, 1);
    assert.equal(await isDemo(blank), false);
  } finally {
    await blank.stop();
  }
});

test('sauvegarde puis restauration d\'une démo générée : rien ne se perd', async () => {
  const server = await startTestServer();
  try {
    await prepareDemoInstance(server);
    const run = seed(server);
    assert.equal(run.status, 0, run.stderr);
    const [[username, password]] = accounts(run.stdout);
    const admin = createClient(server.baseUrl);
    assert.equal((await admin.login(username, password)).status, 200);
    const before = snapshot(server);
    const backup = await downloadBackup(admin);

    // Une autre démo, avec la même clé, reçoit la sauvegarde.
    const target = await startTestServer({ dataKey: server.dataKey });
    try {
      await prepareDemoInstance(target);
      const other = seed(target, ['--seed', 'autre']);
      assert.equal(other.status, 0, other.stderr);
      const [[targetUser, targetPassword]] = accounts(other.stdout);
      const targetAdmin = createClient(target.baseUrl);
      assert.equal((await targetAdmin.login(targetUser, targetPassword)).status, 200);
      const restored = await targetAdmin.post('/api/data-management/restore', backup);
      assert.equal(restored.status, 200, JSON.stringify(restored.body));
      assert.deepEqual(snapshot(target), before);
      assert.equal(await isDemo(target), true);

      // Et sur la démo elle-même, par-dessus ses propres données.
      assert.equal((await admin.post('/api/data-management/restore', backup)).status, 200);
      assert.deepEqual(snapshot(server), before);
    } finally {
      await target.stop();
    }
  } finally {
    await server.stop();
  }
});

test('aucun secret dans les journaux : mots de passe et clé TOTP seulement dans le compte rendu final', async () => {
  const server = await startTestServer();
  try {
    await prepareDemoInstance(server);
    const run = seed(server);
    assert.equal(run.status, 0, run.stderr);
    const secrets = [...accounts(run.stdout).map(([, password]) => password), run.stdout.match(/clé TOTP[^:]*: (\S+)/)[1]];
    const report = run.stdout.slice(run.stdout.indexOf('Instance de démonstration prête'));
    for (const secret of secrets) {
      assert.equal(run.stdout.split(secret).length - 1, 1, 'affiché une seule fois');
      assert.ok(report.includes(secret));
      assert.equal(run.stderr.includes(secret), false);
      assert.equal(server.logs().includes(secret), false);
    }
    const db = new Database(server.dbPath, { readonly: true });
    try {
      const audit = JSON.stringify(db.prepare('SELECT * FROM audit_logs').all());
      for (const secret of secrets) assert.equal(audit.includes(secret), false);
    } finally {
      db.close();
    }
  } finally {
    await server.stop();
  }
});
