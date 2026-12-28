#!/usr/bin/env node
// Restaure la sauvegarde d'un cabinet sur une instance vide, depuis le serveur.
// Pour l'offre hébergée surtout (l'assistant d'installation y reste fermé) ; fonctionne aussi
// sur une installation chez soi encore vide.
//
//   node server/scripts/import-backup.mjs --fichier /chemin/cabinet.osteobackup
//
// À lancer avec le même environnement et le même dossier que le serveur (dans le
// conteneur : docker compose exec -it osteosoft node server/scripts/import-backup.mjs …).
// La phrase de passe d'un .osteobackup est demandée sans s'afficher. Un résumé de la
// sauvegarde est affiché, puis il faut taper RESTAURER pour confirmer. Une sauvegarde faite
// avec une autre clé est rechiffrée avec la clé de cette instance, qui ne change pas.
// Les mots de passe temporaires des comptes sont affichés UNE seule fois et écrits nulle part.

import { readFileSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { loadServerConfig } from '../lib/config.mjs';
import { isEncryptedBackupArchive } from '../lib/backup.mjs';

const usage = 'Usage : node server/scripts/import-backup.mjs --fichier /chemin/sauvegarde.osteobackup';
const CONFIRMATION_WORD = 'RESTAURER';

/** @param {string} message */
function fail(message) {
  console.error(`Erreur : ${message}`);
  process.exit(1);
}

let values;
try {
  ({ values } = parseArgs({ options: { fichier: { type: 'string' } } }));
} catch (error) {
  fail(`${error instanceof Error ? error.message : error}\n${usage}`);
}
if (!values.fichier) fail(`indiquez le fichier de sauvegarde.\n${usage}`);

try {
  loadServerConfig();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

let archive;
try {
  if (!statSync(values.fichier).isFile()) throw new Error('pas un fichier');
  archive = readFileSync(values.fichier);
} catch {
  fail(`fichier introuvable ou illisible : ${values.fichier}`);
}

// Lecture ligne à ligne (clavier ou entrée redirigée) ; la phrase de passe n'est pas affichée.
const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
const lines = rl[Symbol.asyncIterator]();
let muted = false;
const writeToOutput = /** @type {any} */ (rl)._writeToOutput?.bind(rl);
if (writeToOutput) /** @type {any} */ (rl)._writeToOutput = (/** @type {string} */ text) => { if (!muted) writeToOutput(text); };
/** @param {string} prompt @param {boolean} [hidden] */
async function ask(prompt, hidden = false) {
  process.stdout.write(prompt);
  muted = hidden;
  const { value, done } = await lines.next();
  muted = false;
  if (hidden) process.stdout.write('\n');
  return done ? '' : String(value);
}

const passphrase = isEncryptedBackupArchive(archive) ? await ask('Phrase de passe de la sauvegarde : ', true) : '';

// Charge la base et la logique du serveur, sans écouter le port du serveur en service.
process.env.OSTEOSOFT_SCRIPT_MODE = '1';
let result;
try {
  const { importBackupArchive } = await import('../index.mjs');
  result = await importBackupArchive(archive, passphrase, async (summary) => {
    console.log('');
    console.log('Sauvegarde à restaurer :');
    if (summary.createdAt) console.log(`  faite le ${summary.createdAt}${summary.appVersion ? ` (OsteoSoft ${summary.appVersion})` : ''}`);
    console.log(`  cabinet(s) : ${summary.offices ? summary.offices.join(', ') || 'aucun' : 'non inclus (sauvegarde ancienne)'}`);
    console.log(`  ${summary.patients} patients, ${summary.consultations} consultations, ${summary.appointments} rendez-vous, ${summary.invoices} factures, ${summary.documents} documents`);
    console.log(`  comptes : ${summary.users.join(', ')}`);
    if (summary.otherKey) console.log('  faite sur une autre installation : les données seront rechiffrées avec la clé de cette instance.');
    console.log('');
    const answer = await ask(`Pour restaurer cette sauvegarde sur cette instance, tapez ${CONFIRMATION_WORD} : `);
    return answer.trim() === CONFIRMATION_WORD;
  });
} catch (error) {
  rl.close();
  fail(error instanceof Error ? error.message : String(error));
}
rl.close();

if (!result.imported) {
  console.log('Confirmation différente : rien n\'a été modifié.');
  process.exit(1);
}
console.log('');
console.log(`Sauvegarde restaurée${result.rekeyed ? ' et rechiffrée avec la clé de cette instance' : ''}.`);
console.log('Mots de passe temporaires (affichés une seule fois), à changer à la première connexion :');
for (const entry of result.tempPasswords) console.log(`  ${entry.username} : ${entry.tempPassword}`);
console.log('La double authentification de chaque compte reste active.');
console.log('Redémarrez ensuite le service pour qu\'il reparte des données restaurées.');
process.exit(0);
