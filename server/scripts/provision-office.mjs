#!/usr/bin/env node
// Offre hébergée : crée le cabinet et son administrateur sur une instance vierge.
//
//   node server/scripts/provision-office.mjs --cabinet "Cabinet Dupont" \
//     --prenom Camille --nom Dupont --email camille.dupont@example.fr [--demo]
//
// --demo : l'instance devient une instance de démonstration (bandeau permanent, données
// fictives générées ensuite par « npm run seed:demo »). Ce choix est définitif : il n'est
// possible qu'à la création, et une instance de démonstration ne redevient jamais réelle.
//
// À lancer avec le même environnement et le même dossier que le serveur (dans le
// conteneur : docker compose exec osteosoft node server/scripts/provision-office.mjs …).
// L'identifiant de connexion est l'e-mail. Le mot de passe temporaire est affiché UNE
// seule fois ici et n'est écrit nulle part ; il doit être changé à la première connexion.
// Refuse de tourner hors mode hosted, ou si un cabinet existe déjà.

import { parseArgs } from 'node:util';
import { loadServerConfig } from '../lib/config.mjs';

const usage = 'Usage : node server/scripts/provision-office.mjs --cabinet "Nom du cabinet" --prenom Prénom --nom Nom --email adresse@exemple.fr [--demo]';

/** @param {string} message */
function fail(message) {
  console.error(`Erreur : ${message}`);
  process.exit(1);
}

let values;
try {
  ({ values } = parseArgs({
    options: {
      cabinet: { type: 'string' },
      prenom: { type: 'string' },
      nom: { type: 'string' },
      email: { type: 'string' },
      demo: { type: 'boolean', default: false }
    }
  }));
} catch (error) {
  fail(`${error instanceof Error ? error.message : error}\n${usage}`);
}
if (!values.cabinet || !values.prenom || !values.nom || !values.email) {
  fail(`les quatre informations sont obligatoires.\n${usage}`);
}

let deployment;
try {
  ({ deployment } = loadServerConfig());
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
if (deployment !== 'hosted') {
  fail('ce script est réservé à l\'offre hébergée (OSTEOSOFT_DEPLOYMENT=hosted). Pour une installation chez vous, utilisez l\'assistant de premier démarrage.');
}

// Charge la base et la logique du serveur, sans écouter le port du serveur en service.
process.env.OSTEOSOFT_SCRIPT_MODE = '1';
let result;
try {
  const { provisionHostedOffice } = await import('../index.mjs');
  result = await provisionHostedOffice({
    officeName: values.cabinet,
    firstName: values.prenom,
    lastName: values.nom,
    email: values.email,
    demo: values.demo === true
  });
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

console.log('');
console.log(`Cabinet créé : ${values.cabinet.trim()}${values.demo ? ' (instance de démonstration)' : ''}`);
console.log(`Identifiant de l'administrateur : ${result.username}`);
if (result.invitationSent) {
  console.log(`Invitation envoyée à ${result.username} : lien valable 72 heures pour choisir le mot de passe.`);
} else {
  console.log(`Mot de passe temporaire (affiché une seule fois) : ${result.temporaryPassword}`);
  console.log('Transmettez-le par un canal sûr ; il devra être changé à la première connexion.');
}
process.exit(0);
