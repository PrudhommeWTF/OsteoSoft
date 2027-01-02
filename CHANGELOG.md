# Changelog

All notable changes to this project will be documented in this file. See [standard-version](https://github.com/conventional-changelog/standard-version) for commit guidelines.

## [1.1.0-rc.4](https://github.com/PrudhommeWTF/OsteoSoft/compare/v1.1.0-rc.3...v1.1.0-rc.4) (2027-01-02)

Version de test, à ne pas installer dans un cabinet en activité.


### Nouveautés

* **Antécédents** : chaque cabinet règle sa propre liste à cocher, groupes et lignes, dans les Paramètres
* **Agenda** : le samedi et le dimanche s'affichent selon les horaires du cabinet, ou quand un rendez-vous ou un créneau personnel y est noté. Le réglage de Mon compte devient « Toujours afficher le week-end »
* **Agenda sur le téléphone** : le lien privé reprend l'adresse de la dernière connexion d'un administrateur, sans réglage sur le serveur (`OSTEOSOFT_PUBLIC_URL` devient facultative). L'adresse doit toujours être en https
* **Fiche patient** : une icône femme ou homme s'affiche devant chaque proche dans les liens de parenté


### Corrections de bugs

* **Doctolib** : un patient dont le nom et le prénom sont inversés est reconnu si sa date de naissance est la même, au lieu d'être proposé comme nouveau patient. Si la date manque ou est imprécise, le rendez-vous est marqué « À vérifier »


### Installation et documentation

* **Proxmox** : le script d'installation prend la dernière version stable par défaut, et non plus la version en développement. `BRANCH=v1.0.0` suffit pour choisir une version précise
* README, guides d'installation, site et documentation mis à jour

## [1.1.0-rc.3](https://github.com/PrudhommeWTF/OsteoSoft/compare/v1.1.0-rc.2...v1.1.0-rc.3) (2027-01-02)

Version de test, à ne pas installer dans un cabinet en activité. Aucun écran ne change pour une installation sur serveur, mais le moteur de la base de données et l'organisation du code du serveur changent : faites une sauvegarde avant la mise à jour.


### Nouveautés

* **Application de bureau** : OsteoSoft s'installe sur un ordinateur Mac ou Windows, sans Docker ni serveur. Quatre installateurs sont joints à cette version : Mac puce Apple, Mac puce Intel, Windows et Windows ARM
* **Passage d'un serveur à l'application** : une sauvegarde chiffrée du serveur se restaure au premier démarrage, numérotation des factures comprise


### À savoir

* les installateurs ne sont pas signés : Mac et Windows affichent un avertissement à la première ouverture
* sur Mac, l'application ne s'installe pas encore ses mises à jour toute seule : il faut télécharger la nouvelle version
* serveurs : le moteur de la base passe à better-sqlite3 13. Debian 11 n'est plus pris en charge, il faut Debian 12 ou plus récent

## [1.1.0-rc.2](https://github.com/PrudhommeWTF/OsteoSoft/compare/v1.1.0-rc.1...v1.1.0-rc.2) (2027-01-01)

Version de test, à ne pas installer dans un cabinet en activité. Elle ajoute à la 1.1.0-rc.1 des modifications préparées avant la 1.0.0.


### Nouveautés

* **Consultation** : chacun choisit l'ordre des éléments de l'écran, dans Mon compte > Affichage > Consultations
* **Comptabilité** : une dépense saisie par erreur se supprime depuis sa ligne, sauf si elle est pointée
* **Historique des actions** : le bouton « Contrôler le journal » vérifie qu'aucune ligne n'a été modifiée ou supprimée après coup
* **Démonstration** : les comptes d'exemple s'affichent sur la page de connexion, un clic suffit pour entrer


### Corrections de bugs

* une séance reprise après une coupure complète celle déjà enregistrée, au lieu d'en créer une seconde ; le choix « gratuite » ou « à facturer » fait dans la reprise est suivi
* la reprise des absences Doctolib et le nettoyage des textes supportent mieux les saisies hors normes
* le motif d'annulation et la note de déplacement d'un rendez-vous sont chiffrés dans l'historique des actions
* dépendances mises à jour

## [1.1.0-rc.1](https://github.com/PrudhommeWTF/OsteoSoft/compare/v1.0.1...v1.1.0-rc.1) (2027-01-01)

Version de test, à ne pas installer dans un cabinet en activité. Elle part de la 1.0.1 et réunit les demandes du 1er janvier.


### Nouveautés

* **Antécédents** : ils s'ajoutent en cochant des lignes rangées par groupe, plusieurs à la fois, avec ou sans date
* **Fiche patient** : chaque information se modifie sur place, avec son crayon ; un bloc « Habitus » réunit le travail et le sport ; les antécédents importants passent avant le médecin traitant
* **Consultation** : dessin à main levée et gomme sur le schéma corporel, et reprise du texte de la séance précédente, champ par champ
* **Compte rendu PDF** : douleur avant et après la séance, travail, sport et dessin du schéma corporel
* **Consultation gratuite** : motif en un clic et commentaire
* **Chèques** : nom ou commentaire sur le règlement, retrouvé au moment de la remise en banque
* **Rétrocession** : bouton « Pas de rétrocession » sur une consultation ; le bénéficiaire voit qu'elle a été retirée, par qui et quand
* **Comptabilité** : heure de passage, moyen de paiement, séances gratuites ou pas encore facturées, et accès direct à la fiche et à la consultation
* **Couleurs** : choix de couleurs prêtes et aperçu pour les factures et l'agenda. Un cabinet qui n'a rien choisi passe au bleu d'OsteoSoft
* **E-mail de facture** : l'objet devient « Votre facture d'ostéopathie »


### Corrections de bugs

* « Patient décédé », coché sur une fiche existante, est enregistré

### [1.0.1](https://github.com/PrudhommeWTF/OsteoSoft/compare/v1.0.0...v1.0.1) (2027-01-01)


### Corrections de bugs

* sur la fiche patient, la date de dernière visite n'inverse plus le jour et le mois. Seul l'affichage était faux, les données sont justes

## [1.0.0](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.64...v1.0.0) (2027-01-01)

Première version stable. Le logiciel est exactement celui de la 0.4.1-rc.64 : seuls le numéro de version et ces notes changent. Les nouveautés et corrections de chaque préversion sont détaillées dans le [CHANGELOG](https://github.com/PrudhommeWTF/OsteoSoft/blob/main/CHANGELOG.md).


### Ce que contient la 1.0.0

* **Agenda** : vues Jour, 3 jours, Semaine et Mois, créneaux personnels, présences et absences, reprise des rendez-vous et des absences de Doctolib par l'extension
* **Fiche patient** : informations médicales, antécédents en frise, consultations, courriers à partir de lettres types
* **Facturation et comptabilité** : factures PDF, règlements, livre des recettes, dépenses et remises en banque propres à chaque praticien, rétrocessions
* **Reprise de WebOsteo** : patients, antécédents, consultations, rendez-vous, factures et lettres types
* **Données** : sauvegarde chiffrée par une phrase de passe, rappel quand elle est trop ancienne, restauration, historique des actions


### Avant d'installer ou de mettre à jour

* sauvegarder d'abord, et garder `OSTEOSOFT_DATA_KEY` et la phrase de passe hors du serveur
* ne pas revenir ensuite à une version antérieure à la 0.4.1-rc.60 : y enregistrer une consultation effacerait le schéma dysfonctionnel. Pour revenir en arrière, restaurer une sauvegarde
* dans Safari, l'extension Doctolib n'est pas encore signée : elle est à réactiver à chaque ouverture de Safari

### [0.4.1-rc.64](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.63...v0.4.1-rc.64) (2027-01-01)


### Corrections de bugs

* une facture annulée dans WebOsteo après avoir été réglée n'est plus comptée dans la comptabilité ni dans le livre des recettes. Pour corriger des factures déjà importées, relancez l'import WebOsteo, en remplacement ou avec « Compléter »

### [0.4.1-rc.63](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.62...v0.4.1-rc.63) (2026-12-30)


### Nouvelles fonctionnalités

* « Mettre à jour OsteoSoft », dans Doctolib, reprend aussi les absences : elles deviennent des créneaux personnels, avec leur note comme titre, et suivent les changements faits dans Doctolib. Un rendez-vous pris pendant une absence est gardé et signalé. Un réglage du cabinet permet de masquer la note ([#55](https://github.com/PrudhommeWTF/OsteoSoft/issues/55)) ([7d0c5dd](https://github.com/PrudhommeWTF/OsteoSoft/commit/7d0c5ddc9e7c1fde09311f54e22667b693ccbbb8))
* un créneau personnel se supprime pour de bon, sans motif, et une absence de plusieurs heures se modifie ou se supprime d'un bloc. Il faut le droit « Supprimer un rendez-vous » ([#52](https://github.com/PrudhommeWTF/OsteoSoft/issues/52)) ([548284d](https://github.com/PrudhommeWTF/OsteoSoft/commit/548284d5c39f4abd560d885e7f7ed1012ee979de))
* l'extension Doctolib (0.3.0) n'envoie plus rien sans un accord, à donner une fois dans ses réglages après la mise à jour. Il faut réinstaller l'extension pour l'avoir ([#49](https://github.com/PrudhommeWTF/OsteoSoft/issues/49)) ([6358494](https://github.com/PrudhommeWTF/OsteoSoft/commit/635849401660eac12155369f90e675452605271a))

### [0.4.1-rc.62](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.61...v0.4.1-rc.62) (2026-12-30)


### Corrections de bugs

* une facture réglée par chèque s'enregistre : la banque et le numéro sont demandés dès la facturation, et le message d'erreur s'affiche à côté du bouton ([#48](https://github.com/PrudhommeWTF/OsteoSoft/issues/48)) ([511daaf](https://github.com/PrudhommeWTF/OsteoSoft/commit/511daafd674f3c308609c3079119e75250112387))
* sur l'accueil, « Paiements en attente » n'inverse plus le jour et le mois ([#48](https://github.com/PrudhommeWTF/OsteoSoft/issues/48)) ([511daaf](https://github.com/PrudhommeWTF/OsteoSoft/commit/511daafd674f3c308609c3079119e75250112387))
* l'export Excel de l'agenda, de la liste des patients et du répertoire fonctionne de nouveau ([#48](https://github.com/PrudhommeWTF/OsteoSoft/issues/48)) ([511daaf](https://github.com/PrudhommeWTF/OsteoSoft/commit/511daafd674f3c308609c3079119e75250112387))

### [0.4.1-rc.61](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.60...v0.4.1-rc.61) (2026-12-30)


### Nouvelles fonctionnalités

* la fiche patient a un onglet « Antécédents », en frise du plus récent au plus ancien ; « Informations médicales » ne rappelle plus que les antécédents marqués importants, et l'import WebOsteo reprend cette marque même si elle est écrite autrement que « 1 » ([#46](https://github.com/PrudhommeWTF/OsteoSoft/issues/46)) ([9d4acda](https://github.com/PrudhommeWTF/OsteoSoft/commit/9d4acda29fe12d859225db248dc764ec949db726))
* le nom du médecin traitant s'ouvre d'un clic sur la fiche patient, avec ses coordonnées et un lien vers le répertoire ([#45](https://github.com/PrudhommeWTF/OsteoSoft/issues/45)) ([58efafe](https://github.com/PrudhommeWTF/OsteoSoft/commit/58efafe7e66433cc9d8285b4e9aad13f7ce78624))


### Corrections de bugs

* le destinataire d'un nouveau courrier est rempli avec le nom et l'adresse postale du patient ([#44](https://github.com/PrudhommeWTF/OsteoSoft/issues/44)) ([647b8ee](https://github.com/PrudhommeWTF/OsteoSoft/commit/647b8eedfcadba5114a10486987528facc8bcf2d))
* un rendez-vous placé entre minuit et 1 h (2 h en été) s'affiche au bon jour dans l'agenda ([#47](https://github.com/PrudhommeWTF/OsteoSoft/issues/47))

### [0.4.1-rc.60](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.59...v0.4.1-rc.60) (2026-12-29)


### Corrections de bugs

* le champ « Schéma dysfonctionnel » de WebOsteo est visible et modifiable dans la consultation, l'historique et le compte rendu PDF ; le texte déjà importé est remis à sa place sans refaire l'import. Revenir ensuite à une version plus ancienne et y enregistrer une consultation effacerait ce champ ([#38](https://github.com/PrudhommeWTF/OsteoSoft/issues/38)) ([40190ad](https://github.com/PrudhommeWTF/OsteoSoft/commit/40190ad44b5ec2e6a72e3454aecaa0528ce4899a))
* l'écran de consultation n'a plus qu'un seul ascenseur, et la liste des motifs du profil est resserrée ([#37](https://github.com/PrudhommeWTF/OsteoSoft/issues/37)) ([a215a5c](https://github.com/PrudhommeWTF/OsteoSoft/commit/a215a5c796e675a3f8933ff145bd6963827abb81))
* les codes des lettres types, comme {$NOM}, sont remplacés par les vraies valeurs dans les courriers ; un code inconnu est signalé avant l'enregistrement ([#39](https://github.com/PrudhommeWTF/OsteoSoft/issues/39)) ([468eae0](https://github.com/PrudhommeWTF/OsteoSoft/commit/468eae04a2e4d10a4c3d919ed71a8d051e55e9f4))
* le bouton « Courrier » de la fiche patient ouvre un nouveau courrier, l'aperçu n'enregistre plus rien et le destinataire est imprimé ([#40](https://github.com/PrudhommeWTF/OsteoSoft/issues/40)) ([0e84f0b](https://github.com/PrudhommeWTF/OsteoSoft/commit/0e84f0b97237fc49ae290cf0559eb2997cb9159b))
* l'import WebOsteo n'ajoute plus en double les médecins traitants déjà présents dans les contacts ; les doublons d'un import précédent ne sont pas supprimés ([#42](https://github.com/PrudhommeWTF/OsteoSoft/issues/42)) ([568053d](https://github.com/PrudhommeWTF/OsteoSoft/commit/568053dcdcbef58d9031f5a2aa48f7202febec1d))

### [0.4.1-rc.59](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.58...v0.4.1-rc.59) (2026-12-29)


### Corrections de bugs

* après un import WebOsteo, la rétrocession habituelle d'un praticien garde son bénéficiaire ; « Compléter depuis WebOsteo » le remplit sur les fiches et factures déjà importées, sans toucher aux choix faits à la main ([#31](https://github.com/PrudhommeWTF/OsteoSoft/issues/31)) ([3e95a10](https://github.com/PrudhommeWTF/OsteoSoft/commit/3e95a10a57258d369767466deb0cb81480766996))
* les remarques générales et les remarques sur les antécédents sont séparées sur la fiche patient, comme dans WebOsteo ; une fiche importée avant cette version les garde mélangées tant que l'import n'est pas refait ou complété ([#34](https://github.com/PrudhommeWTF/OsteoSoft/issues/34)) ([9923d6d](https://github.com/PrudhommeWTF/OsteoSoft/commit/9923d6d9d70ff0e9cf508372cb34202f1c2d56d5))
* un antécédent est enregistré dès son ajout, sa modification ou sa suppression ; l'import WebOsteo garde les dates réduites à l'année ou au mois ([#35](https://github.com/PrudhommeWTF/OsteoSoft/issues/35)) ([12f2818](https://github.com/PrudhommeWTF/OsteoSoft/commit/12f2818fe527f00539be513b279fbc31deeb3b62))
* choisir seulement l'année, ou l'année et le mois, d'un antécédent garde cette date ([#33](https://github.com/PrudhommeWTF/OsteoSoft/issues/33)) ([e4974f3](https://github.com/PrudhommeWTF/OsteoSoft/commit/e4974f36e5d69dd1b499746df676ee69b77dbff5))
* dans Mon compte et la fiche d'un utilisateur, la signature s'affiche en image, se remplace et se retire ; les fichiers qui ne peuvent pas s'imprimer sont refusés ([#30](https://github.com/PrudhommeWTF/OsteoSoft/issues/30)) ([aae51ba](https://github.com/PrudhommeWTF/OsteoSoft/commit/aae51baca98d8cdef8b3efcc23d8e7cdc584194e))
* les comptes repris de WebOsteo affichent les consultations de la plus récente à la plus ancienne, avec l'année dans le carré de date ; elles sont repliées par année au bout de 3 ans par défaut, et un compte existant garde son réglage ([#32](https://github.com/PrudhommeWTF/OsteoSoft/issues/32)) ([8b8b2fa](https://github.com/PrudhommeWTF/OsteoSoft/commit/8b8b2faaa3b1aa15decdf62d5dc30a7546479a7f))

### [0.4.1-rc.58](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.57...v0.4.1-rc.58) (2026-12-29)


### Nouvelles fonctionnalités

* nouvelle page Paramètres : six onglets, chaque réglage affiche sa valeur sur une ligne et se modifie sur place ; les motifs de consultation gardent leurs colonnes ([#16](https://github.com/PrudhommeWTF/OsteoSoft/issues/16)) ([63f2774](https://github.com/PrudhommeWTF/OsteoSoft/commit/63f2774112d885a42e3c00e596ca45e1b6557656))
* la première configuration demande un code d'installation à usage unique, affiché à la fin du script Proxmox ou dans le journal Docker ; rien ne change pour une installation qui a déjà un cabinet ([#23](https://github.com/PrudhommeWTF/OsteoSoft/issues/23)) ([6591aa2](https://github.com/PrudhommeWTF/OsteoSoft/commit/6591aa2a2d0202fd7346817e8af1a1b4f612656a))
* les administrateurs voient sur l'accueil et dans la cloche un rappel quand la dernière sauvegarde chiffrée est trop ancienne, selon la fréquence réglée dans Paramètres ([#27](https://github.com/PrudhommeWTF/OsteoSoft/issues/27)) ([c07a289](https://github.com/PrudhommeWTF/OsteoSoft/commit/c07a28973cc1b9b8b2c6e25f6e28d99dd784c59f))
* dans Paramètres, la sauvegarde et la restauration chiffrées passent en premier ; la sauvegarde sans phrase de passe est en retrait et annonce qu'elle se restaure uniquement sur le serveur actuel ([#28](https://github.com/PrudhommeWTF/OsteoSoft/issues/28)) ([23d3bcd](https://github.com/PrudhommeWTF/OsteoSoft/commit/23d3bcd9dd5b922042f9f11009952c9782c4e994))


### Corrections de bugs

* enregistrer à nouveau une séance après une erreur ne la crée plus en double ([#17](https://github.com/PrudhommeWTF/OsteoSoft/issues/17)) ([2142c6c](https://github.com/PrudhommeWTF/OsteoSoft/commit/2142c6c919f1089f587d3a4d545b334d6c5d3934))
* l'accueil et l'agenda ne chargent que la période affichée et restent rapides quand l'historique grandit ([#19](https://github.com/PrudhommeWTF/OsteoSoft/issues/19)) ([a20665f](https://github.com/PrudhommeWTF/OsteoSoft/commit/a20665f5caf94ad655c8227ac4ade171b107ba82))
* les titres des séances sont lisibles dans le détail et l'export de l'agenda ([#18](https://github.com/PrudhommeWTF/OsteoSoft/issues/18)) ([8d0f3d3](https://github.com/PrudhommeWTF/OsteoSoft/commit/8d0f3d387917e3a24914572da16e3ab01ab12d58))
* le nombre d'années des statistiques s'enregistre ; modifier le compte d'un collègue ne remet plus ses préférences de statistiques à zéro ([#22](https://github.com/PrudhommeWTF/OsteoSoft/issues/22)) ([0fec08b](https://github.com/PrudhommeWTF/OsteoSoft/commit/0fec08b0200cf3dc6ef34994bd1162151ea280bb))
* une date de facture, de dépense ou de remise invalide est refusée ([#21](https://github.com/PrudhommeWTF/OsteoSoft/issues/21)) ([62cae42](https://github.com/PrudhommeWTF/OsteoSoft/commit/62cae4234cd464a51ac21f530ad59b65377f9d23))
* le contrôle d'intégrité du journal d'audit couvre aussi le détail des nouvelles actions ; revenir ensuite à une version plus ancienne ferait signaler ces lignes comme rompues ([#24](https://github.com/PrudhommeWTF/OsteoSoft/issues/24)) ([8b2bd2f](https://github.com/PrudhommeWTF/OsteoSoft/commit/8b2bd2f689804f0f963d012da09409502bd59455))
* mise à jour de sécurité du composant semver ([#20](https://github.com/PrudhommeWTF/OsteoSoft/issues/20)) ([6ad2b47](https://github.com/PrudhommeWTF/OsteoSoft/commit/6ad2b4758f1943d23e69a8459dc3c2b4216f9b6d))
* quatre fonctions du serveur sans écran sont retirées ([#25](https://github.com/PrudhommeWTF/OsteoSoft/issues/25)) ([1d3d713](https://github.com/PrudhommeWTF/OsteoSoft/commit/1d3d713b0550ace99c472b7341217e57bf064958))
* le code d'écran inutilisé est retiré ([#26](https://github.com/PrudhommeWTF/OsteoSoft/issues/26)) ([ac3f88b](https://github.com/PrudhommeWTF/OsteoSoft/commit/ac3f88b64ae8f34ddd38b1f37073315244501fd8))

### [0.4.1-rc.57](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.56...v0.4.1-rc.57) (2026-12-29)


### Corrections de bugs

* annuler une facture garde dans le journal d'audit le règlement retiré : montant, mode, numéro de chèque et date ([#14](https://github.com/PrudhommeWTF/OsteoSoft/issues/14)) ([1665edf](https://github.com/PrudhommeWTF/OsteoSoft/commit/1665edf7481ced775e61d37ef5c25a1b6bbba079))
* la séance d'une facture annulée revient dans les paiements en attente de l'accueil et dans la recherche des impayés
* le titre des séances n'est plus écrit dans le journal d'audit ; il est aussi retiré des anciennes lignes et reste dans les dossiers
* le dossier d'un patient mineur est conservé jusqu'à ses 28 ans, même si la date de naissance est saisie après la création de la fiche
* au premier démarrage, deux mises à jour des données s'appliquent aux anciennes lignes du journal et aux fiches de mineurs ; elles s'appliquent aussi après la restauration d'une ancienne sauvegarde

### [0.4.1-rc.56](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.55...v0.4.1-rc.56) (2026-12-29)


### Corrections de bugs

* chaque praticien voit et gère ses propres remises en banque, et ne se voit proposer que ses propres paiements à déposer ([#12](https://github.com/PrudhommeWTF/OsteoSoft/issues/12)) ([adeceb6](https://github.com/PrudhommeWTF/OsteoSoft/commit/adeceb6f5b7a0a600b7dbb6eed989cc515c74304))
* enregistrer ou modifier un règlement, encaisser plusieurs factures, facturer une séance, annuler une facture et enregistrer une dépense au nom d'un praticien sont réservés à ce praticien, au responsable du cabinet et aux comptes qui ne consultent pas, comme le secrétariat, si leur profil le permet
* la fenêtre des remises suit le praticien choisi en haut de la page Comptabilité ; « Tous les praticiens » montre tout

### [0.4.1-rc.55](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.54...v0.4.1-rc.55) (2026-12-29)


### Nouvelles fonctionnalités

* le praticien se choisit dans une liste de la consultation, la personne connectée par défaut ; la facture est à son nom, avec ses mentions habituelles ([#3](https://github.com/PrudhommeWTF/OsteoSoft/issues/3)) ([23f2bb1](https://github.com/PrudhommeWTF/OsteoSoft/commit/23f2bb1e59d140d9973eef6892fcb7557316ce88))
* couleur des factures au choix de chaque cabinet (Paramètres > Factures et paiements) ; sans choix, la facture reste en noir et gris ([#6](https://github.com/PrudhommeWTF/OsteoSoft/issues/6)) ([b4e8bd5](https://github.com/PrudhommeWTF/OsteoSoft/commit/b4e8bd5395e33fbdca602a3139428cbd4a3a928b))
* nouveau style du tableau de facture : bandeau d'en-tête arrondi, colonnes séparées par de fins traits, total final en pastille claire
* l'éditeur de mise en page des factures est retiré : il n'agissait que sur son propre aperçu


### Corrections de bugs

* une facture dont le praticien n'a pas de compte ne porte plus le nom, les codes ni la signature de la personne connectée
* une consultation modifiée est enregistrée avant d'être facturée
* les motifs de consultation absents du profil ne sont plus effacés à l'enregistrement
* un lien vers une consultation n'ouvre plus l'ancienne fenêtre de modification, qui pouvait effacer des données
* la liste des praticiens d'une consultation suit le cabinet choisi et ne propose plus le secrétariat ([#4](https://github.com/PrudhommeWTF/OsteoSoft/issues/4)) ([33c1dbf](https://github.com/PrudhommeWTF/OsteoSoft/commit/33c1dbfd0ca6d969ffbc090a8009ddd43961d898))
* une nouvelle consultation est enregistrée dans le cabinet affiché, plus dans celui de départ
* modifier la séance d'un praticien désactivé ne la détache plus de son compte
* un patient noté absent puis reçu le même jour n'est plus compté absent, y compris pour les absences déjà enregistrées ([#7](https://github.com/PrudhommeWTF/OsteoSoft/issues/7)) ([4fb8eb4](https://github.com/PrudhommeWTF/OsteoSoft/commit/4fb8eb4171f5703fc57e21ae01f77ab4eb3b70e7))
* le praticien d'une séance facturée ne peut plus être changé ; pour le corriger, annulez d'abord la facture ([#8](https://github.com/PrudhommeWTF/OsteoSoft/issues/8)) ([68f1cb1](https://github.com/PrudhommeWTF/OsteoSoft/commit/68f1cb145893211325fa2f792f5b90cda55ff6f5))
* une séance dont la facture est annulée peut être facturée à nouveau
* les droits réglés sur un profil d'accès fourni sont conservés après un redémarrage ([#9](https://github.com/PrudhommeWTF/OsteoSoft/issues/9)) ([3b92fbd](https://github.com/PrudhommeWTF/OsteoSoft/commit/3b92fbd9041823ea71bd18784717a53c7c1856a9))
* en comptabilité, seul le responsable du cabinet agit pour un autre praticien ou lui attribue une opération
* le livre des recettes montre à chacun ses propres recettes ; le responsable du cabinet garde la vue complète
* changer le serveur, le port, le chiffrement ou l'identifiant de la boîte d'envoi redemande son mot de passe
* chaque compte est rattaché à au moins un cabinet, sauf l'administrateur de l'instance ; le profil d'un nouveau compte est à choisir, sans proposition d'avance ([#10](https://github.com/PrudhommeWTF/OsteoSoft/issues/10)) ([0511095](https://github.com/PrudhommeWTF/OsteoSoft/commit/05110957ae727b934edf17a06a5f2799adc3bc50))
* une nouvelle fiche patient est toujours rangée dans un cabinet, celui affiché à sa création
* redémarrer ou mettre à jour OsteoSoft ne modifie plus les fiches patients (numéro fixe recopié en portable, numéro effacé qui revenait, sexe changé pour certains noms) ([#11](https://github.com/PrudhommeWTF/OsteoSoft/issues/11)) ([a8423b3](https://github.com/PrudhommeWTF/OsteoSoft/commit/a8423b3db5319831dc24e661ad14a0700cb2c782))
* quand un nouveau patient porte le nom d'une fiche existante, l'agenda demande si c'est la même personne, au lieu de rattacher le rendez-vous sans le dire
* une séance ne peut avoir qu'une facture en cours ; si l'enregistrement du PDF échoue, il se reconstruit sans refacturer

### [0.4.1-rc.54](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.53...v0.4.1-rc.54) (2026-12-29)


### Nouvelles fonctionnalités

* facture PDF à la présentation de WebOsteo, au nom du praticien de la consultation ([#1](https://github.com/PrudhommeWTF/OsteoSoft/issues/1)) ([7ff4f08](https://github.com/PrudhommeWTF/OsteoSoft/commit/7ff4f08cc0f4440c7bbae1a8f10eba54cc66e32a))
* la signature et les codes imprimés sont ceux du praticien de la consultation, plus ceux de la personne connectée
* chaque règlement est imprimé à sa propre date ; le détail HT et TVA n'apparaît que si une TVA est appliquée

### [0.4.1-rc.53](https://github.com/PrudhommeWTF/OsteoSoft/releases/tag/v0.4.1-rc.53) (2026-12-29)


### Corrections de bugs

* un redémarrage ou une mise à jour n'efface plus la profession, les loisirs, le médecin traitant, les numéros de sécurité sociale et de mutuelle, « adressé par » et la latéralité des patients


### Nouvelles fonctionnalités

* schéma corporel à zones cliquables, avec intensité de la douleur reprise dans le compte rendu ; les anciens dessins restent lisibles

### [0.4.1-rc.52](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.51...v0.4.1-rc.52) (2026-12-28)


### Nouvelles fonctionnalités

* Comptabilité par praticien, avec rétrocession et pointage des opérations (61079ba)
* informations du patient à la création de facture, et PDF complet (4ac8349)
* visualiser la facture depuis la consultation, téléchargement dans le menu (344709d)

### [0.4.1-rc.51](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.50...v0.4.1-rc.51) (2026-12-28)


### Corrections de bugs

* le menu affiche la personne connectée et ouvre son compte d903e9c


### Nouvelles fonctionnalités

* page d'accueil à composer avec une banque de widgets b492d2b
* statistiques repensées et assistant de graphiques par praticien 1e31b4d
* un même cadre de rendez-vous dans toutes les vues de l'agenda 1ed45b4

### [0.4.1-rc.50](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.49...v0.4.1-rc.50) (2026-12-28)


### Nouvelles fonctionnalités

* rendez-vous annulés sur la fiche du patient, avec leur provenance 8269a5b
* suivi de présence détaillé (venu, en retard, absent, absent excusé) 7f52e8f


### Corrections de bugs

* **agenda:** la journée entière tient dans la fenêtre, sans ascenseur a8cdf3c
* **proxmox:** 4 Go par défaut, et refus clair quand la mémoire manque 4747907

### [0.4.1-rc.49](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.48...v0.4.1-rc.49) (2026-12-28)


### Corrections de bugs

* lire l'agenda Doctolib tel que le site l'envoie ([129970b](https://github.com/PrudhommeWTF/OsteoSoft/commit/129970b816007b2287db4d95f7e3c837368f58f8))
* reconnaître une séance commencée à une autre heure que dans Doctolib ([1271821](https://github.com/PrudhommeWTF/OsteoSoft/commit/12718219ce3098707bca35182bc5a3090b520a1c))

### [0.4.1-rc.48](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.47...v0.4.1-rc.48) (2026-12-28)


### Corrections de bugs

* **agenda:** les vues 3 jours et Semaine suivent les horaires du cabinet ([307b569](https://github.com/PrudhommeWTF/OsteoSoft/commit/307b5691836372577b381fe560e147033c3269ca))

### [0.4.1-rc.47](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.46...v0.4.1-rc.47) (2026-12-28)


### Nouvelles fonctionnalités

* import WebOsteo avec la base déchiffrée de WebOsteo 3.9.0 ([03f829e](https://github.com/PrudhommeWTF/OsteoSoft/commit/03f829e097706a42c9d25e9b708dc8238aece26f))


### Corrections de bugs

* import WebOsteo, documents jamais effacés sans le dire et taille d'envoi contrôlée ([e303800](https://github.com/PrudhommeWTF/OsteoSoft/commit/e3038002ee505318b8a4c0165f78680eda7a3745))
* taille des fichiers WebOsteo affichée sans arrondi trompeur ([c293ed9](https://github.com/PrudhommeWTF/OsteoSoft/commit/c293ed9094e4e3797f060b39894d60e5e329bc6d))

### [0.4.1-rc.46](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.45...v0.4.1-rc.46) (2026-12-27)


### Nouvelles fonctionnalités

* mettre à jour l'agenda OsteoSoft depuis l'agenda Doctolib en une fois ([2788e67](https://github.com/PrudhommeWTF/OsteoSoft/commit/2788e67a66ee238adde0868acf161db78e8bda8f))
* trouver le premier créneau disponible dans l'agenda ([1959449](https://github.com/PrudhommeWTF/OsteoSoft/commit/195944998c63ccace7af61b75eead7fa94745300))


### Corrections de bugs

* reconnaître dans Doctolib les patients nés un 1er du mois ([2f13623](https://github.com/PrudhommeWTF/OsteoSoft/commit/2f13623a02afd21136439abc660d354261aceda2))

### [0.4.1-rc.45](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.44...v0.4.1-rc.45) (2026-12-24)


### Nouvelles fonctionnalités

* agenda sur le téléphone (fichier .ics et lien privé en lecture seule) ([92a724b](https://github.com/PrudhommeWTF/OsteoSoft/commit/92a724b6bb347abee7f59cc5ccfeecff90427685))
* rendez-vous récurrents (création, déplacement et annulation en série) ([b8459c3](https://github.com/PrudhommeWTF/OsteoSoft/commit/b8459c3fad9cf4b1f63509f27562dbf6607e0a6b))

### [0.4.1-rc.44](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.43...v0.4.1-rc.44) (2026-12-23)


### Corrections de bugs

* **facturation:** le total suit la prestation, le montant et la TVA ([cb91e18](https://github.com/PrudhommeWTF/OsteoSoft/commit/cb91e1872a32ff01aa5cefe8d5775e2282931379))

### [0.4.1-rc.43](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.42...v0.4.1-rc.43) (2026-12-22)


### Nouvelles fonctionnalités

* **docker:** image publiée sur ghcr.io à chaque version ([dcf3b75](https://github.com/PrudhommeWTF/OsteoSoft/commit/dcf3b75e0231de58743de9cc6cb45f296ca69393))

### [0.4.1-rc.42](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.41...v0.4.1-rc.42) (2026-12-22)


### Nouvelles fonctionnalités

* **audit:** le journal garde le nom de l'auteur après la suppression de son compte ([6afed58](https://github.com/PrudhommeWTF/OsteoSoft/commit/6afed58eddefd08e223c5f7bd87113efc865b9cb))


### Corrections de bugs

* **sécurité:** suites de la revue du 17/12 (documents, import « remplacer », extension Doctolib) ([da3cb61](https://github.com/PrudhommeWTF/OsteoSoft/commit/da3cb61101403ed486f51cd5c45309cc80381b97))

### [0.4.1-rc.41](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.40...v0.4.1-rc.41) (2026-12-21)


### Corrections de bugs

* afficher les mots de passe temporaires après une installation depuis WebOsteo ([9a3e8dc](https://github.com/PrudhommeWTF/OsteoSoft/commit/9a3e8dc0f105a2a3e30089916c67ab05ffb3861e))

### [0.4.1-rc.40](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.39...v0.4.1-rc.40) (2026-12-18)


### Corrections de bugs

* numéro de facture unique par cabinet et non plus sur toute l'installation b4b8362
* **securite:** lot S3, robustesse et finitions de la revue du 17/12 f067fec

### [0.4.1-rc.39](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.38...v0.4.1-rc.39) (2026-12-17)


### Corrections de bugs

* **agenda:** la consultation d'un rendez-vous se crée sans erreur 500 0b2f0bb
* **cloisonnement:** le tableau de bord et le cabinet demandé restent dans les cabinets de la personne ebe4706
* **cloisonnement:** petites fuites entre cabinets (praticiens, personnes, agendas) 872688e
* **comptes:** l'écran Utilisateurs redemande le mot de passe pour changer le sien ou son e-mail 4af8336
* **comptes:** l'identifiant admin est réservé et plus aucun compte n'est promu au démarrage c79a671
* **comptes:** le changement imposé à la première connexion redemande le mot de passe temporaire b0fc175
* **doctolib:** les jetons de l'extension expirent, demandent le mot de passe et tombent avec les sessions 475547c
* **doctolib:** un jeton limité à un cabinet n'agit que dans ce cabinet ed8a585
* **droits:** les droits se calculent cabinet par cabinet 6bc63c7
* **droits:** rôle relu en base, sessions fermées quand les droits changent 38ff352
* **facturation:** une facture ne cite que la consultation de son patient 345d3d7
* **import:** l'import WebOsteo ne touche que les comptes du cabinet cible 36ed561
* **mobile:** paramètres en liste puis rubrique, et pages principales lisibles sur téléphone 36da216
* **sauvegarde:** la clé de l'installation et les secrets des comptes restent au super administrateur 0fb9408

### [0.4.1-rc.38](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.37...v0.4.1-rc.38) (2026-12-17)


### Corrections de bugs

* **facturation:** annulation refusée tant qu'un règlement de la facture est dans une remise en banque 630da66
* **patients:** la recherche rapide ignore les accents et les majuscules 274e39e
* **sauvegardes:** vraie version du logiciel dans le manifeste, restauration d'une sauvegarde plus récente refusée 46b0365
* **sauvegardes:** migrations de données rejouées après la restauration d'une sauvegarde ancienne 5bfbaa3
* **import WebOsteo:** le mode « remplacer » n'échoue plus sur un patient vu dans un autre cabinet 7cd59f9
* **interface:** vrais tests Karma, lancés dans la CI a147a14
* suppression du script inutilisé server/scripts/fix-calendars.mjs 3b0ce21

### [0.4.1-rc.37](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.36...v0.4.1-rc.37) (2026-12-16)


### Corrections de bugs

* **facturation:** les dates de facturation se comptent à l'heure du cabinet, pas en UTC (réglage OSTEOSOFT_TIME_ZONE, Europe/Paris par défaut) 03e13b8
* **comptabilité:** les recettes ne comptent plus les factures annulées ni les remises en banque e8ace98
* **facturation:** une facture annulée ne peut plus être réglée ni redevenir « payée » 9521af5
* **remises en banque:** une ligne par règlement, à son montant, et un chèque ne se remet qu'une fois ff92228
* **règlements:** trop-perçu et suppression d'une facture refusés, rétrocession conservée 286b45e

### [0.4.1-rc.36](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.35...v0.4.1-rc.36) (2026-12-16)


### Corrections de bugs

* **démarrage:** un port déjà utilisé arrête le serveur avec un message clair et le code 1 dccd635
* **délégations:** un responsable de cabinet ne peut plus se donner de droits, et l'ajout d'une délégation fonctionne 4b271cd
* **agenda:** un rendez-vous ne se prend ni ne se modifie pour un patient d'un autre cabinet 37424e1
* **agenda:** un compte sans cabinet ne voit plus les agendas de tous les cabinets 014c499
* **patients:** un compte sans cabinet ne voit plus la liste, la carte ni les suggestions de tous les patients 0161981
* **comptabilité:** demander un cabinet inaccessible est refusé au lieu de montrer tous les cabinets c47d6f8
* **rgpd:** les listes et l'anonymisation ne portent que sur les patients des cabinets de la personne a867075
* **sauvegardes:** un administrateur rattaché à aucun cabinet n'obtient plus la base entière 68a25ba
* **profil:** changer de mot de passe ou d'adresse e-mail demande le mot de passe actuel 42f70ce
* **e-mails:** l'adresse des liens n'est retenue qu'une fois la connexion complète 9ec40f5
* **doctolib:** les jetons de l'extension sont révoqués avec les sessions 96975b8
* **connexion:** un compte désactivé ou bloqué ne se distingue plus d'un mauvais mot de passe bf9b83a

### [0.4.1-rc.35](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.34...v0.4.1-rc.35) (2026-12-16)


### Nouvelles fonctionnalités

* **démo:** marqueur « instance de démonstration », posé à la création et jamais retiré 15df08e
* **démo:** un seul générateur, seed:demo, qui passe par l'API de l'application a2a2a3b
* **démo:** aucun e-mail réel ne part d'une instance de démonstration b5d4e69
* **démo:** bandeau permanent « Instance de démonstration » e308ceb


### Corrections de bugs

* **cabinets:** supprimer le dernier cabinet ne peut plus faire perdre les dossiers 8cb82fa
* **sauvegardes:** les Paramètres refusent une sauvegarde faite avec une autre clé 3844f1c
* **sauvegardes:** une sauvegarde ancienne ou partielle ne mélange ni n'efface plus de données afc23bb
* **import:** importer deux fois le même fichier ne crée plus de doublons a0a30ba
* **démo:** la réinitialisation des Paramètres n'efface plus une démo hébergée sans la recréer 66d216b
* **démo:** la réponse de /api/setup/status ne change pas sur une instance réelle ; une démo peut fonder une instance vide d23c0dc

### [0.4.1-rc.34](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.33...v0.4.1-rc.34) (2026-12-16)


### Corrections de bugs

* **import WebOsteo:** « compléter » retrouve par ses séances une fiche nommée sans numéro WebOsteo dd4355b

### [0.4.1-rc.33](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.32...v0.4.1-rc.33) (2026-12-16)


### Corrections de bugs

* **antecedents:** modifier la liste à l'écran ne perd plus les antécédents repris de WebOsteo 07f2da9

### [0.4.1-rc.32](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.31...v0.4.1-rc.32) (2026-12-15)


### Nouvelles fonctionnalités

* **doublons:** le journal note le nombre d'éléments déplacés par une fusion 640bce9


### Corrections de bugs

* **doublons:** la fusion reprend les antécédents des fiches fusionnées 94749c6
* **doublons:** liste vérifiée des tables reprises par la fusion, données cachées de la fiche c6a4abf
* **doublons:** une fiche au nom illisible n'est jamais proposée ni fusionnée 99db4b3
* **patients:** enregistrer une fiche n'efface plus ses antécédents repris de WebOsteo 91a2f13

### [0.4.1-rc.31](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.30...v0.4.1-rc.31) (2026-12-15)


### Nouvelles fonctionnalités

* **données:** détection et fusion des fiches patients en double c224d4a
* **import WebOsteo:** heures converties selon le fuseau réglé dans WebOsteo 8ea388a
* **patients:** tri des colonnes de la liste, par nom par défaut 595f350
* **réconciliation:** copie de la date de la dernière séance bd9da08

### [0.4.1-rc.30](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.29...v0.4.1-rc.30) (2026-12-15)


### Corrections de bugs

* **noms:** un nom de famille composé n'est plus coupé au premier espace 24ad596


### Nouvelles fonctionnalités

* **liens de parenté:** liens par numéro de fiche, reprise des liens écrits en texte cf82697
* **réconciliation:** carte suivante amenée en haut, copie du prénom et de la date 88fcdec

### [0.4.1-rc.29](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.28...v0.4.1-rc.29) (2026-12-15)


### Corrections de bugs

* **fiche patient:** la recherche du bandeau ouvre bien la fiche d'un autre patient 79633e5


### Nouvelles fonctionnalités

* **liens de parenté:** affichés sur la fiche, avec le lien (mère, conjoint…) 61aeb70

### [0.4.1-rc.28](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.27...v0.4.1-rc.28) (2026-12-15)


### Corrections de bugs

* **import WebOsteo:** homonymes jamais fusionnés, heures de Paris converties 9f611c8
* **import WebOsteo:** le HTML des champs texte devient du texte simple 020faa9

### [0.4.1-rc.27](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.26...v0.4.1-rc.27) (2026-12-15)


### Corrections de bugs

* **sauvegarde:** la sauvegarde contient tout le cabinet d9d6e43
* **sauvegarde:** les sauvegardes d'avant la double authentification se restaurent de nouveau f1c8a50


### Nouvelles fonctionnalités

* **crédits:** liste des dépendances avec leur lien dans la fenêtre Crédits a712caf
* **hébergement:** « Télécharger mon cabinet » dans les paramètres 7c2680a
* **hébergement:** reprendre la sauvegarde d'un cabinet avec import-backup.mjs 463fa77
* **installation:** restaurer une sauvegarde dès le premier démarrage 3336c76
* **interface:** écrans de la double authentification c572a3e
* **sauvegarde:** limites de taille relevées, réglables et documentées 4db4eb5
* **sauvegarde:** restaurer une sauvegarde faite avec une autre clé e5c5076
* **sauvegarde:** seconds facteurs inclus dans la sauvegarde et la restauration 46c7737
* **sécurité:** double authentification côté serveur 71e1757
* **sécurité:** réinitialisation du second facteur et script de dernier recours 11b6148

### [0.4.1-rc.26](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.25...v0.4.1-rc.26) (2026-12-15)


### Features

* **sécurité:** sessions révocables côté serveur, bouton « Déconnecter mes autres sessions » ([28a70d5](https://github.com/PrudhommeWTF/OsteoSoft/commit/28a70d5))
* **sécurité:** mot de passe oublié par e-mail (lien de 15 minutes à usage unique) ([28a70d5](https://github.com/PrudhommeWTF/OsteoSoft/commit/28a70d5))
* **sécurité:** invitation par e-mail des nouveaux utilisateurs (lien de 72 heures) ([28a70d5](https://github.com/PrudhommeWTF/OsteoSoft/commit/28a70d5))
* **paramètres:** conseil d'ajouter un second administrateur ([28a70d5](https://github.com/PrudhommeWTF/OsteoSoft/commit/28a70d5))
* **hébergé:** interface en mode hébergé et création d'un cabinet par script ([6a0f77c](https://github.com/PrudhommeWTF/OsteoSoft/commit/6a0f77c))

### [0.4.1-rc.25](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.24...v0.4.1-rc.25) (2026-12-15)


### Features

* **reprise WebOsteo:** assistant de réconciliation en 4 étapes (noms illisibles avec téléphone des homonymes, séances, factures et documents de patients supprimés) ([4352680](https://github.com/PrudhommeWTF/OsteoSoft/commit/4352680))

### [0.4.1-rc.24](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.23...v0.4.1-rc.24) (2026-12-14)


### Features

* **serveur:** réglage OSTEOSOFT_DEPLOYMENT, selfhosted par défaut ou hosted ([7a10ce0](https://github.com/PrudhommeWTF/OsteoSoft/commit/7a10ce0))
* **serveur:** le mode hosted impose les réglages d'exploitation ([62295ec](https://github.com/PrudhommeWTF/OsteoSoft/commit/62295ec))
* **serveur:** réglage OSTEOSOFT_DATA_DIR pour le dossier des données ([e85dbb0](https://github.com/PrudhommeWTF/OsteoSoft/commit/e85dbb0))
* **reprise WebOsteo:** liste des patients au nom de famille illisible, avec saisie du nom ([b60efba](https://github.com/PrudhommeWTF/OsteoSoft/commit/b60efba))

### Bug Fixes

* les noms de famille composés ne sont plus coupés au premier espace ([b60efba](https://github.com/PrudhommeWTF/OsteoSoft/commit/b60efba))

### [0.4.1-rc.23](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.22...v0.4.1-rc.23) (2026-12-14)


### Corrections de bugs

* **docker:** démarre en production par défaut ([33c4edd](https://github.com/PrudhommeWTF/OsteoSoft/commit/33c4eddf92b3e356c1edd53cbede819a8f4f17ea))
* **docker:** image en Node 22, la version exigée par l'application ([f56dfb3](https://github.com/PrudhommeWTF/OsteoSoft/commit/f56dfb38198f3fe117935e4c99e2842aab12fda4))

### [0.4.1-rc.22](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.21...v0.4.1-rc.22) (2026-12-14)


### Nouvelles fonctionnalités

* fiche RGPD du cabinet aux couleurs d'OsteoSoft ([d4ab92b](https://github.com/PrudhommeWTF/OsteoSoft/commit/d4ab92b6b515e4c910fc838f031c81d9a4afd609))
* import CSV des patients avec tous les champs de la fiche ([9f2275c](https://github.com/PrudhommeWTF/OsteoSoft/commit/9f2275c5643d49d29633fd25f670c14866ed6428))

### [0.4.1-rc.21](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.20...v0.4.1-rc.21) (2026-12-14)


### Nouvelles fonctionnalités

* fiche RGPD du cabinet à imprimer depuis les paramètres ([408aaae](https://github.com/PrudhommeWTF/OsteoSoft/commit/408aaaedfa87abf7b0ee89a842ed8992c32148a5))

### [0.4.1-rc.20](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.19...v0.4.1-rc.20) (2026-12-14)


### Nouvelles fonctionnalités

* coordonnées du médecin traitant sur la fiche patient ([dc23e86](https://github.com/PrudhommeWTF/OsteoSoft/commit/dc23e86d7332682927d75b8136d3c76737e602e1))
* recherche avancée des patients, critères repris de WebOsteo ([8cecac4](https://github.com/PrudhommeWTF/OsteoSoft/commit/8cecac432584231da4ffe187c24793563f95a166))

### [0.4.1-rc.19](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.18...v0.4.1-rc.19) (2026-12-14)


### Corrections de bugs

* chaque onglet affiche le titre de sa page ([e841e41](https://github.com/PrudhommeWTF/OsteoSoft/commit/e841e4138d113a3609f4bf83e7454cbc7d537b41))


### Nouvelles fonctionnalités

* compléter depuis WebOsteo sans rien effacer, et situation familiale reprise ([80c6d55](https://github.com/PrudhommeWTF/OsteoSoft/commit/80c6d55db140cf3ac81921b54e712ba80f823626))
* l'extension s'appelle « OsteoSoft Integrations » ([69c57fc](https://github.com/PrudhommeWTF/OsteoSoft/commit/69c57fc77c430922bdc882f8a980d9ef19d4f049))

### [0.4.1-rc.18](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.17...v0.4.1-rc.18) (2026-12-13)


### Nouvelles fonctionnalités

* médecins traitants ajoutés au carnet d'adresses et proposés à la saisie ([a3ad1b2](https://github.com/PrudhommeWTF/OsteoSoft/commit/a3ad1b255dd6b5d55567976c2413e90ae077e8d2))

### [0.4.1-rc.17](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.16...v0.4.1-rc.17) (2026-12-11)


### Nouvelles fonctionnalités

* extension Doctolib pour Firefox ([4fffde0](https://github.com/PrudhommeWTF/OsteoSoft/commit/4fffde05d5f9079eacf6dd539477aff5c3100fa5))
* intégration « Envoi d'e-mail (SMTP) » pour envoyer depuis sa propre boîte sans Microsoft 365 ([a7fa1e5](https://github.com/PrudhommeWTF/OsteoSoft/commit/a7fa1e528374928e41490e14bd869ef78749491a))

### [0.4.1-rc.16](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.15...v0.4.1-rc.16) (2026-12-11)


### Nouvelles fonctionnalités

* e-mails aux patients mis en page comme une lettre à en-tête du cabinet ([#213](https://github.com/PrudhommeWTF/OsteoSoft/issues/213)) ([f51ead5](https://github.com/PrudhommeWTF/OsteoSoft/commit/f51ead5ca01aa2ab5335d1e9a78a336603b165e5))
* menu vertical pour passer d'une intégration à l'autre dans les paramètres ([#214](https://github.com/PrudhommeWTF/OsteoSoft/issues/214)) ([b3bf8c7](https://github.com/PrudhommeWTF/OsteoSoft/commit/b3bf8c7dfabdce638429140146f481eba35cbe48))

### [0.4.1-rc.15](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.14...v0.4.1-rc.15) (2026-12-11)


### Nouvelles fonctionnalités

* « Encaissé ce mois » comparé à la même période du mois précédent ([2786958](https://github.com/PrudhommeWTF/OsteoSoft/commit/2786958638ec79f9a1c7fa0aa7933d4e68de3c32))
* envoi des factures et documents depuis la boîte Microsoft 365 du praticien ([ce8d233](https://github.com/PrudhommeWTF/OsteoSoft/commit/ce8d23398d740d41c1bf623c98442dc836435a52))
* horaires du cabinet publiés sur sa fiche Google Business ([a7922f8](https://github.com/PrudhommeWTF/OsteoSoft/commit/a7922f8fcc1bb126a72881607d6b1944f82b1b99))

### [0.4.1-rc.14](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.13...v0.4.1-rc.14) (2026-12-11)


### Nouvelles fonctionnalités

* compte rendu de consultation PDF repris de la mise en forme WebOsteo ([beddb76](https://github.com/PrudhommeWTF/OsteoSoft/commit/beddb766097dbdd73627deef91f7f4f9c58a2331))
* une facture sans PDF enregistré est reconstruite depuis ses données ([e608152](https://github.com/PrudhommeWTF/OsteoSoft/commit/e6081524db5336069d1c70abcd787209e9d568cc))

### [0.4.1-rc.13](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.12...v0.4.1-rc.13) (2026-12-10)


### Corrections de bugs

* le motif des rendez-vous créés par l'import WebOsteo n'est plus chiffré deux fois ([605570a](https://github.com/PrudhommeWTF/OsteoSoft/commit/605570a3a2e54d563e02b0a26eb7da0e8c06f143))

### [0.4.1-rc.12](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.11...v0.4.1-rc.12) (2026-12-10)

### [0.4.1-rc.11](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.10...v0.4.1-rc.11) (2026-12-10)


### Nouvelles fonctionnalités

* **paramètres:** menu rangé par sujet, cabinet ouvert dans la page, vue d'ensemble ([ed3935d](https://github.com/PrudhommeWTF/OsteoSoft/commit/ed3935dade18557ceaf126cc341bf01611d49246))

### [0.4.1-rc.10](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.9...v0.4.1-rc.10) (2026-12-10)


### Nouvelles fonctionnalités

* **installation:** installer OsteoSoft directement depuis une sauvegarde WebOsteo ([5df73e8](https://github.com/PrudhommeWTF/OsteoSoft/commit/5df73e81d83d0c3d33f6227a018421b739c0437f))
* **patient:** champ Mutuelle dans la fiche, imprimé sur les factures et repris de WebOsteo ([403a694](https://github.com/PrudhommeWTF/OsteoSoft/commit/403a6949c7bd20317e2948465ca848e7ca496c24))

### [0.4.1-rc.9](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.8...v0.4.1-rc.9) (2026-12-09)


### Nouvelles fonctionnalités

* **reglages:** brancher l'affichage sécu/mutuelle, le fax et la prestation par défaut ([7b972cc](https://github.com/PrudhommeWTF/OsteoSoft/commit/7b972cc41d3e4c39a187d99d3709658af2e9fc1c))

### [0.4.1-rc.8](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.7...v0.4.1-rc.8) (2026-12-09)


### Nouvelles fonctionnalités

* **webosteo:** reprendre assurance, mutuelle, mémo, décès et n° de sécurité sociale ([072fde9](https://github.com/PrudhommeWTF/OsteoSoft/commit/072fde986003aba5f5395d26280dcbe2eceffc4c))
* **webosteo:** reprendre avoirs, rétrocession, chèques et factures orphelines ([0146cbc](https://github.com/PrudhommeWTF/OsteoSoft/commit/0146cbc331015ac8aca52d1a0ce0536cc9496e79))
* **webosteo:** reprendre créneaux personnels, rendez-vous récurrents et réglages du cabinet ([aae3f78](https://github.com/PrudhommeWTF/OsteoSoft/commit/aae3f78517b927d3012327eb05aeb5a710484ad5))
* **webosteo:** reprendre la latéralité des patients ([139c3c2](https://github.com/PrudhommeWTF/OsteoSoft/commit/139c3c28f42a93eeaebbaff44c39786989dc6556))
* **webosteo:** reprendre la signature des praticiens et les bordereaux de remise d'origine ([07c76d3](https://github.com/PrudhommeWTF/OsteoSoft/commit/07c76d304593016423c0f1c2980845d7a40f335a))
* **webosteo:** reprendre les commentaires sur la situation familiale et les enfants ([202fee1](https://github.com/PrudhommeWTF/OsteoSoft/commit/202fee13ed4b10521bd4bcbb897a42509613be24))
* **webosteo:** reprendre préférences des praticiens, pays, listes de référence et courrier sortant ([3990aff](https://github.com/PrudhommeWTF/OsteoSoft/commit/3990affabdfe0fbc955c906807b17121315cdbe4))

### [0.4.1-rc.7](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.6...v0.4.1-rc.7) (2026-12-09)


### Nouvelles fonctionnalités

* **consultation:** consultation gratuite / non facturable, reprise de WebOsteo ([daef4b1](https://github.com/PrudhommeWTF/OsteoSoft/commit/daef4b1ce991c63f6a82e4581f02e4ca9d0477d3))

### [0.4.1-rc.6](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.5...v0.4.1-rc.6) (2026-12-09)


### Corrections de bugs

* **lxc:** choisir un stockage existant quand STORAGE n'est pas fourni ([47eb467](https://github.com/PrudhommeWTF/OsteoSoft/commit/47eb467c28ac2479728b0423dae229bb897d28c3))


### Nouvelles fonctionnalités

* **webosteo:** rattacher les consultations à l'agenda à l'import ([2c9a28d](https://github.com/PrudhommeWTF/OsteoSoft/commit/2c9a28dbf7d2ce6ee9ebe671c390dd16112bd03b))
* **webosteo:** reprendre les profils de consultation et leurs motifs ([98ee084](https://github.com/PrudhommeWTF/OsteoSoft/commit/98ee084b2207f54398a3eed7671d694d0178e15d))

### [0.4.1-rc.5](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.4...v0.4.1-rc.5) (2026-12-09)


### Corrections de bugs

* **agenda:** un rendez-vous qui a sa consultation n'est plus « À confirmer » ([685b030](https://github.com/PrudhommeWTF/OsteoSoft/commit/685b030d03872843192c087dbd4515c192985096))
* **deps:** bump Angular à 21.2.27 (audit prod 1 -> 0) ([c625908](https://github.com/PrudhommeWTF/OsteoSoft/commit/c625908164cc273f1c814a0bbe8ea7a68e934265))
* **deps:** corriger 5 vulnérabilités prod sans changement cassant ([b848dae](https://github.com/PrudhommeWTF/OsteoSoft/commit/b848dae4b5f38a809a9c21a255efee267b24c394))
* **deps:** corriger la chaîne exceljs via overrides (audit prod 9 -> 1) ([ed664e0](https://github.com/PrudhommeWTF/OsteoSoft/commit/ed664e049d640f2470fda3e602e164de325b43e0))
* **deps:** forcer cross-spawn >=7.1.1 pour corriger la vulnérabilité critique ([22c963f](https://github.com/PrudhommeWTF/OsteoSoft/commit/22c963f5877fffe3c24fd759b96818e401521898))
* **deps:** réparer npm run release (minimatch pour dotgitignore) ([0b8f0f7](https://github.com/PrudhommeWTF/OsteoSoft/commit/0b8f0f7174df0bc49304ff446671fb3fafb97059))
* **login:** retirer le lien « Lancer l'installation » de la page de connexion ([0df7fe2](https://github.com/PrudhommeWTF/OsteoSoft/commit/0df7fe222137ad26edd6a274740409945fdf9e98))
* **login:** retirer le numéro de version de la page de connexion ([399a9ab](https://github.com/PrudhommeWTF/OsteoSoft/commit/399a9ab86eddbe0335be31b76471c751b0f06830))
* **webosteo:** factures réglées, datées avec heure ou de numéro en double ([999505b](https://github.com/PrudhommeWTF/OsteoSoft/commit/999505bf0b77ebca151b62e3f5218f3545de097f))


### Nouvelles fonctionnalités

* **agenda:** absences sur plusieurs créneaux ([f6b5ae5](https://github.com/PrudhommeWTF/OsteoSoft/commit/f6b5ae5af6cf4666d747a97a9ca7d3e3ed99308e))
* **consultation:** prestation liée au profil, tarif enfant, bouton Enregistrer ([0fdafd3](https://github.com/PrudhommeWTF/OsteoSoft/commit/0fdafd33dc42b61f4e8b834b94f6e2a2a9df343a))
* **doctolib:** auth par jeton pour l'intégration navigateur (routes serveur) ([e5ce23b](https://github.com/PrudhommeWTF/OsteoSoft/commit/e5ce23b18187de167ed2117a114c81f882460ad6))
* **doctolib:** menu de l'extension au rendu du site vitrine ([ef184c5](https://github.com/PrudhommeWTF/OsteoSoft/commit/ef184c512ae8af7dc773434ddf17b75b495d2026))
* **doctolib:** menu OsteoSoft dans Doctolib, anti-doublon et icônes ([6325870](https://github.com/PrudhommeWTF/OsteoSoft/commit/63258703034e47dc456225102a9d9e9c3c2ad2af))
* **doctolib:** paquets téléchargeables de l'extension depuis les réglages ([5d10f17](https://github.com/PrudhommeWTF/OsteoSoft/commit/5d10f17e4b5ed6a85e01df69c97e252240b13abf))
* **doctolib:** squelette de l'extension navigateur (MV3) ([c8d4a92](https://github.com/PrudhommeWTF/OsteoSoft/commit/c8d4a9244c40d7a704e4d7a3a37815f30e9ef5ea)), closes [#164](https://github.com/PrudhommeWTF/OsteoSoft/issues/164) [#165](https://github.com/PrudhommeWTF/OsteoSoft/issues/165)
* **doctolib:** UI Réglages pour gérer les jetons d'intégration ([bfe434a](https://github.com/PrudhommeWTF/OsteoSoft/commit/bfe434a1bfd71a88d431c03724eeaf15daa072da))
* **doctolib:** une seule adresse pour l'interface et l'API ([6e2652b](https://github.com/PrudhommeWTF/OsteoSoft/commit/6e2652b78041d800ae4424d847acf3b962153594))
* refonte UX accessible + récupération d'import WebOsteo ([4c2ea7a](https://github.com/PrudhommeWTF/OsteoSoft/commit/4c2ea7ac6eb339d20ad0c9c27558528998bae865))
* **site:** site vitrine GitHub Pages ([f42e454](https://github.com/PrudhommeWTF/OsteoSoft/commit/f42e454898451641ebb225b59cd6f1a0b2e63815))
* **ui:** favicon au lotus du logo ([3841ed2](https://github.com/PrudhommeWTF/OsteoSoft/commit/3841ed2d5060abd5d540358dc3d95b5d2eeeabae))
* **webosteo:** import des dépenses ([3617321](https://github.com/PrudhommeWTF/OsteoSoft/commit/3617321303ed42a0e5798b6ceadb6b25297a5d96))
* **webosteo:** import des paramètres du cabinet ([047008e](https://github.com/PrudhommeWTF/OsteoSoft/commit/047008ef5bc00f0d4c8c83f65282dd4731a06327))

### [0.4.1-rc.4](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.3...v0.4.1-rc.4) (2026-09-25)


### Nouvelles fonctionnalités

* **webosteo:** champ optionnel « liste patients » dans l'ecran d'import ([#155](https://github.com/PrudhommeWTF/OsteoSoft/issues/155)) ([c2d22f4](https://github.com/PrudhommeWTF/OsteoSoft/commit/c2d22f4a609641cfd1af865d24940209b5011e2b))
* **webosteo:** importer l'identite en clair depuis l'export liste patients ([#154](https://github.com/PrudhommeWTF/OsteoSoft/issues/154)) ([596a27c](https://github.com/PrudhommeWTF/OsteoSoft/commit/596a27cdd44a07bb8ac099deffa92af71f123772))

### [0.4.1-rc.3](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.2...v0.4.1-rc.3) (2026-09-23)


### Corrections de bugs

* **update:** installer exactement la version annoncee a l'ecran ([#152](https://github.com/PrudhommeWTF/OsteoSoft/issues/152)) ([17f0bb4](https://github.com/PrudhommeWTF/OsteoSoft/commit/17f0bb4b0af2aa4fcdb83fef2bcb6d5bfd6b5413))

### [0.4.1-rc.2](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.1-rc.1...v0.4.1-rc.2) (2026-09-23)


### Corrections de bugs

* **changelog:** lister les versions correctives et preversions dans Nouveautes ([#150](https://github.com/PrudhommeWTF/OsteoSoft/issues/150)) ([7b99d82](https://github.com/PrudhommeWTF/OsteoSoft/commit/7b99d822e7cc56335f0345536bb0d0f4c1c6a60e))

### [0.4.1-rc.1](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.4.0...v0.4.1-rc.1) (2026-09-23)


### Corrections de bugs

* **deploy:** redemarrer le service quand install.sh met a jour le code ([#148](https://github.com/PrudhommeWTF/OsteoSoft/issues/148)) ([d996ede](https://github.com/PrudhommeWTF/OsteoSoft/commit/d996ede3d01527046ea48e01435e7a35a0f9fccf))

## [0.4.0](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.3.0...v0.4.0) (2026-09-23)


### Corrections de bugs

* **access:** corrige la requête de cloisonnement inter-cabinets (500 non-admin) + tests ([7f1bbb7](https://github.com/PrudhommeWTF/OsteoSoft/commit/7f1bbb7a3318ad0fbd780c47018d7ad2fcf51ad0))
* **agenda:** rendre le motif de rendez-vous reellement facultatif ([#132](https://github.com/PrudhommeWTF/OsteoSoft/issues/132)) ([d97b9f0](https://github.com/PrudhommeWTF/OsteoSoft/commit/d97b9f031109e6ec8f876b063c72dcbb178752fa))
* **auth:** cookies non Secure en HTTP direct (connexion en mono-service) ([#141](https://github.com/PrudhommeWTF/OsteoSoft/issues/141)) ([7c475b0](https://github.com/PrudhommeWTF/OsteoSoft/commit/7c475b00b8186820117a99f1efa646f9d41614c9))
* **billing:** annulation conservatrice des factures au lieu de suppression ([1b23208](https://github.com/PrudhommeWTF/OsteoSoft/commit/1b23208c9e24efaef25b9d0049ad865f01e235cd))
* **build:** utiliser une URL d'API relative en production ([#131](https://github.com/PrudhommeWTF/OsteoSoft/issues/131)) ([8f7ca47](https://github.com/PrudhommeWTF/OsteoSoft/commit/8f7ca4778b97009adc7151b26d0949878c6d9584))
* **deploy:** autoriser la configuration initiale à distance (mono-service) ([#140](https://github.com/PrudhommeWTF/OsteoSoft/issues/140)) ([553f140](https://github.com/PrudhommeWTF/OsteoSoft/commit/553f14006388e0e1fa0ce5242f52348a4f41c2ca))
* **deploy:** ne pas nommer le conteneur LXC comme l'hote Proxmox ([#139](https://github.com/PrudhommeWTF/OsteoSoft/issues/139)) ([30416a3](https://github.com/PrudhommeWTF/OsteoSoft/commit/30416a379ea68e5594d1cf25dcda3c04ed72e582))
* **deploy:** permettre la mise a jour du code dans le conteneur LXC ([#142](https://github.com/PrudhommeWTF/OsteoSoft/issues/142)) ([a3b551e](https://github.com/PrudhommeWTF/OsteoSoft/commit/a3b551edb5c6badcb26e2f4b4d7574d49e66a309))
* **deploy:** resoudre dynamiquement le template LXC Debian ([#134](https://github.com/PrudhommeWTF/OsteoSoft/issues/134)) ([2825315](https://github.com/PrudhommeWTF/OsteoSoft/commit/28253156b5c155115f4c9801f9aceeef51a14f5e))
* **frontend:** corriger la page blanche en deploiement mono-service (CSP) ([#137](https://github.com/PrudhommeWTF/OsteoSoft/issues/137)) ([7a2014b](https://github.com/PrudhommeWTF/OsteoSoft/commit/7a2014b0431d9299b592fd72e3a6f711208eeeab))
* implémente reprogrammation/annulation de RDV et corrige l'ouverture auto du modal agenda ([221d51a](https://github.com/PrudhommeWTF/OsteoSoft/commit/221d51a0898a09a417e4ed4238ea3917cb12aa2f))
* **patients:** empecher de blanchir le nom via des espaces (creation et edition) ([#133](https://github.com/PrudhommeWTF/OsteoSoft/issues/133)) ([ae0eb17](https://github.com/PrudhommeWTF/OsteoSoft/commit/ae0eb17939531f1d8589bb7542f65e658e773cc6))
* **security:** contrôle d'accès cabinet sur la création de consultation (IDOR) ([6f1c90a](https://github.com/PrudhommeWTF/OsteoSoft/commit/6f1c90a2b40462ce01d81ccc592b89b2758b9123))
* **security:** correctifs ciblés issus de l'audit RGPD/sécurité ([e5adfab](https://github.com/PrudhommeWTF/OsteoSoft/commit/e5adfab2119640be81ee1a0928f55dcff89e31b2))
* **security:** ne pas forcer HTTPS (CSP) en acces HTTP direct ([#138](https://github.com/PrudhommeWTF/OsteoSoft/issues/138)) ([fae5e10](https://github.com/PrudhommeWTF/OsteoSoft/commit/fae5e10c890aaa8d07c008d0db1f775c905af7de))
* **security:** refuse de démarrer avec les secrets de dev hors NODE_ENV=development ([#4](https://github.com/PrudhommeWTF/OsteoSoft/issues/4)) ([530198c](https://github.com/PrudhommeWTF/OsteoSoft/commit/530198c09478e2ff929884b033ac923d6a04b9da))
* **security:** scope les patients par cabinet dès la création + backfill (cloisonnement) ([#7](https://github.com/PrudhommeWTF/OsteoSoft/issues/7)) ([b93fa68](https://github.com/PrudhommeWTF/OsteoSoft/commit/b93fa68946cf71020d135f293c1c2cb8ada49b2b))
* **seed:** generer les patients fictifs en local, sans appel reseau ([#130](https://github.com/PrudhommeWTF/OsteoSoft/issues/130)) ([dcc4ce5](https://github.com/PrudhommeWTF/OsteoSoft/commit/dcc4ce529e8fc036467e38b721bee8045b4091b1))
* vue Jour n'oublie plus aucun RDV et rattache les paiements aux remises WebOsteo ([caa170f](https://github.com/PrudhommeWTF/OsteoSoft/commit/caa170f66a6f0e55513f382f05290f48bc80d901))
* **webosteo:** import idempotent des remises bancaires + tests ([d36cb47](https://github.com/PrudhommeWTF/OsteoSoft/commit/d36cb47bcab848d319ee67c86395fbaf1d5ac9ec))


### Nouvelles fonctionnalités

* **backup:** sauvegardes chiffrées autoportantes (phrase de passe) ([#121](https://github.com/PrudhommeWTF/OsteoSoft/issues/121)) ([514680b](https://github.com/PrudhommeWTF/OsteoSoft/commit/514680b03b72478549b3d20550075e91fae3cb1b))
* **billing:** livre des recettes micro-BNC (journal des encaissements) ([#120](https://github.com/PrudhommeWTF/OsteoSoft/issues/120)) ([0b10466](https://github.com/PrudhommeWTF/OsteoSoft/commit/0b104667eeca04e24bb948c9649e2bf465ecf8a4))
* **billing:** numérotation des factures attribuée par le serveur (séquentielle, sans trou) ([#119](https://github.com/PrudhommeWTF/OsteoSoft/issues/119)) ([58d87ef](https://github.com/PrudhommeWTF/OsteoSoft/commit/58d87ef4b22e20ec86dd5c8576cc568c4964dfaf))
* déploiement mono-service (l'API sert le frontend) + kit LXC aligné sur Foyer ([d562f87](https://github.com/PrudhommeWTF/OsteoSoft/commit/d562f871d156fef82f54d426d65a2c6ba7eb7dd9))
* **deploy:** kit de déploiement LXC Proxmox (nginx + systemd, sans Docker) ([ff99386](https://github.com/PrudhommeWTF/OsteoSoft/commit/ff993864753b2a5a75dc0a429668e286518946f2))
* **deploy:** script root de mise a jour en un clic avec retour arriere ([#144](https://github.com/PrudhommeWTF/OsteoSoft/issues/144)) ([1abb33e](https://github.com/PrudhommeWTF/OsteoSoft/commit/1abb33eb08c51f5f1d38a385f1defccf010a3bd8))
* **docker:** ajoute l'image unique + compose mono-service + docs ([9f24bf0](https://github.com/PrudhommeWTF/OsteoSoft/commit/9f24bf0905fc16c32ae9beb18390f5fa32bc1406))
* **docker:** image unique multi-stage (l'API sert le frontend), façon Foyer ([a1a09ee](https://github.com/PrudhommeWTF/OsteoSoft/commit/a1a09ee730d783fbe72edcb2cc64670190e93474))
* **rgpd:** rendre la conservation configurable et l'anonymisation confirmee ([#124](https://github.com/PrudhommeWTF/OsteoSoft/issues/124)) ([fb62f30](https://github.com/PrudhommeWTF/OsteoSoft/commit/fb62f3094e1d3fb0f06f4726e47c00aa4aace29c))
* **security:** chiffre au repos le titre de consultation et la catégorie d'antécédent (RGPD art. 9) ([e588276](https://github.com/PrudhommeWTF/OsteoSoft/commit/e588276aae1f5f1af29de61b7a6bbf11aab88df1))
* **security:** consentement réel + application effective de la restriction (RGPD Art. 7 & 18) ([#2](https://github.com/PrudhommeWTF/OsteoSoft/issues/2)) ([617e3c4](https://github.com/PrudhommeWTF/OsteoSoft/commit/617e3c4f8b7cfcb64b4f1abb0b184ede9f467c9d))
* **security:** journal d'audit inviolable + préservation de la traçabilité (RGPD Art. 30) ([#3](https://github.com/PrudhommeWTF/OsteoSoft/issues/3)) ([1af1c4c](https://github.com/PrudhommeWTF/OsteoSoft/commit/1af1c4cc424a53f546999a58ecdfdd6c9215797f))
* **server:** cadre de migrations versionnées + adoption du schéma comme socle (Priorité 2) ([191f577](https://github.com/PrudhommeWTF/OsteoSoft/commit/191f577dfddc96aa56e1e8d19294e34a11e0fba5))
* **update:** ecran Mises a jour et notification de nouvelle version ([#145](https://github.com/PrudhommeWTF/OsteoSoft/issues/145)) ([70fbd13](https://github.com/PrudhommeWTF/OsteoSoft/commit/70fbd13ed4f542b1ddbbcce3e1cdeca6a8062a4a))
* **update:** verification des releases GitHub et declenchement de mise a jour ([#143](https://github.com/PrudhommeWTF/OsteoSoft/issues/143)) ([5bad919](https://github.com/PrudhommeWTF/OsteoSoft/commit/5bad919cc85df25eccab1da85278f3cbaa04edfd))

## [0.3.0](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.2.0...v0.3.0) (2026-07-18)


### Nouvelles fonctionnalités

* refonte UI complète — design system, agenda, workspace consultation et datepicker ([088ef69](https://github.com/PrudhommeWTF/OsteoSoft/commit/088ef69075b4a000da57872c609e271963ab11fb))

## [0.2.0](https://github.com/PrudhommeWTF/OsteoSoft/compare/v0.1.0...v0.2.0) (2026-06-15)


### Corrections de bugs

* 409 for duplicate invoice, complete GDPR export with invoices+documents, case-insensitive login ([95144df](https://github.com/PrudhommeWTF/OsteoSoft/commit/95144df547a39bb3b15337c406e60850781ee345))
* add Zod validation to appointment creation and access control to consultation update ([a84b5a9](https://github.com/PrudhommeWTF/OsteoSoft/commit/a84b5a90b78451f041bee56e59fe1a8fdccf987d))
* allow profile/agenda-preferences route when must_change_password=1 ([1fdd335](https://github.com/PrudhommeWTF/OsteoSoft/commit/1fdd335f22a0b3ff52fe7244bb38f6c9d4bc26fe))
* changelog modal always shows latest version and clean content ([f64ba02](https://github.com/PrudhommeWTF/OsteoSoft/commit/f64ba02d6ada07924e4efb97aa05e9a02a0fbb35))
* convert appointment startsAt to ISO, clear session on 401, use environment apiUrl ([2b2c597](https://github.com/PrudhommeWTF/OsteoSoft/commit/2b2c5977e6491675ea2ec7f15855ae18edb7b36f))
* correct Excel label, live billing TTC calculation, and comma-decimal deposit amount ([7108a9f](https://github.com/PrudhommeWTF/OsteoSoft/commit/7108a9f41addac2c7252028d7a201cd5ee1fbfa6))
* **docker:** copy CHANGELOG.md into API image for changelog modal ([4d1b8a4](https://github.com/PrudhommeWTF/OsteoSoft/commit/4d1b8a43937d67795b430dbd6d1b9730cbba626f))
* exclude cancelled invoices from billing alerts and normalize WebOsteo invoice statuses ([0a292a5](https://github.com/PrudhommeWTF/OsteoSoft/commit/0a292a596fd59dacf91068efd60376e691200245))
* **gdpr:** align consent form retention period from 5 to 10 years ([35dab9e](https://github.com/PrudhommeWTF/OsteoSoft/commit/35dab9e19c36c9a26bd65681a67a343afe7d7800))
* **gdpr:** complete anonymization - clear sex, birth_date, and invoice_payments PII ([0f7a007](https://github.com/PrudhommeWTF/OsteoSoft/commit/0f7a0079e5a231bb1a387bfb0bb696e9515f5736))
* **gdpr:** correct minor patient retention to age 28 and extend audit log retention to 10 years ([914533c](https://github.com/PrudhommeWTF/OsteoSoft/commit/914533c16f5373fff92072b8de5e133d6bcc67b8))
* **gdpr:** replace immediate anonymization on consent withdrawal with processing restriction ([0bf2a13](https://github.com/PrudhommeWTF/OsteoSoft/commit/0bf2a13e7879195b1dc81ba3ece9b3544c42b411))
* **gdpr:** set consent_signed default to 0 and fix quick patient creation ([8d8b6e1](https://github.com/PrudhommeWTF/OsteoSoft/commit/8d8b6e1bc9739a415f49855b5763285d00c79152))
* remove orphan try block in persistConsultationBillingInvoice ([a7eb968](https://github.com/PrudhommeWTF/OsteoSoft/commit/a7eb968d458f6f3b4cfe41fad817403e33e6e5ad))
* repair adminOnlyMiddleware dead code and require write permission on patient update ([3c89113](https://github.com/PrudhommeWTF/OsteoSoft/commit/3c8911334fe8f6428d07b872eb478d54732c391d))
* resolve build errors after last merge ([cc32eef](https://github.com/PrudhommeWTF/OsteoSoft/commit/cc32eef4ba9ec6edbb8191b1f10dcf3c8c1712e9))
* surface invoice creation failure, show all operation types, prevent double-submit in agenda ([a272970](https://github.com/PrudhommeWTF/OsteoSoft/commit/a272970bb48ea8af14375b4a526fb6f7d3b67298))
* unsubscribe antecedentDateCtrl subscription and destroy effects in ngOnDestroy ([5a61bab](https://github.com/PrudhommeWTF/OsteoSoft/commit/5a61bab5dfc20b12e146248924e7a80a24008165))
* use req.user.sub instead of req.user.id in all audit log calls ([23064b4](https://github.com/PrudhommeWTF/OsteoSoft/commit/23064b4cdbf12e145a77b6f85926069526724773))
* validate paid status for deposit invoices, normalize source_type, validate document officeId ([c1039eb](https://github.com/PrudhommeWTF/OsteoSoft/commit/c1039eb895c8682ce22f39069d65a850d16c8c32))
* **webosteo-import:** replace office data and restrict users to cabinet-level rights ([b4e0689](https://github.com/PrudhommeWTF/OsteoSoft/commit/b4e0689ef8840dd1484e105431c1251dc599712b))
* wrap office deletion in transaction and add access control to consultation drafts ([f220165](https://github.com/PrudhommeWTF/OsteoSoft/commit/f220165da476bcbfa802113c03822f5080c613c3))
* wrap WebOsteo import in transaction and add try/finally to backup restore ([3bed32c](https://github.com/PrudhommeWTF/OsteoSoft/commit/3bed32c4236cd68a59c966364586d04d2cba4ef5))
* wrap WebOsteo import in transaction and add try/finally to backup restore ([bf14e2c](https://github.com/PrudhommeWTF/OsteoSoft/commit/bf14e2c8715db2f6a59b5c853f93340946bce114))


### Nouvelles fonctionnalités

* add flexible datepicker mode with drill-down UX for antécédents ([2d0988c](https://github.com/PrudhommeWTF/OsteoSoft/commit/2d0988c293154a02449799fea52491ef6563a8a9))
* improve WebOsteo import — liens de parenté, remises bancaires, statut utilisateur ([71dee5a](https://github.com/PrudhommeWTF/OsteoSoft/commit/71dee5abf143cac9e8531582e0910bb1696f4cd0))
* refactor datepicker to support date/month/year modes and date range picker ([c8948db](https://github.com/PrudhommeWTF/OsteoSoft/commit/c8948db4345398385900aafa212f49ad92441846))
* **ui:** add datetime mode to app-date-picker with 15-min time slots and Maintenant button ([4393988](https://github.com/PrudhommeWTF/OsteoSoft/commit/439398825893bc39de3ed31d4259ab37debaddf7))
* use flexible datepicker for all standard date fields ([f5d9509](https://github.com/PrudhommeWTF/OsteoSoft/commit/f5d95093f037982d2e500e7d6d13b67585a2e41b))
* **ux:** office opening hours - 15-min time steps and end > start validation ([9e00526](https://github.com/PrudhommeWTF/OsteoSoft/commit/9e00526d13107c909b0e0d77c35dfa260a4a9805))
* **ux:** replace datetime-local in appointment modal with interactive slot picker ([f58e7b6](https://github.com/PrudhommeWTF/OsteoSoft/commit/f58e7b6862286053d19dabbe212ce6c1a9f34335))
* **ux:** replace native date/datetime inputs with app-date-picker across all pages ([6b8acec](https://github.com/PrudhommeWTF/OsteoSoft/commit/6b8acec060b0562eb44870fca3f3dc52abec69ab))

## 0.1.0 (2026-05-15)


### Nouvelles fonctionnalités

* add backup reminder frequency setting and overdue modal on home page ([e935691](https://github.com/PrudhommeWTF/OsteoSoft/commit/e935691e4ef94bf5e0d29a48476847bb36c8754e))
* add encryption key generation step to setup wizard ([159c96a](https://github.com/PrudhommeWTF/OsteoSoft/commit/159c96a27e20df2397daac9032bc4c721b67e3fd))
* add GDPR consent form PDF download to patient create and detail pages ([8915885](https://github.com/PrudhommeWTF/OsteoSoft/commit/89158852f2f4839f08fcc136bf82ed37da0a774e))
* add skeleton drawing canvas to consultation schema section ([fd2df05](https://github.com/PrudhommeWTF/OsteoSoft/commit/fd2df05688a88e7e93dae00d32fc6b5765c8aa1a))
* add WebOsteo data import endpoint and UI ([faf17f3](https://github.com/PrudhommeWTF/OsteoSoft/commit/faf17f3d9d8403d076611d80847eee5e7e96dc17))
* affiche la date de dernière sauvegarde et retire la section 'Prochaine étape' de Gestion des données ([b62e919](https://github.com/PrudhommeWTF/OsteoSoft/commit/b62e919947b98e2a4760bf9f024c5a7803adcab8))
* always display related patient picker in patient-create step 1 ([7ea6128](https://github.com/PrudhommeWTF/OsteoSoft/commit/7ea6128dab3a89fb36829135369cfcb924ef6072))
* automatic GDPR data retention enforcement ([#9](https://github.com/PrudhommeWTF/OsteoSoft/issues/9)) ([abe5e83](https://github.com/PrudhommeWTF/OsteoSoft/commit/abe5e83d6506db33899d0fd4ea7abecdee73cf4d))
* CoreUI-style date picker component (jours circulaires, today border, footer Aujourd'hui/Effacer) ([6e855a2](https://github.com/PrudhommeWTF/OsteoSoft/commit/6e855a22bcfb0e29010999f381f66d1d84e79418))
* create PdfBuilderService and refactor PDF generation across all pages ([8219797](https://github.com/PrudhommeWTF/OsteoSoft/commit/82197979f89d1c78568b9ee61336ed0b7ca79e5b))
* déplace le schéma en dernier dans les formulaires de consultation et corrige le dessin canvas ([08ff039](https://github.com/PrudhommeWTF/OsteoSoft/commit/08ff039b8d410c83324c05bbf5b5ab6a1f2a9810))
* embed original JPEG skeletons as base64 in SVG wrappers for HiDPI scaling ([9d2200c](https://github.com/PrudhommeWTF/OsteoSoft/commit/9d2200c8272b8f0da5fd9c2e388d419026547d57))
* **home:** ajouter une pagination dynamique des impayés et un graphique patients empilé ([8a0fe45](https://github.com/PrudhommeWTF/OsteoSoft/commit/8a0fe45b946017738a19b37b3ab1194e4965da03))
* identifiants légaux cabinet + centre d'aide + favicon ([8414aee](https://github.com/PrudhommeWTF/OsteoSoft/commit/8414aeeb973fb1a0aaf5060a9fa580c1a2b5261c))
* implement all DB schema improvements identified in analysis ([3ced12d](https://github.com/PrudhommeWTF/OsteoSoft/commit/3ced12d13e41b698d11f50710d871500d9b2d3fa))
* implement invoice template customization (permissions, extended model, PDF generation, builder UI, billing tab) ([91e808a](https://github.com/PrudhommeWTF/OsteoSoft/commit/91e808a5c0c2c151412a4ab4d6acbe6c08d5d1b6))
* improve demo data generation with varied consultations, invoice_payments, bank deposits, better family links and invoice status distribution ([0348616](https://github.com/PrudhommeWTF/OsteoSoft/commit/0348616be4b9d3d94a94b264dbb549dfe513c689))
* improve GDPR patient consent mechanism (Articles 6 and 7) ([0a8f44d](https://github.com/PrudhommeWTF/OsteoSoft/commit/0a8f44d7501faab450a984f3b1a0e866a0085fe7))
* remove dead invoice PDF template builder code ([c174091](https://github.com/PrudhommeWTF/OsteoSoft/commit/c174091c59207cb3bbb7c102a6edd6e99f481811))
* replace JPEG skeleton images with modern SVG vector diagrams ([5f45e17](https://github.com/PrudhommeWTF/OsteoSoft/commit/5f45e17af5e63ced559257891c20c36970234186))
* replace jQuery bootstrap-datepicker with native type=date for birth dates; fix weight comma support ([f647da8](https://github.com/PrudhommeWTF/OsteoSoft/commit/f647da80f3bf5797b84aba22190d09189795f048))
* require explicit GDPR consent checkbox in patient creation wizard ([a2e6d01](https://github.com/PrudhommeWTF/OsteoSoft/commit/a2e6d01222717e0197dffb3ca9c93d1d74c48cdf))
* restrict patient visibility to practitioner's accessible offices ([60dd0a5](https://github.com/PrudhommeWTF/OsteoSoft/commit/60dd0a53fa527dd71039e8f5bd780154989f5189))
* **SEC-3:** encrypt invoice_payments.bank_name and accounting_deposits.bank_name at rest ([c5b9c1d](https://github.com/PrudhommeWTF/OsteoSoft/commit/c5b9c1d7f288bfd0c82d58c4d7673ada0903ac83))
* **settings:** ajouter le nettoyage groupé des données et tracer les modifications en audit logs ([2b21c10](https://github.com/PrudhommeWTF/OsteoSoft/commit/2b21c1003d706b187d0c4c9610e2dda9295d33d8))
* **settings:** gestion des données déléguée aux super administrateurs cabinet avec scope cabinet ([27015ca](https://github.com/PrudhommeWTF/OsteoSoft/commit/27015caf2e07da0234f18904cb340747f47963d4))
* système RBAC complet — contrôles d'accès, guards de navigation, délégations et tests e2e ([6b68402](https://github.com/PrudhommeWTF/OsteoSoft/commit/6b6840210e1199bd79f7c08d591be8987cd66cd6))
* **ui:** ajouter des tooltips Bootstrap sur tous les boutons de l'application ([fdcb92a](https://github.com/PrudhommeWTF/OsteoSoft/commit/fdcb92ac5b45d7a571bff3415f7c1f0b68ed43b0))
* versioning with changelog - standard-version, /api/changelog, changelog modal ([760fcc7](https://github.com/PrudhommeWTF/OsteoSoft/commit/760fcc73ccb39fbc79ab5ced5cc531aabd5a7e38))


### Performances

* add idx_users_is_active index for resolveUserIdFromPractitionerText lookup ([6b45dbd](https://github.com/PrudhommeWTF/OsteoSoft/commit/6b45dbd2df21d6befc7fc0b79a5f094886e5f708))


### Corrections de bugs

* add autocomplete=bday to birth date native inputs ([38d8b02](https://github.com/PrudhommeWTF/OsteoSoft/commit/38d8b02e570bffb4a40564537360ca44b3b396fd))
* add documentType to patient_documents, show courriers sortants in consultation modal ([5b4450a](https://github.com/PrudhommeWTF/OsteoSoft/commit/5b4450a0c7cb56b172dd522de2e54db1fb20599e))
* add rate limiter to PATCH invoice-template endpoint, fix error message typo ([2d534f7](https://github.com/PrudhommeWTF/OsteoSoft/commit/2d534f7453b6115b1a190ce54ae9359e4af2ff99))
* add rate limiting to /api/config and /api/changelog public endpoints ([147081c](https://github.com/PrudhommeWTF/OsteoSoft/commit/147081c6e5d8aaf08c0469641519552dfbad6140))
* address code review - rate limiting on import-template, optimize column count calc ([473d04e](https://github.com/PrudhommeWTF/OsteoSoft/commit/473d04ea5c4e5fc875cc8fd2eaa62402e3bdb384))
* address code review - remove redundant String() coercions, handle empty comment in template ([0bb21af](https://github.com/PrudhommeWTF/OsteoSoft/commit/0bb21af04e50bbdb58b966c69d595dda3043a022))
* address code review feedback - clean up non-null assertions and redundant casts ([73b8eb2](https://github.com/PrudhommeWTF/OsteoSoft/commit/73b8eb2e1e3ac064aa52b721fd2301e3c9e055bd))
* address code review findings (SQL LIMIT 1, rename activity_count, reject null office invoice) ([49ef776](https://github.com/PrudhommeWTF/OsteoSoft/commit/49ef776b63cf6638ea4d05c017e644ec36f19a8c))
* address code review issues - invoice numbering collision, impayee payment method, cheque number uniqueness ([0b789b1](https://github.com/PrudhommeWTF/OsteoSoft/commit/0b789b1f8d838739e3151abd674f437f2c9ef9ef))
* align client-side checksum normalization with server key-sorted hash ([9eb43f9](https://github.com/PrudhommeWTF/OsteoSoft/commit/9eb43f9d734a9ac2335767b39d47dd229390fb5a))
* close Promise.all arrays and fix office/fileName references in billing PDF download methods ([a755e9d](https://github.com/PrudhommeWTF/OsteoSoft/commit/a755e9d7b4c73d2261c04cd1a54d1e045d602809))
* enrich related patients with real data to fix age showing as unknown ([0e64522](https://github.com/PrudhommeWTF/OsteoSoft/commit/0e64522e8dca3ff125562232e3cabef6b47b98c3))
* fallback invoice office_id to user's first accessible office when requestedOfficeId is null ([2532853](https://github.com/PrudhommeWTF/OsteoSoft/commit/2532853f4c4585f1fa3d921c5db4bf4a3caada95))
* **import:** add idempotency for consultations/appointments and fix French decimal separator ([9f70ea4](https://github.com/PrudhommeWTF/OsteoSoft/commit/9f70ea4ceb9bc318d8ea233d0b469dfa9d1d49aa))
* **import:** update last_visit after consultation import and read eva_after from WebOsteo ([a98d99c](https://github.com/PrudhommeWTF/OsteoSoft/commit/a98d99ca54b0b2257d76da5b2b5f4d6242d8e501))
* improve backup modal for no-backup-ever case and add rate limiting to backup endpoint ([ae21d2b](https://github.com/PrudhommeWTF/OsteoSoft/commit/ae21d2b4c53eca61af4733b296f59afa05854824))
* improve HTML stripping for consultation title derived from motif ([959b8a7](https://github.com/PrudhommeWTF/OsteoSoft/commit/959b8a7d3ea0efa3f37d48e9412f14a623ecc09b))
* improve Webosteo import to recover consultation content, patient data and payments ([15c3e5b](https://github.com/PrudhommeWTF/OsteoSoft/commit/15c3e5b96a00b7f72b9853a5329b7684ddadcd92))
* increase API_LARGE_BODY_LIMIT default to 200mb and add frontend file size check ([13ba9ce](https://github.com/PrudhommeWTF/OsteoSoft/commit/13ba9ceb42328a4fc9fce08fcc46c2a6ffd9ad15))
* letters composed during consultation creation are now saved correctly ([5016e23](https://github.com/PrudhommeWTF/OsteoSoft/commit/5016e23c8ea4ab005d1ea0c68e4c06b2b08e9a52))
* move user_id indexes to after ensureColumn migrations to fix SqliteError on existing DBs ([679240f](https://github.com/PrudhommeWTF/OsteoSoft/commit/679240f346fb4190190c9ef1eb8aac2e4b15e274))
* populate empty webosteo.data and show specific server error on import failure ([df06728](https://github.com/PrudhommeWTF/OsteoSoft/commit/df06728d9105a67c7d3fccbdc91e8c27c4b1f6de))
* regenerate package-lock.json with consistent Angular 21.2.11 versions ([b6a968e](https://github.com/PrudhommeWTF/OsteoSoft/commit/b6a968ec09c8942da4f37a090166b401d72cb75c))
* remove unused drawSignatureBox helper from patient-create consent PDF builder ([902f460](https://github.com/PrudhommeWTF/OsteoSoft/commit/902f460d9d960e060792ef1ae83c1599ccdac100))
* remove version from public /api/config and stats from /api/setup/status endpoints ([96c48db](https://github.com/PrudhommeWTF/OsteoSoft/commit/96c48db2a0ed6a0ae5ba2fc830798bfa4a3ee844))
* replace xlsx with exceljs, add ip-address override, fix transitive vulns ([cc4292d](https://github.com/PrudhommeWTF/OsteoSoft/commit/cc4292d35a5dc2896e3abb4ae1633db36a0d78a1))
* resolve TypeScript build errors for invoice template feature ([9cabf7c](https://github.com/PrudhommeWTF/OsteoSoft/commit/9cabf7c9553088245aa085231384360ecf842250))
* **rgpd:** anonymisation patient complete (issue [#13](https://github.com/PrudhommeWTF/OsteoSoft/issues/13)) ([13dd4ea](https://github.com/PrudhommeWTF/OsteoSoft/commit/13dd4ea3f196b0089f688d4bb014c17f574b317c))
* **rgpd:** mise à jour automatique de last_visit et retention_until à la création d'une consultation ([9a9e095](https://github.com/PrudhommeWTF/OsteoSoft/commit/9a9e095294848548bdf1ed42fb642772bdbcd118))
* **scope:** restore active office filtering across screens ([d5b2213](https://github.com/PrudhommeWTF/OsteoSoft/commit/d5b22132ecc7304f02354823d54f658e44707ae7))
* **security/RGPD:** implémenter tous les points résiduels S1-S4, G1-G3 ([21d5691](https://github.com/PrudhommeWTF/OsteoSoft/commit/21d56918a1739104273dae5756ca9890a180f778))
* **security:** adresse les retours code review finaux sur la migration G1 ([7e7bd7f](https://github.com/PrudhommeWTF/OsteoSoft/commit/7e7bd7f61dcb8fef79e7f084c976be0bd5612629))
* **security:** adresse les retours code review sur la migration G1 ([396582e](https://github.com/PrudhommeWTF/OsteoSoft/commit/396582e2c337280456bf3060f729585e5f40b4c3))
* **security:** chiffrer fullName dans les logs d'audit CREATE patients (G1) ([a2a0a7e](https://github.com/PrudhommeWTF/OsteoSoft/commit/a2a0a7e31efe85ab7ec958307e7526bb9c27269d))
* **security:** chiffrer les drafts patient en base (issue [#14](https://github.com/PrudhommeWTF/OsteoSoft/issues/14)) ([74ee8ee](https://github.com/PrudhommeWTF/OsteoSoft/commit/74ee8eec9e5737f5a655404d6bb5a3de602cb734))
* **security:** remove deprecated @types/dompurify and fix sanitizer typing ([460a865](https://github.com/PrudhommeWTF/OsteoSoft/commit/460a865aebf8075d645e77844ec3ba1bd8faf422))
* **security:** sanitize innerHTML with DOMPurify and re-enable CSP ([08fa811](https://github.com/PrudhommeWTF/OsteoSoft/commit/08fa811aaf3cb68643d690910ccb2143564d1f84)), closes [#1](https://github.com/PrudhommeWTF/OsteoSoft/issues/1)
* simplify apiMessage extraction per code review ([aa9d328](https://github.com/PrudhommeWTF/OsteoSoft/commit/aa9d328fc9e1a6f07b527dcc1f8571232e9e0aec))
* swap cheque_number/reference mapping in WebOsteo payment import ([1bd6920](https://github.com/PrudhommeWTF/OsteoSoft/commit/1bd69200c2cd2e67aaaad0a339a7e2164644656c))
* use 'date' for date_precision and correct payment field mapping in webosteo import ([267c915](https://github.com/PrudhommeWTF/OsteoSoft/commit/267c915107452e003ebd67043204549ac774c9e0))

## [0.0.2] - 2025-05-01

### Nouvelles fonctionnalités

- Gestion des accès patients par cabinet avec contrôle d'accès multi-cabinet
- Chiffrement AES-256-GCM des données bancaires sensibles (IBAN, RIB)
- Importation de contacts WebOsteo et correspondants médicaux
- Génération de PDF pour les factures et les consultations
- Anonymisation RGPD des patients avec retrait de consentement
- Tableau de bord avec statistiques mensuelles et indicateurs clés
- Gestion des agendas avec créneaux configurables
- Comptabilité avec suivi des paiements et des acomptes

### Corrections de bugs

- Correction de la gestion des tokens lors du changement de mot de passe
- Correction de l'affichage des patients sans cabinet associé
