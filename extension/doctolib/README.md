# Extension Doctolib → OsteoSoft (squelette v0.1.0)

Ajoute un menu **« OsteoSoft »** sur les rendez-vous de Doctolib Pro.
Aucun identifiant Doctolib n'est stocké : l'extension réutilise la session déjà
ouverte du praticien et parle à OsteoSoft via un **jeton d'intégration**.

## Principe

1. Un script injecté (`injected.js`) écoute, dans la page, l'appel que fait **déjà**
   le site quand on ouvre un rendez-vous : `GET /api/appointments/<id>`
   (réponse = le RDV + le patient imbriqué). On ne reconstruit pas l'id signé.
2. `content.js` reçoit ce RDV, demande à OsteoSoft si le patient existe, et affiche
   un menu déroulant **« OsteoSoft »** dont les actions dépendent du cas :
   - patient inconnu → **« Créer le patient dans OsteoSoft »** ;
   - patient trouvé → **« Ouvrir la fiche OsteoSoft »**, **« Créer le RDV dans OsteoSoft »**
     (sauf s'il y est déjà) et **« Créer la consultation dans OsteoSoft »**
     (ou **« Ouvrir la consultation OsteoSoft »** si le patient en a déjà une ce jour-là).
3. `background.js` (service worker) appelle OsteoSoft avec le jeton :
   - recherche : `GET /api/patients?search=`
   - patient : `POST /api/patients`
   - rendez-vous : `POST /api/appointments`

## Correspondance des champs (Doctolib → OsteoSoft)

Réponse `/api/appointments/<id>` → `patient` imbriqué :

| Doctolib (`patient.*`)   | OsteoSoft (POST /api/patients) |
|--------------------------|--------------------------------|
| `last_name`              | `lastName`                     |
| `first_name`             | `firstName`                    |
| `birthdate`              | `birthDate`                    |
| `biological_sex` (`m`/`f`) | `sex` (`Homme`/`Femme`)      |
| `phone_number`           | `mobilePhone`                  |
| `secondary_phone_number` | `landlinePhone`                |
| `email`                  | `email`                        |
| `address`                | `address1`                     |
| `zipcode`                | `postalCode`                   |
| `city`                   | `city`                         |
| `country`                | `country`                      |
| `ssn`                    | `socialSecurityNumber`         |

RDV → `POST /api/appointments` : `start_date` → `startsAt`, `status` → `'A confirmer'`
(par défaut), `reason` = `'Import Doctolib'`.

## Installation (test local)

1. OsteoSoft : Réglages → Intégrations → **générer un jeton** (`osteo_dl_…`).
2. Chrome/Edge : `chrome://extensions` → activer **Mode développeur** →
   **Charger l'extension non empaquetée** → choisir ce dossier `extension/doctolib`.
3. Clic sur l'icône de l'extension → saisir l'**adresse d'OsteoSoft** + le **jeton**,
   enregistrer (accepter la demande de permission d'accès à OsteoSoft).
   C'est l'adresse à laquelle on ouvre OsteoSoft dans le navigateur : l'extension
   appelle l'API sous `/api` de cette même adresse (derrière un reverse proxy,
   l'adresse publique ; en développement, `http://localhost:4200`).
   Ensuite, clic gauche sur l'icône = aller sur OsteoSoft ; les réglages restent
   accessibles par clic droit → Options.
4. Ouvrir un rendez-vous dans Doctolib Pro → le menu « OsteoSoft » apparaît en bas, à gauche du bouton « Annuler ».

## Reste à valider sur le site réel

- **Placement du menu** : conteneur fixe, calé à gauche du bouton « Annuler »
  (`data-test-id="cancel-consultation-button"`). Si Doctolib renomme ce bouton,
  le menu retombe en bas à droite ; adapter alors `place()` dans `content.js`.
- **Statuts Doctolib** : mappés en `'A confirmer'` par défaut ; affiner si besoin.
- **Motif** (`visit_motive_id`) : non résolu en libellé (nécessiterait un appel
  supplémentaire) ; `reason` est générique pour l'instant.
- **Homonymes** : si la recherche renvoie plusieurs patients, v0.1 lie au premier
  et signale le nombre ; une sélection explicite serait un plus.

## Sécurité

- Permissions minimales : `pro.doctolib.fr` (contenu) + l'origine OsteoSoft
  (demandée à la configuration). Aucun accès large par défaut.
- Le jeton est révocable à tout moment depuis OsteoSoft.
- Un script de la page Doctolib ne peut ni lire le menu OsteoSoft (racine fantôme fermée : si la personne est
  patiente du cabinet, lien de sa fiche), ni déclencher ses actions : seuls les clics réels de la personne sont acceptés.
- ⚠️ L'accès automatisé à Doctolib peut contrevenir à ses CGU (risque de suspension
  de compte). L'action reste manuelle, un RDV à la fois.

## Paquets téléchargeables

Les praticiens installent l'extension depuis OsteoSoft (Réglages → Intégrations), qui propose trois paquets
servis depuis `public/downloads/` : un zip pour Chrome / Edge, un zip pour Firefox (mêmes sources, manifeste
adapté par `extension/package.mjs`) et une app macOS pour Safari.

Après toute modification de ce dossier, régénérez-les avec `npm run package:extension` (sur macOS avec Xcode,
sinon le paquet Safari n'est pas reconstruit). Le test `server/test/extension-packages.test.mjs` échoue tant
que les paquets ne correspondent pas aux sources.
