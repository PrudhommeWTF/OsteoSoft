// Configuration serveur dérivée de l'environnement.
//
// Regroupe la lecture des variables d'environnement générales et les valeurs par
// défaut associées, hors configuration propre à un domaine (limites de
// sauvegarde, clé de chiffrement, origine CORS, dossier statique) qui restent
// avec leur domaine.
//
// loadServerConfig est PURE : elle prend l'environnement et le répertoire courant
// en paramètres (valeurs par défaut : process.env et process.cwd()), ce qui la
// rend testable sans variables globales. assertConfigUsable applique les gardes
// de sécurité au démarrage (refus de la clé JWT de développement en dehors du
// mode développement). Comportement identique à celui embarqué auparavant dans
// server/index.mjs.

import path from 'node:path';

// Valeur sentinelle de la clé JWT de développement : autorisée uniquement en mode
// développement, refusée partout ailleurs par assertConfigUsable.
export const DEV_JWT_SECRET = 'dev-only-jwt-secret-change-me';

// Constantes de session/transport, non dérivées de l'environnement.
export const SESSION_COOKIE_NAME = 'os_session';
export const CSRF_COOKIE_NAME = 'os_csrf';
export const SESSION_COOKIE_PATH = '/';

// Modes de déploiement (OSTEOSOFT_DEPLOYMENT) : « selfhosted », le défaut, pour une
// installation chez le praticien (Docker, LXC Proxmox) ; « hosted », réservé à
// l'offre hébergée.
export const DEPLOYMENT_MODES = ['selfhosted', 'hosted'];

/**
 * Lit OSTEOSOFT_DEPLOYMENT. Absent ou vide : « selfhosted ». Toute valeur inconnue
 * fait échouer le démarrage, pour ne jamais tourner dans un mode non voulu.
 * @param {NodeJS.ProcessEnv} env
 */
function readDeploymentMode(env) {
  const raw = String(env.OSTEOSOFT_DEPLOYMENT ?? '').trim().toLowerCase();
  if (!raw) return 'selfhosted';
  if (!DEPLOYMENT_MODES.includes(raw)) {
    throw new Error(
      `OSTEOSOFT_DEPLOYMENT="${String(env.OSTEOSOFT_DEPLOYMENT).trim()}" n'est pas une valeur reconnue. ` +
      `Valeurs possibles : ${DEPLOYMENT_MODES.join(' ou ')} (défaut : selfhosted).`
    );
  }
  return raw;
}

/**
 * Construit la configuration serveur à partir de l'environnement.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ cwd?: string }} [options]
 */
/**
 * OSTEOSOFT_PUBLIC_URL : adresse publique (https://osteo.exemple.fr) mise dans les liens des
 * e-mails. Vide : liens construits sur l'adresse utilisée par un administrateur pour se connecter.
 * @param {NodeJS.ProcessEnv} env
 */
function readPublicUrl(env) {
  const raw = String(env.OSTEOSOFT_PUBLIC_URL ?? '').trim();
  if (!raw) return '';
  let url;
  try {
    url = new URL(raw);
  } catch {
    url = null;
  }
  if (!url || !/^https?:$/.test(url.protocol)) {
    throw new Error(`OSTEOSOFT_PUBLIC_URL="${raw}" doit être une adresse http:// ou https://.`);
  }
  return url.origin;
}

/**
 * Offre hébergée : serveur SMTP de la plateforme (OSTEOSOFT_PLATFORM_SMTP_*), pour les
 * e-mails de l'application. Absent : pas d'envoi par la plateforme.
 * @param {NodeJS.ProcessEnv} env
 */
function readPlatformSmtp(env) {
  const host = String(env.OSTEOSOFT_PLATFORM_SMTP_HOST ?? '').trim();
  if (!host) return null;
  const port = Number(String(env.OSTEOSOFT_PLATFORM_SMTP_PORT ?? '').trim() || 587);
  const security = String(env.OSTEOSOFT_PLATFORM_SMTP_SECURITY ?? '').trim().toLowerCase() || 'starttls';
  const from = String(env.OSTEOSOFT_PLATFORM_SMTP_FROM ?? '').trim();
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('OSTEOSOFT_PLATFORM_SMTP_PORT invalide.');
  if (security !== 'starttls' && security !== 'ssl') throw new Error('OSTEOSOFT_PLATFORM_SMTP_SECURITY doit valoir starttls ou ssl.');
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(from)) throw new Error('OSTEOSOFT_PLATFORM_SMTP_FROM doit être une adresse e-mail.');
  return {
    host,
    port,
    security,
    username: String(env.OSTEOSOFT_PLATFORM_SMTP_USER ?? '').trim(),
    password: String(env.OSTEOSOFT_PLATFORM_SMTP_PASSWORD ?? ''),
    from,
    fromName: String(env.OSTEOSOFT_PLATFORM_SMTP_FROM_NAME ?? '').replace(/[\r\n"<>]+/g, ' ').trim() || 'OsteoSoft'
  };
}

/**
 * Limite de taille en octets, lue comme le fait Express (« 200mb », « 1gb », ou un nombre d'octets).
 * @param {string} limit
 */
export function limitToBytes(limit) {
  const match = /^(\d+(?:\.\d+)?) *(kb|mb|gb|tb|pb)$/i.exec(limit);
  if (!match) return parseInt(limit, 10);
  return Math.floor(Number(match[1]) * 1024 ** (['kb', 'mb', 'gb', 'tb', 'pb'].indexOf(match[2].toLowerCase()) + 1));
}

export function loadServerConfig(env = process.env, { cwd = process.cwd() } = {}) {
  const deployment = readDeploymentMode(env);
  // Dossier des données (base SQLite, état des mises à jour). Sans OSTEOSOFT_DATA_DIR :
  // server/data, comme toujours. Un chemin relatif part du dossier de lancement.
  const dataDir = path.resolve(cwd, String(env.OSTEOSOFT_DATA_DIR ?? '').trim() || 'server/data');

  // Une clé JWT vide ou faite d'espaces est traitée comme absente : elle retombe
  // sur la sentinelle de développement (que la garde rejette ensuite) plutôt que
  // de signer silencieusement des jetons avec une clé vide.
  const jwtSecret = env.JWT_SECRET && env.JWT_SECRET.trim()
    ? env.JWT_SECRET
    : DEV_JWT_SECRET;

  const config = {
    deployment,
    publicUrl: readPublicUrl(env),
    // Offre hébergée seulement (voir plus bas).
    platformSmtp: /** @type {ReturnType<typeof readPlatformSmtp>} */ (null),
    // Réglages imposés par le mode hosted (noms seulement, journalisés au démarrage).
    forcedSettings: /** @type {string[]} */ ([]),
    port: Number(env.API_PORT ?? 4199),
    // Adresse d'écoute. Vide : toutes les interfaces, comme toujours (Docker, LXC). L'application de
    // bureau met 127.0.0.1 : les autres appareils du réseau n'atteignent pas les dossiers.
    host: String(env.API_HOST ?? '').trim(),
    // Lancé par l'application de bureau (desktop/) : c'est elle qui installe les mises à jour.
    desktop: env.OSTEOSOFT_DESKTOP === '1',
    dataDir,
    dbPath: path.resolve(dataDir, 'osteo.db'),
    jwtSecret,
    isProduction: env.NODE_ENV === 'production',
    // Le mode développement doit être choisi EXPLICITEMENT. Toute autre valeur de
    // NODE_ENV, y compris absente, est traitée comme un déploiement réel : les
    // gardes ci-dessous se déclenchent sauf si NODE_ENV=development. On évite ainsi
    // de démarrer silencieusement une instance de production avec la clé publique.
    isDevelopment: env.NODE_ENV === 'development',
    allowRemoteSetup: /^(1|true|yes)$/i.test(String(env.ALLOW_REMOTE_SETUP ?? 'false')),
    requestBodyLimit: env.API_BODY_LIMIT ?? '5mb',
    largeRequestBodyLimit: env.API_LARGE_BODY_LIMIT ?? '200mb',
    maxPatientDocumentBytes: Number(env.MAX_PATIENT_DOCUMENT_BYTES ?? 15 * 1024 * 1024),
    trustedProxies: env.TRUST_PROXY === 'true' || env.TRUST_PROXY === '1'
      ? 1
      : (env.TRUST_PROXY === 'loopback' ? 'loopback' : false),
    // Directive CSP upgrade-insecure-requests : forcer le navigateur a charger
    // les ressources en HTTPS. A n'activer QUE derriere un reverse proxy TLS.
    // Par defaut desactivee : en acces HTTP direct (LAN, deploiement mono-service),
    // elle casserait le chargement du JS/CSS (upgrade vers un HTTPS inexistant),
    // d'ou une page blanche.
    forceHttpsUpgrade: /^(1|true|yes)$/i.test(String(env.FORCE_HTTPS ?? 'false')),
    // Verification des mises a jour (releases GitHub). Seul appel sortant de
    // l'application, et exception assumee a la regle "aucun appel tiers" : il
    // n'est fait qu'a la demande d'un administrateur, ne transmet que des
    // metadonnees de version (aucune donnee patient), et se coupe avec
    // UPDATE_CHECK=false.
    updateCheckEnabled: !/^(0|false|no|off)$/i.test(String(env.UPDATE_CHECK ?? '').trim()),
    githubRepo: String(env.OSTEOSOFT_GITHUB_REPO ?? '').trim() || 'PrudhommeWTF/OsteoSoft',
    githubToken: String(env.OSTEOSOFT_GITHUB_TOKEN ?? '').trim(),
    githubApiBase: String(env.OSTEOSOFT_GITHUB_API ?? '').trim() || 'https://api.github.com',
    // Integration Microsoft 365 (envoi d'e-mails) : adresses surchargeables en test.
    microsoftLoginBase: String(env.OSTEOSOFT_MS_LOGIN_API ?? '').trim() || 'https://login.microsoftonline.com',
    microsoftGraphBase: String(env.OSTEOSOFT_MS_GRAPH_API ?? '').trim() || 'https://graph.microsoft.com/v1.0',
    // Integration SMTP : en test seulement, accepte un faux serveur local sans chiffrement.
    smtpAllowInsecure: env.OSTEOSOFT_SMTP_ALLOW_INSECURE === '1' && env.NODE_ENV !== 'production',
    // Mise a jour en un clic : interrupteur d'arret (une valeur fausse coupe le
    // bouton) et emplacement du script root (surcharge en test).
    selfUpdateRefusal: String(env.OSTEOSOFT_SELF_UPDATE ?? '').trim(),
    selfUpdateHelper: String(env.OSTEOSOFT_SELF_UPDATE_HELPER ?? '').trim(),
    sessionRememberMaxAgeMs: Number(env.SESSION_REMEMBER_MAX_AGE_MS ?? 12 * 60 * 60 * 1000),
    sessionDefaultMaxAgeMs: Number(env.SESSION_DEFAULT_MAX_AGE_MS ?? 2 * 60 * 60 * 1000),
    sessionRememberTtl: env.SESSION_REMEMBER_TTL ?? '12h',
    sessionDefaultTtl: env.SESSION_DEFAULT_TTL ?? '2h',
    // Rétention du journal d'audit : 10 ans (3650 jours) par défaut, alignée sur la
    // rétention des données patient. Mettre 0 pour désactiver la purge automatique.
    auditLogRetentionDays: Number(env.AUDIT_LOG_RETENTION_DAYS ?? 3650),
    // Rétention des brouillons : un brouillon non modifié depuis 7 jours est
    // considéré comme orphelin et purgé.
    draftRetentionDays: Number(env.DRAFT_RETENTION_DAYS ?? 7),
    // Rétention des dossiers patients (annees) avant eligibilite a l'anonymisation.
    // Defaut 10 ans. La duree est une decision reglementaire ; elle est
    // parametrable sans figer une valeur dans le code.
    patientRetentionYears: Number(env.PATIENT_RETENTION_YEARS ?? 10),
    // Age minimal jusqu'auquel un dossier de mineur est conserve (defaut 28 ans,
    // soit 10 ans apres la majorite).
    patientRetentionMinorUntilAge: Number(env.PATIENT_RETENTION_MINOR_UNTIL_AGE ?? 28),
    // Durée de vie d'un jeton de l'extension Doctolib, en jours (défaut 90). Valeur absente ou invalide : 90.
    doctolibTokenTtlDays: Math.floor(Number(env.DOCTOLIB_TOKEN_TTL_DAYS)) > 0 ? Math.floor(Number(env.DOCTOLIB_TOKEN_TTL_DAYS)) : 90
  };

  if (deployment === 'hosted') {
    config.platformSmtp = readPlatformSmtp(env);
    // Offre hébergée : l'exploitant met à jour et sert en HTTPS derrière son proxy ;
    // ces réglages ne dépendent pas des autres variables.
    config.updateCheckEnabled = false;
    config.selfUpdateRefusal = 'false';
    config.forceHttpsUpgrade = true;
    if (config.trustedProxies === false) config.trustedProxies = 1;
    config.allowRemoteSetup = false;
    config.forcedSettings = [
      'UPDATE_CHECK=false',
      'OSTEOSOFT_SELF_UPDATE=false',
      'FORCE_HTTPS=true',
      `TRUST_PROXY=${config.trustedProxies === 1 ? 'true' : config.trustedProxies}`,
      'ALLOW_REMOTE_SETUP=false',
      'OSTEOSOFT_DATA_KEY lue depuis l\'environnement uniquement (aucune écriture dans .env)'
    ];
  }

  return config;
}

/**
 * Applique les gardes de sécurité au démarrage. Refuse de démarrer avec la clé
 * JWT publique de développement hors mode développement ; avertit si elle est
 * utilisée en développement. Comportement identique à l'ancienne version inline.
 *
 * @param {{ isDevelopment: boolean, jwtSecret: string }} config
 * @param {{ onWarn?: (message: string) => void }} [options]
 */
export function assertConfigUsable(config, { onWarn } = {}) {
  if (!config.isDevelopment && config.jwtSecret === DEV_JWT_SECRET) {
    throw new Error(
      'JWT_SECRET must be set to a strong non-empty value unless NODE_ENV=development. ' +
      'Refusing to start with the public development secret.'
    );
  }

  if (config.isDevelopment && config.jwtSecret === DEV_JWT_SECRET) {
    onWarn?.('WARNING: Using development JWT secret. Set JWT_SECRET for safer local environments.');
  }
}
