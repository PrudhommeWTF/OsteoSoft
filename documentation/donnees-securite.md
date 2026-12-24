# Donnees et securite

## Chiffrement des champs au repos

Les donnees personnelles sensibles (nom complet, telephone, notes medicales,
sections de consultation, IBAN, etc.) sont chiffrees en base avec AES-256-GCM.

- Module : `server/lib/crypto.mjs`, fabrique `createFieldCrypto(getKey)`.
- Format d'un champ chiffre : `base64(iv[12] + authTag[16] + ciphertext)`.
- La cle est fournie par un getter `() => dataKey`, car `dataKey` peut etre
  reassignee au runtime (assistant de configuration).
- `restoreCipherField` est idempotent : il chiffre un texte en clair mais laisse
  intact un champ deja chiffre (utile a l'import et a la restauration).

La cle provient de `OSTEOSOFT_DATA_KEY` (base64). En developpement, une cle
derivee d'une valeur sentinelle est utilisee, refusee hors developpement.

## Journal d'audit inviolable

Module : `server/lib/audit.mjs`.

Chaque entree porte un HMAC-SHA256 sur ses champs IMMUABLES
(`action`, `entity`, `entity_id`, `created_at`) plus le hash de l'entree
precedente, signe avec la cle serveur. Toute alteration (edition d'une ligne,
suppression au milieu de la chaine) est detectable et infalsifiable sans la cle.
`user_id` et `metadata` sont volontairement exclus car mutes legitimement ensuite
(anonymisation, chiffrement retroactif). Le separateur des champs avant le HMAC
est l'octet NUL. `verifyAuditLogChain` recalcule la chaine et signale les liens
rompus.

### Auteur des actions (`actor_name`)

Chaque entree garde le nom de son auteur au moment de l'action : identifiant,
puis prenom et nom s'ils sont renseignes, avec « via l'integration Doctolib »
pour une action faite par un jeton de l'extension. Le journal l'affiche, et
ajoute « (compte supprime) » quand le compte n'existe plus. Un compte renomme
garde son ancien nom sur ses anciennes entrees.

- Entrees ecrites depuis l'ajout de la colonne : hash prefixe `v2:`, qui couvre
  aussi l'auteur. Retirer ou ajouter le prefixe change le hash que l'entree
  suivante a enchaine : la rupture se voit.
- Entrees plus anciennes : auteur rempli une fois par la migration, depuis les
  comptes existants (nom actuel du compte a ce moment-la). Leur hash reste
  calcule sans l'auteur et se verifie comme avant. Les entrees deja sans compte
  restent « system ».
- Sauvegardes : la colonne est sauvegardee et restauree. Une sauvegarde d'une
  version anterieure la remplit depuis les comptes restaures.

**RGPD (registre des traitements, journal d'audit).** A la suppression d'un
compte, le lien vers le compte (`user_id`) est efface, mais le nom de la personne
reste dans les entrees du journal qu'elle a ecrites, pendant toute la duree de
conservation du journal (`AUDIT_LOG_RETENTION_DAYS`, 10 ans par defaut). Base :
tracabilite des acces et des modifications des dossiers de sante (securite du
traitement, art. 32 RGPD) ; ces entrees ne sont ni modifiables ni effacables
individuellement sans rompre la chaine d'integrite.

## Cloisonnement par cabinet

Module : `server/lib/access.mjs`.

- `canUserAccessPatient(patientId, userAccess)` : un praticien accede a un patient
  s'il a une consultation ou un rendez-vous dans l'un de ses cabinets, ou si le
  cabinet d'inscription du patient est l'un des siens. Les patients sans aucun
  rattachement (donnees heritees) restent visibles de tous, pour compatibilite.
- Les droits sont portes par des profils (grilles de permissions par domaine) et
  le super-administrateur application. Le contexte d'acces est relu en base a
  chaque requete (pas depuis le JWT), pour qu'une retrogradation prenne effet
  immediatement.
- Middlewares : `requirePermission`, `requireAnyPermission`, `adminOnlyMiddleware`.

## Sauvegardes chiffrees et reprise apres sinistre

Modules : `server/lib/backup.mjs` (chiffrement d'archive) et routes dans
`index.mjs`.

- Export en clair (`GET /api/data-management/backup`) : archive ZIP
  (`manifest.json`, `data.json`, `meta.json`). Les PII y sont deja du ciphertext
  (sous la cle serveur) ; le reste est en clair.
- Export chiffre (`POST /api/data-management/backup/encrypted`) : ZIP chiffre par
  une phrase de passe (scrypt + AES-256-GCM), incluant `key.json` (la cle de
  donnees embarquee). L'archive `.osteobackup` est autoportante.
- Restauration chiffree (`POST /api/data-management/restore/encrypted`) :
  dechiffre avec la phrase de passe, verifie que la cle embarquee correspond a
  celle de l'instance (sinon 409 avec la marche a suivre), puis restaure.

Reprise apres sinistre : la cle de donnees etant incluse dans l'archive (protegee
par la phrase de passe), elle n'est jamais perdue. Sur une instance de secours,
demarrer avec `OSTEOSOFT_DATA_KEY` egale a la cle de la sauvegarde, puis restaurer
avec la phrase de passe. En cas de divergence de cle, la restauration refuse
proprement pour ne pas restaurer des PII illisibles.

## Regle : aucun appel sortant (et son unique exception)

L'application n'emet aucune requete vers un tiers : pas de telemetrie, pas de
police ni de script externe (la CSP `connect-src 'self'` le garantit cote
navigateur).

Seule exception, decidee explicitement : la verification des mises a jour
interroge l'API GitHub (releases du depot) depuis le serveur. Garde-fous :

- uniquement quand un administrateur ouvre l'application (cloche de
  notification) ou l'ecran Mises a jour : aucun appel de fond ni tache
  planifiee. Le serveur garde la reponse 6 heures par canal, donc au plus un
  appel toutes les 6 heures, sauf clic sur « Verifier maintenant » ;
- ne transmet que des metadonnees de version (URL du depot, et le jeton si le
  depot est prive) : aucune donnee patient ni de cabinet ;
- coupable par `UPDATE_CHECK=false` (plus aucun appel, bouton refuse) ; un test
  verifie qu'aucune requete ne part dans ce cas.

Voir exploitation.md, section « Mises a jour depuis l'interface ».

## Lien d'agenda sur le telephone

Module : `server/lib/calendar-feed.mjs`. Ce n'est pas un appel sortant : c'est le
telephone (ou Google) qui lit le lien, cree par la personne avec son mot de passe.

- Contenu : horaires et titre fixe (« Rendez-vous », « Indisponible »), jamais de
  nom, motif, coordonnees ni libelle. Initiales du patient en option, desactivee :
  elles partent alors chez le fournisseur de l'agenda.
- Un rendez-vous sans praticien n'est montre que si la personne est le seul compte
  actif du cabinet ; sinon l'interface annonce combien sont absents.
- Jeton : 32 octets aleatoires, un par personne, seule l'empreinte SHA-256 est en
  base (`calendar_feed_tokens`). Il n'ouvre que `/api/calendar-feed/`.
- Compte actif, droit `read-agenda` et cabinets relus a chaque lecture. Le lien est
  supprime en meme temps que les jetons Doctolib sont revoques (mot de passe
  change, compte desactive, autres sessions deconnectees) et a toute restauration.
  La table n'est pas sauvegardee.
- Refus identique (404) quelle que soit la raison, 60 lectures par 10 minutes et
  par adresse IP, `Cache-Control: no-store`. La route n'ecrit pas l'adresse demandee
  dans les journaux ; un reverse proxy, si : voir INSTALLATION.md.

## Regle : aucune donnee reelle

Aucune donnee patient reelle dans le depot, les tests, les captures ou les
journaux de CI. Utiliser des donnees fictives (instance de démonstration, `OSTEOSOFT_DEMO=1 npm run seed:demo`). La CI
inclut un scan de secrets (gitleaks) qui fait echouer le build.
