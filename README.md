<p align="center">
  <img src="public/favicon.svg" alt="OsteoSoft" width="96">
</p>

<h1 align="center">OsteoSoft</h1>

<p align="center">
  <strong>Le logiciel de cabinet pour ostéopathes, hébergé chez vous.</strong><br>
  Dossiers patients, agenda, consultations, facturation et comptabilité dans une seule application web,<br>
  sans abonnement et sans que vos données quittent votre cabinet.
</p>

<p align="center">
  <a href="https://github.com/PrudhommeWTF/OsteoSoft/actions/workflows/ci.yml"><img src="https://github.com/PrudhommeWTF/OsteoSoft/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/PrudhommeWTF/OsteoSoft/releases"><img src="https://img.shields.io/github/v/release/PrudhommeWTF/OsteoSoft?label=version%20stable" alt="Dernière version stable"></a>
</p>

![Tableau de bord d'OsteoSoft : consultations du jour, rendez-vous à venir, encaissements et paiements en attente](public/help/accueil.png)

<p align="center"><em>Captures réalisées sur l'instance de démonstration : toutes les données sont fictives.</em></p>

## Pourquoi OsteoSoft

- **Vos données restent chez vous.** L'application tourne sur votre propre serveur (un mini-PC, un NAS, un Proxmox). Aucune donnée de patient ne part dans le cloud, et aucun service tiers n'est appelé tant que vous n'activez pas vous-même une intégration.
- **Tout le cabinet au même endroit.** Du rendez-vous à la facture réglée, sans ressaisie : un rendez-vous devient une consultation, une consultation devient une facture.
- **Pensé pour la pratique quotidienne.** Sauvegarde automatique pendant la saisie, schéma corporel, profils de consultation (adulte, enfant, nourrisson…), mode sombre.
- **Vous venez de WebOsteo ?** L'import reprend patients, consultations, rendez-vous, factures, règlements, remises en banque, dépenses et paramètres du cabinet. Il se lance dès l'installation (choix « Depuis WebOsteo ») ou plus tard depuis les réglages.

## Ce que fait l'application

### Agenda

Vues jour, 3 jours, semaine et mois, plusieurs calendriers, horaires d'ouverture par cabinet. Les absences se posent sur un ou plusieurs créneaux en un geste, un rendez-vous ou une absence se répète toutes les 1 à 12 semaines (les dates occupées ou fermées sont signalées avant la création), et un rendez-vous se transforme en consultation d'un clic.

Chacun peut voir ses rendez-vous dans l'agenda de son téléphone, par un fichier à télécharger ou un lien privé en lecture seule qui se met à jour seul. Seuls les horaires partent : ni nom, ni motif, ni coordonnées (initiales du patient en option).

![Agenda en vue jour, avec le résumé de la journée et le taux de remplissage](public/help/agenda.png)

### Dossier patient et consultations

Coordonnées, antécédents, documents joints, liens de parenté, historique complet. La consultation se rédige par sections, avec un schéma corporel annotable et des modèles de courrier. Chaque consultation s'exporte en compte rendu PDF, depuis la consultation ou directement depuis l'historique du patient.

![Fiche patient : coordonnées, informations médicales, documents et historique des consultations](public/help/fiche-patient.png)

### Facturation et comptabilité

- Factures numérotées, PDF personnalisable, annulations tracées.
- Une facture reprise de WebOsteo, sans PDF d'origine, est reconstruite à la demande à partir de ses données.
- Règlements par moyen de paiement, remises de chèques et d'espèces, dépenses.
- Livre de recettes, relances d'impayés, exports Excel.
- Sur l'accueil, l'encaissé du mois est comparé à la même période du mois précédent (du 1er à la date du jour).
- Tarifs par cabinet, dont un tarif enfant proposé automatiquement pour les mineurs.

### Statistiques

Activité par mois, répartition des patients par âge et par sexe, chiffre d'affaires, motifs de consultation.

### Plusieurs praticiens, plusieurs cabinets

Chaque utilisateur a son profil et ses droits, module par module. Les données sont cloisonnées par cabinet, avec rétrocession entre praticiens.

### Intégrations

Toutes facultatives, elles se règlent dans *Paramètres → Système → Intégrations*.

- **Doctolib.** Une extension pour Chrome, Edge, Firefox et Safari ajoute un menu « OsteoSoft » sur vos rendez-vous Doctolib Pro : elle indique si le patient existe déjà et crée le patient, le rendez-vous ou la consultation sans ressaisie. Aucun identifiant Doctolib n'est stocké par OsteoSoft.
- **Microsoft 365.** Envoyez une facture, un compte rendu ou un document au patient depuis votre propre adresse : l'e-mail part de votre boîte et se retrouve dans vos éléments envoyés. Le cabinet déclare sa propre application Microsoft Entra, puis chaque praticien connecte son compte. OsteoSoft peut envoyer en votre nom, pas lire votre boîte.
- **Envoi d'e-mail (SMTP).** Sans Microsoft 365, chaque praticien peut envoyer depuis sa propre boîte (Gmail, iCloud, Yahoo, OVHcloud, Orange…) en saisissant les réglages SMTP de son fournisseur, vérifiés avant d'être enregistrés. Gmail, Yahoo et iCloud demandent un mot de passe d'application ; les adresses Outlook.com et Hotmail ne sont pas acceptées par Microsoft. Le mot de passe est chiffré en base.

## Sécurité et confidentialité

OsteoSoft manipule des données de santé : la protection n'est pas une option.

| | |
|---|---|
| **Chiffrement** | Les données sensibles sont chiffrées en base (AES-256-GCM) ; les sauvegardes peuvent l'être aussi. |
| **Accès** | Mots de passe hachés avec Argon2, sessions sécurisées, limitation des tentatives, permissions fines par profil. |
| **Traçabilité** | Journal d'audit de toutes les actions, avec contrôle d'intégrité. |
| **RGPD** | Recueil du consentement, durée de conservation calculée par patient, anonymisation. |
| **Aucun appel tiers par défaut** | Polices, icônes et scripts sont servis par votre instance ; la politique de sécurité du navigateur bloque le reste. Le serveur ne contacte l'extérieur que pour vérifier les mises à jour (désactivable) et pour les intégrations Microsoft 365, SMTP et Google que vous activez ; leurs jetons d'accès et mots de passe sont chiffrés en base. |

## Installation

### Proxmox (recommandé pour un cabinet)

Un script crée le conteneur et installe l'application en un seul service. Sur l'hôte Proxmox, en root :

```bash
git clone https://github.com/PrudhommeWTF/OsteoSoft.git
cd OsteoSoft/deploy/lxc
./proxmox-create-lxc.sh
```

L'application se met ensuite à jour depuis son propre écran *Paramètres → Système → Mises à jour*, sur le canal stable ou préversions. Détails : [deploy/lxc/README.md](deploy/lxc/README.md).

### Docker

Deux méthodes, détaillées dans [INSTALLATION.md](INSTALLATION.md#option-b---installation-docker-compose) :

- **Avec l'image publiée**, sans rien construire : `ghcr.io/prudhommewtf/osteosoft:0.4.1-rc.43` (mettez le numéro de version voulu), à lancer avec [`docker-compose.ghcr.yml`](docker-compose.ghcr.yml). Processeurs Intel et AMD (`linux/amd64`) seulement.
- **En construisant l'image** sur la machine, y compris sur ARM (Raspberry Pi, Mac récent) :

  ```bash
  git clone https://github.com/PrudhommeWTF/OsteoSoft.git
  cd OsteoSoft
  cp .env.example .env   # renseigner OSTEOSOFT_DATA_KEY et JWT_SECRET
  docker compose up -d --build
  ```

Avant chaque mise à jour, faites une sauvegarde (Paramètres → Sauvegardes). Une installation existante garde son volume de données.

### Premier démarrage

Ouvrez l'application dans votre navigateur : l'assistant d'installation se lance tout seul. Il propose de créer votre cabinet, de reprendre une sauvegarde WebOsteo ou de charger une instance de démonstration avec des données fictives.

L'assistant ne sait pas encore restaurer une sauvegarde OsteoSoft. Pour reprendre une sauvegarde sur une nouvelle installation :

1. Démarrez la nouvelle installation avec la même clé `OSTEOSOFT_DATA_KEY` que l'ancienne. Les données des patients sont chiffrées avec cette clé : sans elle, une sauvegarde chiffrée est refusée et une sauvegarde simple resterait illisible.
2. Créez un cabinet avec l'assistant, pour pouvoir vous connecter.
3. Restaurez la sauvegarde depuis Paramètres → Sauvegardes. Elle remplace tout le contenu de la nouvelle installation, y compris le cabinet et le compte créés à l'étape 2.

Le guide complet (variables d'environnement, clé de chiffrement, sauvegardes, dépannage) est dans [INSTALLATION.md](INSTALLATION.md).

## Versions

| Type | Format | Exemple |
|---|---|---|
| Stable | `vX.Y.Z` | `v0.4.0` |
| Préversion | `vX.Y.Z-rc.N` | `v0.4.1-rc.4` |

Chaque [release](https://github.com/PrudhommeWTF/OsteoSoft/releases) est accompagnée de ses notes, des paquets de l'extension Doctolib et, depuis la 0.4.1-rc.43, d'une image Docker du même numéro (sans le « v »). L'historique complet est dans [CHANGELOG.md](CHANGELOG.md).

## Développement

<details>
<summary>Lancer le projet en local</summary>

Prérequis : Node.js 22 ou plus récent, npm 10 ou plus récent.

```bash
git clone https://github.com/PrudhommeWTF/OsteoSoft.git
cd OsteoSoft
npm install
```

Créez un fichier `.env` à la racine :

```env
API_PORT=4199
JWT_SECRET=change-me-in-production
NODE_ENV=development
```

Puis démarrez l'interface et l'API ensemble :

```bash
npm run start:full
```

- Interface : http://localhost:4200
- API : http://localhost:4199

</details>

<details>
<summary>Scripts utiles</summary>

| Commande | Rôle |
|---|---|
| `npm run start:full` | Interface et API en développement |
| `npm run start:api` | API seule |
| `npm run build` | Compilation de l'interface |
| `npm run test:api` | Tests de l'API |
| `npm run e2e:scenarios` | Parcours complets sans interface |
| `npm run test:e2e` | Tests navigateur (Playwright) |
| `OSTEOSOFT_TEST_DEPLOYMENT=hosted npm run …` | La même suite en mode hébergé (voir ci-dessous) |
| `npm run typecheck` | Contrôle de types du serveur |
| `OSTEOSOFT_DEMO=1 npm run seed:demo` | Instance de démonstration remplie de données fictives (voir INSTALLATION.md) |
| `npm run package:extension` | Paquets de l'extension Doctolib |
| `npm run release` | Nouvelle version et changelog |

</details>

<details>
<summary>Tests : mode classique et mode hébergé</summary>

Les trois suites (`test:api`, `e2e:scenarios`, `test:e2e`) tournent dans les deux modes, à chaque pull request et sur `main`. Toujours sur des bases jetables.

```bash
npm run test:api                                     # mode classique
OSTEOSOFT_TEST_DEPLOYMENT=hosted npm run test:api    # mode hébergé
```

**Règle : toute nouvelle fonction est testée dans les deux modes.**

- Créez le cabinet avec `setupCleanInstance` et connectez-vous avec `ADMIN_USERNAME`, jamais avec « admin » écrit en dur : en mode hébergé, le cabinet vient de `provision-office.mjs` et son administrateur se connecte avec son e-mail.
- Ajoutez `...server.modeEnv` à l'environnement d'un script lancé par un test.
- Une fonction volontairement fermée en mode hébergé : ajoutez le test à `server/test/hosted-exclusions.mjs`, avec la raison et le test qui prouve ce que fait l'offre hébergée à la place. On n'y met jamais un test qui échoue à cause d'un défaut.

</details>

<details>
<summary>Architecture</summary>

| Dossier | Contenu |
|---|---|
| `src/` | Interface Angular 21 (Bootstrap 5, Chart.js) |
| `server/` | API Node.js / Express, base SQLite (`better-sqlite3`) |
| `extension/` | Extension Doctolib (Chrome, Edge, Firefox, Safari) |
| `deploy/lxc/` | Déploiement Proxmox et mise à jour intégrée |
| `e2e/` | Tests de bout en bout |
| `public/help/` | Aide intégrée à l'application |

</details>

## Licence

Le code source d'OsteoSoft est ouvert et publié sous [Elastic License 2.0](LICENSE) (ELv2).

- **Usage gratuit.** Vous pouvez utiliser OsteoSoft dans votre cabinet, le copier, le modifier et le redistribuer sans payer de licence.
- **Auto-hébergement gratuit.** Vous pouvez l'installer sur votre propre matériel ou serveur (Docker, Proxmox) pour votre cabinet.
- **Revente en service hébergé interdite.** Vous ne pouvez pas proposer OsteoSoft à des tiers comme service hébergé ou géré donnant accès à l'essentiel de ses fonctions.

Toute redistribution doit inclure le texte de la licence, et les copies modifiées doivent l'indiquer clairement. Le texte qui fait foi est celui du fichier [LICENSE](LICENSE).
