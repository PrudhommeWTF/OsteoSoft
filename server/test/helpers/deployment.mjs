// Mode de déploiement des tests. Un seul réglage choisit le mode des trois suites (test:api,
// e2e:scenarios, test:e2e) : OSTEOSOFT_TEST_DEPLOYMENT=hosted. Sans lui, mode classique.
// Un test qui fixe lui-même OSTEOSOFT_DEPLOYMENT garde son mode.
// Aussi chargé par Playwright, qui le convertit en CommonJS : pas de import.meta ici.

import { HOSTED_EXCLUSIONS } from '../hosted-exclusions.mjs';

const requested = String(process.env.OSTEOSOFT_TEST_DEPLOYMENT ?? '').trim();
if (!['', 'selfhosted', 'hosted'].includes(requested)) {
  throw new Error(`OSTEOSOFT_TEST_DEPLOYMENT="${requested}" : valeurs possibles selfhosted (défaut) ou hosted.`);
}
export const TEST_HOSTED = requested === 'hosted';

/** Administrateur nommé du cabinet hébergé de test (identifiant = e-mail). */
export const HOSTED_ADMIN = { firstName: 'Camille', lastName: 'Dupont', email: 'camille.dupont@example.fr' };

/** Identifiant de l'administrateur créé par l'outil de test, dans le mode de la suite. */
export const ADMIN_USERNAME = TEST_HOSTED ? HOSTED_ADMIN.email : 'admin';
/** Administrateur affiché par le générateur de démonstration (seed-demo.mjs), dans le mode de la suite. */
export const DEMO_ADMIN_USERNAME = TEST_HOSTED ? 'direction@example.com' : 'admin';

/** Variables ajoutées au serveur de test par le mode de la suite. @param {string} publicUrl */
export function deploymentEnv(publicUrl) {
  return TEST_HOSTED ? { OSTEOSOFT_DEPLOYMENT: 'hosted', OSTEOSOFT_PUBLIC_URL: publicUrl } : {};
}

/** Échoue si le serveur n'annonce pas le mode attendu : sinon la suite hébergée ne prouverait rien. */
export async function assertDeployment(/** @type {string} */ baseUrl, /** @type {string} */ expected) {
  // Connexion fermée aussitôt : gardée ouverte, elle serait réutilisée après un script lancé en bloquant
  // le test, alors que le serveur l'a déjà fermée (ECONNRESET).
  const { deployment } = await (await fetch(`${baseUrl}/api/config`, { headers: { Connection: 'close' } })).json();
  if (deployment !== expected) throw new Error(`Serveur de test en mode « ${deployment} » au lieu de « ${expected} ».`);
}

/**
 * Raison d'exclure un test en mode hébergé, ou false s'il doit tourner.
 * node:test : test('…', { skip: hostedExclusion('id') }, …) ; Playwright : skipWhenHosted('id').
 * @param {string} id identifiant dans server/test/hosted-exclusions.mjs
 */
export function hostedExclusion(id) {
  const entry = HOSTED_EXCLUSIONS.find((item) => item.id === id);
  if (!entry) throw new Error(`Exclusion inconnue : « ${id} » (server/test/hosted-exclusions.mjs).`);
  return TEST_HOSTED ? entry.reason : false;
}
