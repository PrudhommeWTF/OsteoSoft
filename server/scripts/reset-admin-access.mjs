#!/usr/bin/env node
// Dernier recours : un administrateur a perdu son mot de passe ET son second facteur, et
// personne d'autre ne peut le dépanner. À lancer sur le serveur, avec le même environnement
// et le même dossier que l'application (modes selfhosted et hosted) :
//
//   node server/scripts/reset-admin-access.mjs --identifiant admin
//   (conteneur : docker compose exec osteosoft node server/scripts/reset-admin-access.mjs --identifiant admin)
//
// Après confirmation (retaper l'identifiant) : mot de passe temporaire affiché UNE seule fois et
// à changer à la connexion, seconds facteurs supprimés, sessions fermées, trace dans le journal
// d'audit, alerte à l'adresse e-mail du cabinet si l'envoi d'e-mails est configuré.

import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';

const usage = 'Usage : node server/scripts/reset-admin-access.mjs --identifiant <identifiant de l\'administrateur>';

/** @param {string} message */
function fail(message) {
  console.error(`Erreur : ${message}`);
  process.exit(1);
}

let values;
try {
  ({ values } = parseArgs({ options: { identifiant: { type: 'string' } } }));
} catch (error) {
  fail(`${error instanceof Error ? error.message : error}\n${usage}`);
}
const username = String(values.identifiant ?? '').trim();
if (!username) fail(`l'identifiant du compte est obligatoire.\n${usage}`);

console.log(`Vous allez réinitialiser l'accès du compte administrateur « ${username} » :`);
console.log('- un nouveau mot de passe temporaire remplace l\'actuel ;');
console.log('- sa double authentification (application, passkeys, codes de secours) est supprimée ;');
console.log('- toutes ses sessions sont fermées.');
const rl = createInterface({ input: process.stdin, output: process.stdout });
let answer = '';
try {
  answer = await rl.question('Pour confirmer, retapez l\'identifiant du compte : ');
} catch {
  answer = '';
} finally {
  rl.close();
}
if (answer.trim().toLowerCase() !== username.toLowerCase()) {
  fail('confirmation différente de l\'identifiant : rien n\'a été modifié.');
}

// Charge la base et la logique du serveur, sans écouter le port du serveur en service.
process.env.OSTEOSOFT_SCRIPT_MODE = '1';
let result;
try {
  const { resetAdminAccess } = await import('../index.mjs');
  result = await resetAdminAccess(username);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

console.log('');
console.log(`Accès réinitialisé pour : ${result.username}`);
console.log(`Mot de passe temporaire (affiché une seule fois) : ${result.temporaryPassword}`);
console.log('Il devra être changé à la connexion. La double authentification pourra être réactivée depuis le profil.');
console.log(result.alertSent
  ? 'Une alerte a été envoyée à l\'adresse e-mail du cabinet.'
  : 'Aucune alerte e-mail envoyée (pas d\'envoi d\'e-mails configuré, ou pas d\'adresse pour le cabinet).');
process.exit(0);
