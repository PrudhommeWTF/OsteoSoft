import { randomInt, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Code d'installation : la première configuration (créer le cabinet, restaurer une sauvegarde,
// installer la démonstration) exige un code que seul l'accès au serveur donne. Il est affiché dans le
// journal au démarrage et gardé dans le dossier des données, pour rester le même après un
// redémarrage. deploy/lxc/install.sh lit ce fichier pour l'afficher dans la console.

export const SETUP_CODE_FILE = '.setup-code';

// Sans 0, O, 1, I ni L : le code se recopie à la main.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_PATTERN = new RegExp(`^[${ALPHABET}]{4}(-[${ALPHABET}]{4}){2}$`);

function normalize(/** @type {unknown} */ value) {
  return String(value ?? '').slice(0, 100).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** @param {string} dataDir */
export function createSetupCode(dataDir) {
  const file = path.join(dataDir, SETUP_CODE_FILE);

  function read() {
    try {
      const code = fs.readFileSync(file, 'utf8').trim();
      return CODE_PATTERN.test(code) ? code : null;
    } catch (/** @type {any} */ error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  return {
    /** Code en cours, créé s'il n'existe pas (ou si le fichier est abîmé). */
    ensure() {
      const existing = read();
      if (existing) return { code: existing, created: false };
      const group = () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
      const code = `${group()}-${group()}-${group()}`;
      fs.rmSync(file, { force: true });
      fs.writeFileSync(file, `${code}\n`, { mode: 0o600, flag: 'wx' });
      return { code, created: true };
    },
    /** Majuscules, espaces et tirets indifférents. Sans code en cours, rien n'est accepté. */
    matches(/** @type {unknown} */ candidate) {
      const code = read();
      if (!code) return false;
      const expected = Buffer.from(normalize(code));
      const given = Buffer.from(normalize(candidate));
      return given.length === expected.length && timingSafeEqual(given, expected);
    },
    /** Le code ne sert qu'une fois : effacé dès que le cabinet existe. */
    clear() {
      fs.rmSync(file, { force: true });
    }
  };
}
