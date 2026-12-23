// Liste unique des tests sans objet en mode hébergé (OSTEOSOFT_TEST_DEPLOYMENT=hosted).
//
// On n'y met qu'une fonction volontairement fermée dans l'offre hébergée, jamais un test qui échoue à
// cause d'un défaut. Chaque entrée nomme :
// - file et test : le test exclu (le fichier porte hostedExclusion('id') ou skipWhenHosted('id')) ;
// - reason : pourquoi il est sans objet ;
// - coveredBy : le test, lancé dans les deux modes, qui prouve ce que fait l'offre hébergée à la place.
// hosted-exclusions.test.mjs fait échouer la suite si une entrée ne correspond plus.

const API = 'server/test';
const MODES = `${API}/deployment-mode.test.mjs`;

const RESTORE_REASON = 'L\'assistant de restauration au premier démarrage est fermé : l\'hébergeur restaure avec import-backup.mjs.';
const RESTORE_CLOSED = { file: `${API}/setup-restore.test.mjs`, test: 'offre hébergée : l\'assistant reste fermé' };
const UPDATE_REASON = 'La mise à jour intégrée est coupée : l\'hébergeur met à jour lui-même.';
const UPDATE_CLOSED = { file: MODES, test: 'hosted : réglage et suivi des mises à jour refusés, clé refusée, assistant jamais proposé' };
const HTTPS_FORCED = { file: MODES, test: 'hosted en marche : réglages journalisés sans secret, mises à jour coupées, HTTPS imposé, aucun .env écrit' };
const NO_ADMIN_ACCOUNT = { file: MODES, test: 'hosted : jamais créé, ni au démarrage ni par la démonstration' };
const DEMO_HOSTED = { file: `${API}/seed-demo.test.mjs`, test: 'offre hébergée : génération sur une instance --demo, refus sur une instance normale' };
const BROWSER_HOSTED = { file: 'e2e/07-deployment-modes.spec.ts', test: 'hosted : ni assistant ni clé ni mises à jour ; le cabinet vient du script' };

const setupRestore = (/** @type {string} */ id, /** @type {string} */ test) =>
  ({ id, file: `${API}/setup-restore.test.mjs`, test, reason: RESTORE_REASON, coveredBy: RESTORE_CLOSED });
const update = (/** @type {string} */ id, /** @type {string} */ test) =>
  ({ id, file: `${API}/system-update.test.mjs`, test, reason: UPDATE_REASON, coveredBy: UPDATE_CLOSED });
const browserUpdate = (/** @type {string} */ id, /** @type {string} */ test) =>
  ({ id, file: 'e2e/06-updates.spec.ts', test, reason: UPDATE_REASON, coveredBy: BROWSER_HOSTED });

/** @type {{ id: string, file: string, test: string, reason: string, coveredBy: { file: string, test: string } }[]} */
export const HOSTED_EXCLUSIONS = [
  // Ce que fait une installation sans réglage de mode (classique par définition).
  { id: 'mode-defaut-journal', file: MODES, test: 'le serveur journalise le mode actif au démarrage', reason: 'Vérifie le mode classique par défaut, quand aucun mode n\'est réglé.', coveredBy: HTTPS_FORCED },
  { id: 'mode-defaut-config', file: MODES, test: '/api/config sans réglage : selfhosted', reason: 'Vérifie le mode classique par défaut, quand aucun mode n\'est réglé.', coveredBy: { file: MODES, test: '/api/config renvoie ${mode}, sans secret' } },
  { id: 'mode-defaut-assistant', file: MODES, test: 'selfhosted : rien ne change (assistant proposé, canal et suivi accessibles)', reason: 'Vérifie que l\'assistant et les mises à jour restent ouverts en mode classique.', coveredBy: UPDATE_CLOSED },
  { id: 'mode-defaut-compte-admin', file: MODES, test: 'selfhosted : toujours créé avant l installation, comme aujourd hui', reason: 'Le compte admin/admin d\'avant l\'installation n\'existe pas dans l\'offre hébergée.', coveredBy: NO_ADMIN_ACCOUNT },
  { id: 'compte-admin-amorcage', file: `${API}/admin-username-reserved.test.mjs`, test: 'première installation : le compte admin est créé super administrateur', reason: 'Le compte admin d\'avant l\'installation n\'existe pas dans l\'offre hébergée.', coveredBy: NO_ADMIN_ACCOUNT },

  // Assistant de premier démarrage.
  { id: 'assistant-compte-admin', file: `${API}/security-lot-s3.test.mjs`, test: 'compte admin d\'amorçage déjà pris en main : l\'assistant ne change pas son mot de passe', reason: 'Ni assistant ni compte admin d\'avant l\'installation dans l\'offre hébergée.', coveredBy: { file: MODES, test: 'hosted : création du cabinet par l assistant refusée, même depuis la machine ; provision-office reste le seul chemin' } },
  { id: 'assistant-saisie-cle', file: `${API}/security-lot-s3.test.mjs`, test: 'clé de chiffrement : seule la forme exacte d\'une clé de 32 octets est acceptée', reason: 'La clé ne se saisit jamais à l\'écran : sans clé fournie par l\'hébergeur, le serveur refuse de démarrer.', coveredBy: { file: MODES, test: 'hosted refuse de démarrer sans OSTEOSOFT_DATA_KEY, même en développement' } },
  setupRestore('assistant-restauration-chiffree', '.osteobackup d\'une autre installation : restaurée, rechiffrée, connexion avec le second facteur'),
  setupRestore('assistant-restauration-zip', '.zip sur une installation qui a la même clé : restaurée'),
  setupRestore('assistant-restauration-autre-cle', '.zip sur une installation qui a une autre clé : refus clair, rien de modifié'),
  setupRestore('assistant-restauration-phrase', 'mauvaise phrase de passe : refus clair, rien de modifié'),
  setupRestore('assistant-restauration-ancienne', 'une sauvegarde chiffrée faite avant la phase 3 se restaure sur une installation neuve'),
  { id: 'assistant-restauration-decompression', file: `${API}/security-lot-s3.test.mjs`, test: 'restauration au premier démarrage : data.json limité pendant la décompression', reason: RESTORE_REASON, coveredBy: RESTORE_CLOSED },
  { id: 'restauration-assistant-limite', file: `${API}/backup-complete.test.mjs`, test: 'sauvegarde au-delà de la limite : refus qui nomme le réglage, rien de modifié', reason: RESTORE_REASON, coveredBy: RESTORE_CLOSED },
  { id: 'navigateur-assistant', file: 'e2e/01-installation-login.spec.ts', test: 'l installation initiale cree le cabinet et redirige vers la connexion', reason: 'L\'assistant d\'installation est fermé : le cabinet est créé par provision-office.mjs.', coveredBy: BROWSER_HOSTED },
  { id: 'navigateur-assistant-restauration', file: 'e2e/10-setup-restore.spec.ts', test: 'nouvelle instance → restauration d\'une sauvegarde chiffrée → connexion', reason: RESTORE_REASON, coveredBy: BROWSER_HOSTED },

  // Mise à jour intégrée.
  update('maj-canal-stable', 'canal stable : version disponible signalee'),
  update('maj-cache', 'verification gardee en cache (notification a chaque ouverture), refresh=1 la force'),
  update('maj-canal-preversions', 'canal preversions : la preversion la plus haute est proposee'),
  update('maj-mot-de-passe', 'mot de passe requis, puis refuse s il est faux (aucun declencheur)'),
  update('maj-declenchement', 'bon mot de passe : declencheur depose avec le tag, statut running'),
  update('maj-en-cours', 'une mise a jour deja en cours : refus'),
  update('maj-retour-arriere', 'jamais de retour en arriere : release anterieure refusee'),
  update('maj-version-depassee', 'version annoncee depassee : rien n est installe, le cache est rafraichi'),
  update('maj-script-absent', 'script root absent : bouton refuse, consigne de mise a jour manuelle'),
  browserUpdate('navigateur-maj-cloche', 'la cloche signale la nouvelle version et mene a l ecran Mises a jour'),
  browserUpdate('navigateur-maj-notes', 'les notes de version sont affichees en texte brut (aucun HTML interprete)'),
  browserUpdate('navigateur-maj-installation', 'installation : mot de passe redemande, puis suivi de la mise a jour'),

  // Accès en HTTP direct, sans HTTPS.
  { id: 'cookies-http-direct', file: `${API}/cookie-secure.test.mjs`, test: 'production + HTTP direct : cookies NON Secure (sinon connexion impossible)', reason: 'L\'offre hébergée impose HTTPS : l\'accès en HTTP direct n\'existe pas.', coveredBy: HTTPS_FORCED },
  { id: 'csp-http-direct', file: `${API}/csp-headers.test.mjs`, test: 'CSP presente, sans upgrade-insecure-requests par defaut', reason: 'L\'offre hébergée impose HTTPS : l\'accès en HTTP direct n\'existe pas.', coveredBy: HTTPS_FORCED },

  // Démonstration et téléchargement du cabinet.
  { id: 'demo-base-reelle', file: `${API}/seed-demo.test.mjs`, test: 'auto-hébergé : refusé sur une base qui contient des données sans marqueur, --reset aussi', reason: 'Vérifie la règle et le message du mode classique ; l\'offre hébergée a sa propre règle, plus stricte.', coveredBy: DEMO_HOSTED },
  { id: 'demo-base-vide', file: `${API}/seed-demo.test.mjs`, test: 'auto-hébergé : base vide → démo ; seconde génération refusée sans --reset, régénérée avec', reason: 'Une base vide ne devient pas une démo dans l\'offre hébergée : seul provision-office.mjs --demo en crée une.', coveredBy: DEMO_HOSTED },
  { id: 'telechargement-chez-soi', file: `${API}/office-download.test.mjs`, test: 'Télécharger mon cabinet : réservé à l\'offre hébergée', reason: 'Vérifie que cette fonction est fermée en mode classique ; elle est ouverte dans l\'offre hébergée.', coveredBy: { file: `${API}/office-download.test.mjs`, test: 'Télécharger mon cabinet : administrateur, mot de passe, journal d\'audit, puis restauration chez soi' } }
];
