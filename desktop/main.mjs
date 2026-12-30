// OsteoSoft sur l'ordinateur du praticien : une fenêtre, et le serveur habituel derrière, sans Docker.

import { BrowserWindow, Menu, app, dialog, safeStorage, session, shell, utilityProcess } from 'electron';
import updaterPackage from 'electron-updater';
import fs from 'node:fs';
import path from 'node:path';

import { classifyUrl } from './lib/navigation.mjs';
import { loadOrCreateSecrets } from './lib/secrets.mjs';
import { serverEnv, waitUntilReady } from './lib/server-process.mjs';
import { PENDING_FILE, copyDatabase, runUpdate, settlePendingUpdate, takeUpdateRequest } from './lib/updates.mjs';

const PORT = Number(process.env.OSTEOSOFT_DESKTOP_PORT) || 4199;
// « localhost » et non 127.0.0.1 : c'est l'adresse que les clés d'accès et l'extension Doctolib acceptent.
const ORIGIN = `http://localhost:${PORT}`;
const RELEASES = process.env.OSTEOSOFT_DESKTOP_DOWNLOADS || 'https://github.com/PrudhommeWTF/OsteoSoft/releases/download';

// Sur Mac, le correcteur est celui du système ; ailleurs, Chromium téléchargerait un dictionnaire chez Google.
const spellcheck = process.platform === 'darwin';

app.setName('OsteoSoft');
// Aucun appel à Google : ni composants de Chromium, ni dictionnaires (voir spellcheck plus bas).
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-background-networking');
if (process.env.OSTEOSOFT_DESKTOP_USER_DIR) app.setPath('userData', path.resolve(process.env.OSTEOSOFT_DESKTOP_USER_DIR));

const userDir = app.getPath('userData');
const dataDir = path.join(userDir, 'data');
const logFile = path.join(userDir, 'osteosoft.log');
const serverDir = app.isPackaged ? path.join(process.resourcesPath, 'osteosoft') : path.join(import.meta.dirname, 'stage');

/** @type {Electron.UtilityProcess | null} */
let server = null;
/** @type {BrowserWindow | null} */
let mainWindow = null;
/** Le serveur s'arrête parce qu'on le lui demande : ce n'est pas une panne. */
let stopping = false;
let readyToQuit = false;
let updating = false;

function log(/** @type {string} */ text) {
  try {
    fs.appendFileSync(logFile, text, { mode: 0o600 });
  } catch { /* le journal ne doit jamais bloquer l'application */ }
}

/** Écrit dans package.json par electron-builder.config.mjs : vrai si l'installateur de ce système peut se remplacer seul. */
function canUpdate() {
  if (!app.isPackaged) return false;
  try {
    return JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8')).osteosoft?.autoUpdate === true;
  } catch {
    return false;
  }
}

async function startServer() {
  const secrets = loadOrCreateSecrets({
    userDir,
    dbPath: path.join(dataDir, 'osteo.db'),
    vault: {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (text) => safeStorage.encryptString(text),
      decrypt: (data) => safeStorage.decryptString(data)
    },
    allowPlain: process.platform === 'linux'
  });
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  stopping = false;
  const child = utilityProcess.fork(path.join(serverDir, 'server', 'index.mjs'), [], {
    cwd: serverDir,
    serviceName: 'OsteoSoft Serveur',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: serverEnv({
      base: process.env,
      port: PORT,
      dataDir,
      staticDir: path.join(serverDir, 'dist', 'OsteoSoft', 'browser'),
      secrets,
      helper: path.join(serverDir, 'package.json'),
      canUpdate: canUpdate()
    })
  });
  server = child;
  await waitUntilReady(child, { log });
  child.once('exit', (code) => {
    if (server === child) server = null;
    if (!stopping) void reportCrash(code);
  });
}

/** Arrête le serveur et attend qu'il soit vraiment arrêté (la base n'est copiée qu'après). */
function stopServer() {
  stopping = true;
  const child = server;
  if (!child || child.pid === undefined) return Promise.resolve();
  return /** @type {Promise<void>} */ (new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('le serveur ne s\'arrête pas')), 10_000);
    child.once('exit', () => {
      clearTimeout(timer);
      server = null;
      resolve();
    });
    child.kill();
  }));
}

async function reportCrash(/** @type {number} */ code) {
  log(`Serveur arrêté de façon inattendue (code ${code}).\n`);
  const { response } = await dialog.showMessageBox({
    type: 'error',
    message: 'OsteoSoft s\'est arrêté de façon inattendue.',
    detail: `Ce qui était enregistré est conservé.\n\nJournal : ${logFile}`,
    buttons: ['Relancer', 'Quitter'],
    defaultId: 0,
    cancelId: 1
  });
  if (response === 0) app.relaunch();
  app.quit();
}

function guard(/** @type {Electron.WebContents} */ contents) {
  const send = (/** @type {string} */ url) => {
    const kind = classifyUrl(url, ORIGIN);
    if (kind === 'outside') void shell.openExternal(url);
    return kind === 'inside';
  };
  contents.on('will-navigate', (event) => {
    if (!send(event.url)) event.preventDefault();
  });
  contents.on('will-redirect', (event) => {
    if (!send(event.url)) event.preventDefault();
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => (send(url)
    ? { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, width: 1000, height: 800, webPreferences: { plugins: true, spellcheck } } }
    : { action: 'deny' }));
}

/**
 * Première installation : le code protège un serveur joignable par d'autres. Ici, seule cette fenêtre
 * l'est : on le saisit à la place du praticien.
 */
function fillSetupCode(/** @type {Electron.WebContents} */ contents) {
  let code;
  try {
    code = fs.readFileSync(path.join(dataDir, '.setup-code'), 'utf8').trim();
  } catch {
    return;
  }
  void contents.executeJavaScript(`(() => {
    let tries = 0;
    const timer = setInterval(() => {
      const input = document.querySelector('#setup-code');
      if (input && !input.value) {
        input.value = ${JSON.stringify(code)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (input || ++tries > 50) clearInterval(timer);
    }, 100);
  })()`).catch(() => undefined);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    title: 'OsteoSoft',
    // plugins : le lecteur de PDF de Chromium (factures, comptes rendus).
    webPreferences: { plugins: true, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  const contents = mainWindow.webContents;
  const onPage = (/** @type {string} */ url) => {
    if (new URL(url).pathname.startsWith('/installation')) fillSetupCode(contents);
  };
  contents.on('did-navigate', (_event, url) => onPage(url));
  contents.on('did-navigate-in-page', (_event, url, isMainFrame) => { if (isMainFrame) onPage(url); });
  return mainWindow.loadURL(ORIGIN);
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isMac ? [/** @type {Electron.MenuItemConstructorOptions} */ ({
      label: 'OsteoSoft',
      submenu: [
        { role: 'about', label: 'À propos d\'OsteoSoft' },
        { type: 'separator' },
        { role: 'hide', label: 'Masquer OsteoSoft' },
        { role: 'hideOthers', label: 'Masquer les autres' },
        { type: 'separator' },
        { role: 'quit', label: 'Quitter OsteoSoft' }
      ]
    })] : []),
    {
      label: 'Fichier',
      submenu: [
        { label: 'Imprimer…', accelerator: 'CmdOrCtrl+P', click: () => BrowserWindow.getFocusedWindow()?.webContents.print() },
        { label: 'Ouvrir dans le navigateur', click: () => void shell.openExternal(ORIGIN) },
        { label: 'Ouvrir le dossier des données', click: () => void shell.openPath(userDir) },
        { type: 'separator' },
        isMac ? { role: 'close', label: 'Fermer la fenêtre' } : { role: 'quit', label: 'Quitter' }
      ]
    },
    {
      label: 'Édition',
      submenu: [
        { role: 'undo', label: 'Annuler' },
        { role: 'redo', label: 'Rétablir' },
        { type: 'separator' },
        { role: 'cut', label: 'Couper' },
        { role: 'copy', label: 'Copier' },
        { role: 'paste', label: 'Coller' },
        { role: 'selectAll', label: 'Tout sélectionner' }
      ]
    },
    {
      label: 'Affichage',
      submenu: [
        { role: 'reload', label: 'Recharger' },
        { type: 'separator' },
        { role: 'resetZoom', label: 'Taille réelle' },
        { role: 'zoomIn', label: 'Agrandir' },
        { role: 'zoomOut', label: 'Réduire' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Plein écran' }
      ]
    }
  ]));
}

function watchUpdateRequests() {
  const { autoUpdater } = updaterPackage;
  autoUpdater.autoDownload = false;
  // Rien ne s'installe sans la demande confirmée par mot de passe dans Paramètres.
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = true;
  autoUpdater.logger = {
    info: (m) => log(`${m}\n`), warn: (m) => log(`${m}\n`), error: (m) => log(`${m}\n`), debug: () => undefined
  };
  autoUpdater.on('error', (error) => log(`${error.stack}\n`));
  setInterval(() => {
    if (updating) return;
    const tag = takeUpdateRequest(dataDir);
    if (!tag) return;
    updating = true;
    void runUpdate({
      tag,
      userDir,
      dataDir,
      version: app.getVersion(),
      downloadBase: RELEASES,
      updater: autoUpdater,
      stopServer,
      restartServer: startServer,
      install: () => {
        readyToQuit = true;
        autoUpdater.quitAndInstall(true, true);
      },
      log
    }).catch(fail).finally(() => { updating = false; });
  }, 1000);
}

function fail(/** @type {unknown} */ error) {
  const message = error instanceof Error ? error.message : String(error);
  log(`${error instanceof Error ? error.stack : message}\n`);
  let copy = '';
  try {
    copy = `\n\nCopie de la base faite avant la mise à jour : ${JSON.parse(fs.readFileSync(path.join(userDir, PENDING_FILE), 'utf8')).copy}`;
  } catch { /* pas de mise à jour en cours */ }
  dialog.showErrorBox('OsteoSoft ne peut pas démarrer', `${message}${copy}\n\nJournal : ${logFile}`);
  app.quit();
}

/** Nouvelle version installée à la main (Mac non signé) : la base est copiée avant que celle-ci ne la touche. */
function copyBeforeNewVersion() {
  const file = path.join(userDir, 'version.txt');
  const version = app.getVersion();
  let previous = null;
  try {
    previous = fs.readFileSync(file, 'utf8').trim();
  } catch { /* premier lancement */ }
  if (previous === version) return;
  const alreadyCopied = fs.existsSync(path.join(userDir, PENDING_FILE));
  if (previous && !alreadyCopied && fs.existsSync(path.join(dataDir, 'osteo.db'))) copyDatabase({ userDir, dataDir, version: previous });
  fs.writeFileSync(file, version);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.on('web-contents-created', (_event, contents) => guard(contents));
  // Le serveur ne tourne que tant que la fenêtre est ouverte, sur Mac aussi.
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (readyToQuit || !server) return;
    event.preventDefault();
    stopServer().catch((error) => log(`${error}\n`)).finally(() => {
      readyToQuit = true;
      app.quit();
    });
  });

  app.whenReady().then(async () => {
    fs.mkdirSync(userDir, { recursive: true });
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 5 * 1024 * 1024) fs.renameSync(logFile, `${logFile}.1`);
    log(`\n${new Date().toISOString()} OsteoSoft ${app.getVersion()}\n`);
    // Aucune permission du navigateur (caméra, micro, position…), sauf copier dans le presse-papiers.
    session.defaultSession.setPermissionRequestHandler((_contents, permission, answer) => answer(permission === 'clipboard-sanitized-write'));
    buildMenu();
    copyBeforeNewVersion();
    await startServer();
    settlePendingUpdate({ userDir, dataDir, version: app.getVersion() });
    if (canUpdate()) watchUpdateRequests();
    await createWindow();
  }).catch(fail);
}
