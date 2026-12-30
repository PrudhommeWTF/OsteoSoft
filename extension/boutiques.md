# Fiches des boutiques

Textes à copier au moment de l'envoi. Paquets : `npm run package:extension`, puis `dist/extension-boutiques/`.
Rien n'est envoyé automatiquement.

## Avant d'envoyer

- [ ] La page https://prudhommewtf.github.io/OsteoSoft/confidentialite-extension.html s'ouvre.
- [ ] Instance de démonstration en ligne, en `https://`, avec des patients inventés seulement, et un jeton pour le relecteur.
- [ ] Vidéo de démonstration (déroulé plus bas).
- [ ] Captures 1280 × 800, sans vrai patient ni logo Doctolib.

## Nom et description

**Nom** : OsteoSoft Integrations

**Description courte** : Reprend dans OsteoSoft vos rendez-vous Doctolib Pro : un par un, ou tout l'agenda affiché.

**Description** :

> OsteoSoft Integrations évite aux ostéopathes de ressaisir leurs rendez-vous. Sur un rendez-vous Doctolib Pro, un menu OsteoSoft indique si le patient existe déjà dans votre logiciel et permet de créer sa fiche, le rendez-vous ou la consultation. Sur l'agenda, le bouton « Mettre à jour OsteoSoft » reprend les rendez-vous et vos absences de la période affichée, après un résumé que vous confirmez.
>
> Il faut un compte Doctolib Pro et un OsteoSoft installé, sur cet ordinateur ou à une adresse https.
>
> Vos données : avec votre accord, l'extension lit l'identité et les coordonnées des patients, leurs rendez-vous et vos absences avec leur note, et les envoie à l'adresse de votre OsteoSoft, nulle part ailleurs. À l'ouverture d'un rendez-vous, l'identité du patient est envoyée sans autre clic, pour savoir s'il existe déjà. L'éditeur ne reçoit aucune donnée. Rien n'est modifié dans Doctolib.
>
> Extension indépendante, non affiliée à Doctolib.

**Catégorie** : productivité. **Langue** : français. **Pays** : France.

## Confidentialité (Chrome et Edge)

Le formulaire est lu par des relecteurs anglophones.

**Single purpose** : Lets an osteopath copy their own Doctolib Pro appointments, absences and patients into their own OsteoSoft practice software.

| Autorisation | Justification |
|---|---|
| `storage` | Stores the user's OsteoSoft address, access token, linked calendars and consent. No patient data is stored. |
| `https://pro.doctolib.fr/*` | Adds the OsteoSoft menu and button, and reads the appointment and absence data the page has already loaded. The extension sends no request to Doctolib. |
| `https://*/*`, `http://localhost/*`, `http://127.0.0.1/*` (optional) | OsteoSoft is self-hosted: each practice has its own address. At setup, the extension requests access to that single address only. Plain HTTP is accepted only for the user's own computer (OsteoSoft running locally in Docker): patient data then never crosses a network. Any other address must use HTTPS. |

**Remote code** : no.

**Données à cocher** : personally identifiable information, health information, authentication information, website content.

**Politique** : https://prudhommewtf.github.io/OsteoSoft/confidentialite-extension.html

## Notes pour le relecteur

À compléter avec l'adresse de démonstration, le jeton et la vidéo.

> This extension needs a Doctolib Pro account, which is only sold to verified health professionals in France. We cannot provide one, because it would expose real patient data. The video shows every feature with invented patients.
>
> To test the settings: open the options page, tick the consent box, enter the demo address and token, then save. The access prompt covers that address only. Without consent, nothing is sent.
>
> The code is not minified and is published at https://github.com/PrudhommeWTF/OsteoSoft (extension/doctolib).

## Déroulé de la vidéo (deux minutes)

1. Réglages : lire le texte d'accord, cocher, saisir l'adresse et le jeton, enregistrer.
2. Rendez-vous d'un patient inconnu : « Créer le patient », puis « Créer le RDV ».
3. Agenda : « Mettre à jour OsteoSoft », résumé, confirmation, résultat.
4. Réglages : « Retirer mon accord », puis montrer que le menu ne fait plus rien.

`npm run demo:doctolib` ouvre de quoi filmer les étapes 2 et 3, sur une fausse page avec des données inventées.

## Firefox

Choisir la distribution par soi-même, pas le catalogue. Envoyer `osteosoft-firefox-a-signer-<version>.zip`.
Une fois le fichier signé reçu, l'ajouter à la release, puis compléter `docs/extension/firefox-updates.json` avec sa version et son adresse.
L'adresse de ce fichier est inscrite dans chaque version installée : ne pas la changer.
