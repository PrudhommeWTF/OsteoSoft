# Extension Doctolib → OsteoSoft (squelette v0.1.0)

Ajoute un bouton **« Créer dans OsteoSoft »** sur les rendez-vous de Doctolib Pro.
Aucun identifiant Doctolib n'est stocké : l'extension réutilise la session déjà
ouverte du praticien et parle à OsteoSoft via un **jeton d'intégration**.

## Principe

1. Un script injecté (`injected.js`) écoute, dans la page, l'appel que fait **déjà**
   le site quand on ouvre un rendez-vous : `GET /api/appointments/<id>`
   (réponse = le RDV + le patient imbriqué). On ne reconstruit pas l'id signé.
2. `content.js` reçoit ce RDV, demande à OsteoSoft si le patient existe, et affiche
   le bon bouton :
   - patient trouvé → **« Créer le RDV dans OsteoSoft »** ;
   - patient inconnu → **« Créer le patient dans OsteoSoft »** (crée patient + RDV).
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
4. Ouvrir un rendez-vous dans Doctolib Pro → le bouton apparaît en bas à droite.

## Reste à valider sur le site réel

- **Placement du bouton** : v0.1 pose un bouton flottant (robuste). Pour l'ancrer
  dans le panneau du RDV, repérer un sélecteur stable et adapter `content.js`.
- **Statuts Doctolib** : mappés en `'A confirmer'` par défaut ; affiner si besoin.
- **Motif** (`visit_motive_id`) : non résolu en libellé (nécessiterait un appel
  supplémentaire) ; `reason` est générique pour l'instant.
- **Homonymes** : si la recherche renvoie plusieurs patients, v0.1 lie au premier
  et signale le nombre ; une sélection explicite serait un plus.

## Sécurité

- Permissions minimales : `pro.doctolib.fr` (contenu) + l'origine OsteoSoft
  (demandée à la configuration). Aucun accès large par défaut.
- Le jeton est révocable à tout moment depuis OsteoSoft.
- ⚠️ L'accès automatisé à Doctolib peut contrevenir à ses CGU (risque de suspension
  de compte). L'action reste manuelle, un RDV à la fois.
