// Cabinet hébergé d'une instance de test navigateur, créé par le vrai chemin (provision-office.mjs), mot de
// passe temporaire changé. Lancé par instance.ts dans le dossier et avec l'environnement de l'instance.
// Usage : node hosted-office.mjs <adresse> <cabinet> <mot de passe> [--demo]
import { setupHostedOffice } from '../../server/test/helpers/harness.mjs';

const [baseUrl, officeName, adminPassword, demo] = process.argv.slice(2);
await setupHostedOffice({ baseUrl, dir: process.cwd(), env: process.env, officeName, adminPassword, demo: demo === '--demo' });
