# Extension Doctolib → OsteoSoft

Ajoute un menu **« OsteoSoft »** sur les rendez-vous de Doctolib Pro, et un bouton
**« Mettre à jour OsteoSoft »** sur son agenda. Sens unique : rien n'est écrit dans Doctolib.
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
   - reconnaissance : `POST /api/integrations/doctolib/match`
   - patient : `POST /api/patients`
   - rendez-vous : `POST /api/appointments` (avec l'empreinte du rendez-vous Doctolib)
   - agenda : `POST /api/integrations/doctolib/agenda/preview`, puis `/apply`

## Accord avant tout envoi

Rien ne part vers OsteoSoft tant que la case d'accord des réglages n'est pas cochée (`requireConsent` dans `background.js`).
Ouvrir un rendez-vous envoie ensuite, sans autre clic, l'identité du patient à OsteoSoft (`match`) : le texte d'accord le dit.
Si les données envoyées changent, mettez à jour le texte de `options.html`, `docs/confidentialite-extension.html`, et augmentez
`CONSENT_VERSION` dans `background.js` et `options.js` : l'accord est alors redemandé.

## Agenda : « Mettre à jour OsteoSoft »

`agenda.js` affiche le bouton sur `/calendar/<date ou today>/<vue>`, à un endroit où il ne couvre aucune commande.

**Ce qui est lu, et quand.** `injected.js` écoute la réponse que la page charge déjà à chaque changement de vue ou
de période : `GET /calendar_display/appointments` (`agenda_ids`, `start_date`, `end_date`). L'extension ne fait
aucun appel à Doctolib, n'ouvre aucun rendez-vous et ne change pas de période. Doctolib fait un appel par agenda, et
réaffiche une période déjà vue sans nouvel appel : les réponses sont donc gardées, en mémoire seulement, 10 minutes au
plus. Ne sert que la période qui contient le jour de l'adresse, dans la vue de l'adresse. Une relecture remplace la
précédente. Un agenda décoché dans Doctolib reste pris en compte jusqu'au rechargement de la page.

**Ce qui est envoyé, et quand.** Rien sans clic. Au clic, pour les agendas reliés seulement : empreinte SHA-256 de
l'identifiant, début, statut, nom, prénom, nom et date de naissance (et si cette date est sûrement complète). À la confirmation s'y ajoutent, pour les
nouveaux patients seulement, sexe, téléphones, e-mail et adresse. Motifs, notes et documents des patients ne sont pas lus.

**Absences.** Lues dans `GET /calendar_display/recurring_events`, que la page appelle pour la même période : `blck` est une
absence, `open` une plage d'ouverture (ignorée), `title` la note. Envoyées avec les rendez-vous : empreinte, début, fin et note. OsteoSoft en fait des créneaux personnels, un
par séance, avec la note comme titre (`server/lib/doctolib-absences.mjs`). Avant d'envoyer une note, l'extension demande à
OsteoSoft si le cabinet la masque (`hideAbsenceNotes`) ; sans réponse claire, elle ne part pas. Sans le champ `absences`,
OsteoSoft ne touche pas à celles déjà reprises.

**Étapes.** Résumé (rien n'est écrit), « Confirmer », résultat. Le serveur recalcule tout à la confirmation et
refuse d'écrire si la situation a changé. Les règles sont dans `server/lib/doctolib-sync.mjs`.

**Agendas reliés.** Choisis au premier usage, avec un seul agenda affiché, et gardés dans les réglages (`agendaLinks`).
Un agenda Doctolib non relié est ignoré et signalé.

**Séance commencée à une autre heure.** Sans lien ni rendez-vous au même instant, un rendez-vous d'OsteoSoft du même
patient, le même jour, dans le même agenda, est reconnu : relié sans changer d'heure si la séance a eu lieu, sinon
« à vérifier ». Si le patient a plusieurs rendez-vous Doctolib ce jour-là, le plus proche en heure l'emporte.

**Données douteuses.** Un rendez-vous à la forme inattendue est laissé de côté et compté. Une réponse entièrement
inconnue donne « Doctolib a changé ».

**Dates de naissance un 1er du mois.** Doctolib peut donner un 1er quand il ne connaît que le mois ou l'année. La date
part toujours telle quelle, avec `birthDateComplete` : vrai si elle ne tombe pas un 1er, ou si le même
`birthdate_precision_type` accompagne ailleurs, dans la même réponse, une date complète. Dans le menu d'un
rendez-vous, un 1er n'a jamais cette preuve. Le serveur décide, à un seul endroit (`recognise`) :
- même nom et exactement la même date : fiche existante, 1er du mois compris ;
- dates différentes, 1er sans preuve, même année : « à vérifier » ; autre année : autre personne ;
- rendez-vous déjà relié : son patient, même si la date laisse un doute, si le nom correspond et la fiche est accessible.

En cas de doute, le menu ajoute « Chercher ce patient dans OsteoSoft », qui ouvre la liste des patients, sans nom dans l'adresse.

**Essai sans Doctolib.** `npm run demo:doctolib` ouvre dans Chrome une instance OsteoSoft jetable et une fausse page
Doctolib, avec des données inventées. Fermer Chrome efface tout.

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

1. OsteoSoft : Paramètres → Connexions → Extension Doctolib → **Générer un jeton** (`osteo_dl_…`).
2. Chrome/Edge : `chrome://extensions` → activer **Mode développeur** →
   **Charger l'extension non empaquetée** → choisir ce dossier `extension/doctolib`.
3. Clic sur l'icône de l'extension → saisir l'**adresse d'OsteoSoft** + le **jeton**,
   cocher l'accord, enregistrer (accepter la demande de permission d'accès à OsteoSoft).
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
- **Absences** : relevé du 30/12/2026, sur la forme seulement. À vérifier : une absence qui se répète arrive-t-elle bien une
  fois par jour affiché, et comment finit une absence de journée entière ?
- **Agenda** : la vue mois donne-t-elle le détail des rendez-vous ? L'identifiant d'un rendez-vous reste-t-il le même
  d'un jour à l'autre, et est-il le même dans l'agenda et dans la fiche ? Le résumé nomme toujours la période lue.
  Relevé le 28/12/2026 : bornes « 2026-11-30 00:00:00 » et « 2027-01-10 23:59:59 » (dernier jour affiché), adresse
  `/calendar/today/month`, période déjà vue réaffichée sans nouvel appel.

## Sécurité

- Permissions minimales : `pro.doctolib.fr` (contenu) + l'origine OsteoSoft
  (demandée à la configuration). Aucun accès large par défaut.
- Le jeton est révocable à tout moment depuis OsteoSoft.
- Aucune donnée de patient sur le disque : le stockage de l'extension contient l'adresse, le jeton, les agendas reliés et l'accord.
- Un script de la page Doctolib ne peut ni lire le menu OsteoSoft (racine fantôme fermée : si la personne est
  patiente du cabinet, lien de sa fiche), ni déclencher ses actions : seuls les clics réels de la personne sont acceptés.
- ⚠️ L'accès automatisé à Doctolib peut contrevenir à ses CGU (risque de suspension
  de compte). L'action reste manuelle, et l'extension n'ajoute aucun appel à ceux de la page.

## Paquets téléchargeables

Les praticiens installent l'extension depuis OsteoSoft (Paramètres → Connexions → Extension Doctolib), qui propose trois paquets
servis depuis `public/downloads/` : un zip pour Chrome / Edge, un zip pour Firefox (mêmes sources, manifeste
adapté par `extension/package.mjs`) et une app macOS pour Safari.

La commande écrit aussi, dans `dist/extension-boutiques/` (hors du dépôt), les deux zips à envoyer aux boutiques : manifeste à la
racine, adresses `https://`, ou `http://localhost` quand OsteoSoft tourne sur le même ordinateur. Les textes des fiches sont dans [../boutiques.md](../boutiques.md).

Après toute modification de ce dossier, régénérez-les avec `npm run package:extension` (sur macOS avec Xcode,
sinon le paquet Safari n'est pas reconstruit). Le test `server/test/extension-packages.test.mjs` échoue tant
que les paquets ne correspondent pas aux sources.
