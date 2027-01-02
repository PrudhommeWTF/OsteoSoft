# Guide d'installation

Ce document décrit les options d'installation d'OsteoSoft:
- Installation locale Node.js
- Installation avec Docker Compose (image publiée, ou image construite sur place)
- Installation dans un conteneur Proxmox (LXC), recommandée pour un cabinet
- Application de bureau pour Mac et Windows (préversion)

Les exemples citent la 1.0.1. Remplacez-la par la [dernière version stable](https://github.com/PrudhommeWTF/OsteoSoft/releases/latest).

## Prérequis

### Option locale

- Node.js 22 ou plus
- npm 10+

### Option Docker

- Docker Desktop (macOS/Windows) ou Docker Engine + Compose plugin (Linux)

## Variables d'environnement

1. Copier le fichier exemple:

   cp .env.example .env

2. Adapter au minimum les valeurs suivantes dans `.env`:

- `OSTEOSOFT_DATA_KEY` — clé AES-256 pour le chiffrement des données sensibles (**obligatoire en production**)
- `JWT_SECRET` — secret de signature des tokens de session (**obligatoire en production**)
- `API_PORT` (par défaut: 4199)
- `CLIENT_ORIGIN` (par défaut: http://localhost:4200)

Génération rapide d'une clé de chiffrement (32 bytes base64):

```
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

> ⚠️ **Sécurité** : ne jamais inclure `OSTEOSOFT_DATA_KEY` dans une sauvegarde. Conservez-la dans un gestionnaire de secrets séparé (Vault, Bitwarden Secrets, variable d'environnement système chiffrée).

### Fuseau horaire du cabinet

`OSTEOSOFT_TIME_ZONE` (facultatif, `Europe/Paris` par défaut) : fuseau dans lequel se comptent les dates de facturation et de comptabilité, c'est-à-dire la série annuelle des numéros de facture, le mois du livre des recettes et les totaux du jour et du mois. Le fuseau de la machine ou du conteneur n'est pas utilisé : un conteneur tourne souvent en UTC, et une facture émise le 1er janvier à 0 h 30 tomberait dans l'année précédente.

- Hors métropole, réglez le fuseau du cabinet, par exemple `Indian/Reunion`, `America/Martinique`, `America/Guadeloupe`, `America/Cayenne`, `Indian/Mayotte` ou `Pacific/Noumea`.
- Un nom inconnu empêche le serveur de démarrer, avec un message qui le signale.
- Le fuseau retenu est rappelé au démarrage, dans la ligne `Secure SQLite API ready`.
- Changer ce réglage ne modifie aucune facture déjà émise.

### Mode de déploiement et dossier des données

- `OSTEOSOFT_DEPLOYMENT` : `selfhosted` (défaut) ou `hosted`. Laissez-le absent ou à `selfhosted` pour toute installation chez vous (Docker, LXC Proxmox, Node) : rien ne change. `hosted` est **réservé à l'offre hébergée**. Il impose, quelles que soient les autres variables :
  - pas de vérification ni d'installation de mise à jour depuis l'interface (`UPDATE_CHECK` et `OSTEOSOFT_SELF_UPDATE` ignorés) ;
  - `FORCE_HTTPS` et `TRUST_PROXY` actifs ;
  - `ALLOW_REMOTE_SETUP` ignoré : l'assistant de premier démarrage reste fermé à distance ;
  - `OSTEOSOFT_DATA_KEY` fournie par l'environnement, sinon refus de démarrer ; rien n'est écrit dans `.env`.
    **Chaque client a sa propre clé**, générée à la création de son instance (`openssl rand -base64 32`) et jamais réutilisée pour un autre client : « Télécharger mon cabinet » remet cette clé à l'administrateur du client, qui pourrait sinon lire les données des autres.
  - l'interface masque la rubrique Mises à jour, la cloche de nouvelle version, l'assistant de premier démarrage et la saisie de la clé ; le serveur refuse les requêtes correspondantes ;
  - aucun compte `admin`/`admin` n'est créé : le cabinet est créé par le script décrit dans « Offre hébergée : création d'un cabinet ».

  Le mode actif et les réglages imposés sont écrits dans le journal au démarrage. Toute autre valeur bloque le démarrage.
- `OSTEOSOFT_DATA_DIR` : dossier des données (base SQLite, état des mises à jour). Défaut : `server/data`. Un chemin relatif part du dossier de lancement. En Docker, montez le volume sur ce dossier. **Ne le changez pas sur une installation LXC Proxmox** : la mise à jour en un clic y attend `server/data`.

### Mot de passe oublié et e-mails de l'application

L'écran de connexion propose « Mot de passe oublié ? » dès que l'application sait envoyer un e-mail. Elle envoie alors un lien valable 15 minutes, qui ne sert qu'une fois. Sinon, l'écran garde le message « demandez à l'administrateur de votre cabinet ».

- **Expéditeur** : la boîte déjà connectée par un administrateur dans Paramètres › Connexions (Microsoft 365 ou SMTP). Aucune copie de ces e-mails n'est gardée dans sa boîte. Dans l'offre hébergée, le serveur SMTP de la plateforme est prioritaire (voir ci-dessous).
- `OSTEOSOFT_PUBLIC_URL` (facultatif) : adresse publique mise dans les liens, par exemple `https://osteo.mon-cabinet.fr`. Sans ce réglage, l'application reprend l'adresse utilisée par un administrateur lors de sa dernière connexion. **Recommandé dans l'offre hébergée.** Le [lien d'agenda du téléphone](#lien-dagenda-sur-le-téléphone) suit la même règle, mais l'adresse doit être en `https://` ; sinon, seul le fichier à télécharger est proposé.

Variables du serveur SMTP de la plateforme, **lues seulement en mode `hosted`** :

| Variable | Rôle | Défaut |
|---|---|---|
| `OSTEOSOFT_PLATFORM_SMTP_HOST` | serveur d'envoi ; absent = pas d'envoi par la plateforme | — |
| `OSTEOSOFT_PLATFORM_SMTP_PORT` | port | `587` |
| `OSTEOSOFT_PLATFORM_SMTP_SECURITY` | `starttls` ou `ssl` (jamais en clair) | `starttls` |
| `OSTEOSOFT_PLATFORM_SMTP_USER` / `OSTEOSOFT_PLATFORM_SMTP_PASSWORD` | identifiants (secret : ne le versionnez pas) | — |
| `OSTEOSOFT_PLATFORM_SMTP_FROM` | adresse d'expédition (obligatoire si le serveur est donné) | — |
| `OSTEOSOFT_PLATFORM_SMTP_FROM_NAME` | nom affiché | `OsteoSoft` |

Le journal de démarrage indique seulement « configuré » ou « non configuré », jamais les identifiants.

### Double authentification

Chaque utilisateur peut ajouter, depuis Mon profil › Votre double authentification, une application d'authentification (code à 6 chiffres) et/ou des passkeys ou clés de sécurité. Dix codes de secours sont donnés à la première activation. Dans Paramètres › Équipe › Double authentification, l'administrateur choisit : désactivée, facultative (par défaut) ou obligatoire.

- **Passkeys** : les navigateurs ne les acceptent qu'en HTTPS ou sur `localhost`. Une installation utilisée en `http://` avec une adresse IP du réseau local n'en propose pas ; l'application d'authentification fonctionne partout. En HTTPS, réglez `OSTEOSOFT_PUBLIC_URL` sur l'adresse utilisée par les navigateurs : une passkey est liée au nom de domaine où elle a été créée.
- **Administrateur qui a tout perdu** (mot de passe et second facteur), sans autre administrateur pour l'aider : sur le serveur, dans le dossier de l'application et avec le même environnement :

  ```bash
  node server/scripts/reset-admin-access.mjs --identifiant admin
  # conteneur : docker compose exec osteosoft node server/scripts/reset-admin-access.mjs --identifiant admin
  ```

  Après confirmation (retaper l'identifiant), le script affiche une seule fois un mot de passe temporaire, supprime les seconds facteurs du compte, ferme ses sessions, l'écrit dans le journal d'audit et prévient l'adresse e-mail du cabinet si l'envoi d'e-mails est configuré.

### Offre hébergée : création d'un cabinet

> Section réservée à l'exploitant de l'offre hébergée (`OSTEOSOFT_DEPLOYMENT=hosted`). Une installation chez vous utilise l'assistant de premier démarrage.

Sur une instance démarrée et encore vide, lancez dans le conteneur, avec le même environnement que le serveur :

```bash
docker compose exec osteosoft node server/scripts/provision-office.mjs \
  --cabinet "Cabinet Dupont" --prenom Camille --nom Dupont --email camille.dupont@example.fr
```

Le script crée le cabinet et son administrateur (profil super-administrateur). L'identifiant de connexion est l'adresse e-mail.

- Si le SMTP de la plateforme (`OSTEOSOFT_PLATFORM_SMTP_*`) et `OSTEOSOFT_PUBLIC_URL` sont réglés, l'administrateur reçoit une **invitation** : un lien à usage unique, valable 72 heures, pour choisir son mot de passe.
- Sinon, un mot de passe temporaire aléatoire est affiché **une seule fois** dans le terminal, et n'est écrit ni dans le journal ni ailleurs : transmettez-le par un canal sûr. Il doit être changé à la première connexion.

Le script refuse de tourner hors mode `hosted`, avec une information manquante ou une adresse invalide, ou si un cabinet existe déjà sur l'instance (rien n'est alors modifié).

#### Ouvrir une démo hébergée

Une démo hébergée est **une instance à part**, jamais celle d'un client. Démarrez une nouvelle instance vide (son propre dossier de données et sa propre clé), puis créez-la avec `--demo`, et remplissez-la :

```bash
docker compose exec osteosoft node server/scripts/provision-office.mjs --demo \
  --cabinet "Cabinet de démonstration" --prenom Camille --nom Démo --email camille.demo@example.com
docker compose exec -e OSTEOSOFT_DEMO=1 osteosoft npm run seed:demo
```

- `--demo` pose le marqueur « instance de démonstration » au moment de la création, et seulement à ce moment. Le choix est définitif : une instance de démonstration ne redevient jamais une instance réelle, et une instance créée sans `--demo` ne peut pas devenir une démo.
- Sur une démo, aucun e-mail ne part : le mot de passe temporaire est donc toujours affiché, sans invitation.
- `seed:demo` remplit le cabinet créé et ajoute ses comptes, dont `direction@example.com` (super administrateur). Les identifiants sont affichés une seule fois, à la fin, avec la clé TOTP du compte à double authentification.
- Pour repartir de zéro : `docker compose exec -e OSTEOSOFT_DEMO=1 osteosoft npm run seed:demo -- --reset`. Tout est effacé, y compris le compte créé par `provision-office.mjs`, puis régénéré.
- Le générateur refuse toute instance hébergée créée sans `--demo`, avec ou sans `--reset`.

Le reste du fonctionnement est décrit dans « Instance de démonstration » ci-dessous.

## Instance de démonstration

Une instance remplie de données **entièrement inventées**, pour essayer l'application, faire des captures d'écran, la présenter ou préparer des tests de sécurité. Le générateur `server/scripts/seed-demo.mjs` (`npm run seed:demo`) ne fait aucun appel réseau.

### Ce qui la protège d'un vrai cabinet

- **Le marqueur.** Une démo porte un marqueur posé dans la base à sa création, et seulement à ce moment :
  - en auto-hébergé, lors de la première génération sur une base vide ;
  - dans l'offre hébergée, par `provision-office.mjs --demo`.

  La base elle-même refuse de l'ajouter dès qu'elle contient une donnée (cabinet, patient, séance, rendez-vous, facture ou document). Elle refuse aussi de le modifier ou de le retirer.
- **Le générateur** refuse de tourner :
  - sans la variable `OSTEOSOFT_DEMO=1` ;
  - sur une base qui contient des données sans porter le marqueur ;
  - avec `--reset` sur toute instance sans marqueur.
- **Les sauvegardes.** Le marqueur fait partie de la sauvegarde. Une sauvegarde de démo ne se restaure que sur une démo, et une sauvegarde de vrai cabinet jamais sur une démo. Seule exception : une installation neuve, encore entièrement vide, peut recevoir une sauvegarde de démo (au premier démarrage, ou par `import-backup.mjs`). Elle devient alors une démo, définitivement.
- **Les e-mails.** Sur une démo, aucun e-mail ne part, quelle que soit la boîte configurée : l'envoi est simulé et noté dans le journal.
- **Le bandeau.** Un bandeau permanent, sans bouton de fermeture, rappelle sur chaque écran : « Instance de démonstration – données fictives, ne saisissez aucune donnée réelle ».

### Ouvrir une démo chez soi (Docker)

Utilisez un **conteneur et un volume à part**, jamais ceux d'un cabinet réel :

```bash
docker build -t osteosoft .
docker run -d --name osteosoft-demo -p 4299:4199 \
  -e NODE_ENV=production \
  -e OSTEOSOFT_DATA_KEY="$(openssl rand -base64 32)" \
  -e JWT_SECRET="$(openssl rand -base64 48)" \
  -v osteosoft_demo:/app/server/data \
  osteosoft
docker exec -e OSTEOSOFT_DEMO=1 osteosoft-demo npm run seed:demo
```

Avec l'image publiée (`linux/amd64`), sautez `docker build` et remplacez la dernière ligne de `docker run`, `osteosoft`, par `ghcr.io/prudhommewtf/osteosoft:1.0.1` (le numéro voulu).

Ouvrez ensuite http://localhost:4299/ et connectez-vous avec les identifiants affichés à la fin, notamment `admin` (super administrateur). Ils ne sont affichés qu'une fois.

Pour supprimer la démo : `docker rm -f osteosoft-demo && docker volume rm osteosoft_demo`.

Sans Docker, depuis le dossier du projet :

```bash
OSTEOSOFT_DATA_DIR=demo-data OSTEOSOFT_DEMO=1 npm run seed:demo
OSTEOSOFT_DATA_DIR=demo-data npm run start:api
```

Gardez le même dossier de données et la même clé (`OSTEOSOFT_DATA_KEY`) que le serveur qui servira la démo.

### Options

| Option | Effet |
|---|---|
| `--patients 300` | Nombre de patients, de 10 à 5000 (300 par défaut). Les séances, rendez-vous et factures suivent. |
| `--seed osteosoft-demo` | Graine : la même graine donne toujours le même jeu de données. Les dates partent du jour de génération ; seuls les mots de passe changent à chaque fois. |
| `--reset` | Vide la démo et la régénère. Refusé sur toute instance sans marqueur. Sans `--reset`, une démo déjà remplie est refusée. |

Exemple : `docker exec -e OSTEOSOFT_DEMO=1 osteosoft-demo npm run seed:demo -- --patients 500 --seed salon-2027 --reset`.

### Ce que contient le jeu de données

- **Comptes.** Un cabinet et sept comptes de rôles différents :
  - le super administrateur ;
  - trois ostéopathes, dont Claire Fontaine avec la double authentification par application (TOTP) ;
  - le secrétariat, la comptabilité et une assistante.
- **Patients.** On y trouve :
  - des noms composés, accentués ou à particule ;
  - des fiches sans ville ;
  - des homonymes, et quelques vrais doublons pour l'outil de fusion ;
  - des patients décédés ;
  - des enfants reliés à un parent.
- **Dossiers.** Des antécédents, et des consultations sur trois ans, avec motif, examens, traitement et remarques, selon le profil (adulte, enfant, nourrisson, sportif, femme enceinte).
- **Agenda.** Des rendez-vous passés et à venir, annulés, des absences et des séries hebdomadaires. Ces séries sont des rendez-vous séparés : elles ne se déplacent pas en une fois, contrairement à une série créée dans l'agenda.
- **Facturation.** Des factures réglées par carte, chèque, espèces ou virement, des impayées et des partiellement réglées. Quelques factures sont annulées puis refaites : le logiciel n'a pas d'avoir distinct. On trouve aussi des remises en banque de chèques et d'espèces.
- **Répertoire et documents.** Un répertoire de professionnels de santé et d'organismes, et de petits documents (PDF, image) dans les dossiers.

Toutes les données sont fictives :
- e-mails en `@example.com` ;
- téléphones dans les plages réservées par l'Arcep aux œuvres de fiction (`02 61 91 …`, `06 39 98 …`) ;
- numéros RPPS, ADELI et SIRET faits de zéros, qui échouent à leur clé de contrôle ;
- IBAN à clé `00`, toujours invalide.

## Changer d'installation sans perte : sauvegarde et restauration

Un cabinet passe d'une installation chez lui à l'offre hébergée, ou l'inverse, avec **un seul fichier** : la sauvegarde chiffrée `.osteobackup` (Paramètres → Données → Télécharger une sauvegarde, avec une phrase de passe d'au moins 12 caractères). Elle contient toutes les données du cabinet et sa clé de chiffrement, protégée par la phrase de passe.

À la restauration, si la sauvegarde vient d'une installation qui a une autre clé, toutes les données chiffrées sont **rechiffrées avec la clé de l'installation qui reçoit**. La clé de cette installation ne change jamais. Si un seul élément ne se rechiffre pas, rien n'est modifié.

Après une restauration, chaque compte reçoit un mot de passe temporaire, affiché une seule fois, à changer à la première connexion. La double authentification de chacun reste active (même application, mêmes codes de secours).

Les **passkeys**, elles, sont liées à l'adresse du site : après un changement d'adresse (offre hébergée → chez soi, par exemple), elles ne fonctionnent plus. Connectez-vous avec l'application d'authentification ou un code de secours, puis recréez la passkey dans Mon profil. Un compte qui n'avait qu'une passkey et plus aucun code de secours se débloque avec `reset-admin-access.mjs` (voir « Double authentification »).

Une sauvegarde `.zip` ne contient pas sa clé : elle ne se restaure que sur l'installation qui l'a produite, ou sur une installation qui a la même clé (`OSTEOSOFT_DATA_KEY`).

### Taille des sauvegardes

La création d'une sauvegarde n'a pas de limite de taille. Pour la **restaurer**, une installation accepte par défaut jusqu'à 128 Mo de données (documents compris), dont 100 Mo de documents : c'est ce qui tient dans un conteneur de 2 Go de mémoire. Une sauvegarde plus grosse est refusée sans rien modifier, avec un message qui indique sa taille et le réglage à relever.

| Variable | Défaut | Rôle |
|---|---|---|
| `MAX_BACKUP_RESTORE_PAYLOAD_BYTES` | `134217728` (128 Mo) | taille des données de la sauvegarde, documents compris |
| `MAX_BACKUP_DOCUMENT_PAYLOAD_BYTES` | `104857600` (100 Mo) | taille des documents patients de la sauvegarde |
| `API_LARGE_BODY_LIMIT` | `200mb` | taille d'un envoi depuis le navigateur (le fichier, plus un tiers) |
| `MAX_BACKUP_PATIENTS`, `MAX_BACKUP_CONSULTATIONS`, … | voir `server/lib/backup.mjs` | nombre de lignes par type de donnée |

La restauration se fait en mémoire. Comptez environ **10 fois** la taille des données en mémoire vive, et **4 fois** en mémoire JavaScript de Node, qui vaut par défaut le quart de la mémoire de la machine. Pour restaurer 300 Mo de données, par exemple : 4 Go de mémoire, `MAX_BACKUP_RESTORE_PAYLOAD_BYTES=314572800`, `MAX_BACKUP_DOCUMENT_PAYLOAD_BYTES=314572800`, `API_LARGE_BODY_LIMIT=600mb` et `NODE_OPTIONS=--max-old-space-size=1536` ; cette dernière se règle dans l'environnement du service (le fichier `.env` est lu trop tard pour elle), puis redémarrer le service. Le script `import-backup.mjs` utilise les mêmes réglages : il suffit de les lui passer dans son environnement.

### Quitter l'offre hébergée : « Télécharger mon cabinet »

Dans l'offre hébergée, l'administrateur du cabinet trouve dans Paramètres → Données le bouton **Télécharger mon cabinet**. Il confirme avec son mot de passe, choisit une phrase de passe (au moins 12 caractères), et reçoit le fichier `.osteobackup` de tout le cabinet. Le téléchargement est noté dans le journal d'audit. Il se restaure ensuite chez soi comme ci-dessous.

### Restaurer chez soi, au premier démarrage

Installez OsteoSoft (options A, B ou C ci-dessous), ouvrez-le depuis la machine qui l'héberge, puis choisissez **Restaurer** sur l'écran d'installation. Déposez le fichier `.osteobackup`, saisissez sa phrase de passe, puis notez les mots de passe temporaires affichés.

Cette restauration n'est possible que sur une installation encore vide. Pour remplacer les données d'une installation en service, utilisez Paramètres → Données.

### Offre hébergée : reprendre le cabinet d'un client

> Section réservée à l'exploitant de l'offre hébergée. L'assistant d'installation y reste fermé.

Sur une instance démarrée et encore vide (sans `provision-office.mjs`), copiez le fichier dans le conteneur, puis lancez avec le même environnement que le serveur :

```bash
docker compose cp cabinet.osteobackup osteosoft:/tmp/cabinet.osteobackup
docker compose exec -it osteosoft node server/scripts/import-backup.mjs --fichier /tmp/cabinet.osteobackup
docker compose exec osteosoft rm /tmp/cabinet.osteobackup
```

Le script demande la phrase de passe (elle ne s'affiche pas), montre un résumé de la sauvegarde (cabinets, nombre de patients, de consultations, comptes…), puis demande de taper `RESTAURER`. Il affiche ensuite une seule fois les mots de passe temporaires des comptes : transmettez-les par un canal sûr. Il refuse de tourner si l'instance contient déjà des données ; une confirmation différente, une mauvaise phrase de passe ou un fichier abîmé ne modifient rien.

## Option A - Installation locale Node.js

1. Installer les dépendances:

   npm install

2. Lancer backend + frontend:

   npm run start:full

3. Accéder à l'application:

- Frontend: http://localhost:4200
- API: http://localhost:4199

Au premier accès, l'assistant demande le **code d'installation**, affiché dans le terminal au démarrage du serveur.

## Option B - Installation Docker Compose

Image **unique** : un seul conteneur, l'API Node servant à la fois le frontend
Angular compilé et `/api` (aucun conteneur web séparé).

Deux méthodes, avec les mêmes réglages et le même volume de données :

| Méthode | Fichier | Pour qui |
|---|---|---|
| **Image publiée** (rien à construire) | `docker-compose.ghcr.yml` | PC, serveur ou NAS à processeur Intel ou AMD (`linux/amd64`) |
| **Image construite sur place** | `docker-compose.yml` | toute machine, y compris ARM (Raspberry Pi, Mac récent) |

### 1) Démarrage avec l'image publiée

Chaque version publiée depuis la 0.4.1-rc.43 a son image : `ghcr.io/prudhommewtf/osteosoft:<numéro>`, sans « v ». Les numéros sont sur la [page des versions](https://github.com/PrudhommeWTF/OsteoSoft/releases). L'image existe en **`linux/amd64` seulement** : sur ARM, construisez-la sur place (étape 1 bis).

```bash
mkdir osteosoft && cd osteosoft
VERSION=1.0.1   # le numéro voulu
curl -fsSLO "https://raw.githubusercontent.com/PrudhommeWTF/OsteoSoft/v$VERSION/docker-compose.ghcr.yml"
curl -fsSL "https://raw.githubusercontent.com/PrudhommeWTF/OsteoSoft/v$VERSION/.env.example" -o .env
```

Dans `.env`, renseignez `OSTEOSOFT_DATA_KEY` et `JWT_SECRET`, puis ajoutez ces deux lignes :

```
COMPOSE_FILE=docker-compose.ghcr.yml
OSTEOSOFT_IMAGE_VERSION=1.0.1
```

La première évite de répéter le nom du fichier : toutes les commandes `docker compose` de ce guide marchent alors telles quelles. Démarrez :

```bash
docker compose up -d
```

Indiquez toujours un **numéro précis**. L'étiquette `latest` désigne la dernière version stable, jamais une préversion ; avec elle, vous ne choisissez pas le moment où la version change.

### 1 bis) Démarrage avec l'image construite sur place

```bash
git clone --branch v1.0.1 https://github.com/PrudhommeWTF/OsteoSoft.git
cd OsteoSoft
cp .env.example .env   # renseigner OSTEOSOFT_DATA_KEY et JWT_SECRET
docker compose up -d --build
```

### 2) Vérification

- Application (frontend + API): http://localhost:4199/
- Santé API: http://localhost:4199/api/config

Au premier accès, l'assistant demande le **code d'installation**. Il est dans le journal du conteneur :

```bash
docker logs osteosoft 2>&1 | grep "Code d'installation"
```

Le code reste le même après un redémarrage et ne sert plus une fois le cabinet créé ou la sauvegarde restaurée.

### 3) Mise à jour

1. **Faites une sauvegarde** : Paramètres → Données, puis copiez le fichier hors de la machine. Au démarrage, une nouvelle version peut adapter la base de données : on ne revient pas en arrière en remettant l'ancien numéro, il faut restaurer la sauvegarde.
2. Mettez à jour, **depuis le même dossier** :
   - image publiée : changez `OSTEOSOFT_IMAGE_VERSION` dans `.env`, puis

     ```bash
     docker compose pull
     docker compose up -d
     ```

   - image construite sur place, avec le numéro voulu :

     ```bash
     git fetch --tags
     git checkout v1.0.1
     docker compose up -d --build
     ```
3. Vérifiez que vos patients et votre agenda sont là.

**Passer de l'image construite à l'image publiée.** Une installation existante garde son volume, donc ses données. Faites une sauvegarde, puis récupérez la version voulue dans le dossier actuel (`git fetch --tags`, puis `git checkout v1.0.1`), ajoutez à `.env` les deux lignes `COMPOSE_FILE` et `OSTEOSOFT_IMAGE_VERSION` ci-dessus, et lancez `docker compose up -d`. Gardez le même `.env` (donc la même clé) et le **même dossier** : Docker tire le nom du volume du nom du dossier, un autre dossier démarrerait sur une base vide. Choisissez une version au moins aussi récente que la vôtre. Si vous avez modifié `docker-compose.yml` (adresse, port, Traefik), reportez vos changements dans `docker-compose.ghcr.yml`. Pour revenir à la construction sur place, retirez la ligne `COMPOSE_FILE`.

### 4) Arrêt

```
docker compose down
```

### 5) Arrêt avec suppression des données persistantes

Attention: supprime la base SQLite et les données du volume Docker.

```
docker compose down -v
```

## Option C - Déploiement LXC Proxmox (natif, sans Docker)

Un kit de déploiement natif est fourni dans `deploy/lxc/` : conteneur LXC
Debian 13 (Debian 12 possible, pas Debian 11), **mono-service** (l'API Node sert à la fois `/api` et le frontend
Angular compilé), lancé par un unique service **systemd** — aucun nginx requis.

Depuis l'hôte Proxmox VE (en root) :

```bash
git clone https://github.com/PrudhommeWTF/OsteoSoft.git
cd OsteoSoft/deploy/lxc
./proxmox-create-lxc.sh
```

Le script installe la dernière version stable. Pour une version précise :
`BRANCH=v1.0.1 ./proxmox-create-lxc.sh`.

Le script crée le conteneur, y installe cette version, puis lance l'installation (Node 22, build, secrets générés,
service systemd). L'application est ensuite accessible sur
`http://<ip-du-lxc>:4199/` : l'assistant demande le **code d'installation**
affiché à la fin du script. TLS, options réseau, exploitation et sauvegarde :
voir [`deploy/lxc/README.md`](deploy/lxc/README.md).

## Option D - Application de bureau (préversion)

Pour un praticien seul, sur un seul ordinateur. OsteoSoft s'ouvre comme une application, sans Docker ni serveur, et n'est pas accessible depuis les autres appareils. Elle est publiée depuis la 1.1.0-rc.3, en préversion seulement : ne l'utilisez pas encore pour un cabinet en activité.

1. Sur la [page des versions](https://github.com/PrudhommeWTF/OsteoSoft/releases), téléchargez l'installateur de votre ordinateur : `Mac-puce-Apple.dmg`, `Mac-puce-Intel.dmg`, `Windows-x64.exe` (presque tous les PC) ou `Windows-arm64.exe`.
2. Ouvrez-le. Il n'est pas signé : Windows affiche un avertissement SmartScreen ; macOS bloque la première ouverture, à autoriser dans Réglages > Confidentialité et sécurité.
3. Suivez l'assistant de premier démarrage.

- **Clé de chiffrement** : créée par l'application et protégée par le Trousseau (Mac) ou par Windows. Copier le dossier des données sur un autre ordinateur ne suffit pas : faites une sauvegarde chiffrée (Paramètres → Données) et gardez-la hors de l'ordinateur.
- **Plusieurs personnes sur le même ordinateur** : une seule session Mac ou Windows, et un compte OsteoSoft par personne. Chaque session de l'ordinateur a sa propre base.
- **Mises à jour** : depuis Paramètres → Mises à jour sous Windows. Sur Mac, téléchargez et installez la nouvelle version à la main.
- **Venir d'un serveur** : faites une sauvegarde chiffrée sur le serveur, puis choisissez « Restaurer » au premier démarrage de l'application. Ne saisissez plus rien sur le serveur ensuite, sinon deux factures porteraient le même numéro. Recréez le jeton de l'extension Doctolib, avec l'adresse `http://localhost:4199`.

Fonctionnement interne : [documentation/application-bureau.md](documentation/application-bureau.md).

## Données persistantes

En mode Docker, les données SQLite sont conservées dans le volume nommé:

- `osteosoft_data`

Cela permet de redémarrer les conteneurs sans perdre les données du cabinet.

## HTTPS / TLS en production (obligatoire)

**OsteoSoft doit toujours être exposé en HTTPS en dehors d'un réseau local de confiance.**

L'application elle-même ne termine pas TLS. En mono-service, l'API sert le
frontend **et** `/api` sur un seul port : placez un reverse proxy devant ce port.

### Exemple avec nginx

```nginx
server {
    listen 443 ssl http2;
    server_name osteosoft.example.com;

    ssl_certificate     /etc/letsencrypt/live/osteosoft.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/osteosoft.example.com/privkey.pem;

    client_max_body_size 200m;   # = API_LARGE_BODY_LIMIT

    # Tout (frontend + /api) est servi par l'API Node.
    location / {
        proxy_pass http://localhost:4199;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}

# Redirection HTTP → HTTPS
server {
    listen 80;
    server_name osteosoft.example.com;
    return 301 https://$host$request_uri;
}
```

Après avoir configuré le reverse proxy, activer la détection du proxy dans `.env`:

```
TRUST_PROXY=true
CLIENT_ORIGIN=https://osteosoft.example.com
```

Le port de l'application (`4199` par défaut) doit alors être fermé à tout le monde sauf au reverse proxy (pare-feu, ou proxy sur la même machine). Sinon, en passant à côté du proxy, on peut se faire passer pour une autre adresse IP et contourner la limite d'essais de connexion par adresse. Le blocage du compte après 10 échecs, lui, tient toujours.

### Lien d'agenda sur le téléphone

Dans l'agenda, « Sur mon téléphone » crée un lien privé en lecture seule. Il faut pour cela :

- une adresse en `https://`. OsteoSoft prend celle de la dernière connexion d'un administrateur : après la mise en place du HTTPS, déconnectez-vous puis reconnectez-vous une fois par cette adresse. Derrière un reverse proxy, `TRUST_PROXY=true` est nécessaire, sinon OsteoSoft se croit en `http://` ;
- une adresse que le téléphone peut joindre. Google Agenda lit le lien depuis Internet ; un iPhone le lit lui-même, donc le réseau du cabinet ou un VPN suffisent.

Si un administrateur ouvre OsteoSoft par plusieurs adresses (une adresse interne et une adresse publique, par exemple), fixez celle des liens avec `OSTEOSOFT_PUBLIC_URL=https://osteosoft.example.com` dans `.env`, puis redémarrez : elle passe avant l'adresse de connexion. Un lien déjà créé garde son adresse et continue de marcher tant que celle-ci répond.

Le jeton est dans l'adresse. OsteoSoft ne l'écrit dans aucun journal, mais **un reverse proxy note par défaut chaque adresse demandée**. Coupez son journal d'accès pour ces adresses. Avec nginx, ajoutez ce bloc avant `location /` :

```nginx
    location /api/calendar-feed/ {
        access_log off;
        error_log /dev/null crit;
        proxy_pass http://localhost:4199;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
```

### Certificats TLS gratuits avec Let's Encrypt

```
certbot --nginx -d osteosoft.example.com
```

### Exemple avec Traefik (Docker Compose)

Ajouter les labels Traefik à votre service dans `docker-compose.yml` et configurer l'[ACME resolver](https://doc.traefik.io/traefik/https/acme/).

## Plusieurs cabinets dans une installation

Un rendez-vous d'un patient dans un cabinet donne à ce cabinet l'accès à tout le dossier de ce patient, y compris aux séances faites dans les autres cabinets de l'installation.

## Rétention des données (RGPD)

Durées configurables via variables d'environnement:

| Variable | Défaut | Description |
|---|---|---|
| `AUDIT_LOG_RETENTION_DAYS` | `3650` (10 ans) | Purge automatique du journal d'audit |
| `DRAFT_RETENTION_DAYS` | `7` | Purge des brouillons orphelins |
| `PATIENT_RETENTION_YEARS` | `10` | Années de conservation d'un dossier avant de pouvoir l'anonymiser |
| `PATIENT_RETENTION_MINOR_UNTIL_AGE` | `28` | Âge jusqu'auquel le dossier d'un mineur est conservé |

Mettre `AUDIT_LOG_RETENTION_DAYS` ou `DRAFT_RETENTION_DAYS` à `0` désactive la purge correspondante.

## Dépannage rapide

- Le frontend ne charge pas l'API:
  - vérifier que le serveur tourne : `docker compose ps`, ou `systemctl status osteosoft-api` sur Proxmox
  - en développement seulement, vérifier `CLIENT_ORIGIN=http://localhost:4200` dans `.env`
- Erreur de JWT en production:
  - définir un `JWT_SECRET` fort et unique
- Erreur de chiffrement:
  - renseigner `OSTEOSOFT_DATA_KEY` avec une clé base64 valide de 32 bytes

## Commandes utiles

- Logs (frontend + API, conteneur unique):

  docker compose logs -f osteosoft

- Rebuild propre:

  ```
  docker compose down
  docker compose build --no-cache
  docker compose up -d
  ```
