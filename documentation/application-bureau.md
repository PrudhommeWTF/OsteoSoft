# Application de bureau (Electron)

Pour un osteopathe qui installe OsteoSoft sur son ordinateur, sans Docker ni Proxmox. Le dossier
`desktop/` contient une fenetre Electron et lance le serveur habituel (`server/index.mjs`, inchange)
dans un processus a part. L'interface est servie sur `http://localhost:4199`, comme ailleurs :
l'extension Doctolib et un navigateur du meme ordinateur y accedent tant que l'application est ouverte.

## Donnees et cle

| Systeme | Dossier |
| --- | --- |
| Windows | `%APPDATA%\OsteoSoft` |
| Mac | `~/Library/Application Support/OsteoSoft` |

- `data/` : la base. `secrets.json` : la cle de chiffrement et celle des sessions, chiffrees par le
  Trousseau (Mac) ou DPAPI (Windows). Copier ce dossier sur un autre ordinateur ne suffit donc pas :
  il faut une sauvegarde chiffree OsteoSoft (Parametres > Donnees).
- Une cle n'est creee que s'il n'existe aucune base. Cle illisible ou absente : l'application s'arrete
  et l'explique, sans rien modifier.
- Le serveur n'ecoute que `127.0.0.1` (`API_HOST`). Un seul poste, donc.
- Desinstaller ne supprime pas ce dossier.

## Mises a jour

L'ecran Parametres > Mises a jour est le meme que sur les autres installations (canal stable ou
preversions, mot de passe). Le serveur depose sa demande dans `data/.update-trigger` ;
`desktop/lib/updates.mjs` la lit, telecharge l'installateur de cette release, arrete le serveur, copie la
base dans `copies-avant-mise-a-jour/` (trois copies gardees), installe et rouvre l'application.

Pas de retour automatique a l'ancienne version, contrairement a Proxmox. Pour revenir en arriere :
reinstaller l'ancienne version et remettre la copie de la base a la place de `data/osteo.db*`.

Sur Mac, macOS refuse qu'une application non signee se remplace : sans signature Apple, l'ecran
explique l'installation a la main. La base est copiee aussi au premier lancement d'une autre version.

`release.yml` appelle `desktop.yml`, qui joint a chaque release les installateurs et les fichiers
`latest*.yml` lus par l'application.

Fichiers d'une release, environ 150 Mo chacun :

| Fichier | Pour |
|---|---|
| `OsteoSoft-…-Mac-puce-Apple.dmg` | Mac a puce Apple (M1 et suivantes) |
| `OsteoSoft-…-Mac-puce-Intel.dmg` | Mac a puce Intel |
| `OsteoSoft-…-Windows-x64.exe` | Windows, presque tous les PC (Intel et AMD) |
| `OsteoSoft-…-Windows-arm64.exe` | Windows sur puce ARM (Snapdragon) |
| `…-mac-*.zip`, `*.blockmap`, `latest*.yml` | mise a jour automatique, rien a telecharger a la main |

La mise a jour garde la version de la puce : `desktop/e2e/mac-files.mjs` et `desktop/e2e/update.mjs` le
verifient. `argon2` n'est pas livre pour Windows ARM : `npm run stage -- --windows-arm` le compile.

## Signature

- Mac : secrets GitHub `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`,
  `APPLE_API_ISSUER` (compte Apple Developer). Sans eux, macOS bloque la premiere ouverture jusqu'a
  l'accord donne dans Reglages > Confidentialite et securite, et peut redemander l'acces au trousseau a
  chaque version.
- Windows : non signe, SmartScreen affiche un avertissement a l'installation. L'integrite de la mise a
  jour repose alors sur HTTPS et l'empreinte publiee dans la release.

## Developper et essayer

    npm ci && npm run build
    cd desktop && npm ci && npm run stage
    npm start                 # application
    npm test                  # tests du code
    npm run test:app          # essai complet avec des donnees inventees
    npm run dist              # installateur du systeme courant

`better-sqlite3` est en version 13 dans l'application (12 ailleurs) : la 12 n'a pas de binaire pour les
Electron recents. Electron est a mettre a jour souvent, il embarque Chromium.

## Limites connues

- Cles d'acces (Touch ID) non reglees sur Mac dans la fenetre ; le code a six chiffres fonctionne.
- Correcteur orthographique sur Mac seulement : ailleurs, Chromium telechargerait un dictionnaire.
