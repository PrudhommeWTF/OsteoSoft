// Clé de chiffrement des dossiers et clé des sessions, créées au premier lancement.
//
// Elles sont gardées dans secrets.json, chiffrées par le coffre du système (Trousseau sur Mac, DPAPI
// sous Windows). RÈGLE : une clé n'est créée que s'il n'existe AUCUNE base. Avec une nouvelle clé, les
// dossiers déjà enregistrés deviendraient illisibles ; en cas de doute, on s'arrête et on l'explique.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const SECRETS_FILE = 'secrets.json';

export class SecretsError extends Error {}

/**
 * @typedef {object} Vault Coffre du système (safeStorage d'Electron, ou un faux en test).
 * @property {() => boolean} available
 * @property {(text: string) => Buffer} encrypt
 * @property {(data: Buffer) => string} decrypt
 */

/**
 * @param {{ userDir: string, dbPath: string, vault: Vault, allowPlain?: boolean }} options
 *   allowPlain : sans coffre, garder les clés dans un fichier lisible par le seul utilisateur
 *   (Linux, pour les essais). Refusé sur Mac et Windows.
 * @returns {{ dataKey: string, jwtSecret: string }}
 */
export function loadOrCreateSecrets({ userDir, dbPath, vault, allowPlain = false }) {
  const file = path.join(userDir, SECRETS_FILE);

  if (fs.existsSync(file)) {
    try {
      const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
      const raw = Buffer.from(stored.data, 'base64');
      const secrets = JSON.parse(stored.protection === 'system' ? vault.decrypt(raw) : raw.toString('utf8'));
      if (Buffer.from(secrets.dataKey, 'base64').length !== 32 || !secrets.jwtSecret) throw new Error('contenu inattendu');
      return { dataKey: secrets.dataKey, jwtSecret: secrets.jwtSecret };
    } catch (error) {
      throw new SecretsError(
        'La clé qui protège vos dossiers n\'a pas pu être lue. Vos données n\'ont pas été modifiées.\n\n'
        + 'Si l\'ordinateur vous a demandé l\'accès au trousseau, relancez OsteoSoft et acceptez. '
        + `Sinon, restaurez une sauvegarde OsteoSoft.\n\nFichier : ${file}\nDétail : ${error instanceof Error ? error.message : error}`
      );
    }
  }

  if (fs.existsSync(dbPath)) {
    throw new SecretsError(
      'Une base OsteoSoft existe sur cet ordinateur, mais la clé qui la protège est introuvable. '
      + 'Rien n\'a été modifié.\n\n'
      + `Remettez le fichier ${SECRETS_FILE} à sa place, ou restaurez une sauvegarde OsteoSoft.\n\nDossier : ${userDir}`
    );
  }

  const protectedBySystem = vault.available();
  if (!protectedBySystem && !allowPlain) {
    throw new SecretsError('Le coffre de cet ordinateur (Trousseau ou protection Windows) n\'est pas disponible : '
      + 'OsteoSoft ne peut pas protéger la clé de vos dossiers et ne démarre pas.');
  }

  const secrets = { dataKey: randomBytes(32).toString('base64'), jwtSecret: randomBytes(48).toString('base64') };
  const text = JSON.stringify(secrets);
  const data = protectedBySystem ? vault.encrypt(text) : Buffer.from(text, 'utf8');
  writeFileDurably(file, JSON.stringify({ protection: protectedBySystem ? 'system' : 'none', data: data.toString('base64') }));
  return secrets;
}

/** Écrit puis renomme, contenu forcé sur le disque : une coupure ne laisse pas une clé à moitié écrite. */
export function writeFileDurably(/** @type {string} */ file, /** @type {string} */ content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  const handle = fs.openSync(temp, 'w', 0o600);
  try {
    fs.writeSync(handle, content);
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  fs.renameSync(temp, file);
}
