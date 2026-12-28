// Scénario de bout en bout HTTP : sauvegarde et restauration, puis changement d'installation.
//
// 1. Paramètres → Sauvegardes sur une même installation : la sauvegarde ne contient aucune
//    donnée personnelle en clair, et la restauration remet les données en place (comme avant).
// 2. Aller-retour entre installations, avec le même fichier de sauvegarde :
//    A, chez soi (cabinet de démonstration + documents + double authentification)
//      → sauvegarde chiffrée
//    B, offre hébergée, autre clé, reprise par server/scripts/import-backup.mjs
//      → « Télécharger mon cabinet »
//    C, nouvelle installation chez soi, autre clé, restauration au premier démarrage
//      → connexion avec le mot de passe et le second facteur.
//    À chaque étape, l'empreinte computeBackupDataSha256 des données EN CLAIR est identique
//    (les données chiffrées diffèrent forcément : chaque installation a sa clé).
//
// Utilise le harnais de test (instances réelles, bases SQLite temporaires et isolées) : ne
// touche jamais les données de développement.

import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { startTestServer, setupCleanInstance, createClient, downloadBackup, openTestDb } from '../test/helpers/harness.mjs';
import { seedBackupData, changeTemporaryPassword, SEED_PATIENT } from '../test/helpers/backup-seed.mjs';
import { totp } from '../test/helpers/mfa.mjs';
import { openArchive, plainBackupData, plainFingerprint } from '../test/helpers/backup-tools.mjs';
import { createScenario } from './e2e-lib.mjs';

const PATIENT_NAME = 'SauvegardeTest';
const IMPORT_SCRIPT = join(import.meta.dirname, 'import-backup.mjs');
const PASSPHRASE_A = 'phrase-de-passe-installation-a';
const PASSPHRASE_B = 'phrase-de-passe-offre-hebergee';
const NEW_PASSWORD = 'N0uveau!MotDePasse';

/**
 * Empreinte des données en clair, sans l'état de connexion : se connecter (étape nécessaire pour
 * produire la sauvegarde suivante) consomme un code de secours, avance le dernier code
 * d'application utilisé, note l'adresse de l'installation (public_origin) et ajoute des entrées
 * au journal d'audit après celles d'origine.
 */
function fingerprint(data, key, auditUpTo) {
  const withoutLoginState = {
    ...data,
    config: (data.config ?? []).filter((row) => row.key !== 'public_origin'),
    userMfaTotp: (data.userMfaTotp ?? []).map(({ last_used_step, ...row }) => row),
    userRecoveryCodes: (data.userRecoveryCodes ?? []).map(({ used_at, ...row }) => row)
  };
  return plainFingerprint(withoutLoginState, key, { auditUpTo });
}

/** Collections dont le contenu en clair diffère (pour un échec lisible). */
function differingCollections(left, leftKey, right, rightKey) {
  const a = plainBackupData(left, leftKey);
  const b = plainBackupData(right, rightKey);
  return Object.keys({ ...a, ...b })
    .filter((key) => key !== 'auditLogs' && JSON.stringify(a[key]) !== JSON.stringify(b[key]))
    .map((key) => {
      const rows = (a[key] ?? []).map((row, index) => [row, b[key]?.[index]]).find(([x, y]) => JSON.stringify(x) !== JSON.stringify(y));
      const fields = rows ? Object.keys({ ...rows[0], ...rows[1] }).filter((field) => JSON.stringify(rows[0]?.[field]) !== JSON.stringify(rows[1]?.[field])) : [];
      return `${key} [${fields.map((field) => `${field}: ${JSON.stringify(rows[0]?.[field])} → ${JSON.stringify(rows[1]?.[field])}`).join(' ')}${rows[0]?.key ? ` (${rows[0].key})` : ''}]`;
    })
    .join(', ');
}

/** Connexion après restauration : mot de passe temporaire, code de secours, nouveau mot de passe. */
async function firstLogin(baseUrl, username, temporaryPassword, recoveryCode) {
  const client = createClient(baseUrl);
  const step1 = await client.login(username, temporaryPassword);
  const step2 = await client.post('/api/auth/mfa/verify', { pendingToken: step1.body?.pendingToken, method: 'recovery', code: recoveryCode });
  if (step2.status !== 200) throw new Error(`connexion après restauration : ${step2.status} ${step2.raw?.slice(0, 200)}`);
  await changeTemporaryPassword(client, temporaryPassword, NEW_PASSWORD);
  return client;
}

async function sameInstanceRestore({ check, section }) {
  const server = await startTestServer();
  try {
    const { client } = await setupCleanInstance(server.baseUrl);

    section('Même installation : préparation');
    const created = await client.post('/api/patients', { sex: 'Femme', lastName: PATIENT_NAME, firstName: 'Alice', consentSigned: true });
    check('creation d un patient (201)', created.status === 201, `statut ${created.status}`);

    section('Même installation : sauvegarde');
    const backup = await downloadBackup(client);
    check('sauvegarde telechargee (manifest + data)', Boolean(backup.manifest) && Boolean(backup.data));
    check('aucune donnee personnelle en clair dans la sauvegarde', !JSON.stringify(backup.data).includes(PATIENT_NAME));

    section('Même installation : restauration');
    const restore = await client.post('/api/data-management/restore', backup);
    check('restauration acceptee (200)', restore.status === 200, `statut ${restore.status}`);
    const db = openTestDb(server);
    const row = db.prepare('SELECT COUNT(*) AS n FROM patients WHERE is_deleted = 0').get();
    db.close();
    check('le patient est present apres restauration', Number(row.n) >= 1, `n=${row?.n}`);
  } finally {
    await server.stop();
  }
}

async function roundTrip({ check, section }) {
  // A et C sont des installations chez soi, B l'offre hébergée : modes imposés, quel que soit celui de la suite.
  const a = await startTestServer({ env: { OSTEOSOFT_DEPLOYMENT: 'selfhosted' } });
  const b = await startTestServer({ env: { OSTEOSOFT_DEPLOYMENT: 'hosted' } });
  const c = await startTestServer({ env: { OSTEOSOFT_DEPLOYMENT: 'selfhosted' } });
  try {
    check('trois clés de chiffrement différentes', new Set([a.dataKey, b.dataKey, c.dataKey]).size === 3);

    section('A, chez soi : cabinet de démonstration, documents, double authentification');
    const clientA = createClient(a.baseUrl);
    check('cabinet de démonstration créé', (await clientA.post('/api/setup/demo', {})).status === 201);
    check('connexion admin', (await clientA.login('admin', 'admin')).status === 200);
    const seed = await seedBackupData(clientA, 'admin');
    // Le profil enregistré une fois (comme au changement de mot de passe après restauration) :
    // l'enregistrement complète les champs vides du compte de démonstration (pays).
    const profileA = (await clientA.get('/api/profile/me')).body.profile;
    check('profil de l\'administrateur enregistré', (await clientA.put('/api/profile/me', { ...profileA, password: '' })).status === 204);
    const archiveA = await clientA.postBinary('/api/data-management/backup/encrypted', { passphrase: PASSPHRASE_A });
    check('sauvegarde chiffrée de A', archiveA.status === 200, `statut ${archiveA.status}`);
    const contentA = await openArchive(archiveA.buffer, PASSPHRASE_A);
    const auditUpTo = Math.max(...contentA.data.auditLogs.map((row) => row.id));
    const fingerprintA = fingerprint(contentA.data, a.dataKey, auditUpTo);
    check('A contient le cabinet complet',
      contentA.data.patients.length > 1000 && contentA.data.consultations.length > 5000
        && contentA.data.patientDocuments.length >= 1 && contentA.data.userMfaTotp.length === 1,
      `${contentA.data.patients.length} patients, ${contentA.data.consultations.length} consultations`);

    section('B, offre hébergée (autre clé) : reprise par import-backup.mjs');
    const fileA = join(b.dir, 'cabinet-a.osteobackup');
    writeFileSync(fileA, archiveA.buffer);
    const run = spawnSync(process.execPath, [IMPORT_SCRIPT, '--fichier', fileA], {
      cwd: b.dir,
      encoding: 'utf8',
      input: `${PASSPHRASE_A}\nRESTAURER\n`,
      env: { ...process.env, NODE_ENV: 'development', OSTEOSOFT_DATA_KEY: b.dataKey, OSTEOSOFT_DEPLOYMENT: 'hosted' }
    });
    check('import-backup.mjs réussi', run.status === 0, run.stderr.slice(0, 300));
    check('rechiffrement annoncé', run.stdout.includes('rechiffrée avec la clé de cette instance'));
    const temporaryB = run.stdout.match(/^ {2}admin : (\S+)$/m)?.[1] ?? '';
    const clientB = await firstLogin(b.baseUrl, 'admin', temporaryB, seed.recoveryCodes[0]);
    const archiveB = await clientB.postBinary('/api/data-management/office-download', { password: NEW_PASSWORD, passphrase: PASSPHRASE_B });
    check('« Télécharger mon cabinet » sur B', archiveB.status === 200, `statut ${archiveB.status}`);
    const contentB = await openArchive(archiveB.buffer, PASSPHRASE_B);
    const fingerprintB = fingerprint(contentB.data, b.dataKey, auditUpTo);
    check('empreinte des données identique entre A et B', fingerprintB === fingerprintA,
      differingCollections(contentA.data, a.dataKey, contentB.data, b.dataKey));

    section('C, nouvelle installation chez soi (autre clé) : restauration au premier démarrage');
    const restoreC = await createClient(c.baseUrl).post('/api/setup/restore', { archiveBase64: archiveB.buffer.toString('base64'), passphrase: PASSPHRASE_B });
    check('restauration au premier démarrage (200)', restoreC.status === 200, `statut ${restoreC.status} ${restoreC.raw?.slice(0, 200)}`);
    const temporaryC = restoreC.body?.tempPasswords?.find((entry) => entry.username === 'admin')?.tempPassword ?? '';
    const clientC = await firstLogin(c.baseUrl, 'admin', temporaryC, seed.recoveryCodes[1]);
    const archiveC = await clientC.postBinary('/api/data-management/backup/encrypted', { passphrase: PASSPHRASE_A });
    const contentC = await openArchive(archiveC.buffer, PASSPHRASE_A);
    const fingerprintC = fingerprint(contentC.data, c.dataKey, auditUpTo);
    check('empreinte des données identique entre A et C', fingerprintC === fingerprintA,
      differingCollections(contentA.data, a.dataKey, contentC.data, c.dataKey));
    check('le patient se lit avec la clé de C',
      plainBackupData({ patients: contentC.data.patients }, c.dataKey).patients.some((row) => row.cipher_full_name.includes(SEED_PATIENT.lastName)));

    section('C : connexion avec le mot de passe et l\'application d\'authentification');
    const final = createClient(c.baseUrl);
    const step1 = await final.login('admin', NEW_PASSWORD);
    check('mot de passe accepté, second facteur demandé', step1.body?.mfaRequired === true, step1.raw?.slice(0, 200));
    const step2 = await final.post('/api/auth/mfa/verify', { pendingToken: step1.body?.pendingToken, method: 'totp', code: totp(seed.totpSecret, 1) });
    check('code de l\'application accepté', step2.status === 200, `statut ${step2.status}`);
    check('accès aux patients', (await final.get('/api/patients')).status === 200);
  } finally {
    await a.stop();
    await b.stop();
    await c.stop();
  }
}

async function main() {
  const scenario = createScenario('E2E sauvegarde');
  await sameInstanceRestore(scenario);
  await roundTrip(scenario);
  scenario.finish();
}

main().catch((err) => {
  console.error('[E2E sauvegarde] Erreur inattendue :', err?.message ?? err);
  process.exitCode = 1;
});
