// Le serveur OsteoSoft (server/index.mjs, le même que Docker et Proxmox), lancé dans un processus à part.

/**
 * @param {{ base: NodeJS.ProcessEnv, port: number, dataDir: string, staticDir: string, version: string,
 *   secrets: { dataKey: string, jwtSecret: string }, helper: string, canUpdate: boolean }} options
 * @returns {Record<string, string>}
 */
export function serverEnv({ base, port, dataDir, staticDir, secrets, helper, canUpdate }) {
  /** @type {Record<string, string>} */
  const env = {};
  // Une variable OsteoSoft ou Node posée ailleurs sur l'ordinateur ne doit pas changer les réglages.
  for (const [name, value] of Object.entries(base)) {
    if (value !== undefined && !/^(OSTEOSOFT_(?!GITHUB_API$)|API_|NODE_|JWT_|ALLOW_REMOTE_SETUP|TRUST_PROXY|FORCE_HTTPS|CLIENT_ORIGIN|UPDATE_CHECK)/i.test(name)) env[name] = value;
  }
  return {
    ...env,
    NODE_ENV: 'production',
    API_HOST: '127.0.0.1',
    API_PORT: String(port),
    CLIENT_ORIGIN: `http://localhost:${port}`,
    OSTEOSOFT_DESKTOP: '1',
    OSTEOSOFT_DATA_DIR: dataDir,
    OSTEOSOFT_STATIC_DIR: staticDir,
    OSTEOSOFT_DATA_KEY: secrets.dataKey,
    JWT_SECRET: secrets.jwtSecret,
    // Bouton « Installer » de Paramètres : le serveur dépose sa demande, lib/updates.mjs l'exécute.
    OSTEOSOFT_SELF_UPDATE_HELPER: helper,
    OSTEOSOFT_SELF_UPDATE: canUpdate ? '' : 'false'
  };
}

/**
 * Attend que NOTRE serveur annonce qu'il répond. On ne teste pas le port : un autre programme pourrait
 * déjà l'occuper, et la fenêtre afficherait alors cet autre programme.
 * @param {{ stdout: any, stderr: any, once: Function }} child
 * @param {{ log: (text: string) => void, timeoutMs?: number }} options
 * @returns {Promise<void>}
 */
export function waitUntilReady(child, { log, timeoutMs = 120_000 }) {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('OsteoSoft met trop de temps à démarrer.')), timeoutMs);
    const read = (/** @type {Buffer} */ chunk) => {
      const text = String(chunk);
      log(text);
      if (output.length > 100_000) return;
      output += text;
      if (output.includes('API ready on')) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout?.on('data', read);
    child.stderr?.on('data', read);
    child.once('exit', (/** @type {number} */ code) => {
      clearTimeout(timer);
      const line = output.split('\n').find((l) => l.includes('Démarrage impossible'));
      reject(new Error(line ?? `Le serveur OsteoSoft s'est arrêté au démarrage (code ${code}).`));
    });
  });
}
