// Mises à jour de l'application de bureau.
//
// L'écran Paramètres > Mises à jour est celui de toutes les installations : le serveur choisit la version
// (canal stable ou préversions), vérifie le mot de passe, puis dépose une demande dans le dossier des
// données (server/lib/self-update.mjs). Sur Proxmox, un script root la lit ; ici, c'est ce module :
// télécharger, arrêter le serveur, copier la base, installer, rouvrir.

import fs from 'node:fs';
import path from 'node:path';

export const TRIGGER_FILE = '.update-trigger';
export const STATUS_FILE = 'update-status.json';
export const PENDING_FILE = 'update-pending.json';
export const COPIES_DIR = 'copies-avant-mise-a-jour';
const COPIES_KEPT = 3;
const TAG = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;

/** Lit la demande et l'efface : elle ne s'exécute qu'une fois. */
export function takeUpdateRequest(/** @type {string} */ dataDir) {
  const file = path.join(dataDir, TRIGGER_FILE);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  fs.rmSync(file, { force: true });
  const tag = /^tag=(.+)$/m.exec(text)?.[1]?.trim() ?? '';
  return TAG.test(tag) ? tag : null;
}

/** État lu par l'écran des mises à jour. */
export function writeStatus(/** @type {string} */ dataDir, /** @type {'running' | 'done' | 'error'} */ state, /** @type {string} */ message) {
  fs.writeFileSync(path.join(dataDir, STATUS_FILE), JSON.stringify({ state, message, ts: Date.now() }));
}

/**
 * Copie la base, serveur ARRÊTÉ (les trois fichiers SQLite vont ensemble). Garde les dernières copies.
 * @param {{ userDir: string, dataDir: string, version: string, now?: Date }} options
 * @returns {string} Dossier de la copie.
 */
export function copyDatabase({ userDir, dataDir, version, now = new Date() }) {
  const root = path.join(userDir, COPIES_DIR);
  const target = path.join(root, `${now.toISOString().slice(0, 19).replace(/:/g, '-')}_${version}`);
  const partial = `${target}.partiel`;
  fs.mkdirSync(partial, { recursive: true, mode: 0o700 });
  for (const name of ['osteo.db', 'osteo.db-wal', 'osteo.db-shm']) {
    const source = path.join(dataDir, name);
    if (!fs.existsSync(source)) continue;
    fs.copyFileSync(source, path.join(partial, name));
    if (fs.statSync(source).size !== fs.statSync(path.join(partial, name)).size) throw new Error(`copie incomplète de ${name}`);
  }
  if (!fs.existsSync(path.join(partial, 'osteo.db'))) throw new Error('base introuvable');
  fs.renameSync(partial, target);
  const copies = fs.readdirSync(root).filter((name) => /^\d{4}-\d{2}-\d{2}T/.test(name) && !name.endsWith('.partiel')).sort();
  for (const old of copies.slice(0, -COPIES_KEPT)) fs.rmSync(path.join(root, old), { recursive: true, force: true });
  return target;
}

/**
 * Au démarrage : la mise à jour demandée avant la fermeture a-t-elle abouti ? Écrit le résultat pour l'écran.
 * @param {{ userDir: string, dataDir: string, version: string }} options
 */
export function settlePendingUpdate({ userDir, dataDir, version }) {
  const file = path.join(userDir, PENDING_FILE);
  let pending = null;
  try {
    pending = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { /* pas de mise à jour en cours */ }
  fs.rmSync(file, { force: true });
  if (pending) {
    if (pending.to === version) writeStatus(dataDir, 'done', `Version ${version} installée. Copie de la base d'avant : ${pending.copy}`);
    else writeStatus(dataDir, 'error', `La version ${pending.to} ne s'est pas installée : la version ${version} est toujours en service. Vos données sont intactes.`);
    return;
  }
  // Ordinateur éteint pendant le téléchargement : rien n'a été installé.
  try {
    if (JSON.parse(fs.readFileSync(path.join(dataDir, STATUS_FILE), 'utf8')).state === 'running') {
      writeStatus(dataDir, 'error', 'Mise à jour interrompue avant l\'installation. Vous pouvez la relancer.');
    }
  } catch { /* aucun état */ }
}

/**
 * @param {{
 *   tag: string, userDir: string, dataDir: string, version: string, downloadBase: string,
 *   updater: any, stopServer: () => Promise<void>, restartServer: () => Promise<void>, install: () => void,
 *   log: (text: string) => void
 * }} options
 */
export async function runUpdate({ tag, userDir, dataDir, version, downloadBase, updater, stopServer, restartServer, install, log }) {
  const target = tag.replace(/^v/, '');
  let stopped = false;
  try {
    writeStatus(dataDir, 'running', `Téléchargement de la version ${target}…`);
    // La version choisie par le serveur, et elle seule : le dossier de cette release, pas « la dernière ».
    updater.setFeedURL({ provider: 'generic', url: `${downloadBase}/${tag}` });
    const found = await updater.checkForUpdates().catch((/** @type {any} */ error) => {
      // Les installateurs arrivent quelques minutes après la release.
      if (/\b404\b/.test(String(error?.message))) throw new Error('l\'installateur de cette version n\'est pas encore en ligne, réessayez dans une heure');
      throw error;
    });
    if (found?.updateInfo?.version !== target) {
      throw new Error(`la release ${tag} ne contient pas l'installateur attendu pour cet ordinateur`);
    }
    let shown = -1;
    const progress = (/** @type {{ percent: number }} */ p) => {
      const percent = Math.floor(p.percent / 5) * 5;
      if (percent === shown) return;
      shown = percent;
      writeStatus(dataDir, 'running', `Téléchargement de la version ${target} : ${percent} %`);
    };
    updater.on('download-progress', progress);
    try {
      await updater.downloadUpdate();
    } finally {
      updater.removeListener('download-progress', progress);
    }

    writeStatus(dataDir, 'running', 'Copie de la base, puis installation. OsteoSoft va se fermer et se rouvrir.');
    stopped = true;
    await stopServer();
    const copy = copyDatabase({ userDir, dataDir, version });
    fs.writeFileSync(path.join(userDir, PENDING_FILE), JSON.stringify({ from: version, to: target, copy }));
    install();
  } catch (error) {
    const reason = error instanceof Error ? error.message.split('\n')[0] : String(error);
    log(`Mise à jour vers ${tag} impossible : ${error instanceof Error ? error.stack : error}\n`);
    fs.rmSync(path.join(userDir, PENDING_FILE), { force: true });
    writeStatus(dataDir, 'error', `Mise à jour impossible : ${reason}. La version ${version} reste en service, vos données sont intactes.`);
    if (stopped) await restartServer();
  }
}
