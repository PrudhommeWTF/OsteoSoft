# Déploiement LXC Proxmox

Kit de déploiement natif d'OsteoSoft dans un conteneur LXC Proxmox VE
(Debian 13 par défaut, Debian 12 possible), sans Docker. Déploiement
**mono-service** : l'API Node.js sert à la
fois `/api` **et** le frontend Angular compilé, via un unique service **systemd**.
Aucun nginx requis (identique au modèle de déploiement de Foyer-App).

```
deploy/lxc/
├── proxmox-create-lxc.sh   # exécuté sur l'HÔTE Proxmox : crée le conteneur puis installe
├── install.sh              # exécuté DANS le conteneur : build + service systemd
├── osteosoft-api.service   # gabarit d'unité systemd (API + frontend)
└── nginx.conf              # OPTIONNEL : reverse proxy pour terminer TLS uniquement
```

## Architecture

```
              :4199 (Node : sert le SPA + l'API)
Navigateur ─────────────► osteosoft-api (systemd) ──┬─► /            → dist/OsteoSoft/browser (SPA)
                                                     ├─► /api/        → API Express
                                                     └─► SQLite       /opt/osteosoft/server/data
```

Pour TLS hors LAN, on place un reverse proxy (nginx/Traefik/Caddy) devant le
port `4199`, voir `nginx.conf` (optionnel).

## Option A : tout depuis l'hôte Proxmox (recommandé)

Sur l'hôte Proxmox VE, en root :

```bash
git clone https://github.com/PrudhommeWTF/OsteoSoft.git
cd OsteoSoft/deploy/lxc
./proxmox-create-lxc.sh
```

Le script crée un conteneur non privilégié, puis lance `install.sh`, qui y récupère la
[dernière version stable](https://github.com/PrudhommeWTF/OsteoSoft/releases/latest).
Ajoutez `DOMAIN=osteosoft.example.com` si vous avez un nom de domaine.

| Pour installer | Commande |
|---|---|
| la dernière version stable | `./proxmox-create-lxc.sh` |
| une version précise | `BRANCH=v1.0.1 ./proxmox-create-lxc.sh` |
| le code en cours de développement | `BRANCH=main ./proxmox-create-lxc.sh` |
| le code du dossier cloné, tel quel (développement) | `LOCAL_SOURCE=true ./proxmox-create-lxc.sh` |

La version du dépôt cloné sur l'hôte ne compte pas, sauf avec `LOCAL_SOURCE=true`.
`REPO_URL` ne sert que pour un autre dépôt que le dépôt public.

Personnalisation via variables d'environnement :

```bash
CTID=910 CT_HOSTNAME=osteosoft \
STORAGE=local-lvm DISK_GB=8 CORES=2 RAM_MB=4096 \
BRIDGE=vmbr0 IP=192.168.1.50/24 GATEWAY=192.168.1.1 DNS=192.168.1.1 \
API_PORT=4199 DOMAIN=osteosoft.example.com \
BRANCH=v1.0.1 ./proxmox-create-lxc.sh
```

Défauts : `CT_HOSTNAME=osteosoft`, `STORAGE` = `local-lvm` s'il existe, sinon le premier stockage actif acceptant des conteneurs, `DISK_GB=8`, `CORES=2`,
`RAM_MB=4096`, `BRIDGE=vmbr0`, `IP=dhcp`, `API_PORT=4199`. Le `CTID` est
auto-attribué si absent.

### Template Debian

Le script ne fige pas de révision de correctif. Il résout automatiquement le
dernier template `debian-<release>-standard` disponible (par défaut
`DEBIAN_RELEASE=13`, Debian 13 « trixie »), d'abord parmi ceux déjà téléchargés,
sinon dans le catalogue `pveam`. On évite ainsi l'échec quand une révision figée
(ex. `12.7-1`) disparaît du catalogue au profit de la suivante.

- Debian 12 au minimum : le moteur de base de données embarqué (`better-sqlite3` 13) ne démarre pas sur Debian 11.
- `DEBIAN_RELEASE=12` : rester sur Debian 12 « bookworm » (oldstable). Node est
  installé via NodeSource, qui gère le nom de code Debian dans les deux cas.
- `TEMPLATE_NAME=debian-13-standard_13.1-1_amd64.tar.zst` : forcer un template
  précis (contourne la résolution automatique ; adaptez le nom à la révision
  réellement disponible via `pveam available --section system | grep debian`).

## Option B : dans un conteneur LXC déjà existant

Depuis un LXC Debian 13 (ou 12), en root :

```bash
DOMAIN=osteosoft.example.com \
REPO_URL=https://github.com/PrudhommeWTF/OsteoSoft.git BRANCH=v1.0.1 \
bash install.sh
```

Pour un **dépôt privé**, passez un `REPO_URL` authentifié
(`https://<token>@github.com/...`) ou copiez le code dans `/opt/osteosoft`
avant de lancer `install.sh` (le clone est alors ignoré).

`install.sh` refuse de s'exécuter sur l'hôte Proxmox (détection `pct`/`/etc/pve`) ;
forcez avec `ALLOW_HOST=1` si vous êtes sûr d'être dans un conteneur.

## Après l'installation

1. **Premier démarrage** : ouvrir `http://<ip-du-lxc>:4199/` et suivre
   l'assistant. Il demande le **code d'installation**, affiché à la fin du
   script. Pour le revoir, sur l'hôte Proxmox :
   `pct exec <CTID> -- cat /opt/osteosoft/server/data/.setup-code`.
2. **TLS (obligatoire hors LAN de confiance)** : placer un reverse proxy devant
   le port `4199`. Exemple nginx fourni dans `nginx.conf` :
   ```bash
   apt-get install -y nginx certbot python3-certbot-nginx
   cp deploy/lxc/nginx.conf /etc/nginx/sites-available/osteosoft
   sed -i "s/__DOMAIN__/osteosoft.example.com/; s/__API_PORT__/4199/" /etc/nginx/sites-available/osteosoft
   ln -sf /etc/nginx/sites-available/osteosoft /etc/nginx/sites-enabled/osteosoft
   rm -f /etc/nginx/sites-enabled/default && nginx -t && systemctl reload nginx
   certbot --nginx -d osteosoft.example.com
   ```
   Puis dans `/opt/osteosoft/.env` : `TRUST_PROXY=true` et
   `CLIENT_ORIGIN=https://osteosoft.example.com`, puis
   `systemctl restart osteosoft-api`.
3. **Pare-feu** : n'exposer que le port utile (`4199` en direct, ou `443` si
   reverse proxy).

## Exploitation

| Action | Commande (dans le conteneur) |
|---|---|
| État du service | `systemctl status osteosoft-api` |
| Logs | `journalctl -u osteosoft-api -f` |
| Redémarrer | `systemctl restart osteosoft-api` |
| Données SQLite | `/opt/osteosoft/server/data/` |
| Secrets | `/opt/osteosoft/.env` |

## Mise à jour

### Depuis l'interface (recommandé)

Le kit installe un dispositif de mise à jour en un clic (repris de Foyer-App) :
l'administrateur voit la version disponible (canal stable ou préversions) et
déclenche l'installation en redonnant son mot de passe. L'application elle-même
ne fait que déposer une demande (`server/data/.update-trigger`) ; c'est une
unité systemd root (`osteosoft-update.path`) qui lance le script
`/usr/local/sbin/osteosoft-self-update.sh` :

1. téléchargement et compilation de la nouvelle version à part, service en
   marche ;
2. arrêt du service, sauvegarde de la base et du code dans
   `/var/backups/osteosoft/` ;
3. remplacement du code (`.env` et `server/data` préservés), redémarrage ;
4. contrôle que la nouvelle version répond, sinon **retour arrière
   automatique** (ancien code et ancienne base).

| Action | Commande (dans le conteneur) |
|---|---|
| Journal de la dernière mise à jour | `cat /var/log/osteosoft/update.log` |
| État des unités | `systemctl status osteosoft-update.path osteosoft-update.service` |
| Sauvegardes avant mise à jour | `ls /var/backups/osteosoft/` |

**Mémoire** : l'installation et la mise à jour compilent l'interface et demandent
2 Go de mémoire disponible. En dessous, elles s'arrêtent avant de rien modifier.
Un conteneur créé avec 2 Go (l'ancien défaut) se passe à 4 Go sur l'hôte
Proxmox : `pct set <CTID> --memory 4096`. Une mise à jour coupée par manque de
mémoire (`oom-kill` dans l'état de l'unité) n'a touché ni au code ni à la base.

**Conteneur installé avant l'arrivée de cette fonction** : relancer une fois
`bash deploy/lxc/install.sh` (section suivante) pour poser le script et les
unités.

**Désactiver** : `SELF_UPDATE=false bash deploy/lxc/install.sh` retire le
script et les unités (mise à jour manuelle uniquement). Pour simplement masquer
le bouton : `OSTEOSOFT_SELF_UPDATE=false` dans `.env`, puis
`systemctl restart osteosoft-api`.

**Revenir à la version précédente à la main** (si le retour arrière
automatique n'a pas suffi) :

```bash
systemctl stop osteosoft-api
BK=/var/backups/osteosoft/<dossier>   # le plus récent : ls -1t /var/backups/osteosoft | head -1
cd /opt/osteosoft
find . -mindepth 1 -maxdepth 1 ! -name .env ! -name server -exec rm -rf {} +
find server -mindepth 1 -maxdepth 1 ! -name data -exec rm -rf {} +
tar -xf "$BK/code.tar"
rm -f server/data/osteo.db server/data/osteo.db-wal server/data/osteo.db-shm
cp -a "$BK"/data/osteo.db* server/data/
chown -R osteosoft:osteosoft /opt/osteosoft
systemctl start osteosoft-api
```

Une version qui exige un nouveau paquet système (ou une autre version majeure
de Node) le signale dans ses notes : il faut alors passer par `install.sh`.

### Manuellement, avec `install.sh`

Relancer `install.sh` récupère le code de la version donnée par `BRANCH` (par défaut
`main`, qui peut être une préversion), recompile le
frontend, élague les dépendances et redémarre le service. Le `.env` (secrets) et
`server/data` (base SQLite) sont **toujours préservés**.

Selon le mode d'installation, `install.sh` récupère le code ainsi :

- installation via `git clone` (le dossier a un `.git`) : `git pull` ;
- exécution depuis un checkout local distinct (ex. sur l'hôte Proxmox) : copie
  de ce checkout ;
- conteneur sans `.git` (cas Option A) : récupération depuis `REPO_URL` (par
  défaut le dépôt public GitHub) et superposition.

Depuis le conteneur, en root :

```bash
cd /opt/osteosoft
BRANCH=v1.0.1 bash deploy/lxc/install.sh
```

Ne donnez jamais une version plus ancienne que celle en service. Si `/opt/osteosoft` est
un clone git, `BRANCH` est ignoré : choisissez la version avec `git`, avant de relancer.

Pour un **dépôt privé**, fournir un `REPO_URL` authentifié :

```bash
REPO_URL=https://<token>@github.com/PrudhommeWTF/OsteoSoft.git BRANCH=v1.0.1 bash deploy/lxc/install.sh
```

> Note : la superposition met à jour et ajoute les fichiers mais ne supprime pas
> ceux retirés en amont. Pour repartir d'une base propre, recréez un conteneur
> (les données sont dans `server/data`, à sauvegarder au préalable).

## Sauvegarde / restauration

- **À sauvegarder** : `/opt/osteosoft/server/data/` (base SQLite) **et**
  la clé `OSTEOSOFT_DATA_KEY` de `.env`, conservée **séparément** : sans elle,
  les données chiffrées sont irrécupérables.
- Les snapshots/backups Proxmox du conteneur contiennent la clé à côté des
  données ; pour respecter la séparation exigée par le guide RGPD, préférez une
  sauvegarde applicative de `server/data` et un stockage distinct de la clé.

## Prérequis dans le conteneur (installés automatiquement)

Node.js 22 (NodeSource), `build-essential` + `python3` (compilation du module
natif `better-sqlite3`), git.

## Configuration initiale à distance

L'assistant d'installation (création du premier cabinet, instance de démo) est
ouvert depuis un navigateur sur le LAN, donc « à distance » du conteneur. Par
sécurité, l'application refuse par défaut la configuration initiale hors
loopback ; le kit active donc `ALLOW_REMOTE_SETUP=true` dans le `.env`.

Créer le cabinet, restaurer une sauvegarde ou installer la démonstration exige
le **code d'installation** : créé par le serveur au premier démarrage, il est
affiché à la fin du script et dans le journal (`journalctl -u osteosoft-api`).
Il reste le même après un redémarrage et disparaît dès que le cabinet existe.
Pour durcir davantage, mettez `ALLOW_REMOTE_SETUP=false` et faites la configuration
via un tunnel SSH (`ssh -L 4199:localhost:4199 …`) puis remettez la valeur.

## Dépannage

**Page blanche à l'ouverture**

L'API et le frontend étant servis sur la même origine avec une CSP stricte
(`script-src 'self'`), toute ressource inline ou tierce est bloquée. Deux causes
historiques, désormais corrigées et couvertes par un test end-to-end
(`e2e/05-csp-integrity.spec.ts`) :

- l'inlining de CSS critique injectait un `onload` inline sur la feuille de
  style (bloqué par la CSP → application non stylée) : désactivé côté build ;
- des polices Google étaient chargées (bloquées par la CSP, contraires à la
  règle « aucun appel tiers ») : supprimées, la typographie retombe sur les
  polices système.

**Page blanche en accès HTTP direct (LAN), console montrant des ressources
demandées en HTTPS**

En HTTP direct sans TLS, la directive CSP `upgrade-insecure-requests` (ajoutée
par défaut par helmet) fait charger le JS/CSS en `https://<ip>:<port>`, qui
n'existe pas → page blanche. Elle est désormais **désactivée par défaut** ;
`FORCE_HTTPS=true` (dans `.env`) ne doit être mis **que derrière un reverse
proxy TLS**. Ce cas échappe aux tests navigateur (les navigateurs exemptent
`localhost` de cet upgrade), il est donc couvert par un test d'en-têtes
(`server/test/csp-headers.test.mjs`).

Si une page blanche réapparaît après une modification du frontend :

1. Ouvrir la console du navigateur (F12) : une violation CSP y est explicite
   (« Refused to … because it violates the Content Security Policy »).
2. Vérifier que le service tourne : `systemctl status osteosoft-api` et
   `journalctl -u osteosoft-api -n 50`.
3. Vérifier que le build est présent : `ls <APP_DIR>/dist/OsteoSoft/browser/index.html`.
4. Rejouer `npm run test:e2e` en local : le scénario CSP échoue si une ressource
   inline ou tierce a été réintroduite.
