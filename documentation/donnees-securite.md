# Donnees et securite

## Chiffrement des champs au repos

Les donnees personnelles sensibles (nom complet, telephone, notes medicales,
sections de consultation, motif d'une consultation gratuite, IBAN, etc.) sont chiffrees en base avec AES-256-GCM.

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
`user_id` est volontairement exclu car efface ensuite (anonymisation). Le separateur des champs avant le HMAC
est l'octet NUL. `verifyAuditLogChain` recalcule la chaine et signale les liens
rompus.

Le titre d'une seance est une donnee de sante : il n'est jamais ecrit dans
`metadata`. La migration 9 le retire des anciennes entrees, sans rompre la chaine.

Le motif d'annulation et la note de deplacement d'un rendez-vous sont chiffres dans
`metadata` (`reasonCipher`, `noteCipher`). Les entrees deja ecrites ne sont pas
reprises : leur sceau `v3:` interdit de les modifier.

L'administrateur lance `verifyAuditLogChain` depuis Parametres > Historique des actions
(« Controler le journal »). La lecture se fait par lots, sans bloquer le cabinet.

### Auteur des actions (`actor_name`)

Chaque entree garde le nom de son auteur au moment de l'action : identifiant,
puis prenom et nom s'ils sont renseignes, avec « via l'integration Doctolib »
pour une action faite par un jeton de l'extension. Le journal l'affiche, et
ajoute « (compte supprime) » quand le compte n'existe plus. Un compte renomme
garde son ancien nom sur ses anciennes entrees.

- Entrees ecrites depuis l'ajout de la colonne : hash prefixe `v2:`, qui couvre
  aussi l'auteur. Retirer ou ajouter le prefixe change le hash que l'entree
  suivante a enchaine : la rupture se voit.
- Entrees ecrites depuis la 0.4.1-rc.58 : hash prefixe `v3:`, qui couvre l'auteur
  et le detail (`metadata`). Une migration ne doit donc plus modifier le detail
  d'une de ces entrees. Les entrees d'avant ne sont pas resignees : leur detail
  reste non couvert.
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
  dechiffre avec la phrase de passe, rechiffre les donnees avec la cle de
  l'instance si la cle embarquee est differente, puis restaure.

Reprise apres sinistre : la cle de donnees etant incluse dans l'archive (protegee
par la phrase de passe), elle n'est jamais perdue. Une instance de secours
garde sa propre `OSTEOSOFT_DATA_KEY` : les donnees sont rechiffrees a la
restauration. Une sauvegarde `.zip`, sans cle, est refusee si les cles different.

## Regle : aucun appel sortant par defaut (et ses exceptions)

L'application n'emet d'elle-meme aucune requete vers un tiers : pas de telemetrie, pas de
police ni de script externe (la CSP `connect-src 'self'` le garantit cote
navigateur).

Premiere exception, l'envoi d'e-mails : Microsoft 365 (`microsoft365.mjs`) ou SMTP
(`smtp-mail.mjs`), seulement si un praticien connecte sa boite. Le message et ses pieces
jointes passent alors par ce fournisseur. Sur une instance de demonstration, rien ne part.

Seconde exception, active par defaut : la verification des mises a jour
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

## Extension Doctolib

Modules : `server/lib/doctolib-integration.mjs` (jetons), `server/lib/doctolib-sync.mjs`
(agenda). Detail cote navigateur : `extension/doctolib/README.md`.

- **Ce qu'elle lit** : seulement les reponses que la page Doctolib charge deja, quand
  la personne ouvre un rendez-vous ou affiche son agenda. Aucun appel a Doctolib,
  rien n'y est ecrit. L'agenda lu reste en memoire, 10 minutes au plus.
- **Ce qu'elle envoie a OsteoSoft** : a l'ouverture d'un rendez-vous, le nom et la
  date de naissance (et si elle est surement complete), pour savoir si la fiche
  existe. Pour l'agenda, rien sans clic :
  debut, statut, nom, prenom, nom et date de naissance ; les coordonnees seulement
  a la confirmation et pour un nouveau patient. Pour les absences du praticien : heures
  et note, sauf si le cabinet la masque (`hide_doctolib_absence_notes`). Toujours dans le corps de la
  demande, jamais dans l'adresse.
- **Ce qu'OsteoSoft garde** : les fiches et rendez-vous crees (chiffres comme les
  autres), et `doctolib_appointment_links` : empreinte SHA-256 de l'identifiant
  Doctolib, cabinet, rendez-vous. Pas de nom. Les absences sont des creneaux
  personnels (`server/lib/doctolib-absences.mjs`), suivis dans `doctolib_absence_slots`,
  avec leur note en titre chiffre. Tables sauvegardees et restaurees ; une
  sauvegarde plus ancienne, sans elles, se restaure.
- **Acces** : ces routes n'acceptent que le jeton, limite a son cabinet et aux droits
  de la personne, relus a chaque demande. 500 rendez-vous, 45 jours et 1 Mo au plus
  par envoi, 30 demandes par minute et par jeton.
- **Journal d'audit** : un bilan par mise a jour, plus chaque creation et chaque
  modification, avec `source: doctolib`. Aucun nom dans les journaux techniques.

## Regle : aucune donnee reelle

Aucune donnee patient reelle dans le depot, les tests, les captures ou les
journaux de CI. Utiliser des donnees fictives (instance de démonstration, `OSTEOSOFT_DEMO=1 npm run seed:demo`). La CI
inclut un scan de secrets (gitleaks) qui fait echouer le build.
