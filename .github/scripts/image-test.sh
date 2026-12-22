#!/usr/bin/env bash
# Eprouve l'image Docker : contenu, informations, demarrage. Commun a docker-image.yml (controle des PR)
# et release.yml (avant publication). Cles jetables, base vide, rien n'est publie.
#
# Usage : image-test.sh IMAGE VERSION COMMIT
set -euo pipefail

image="$1"
version="$2"
commit="$3"
ici="$(cd "$(dirname "$0")" && pwd)"
nom=osteosoft-test
url=http://localhost:4199

echec() { echo "::error::$*"; exit 1; }

nettoyage() {
  code=$?
  if [ "$code" != 0 ]; then docker logs "$nom" 2>&1 || true; fi
  docker rm -fv "$nom" >/dev/null 2>&1 || true
}
trap nettoyage EXIT

# --- 1) Contenu, avant tout demarrage (qui creerait une base) ---
if ! trouves="$(docker run --rm -i --network none --entrypoint sh "$image" -s /app < "$ici/image-content.sh")"; then
  echec "l'image contient des fichiers interdits (ou n'a pas pu etre lue) : ${trouves:-voir ci-dessus}"
fi
echo "✓ ni .env, ni base, ni sauvegarde, ni clé dans l'image"

variables="$(docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$image")"
if grep -iqE '^[^=]*(KEY|SECRET|TOKEN|PASSWORD)[^=]*=' <<<"$variables"; then
  echec "un secret est enregistre dans les variables de l'image"
fi
echo "✓ aucun secret dans les variables de l'image"

# --- 2) Informations ---
verifie() { # libelle, attendu, obtenu
  [ "$2" = "$3" ] || echec "$1 : attendu « $2 », obtenu « $3 »"
  echo "✓ $1 : $3"
}
label() { docker image inspect --format "{{index .Config.Labels \"org.opencontainers.image.$1\"}}" "$image"; }
verifie "plateforme" linux/amd64 "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")"
verifie "dépôt source" https://github.com/PrudhommeWTF/OsteoSoft "$(label source)"
verifie "version" "$version" "$(label version)"
verifie "commit" "$commit" "$(label revision)"
verifie "licence" Elastic-2.0 "$(label licenses)"
verifie "version de l'application" "$version" \
  "$(docker run --rm --network none --entrypoint node "$image" -p "require('/app/package.json').version")"

# --- 3) Demarrage ---
docker run -d --name "$nom" -p 4199:4199 \
  -e OSTEOSOFT_DATA_KEY="$(openssl rand -base64 32)" \
  -e JWT_SECRET="$(openssl rand -base64 48)" \
  "$image" >/dev/null

# Attendre que l'API reponde (l'API sert aussi le frontend).
up=0
for _ in $(seq 1 45); do
  if curl -fsS "$url/api/config" >/dev/null 2>&1; then up=1; break; fi
  sleep 2
done
[ "$up" = 1 ] || echec "l'API n'a pas démarré"
echo "✓ API démarrée (/api/config)"

# Le frontend Angular est servi a la racine.
page="$(curl -fsS "$url/")" || echec "la page d'accueil ne répond pas"
[[ "$page" == *'<app-root'* ]] || echec "la page d'accueil n'est pas le frontend Angular"
echo "✓ frontend Angular servi (/)"

# Fallback SPA : un deep-link renvoie index.html (200).
verifie "deep-link SPA (/patients)" 200 "$(curl -s -o /dev/null -w '%{http_code}' "$url/patients")"

# L'API repond bien du JSON.
config="$(curl -fsS -H 'Accept: application/json' "$url/api/config")" || echec "/api/config ne répond pas"
[[ "$config" == *'{'* ]] || echec "/api/config ne renvoie pas de JSON"
echo "✓ /api/config renvoie du JSON"

# Une route /api inconnue renvoie 404 (et non l'index SPA).
verifie "/api inconnu (pas de fallback SPA)" 404 "$(curl -s -o /dev/null -w '%{http_code}' "$url/api/does-not-exist")"

# --- 4) Laisser le HEALTHCHECK du Dockerfile converger ---
etat=none
for _ in $(seq 1 15); do
  etat="$(docker inspect --format '{{.State.Health.Status}}' "$nom" 2>/dev/null || echo none)"
  case "$etat" in
    healthy) echo "✓ conteneur healthy"; break ;;
    unhealthy) echec "conteneur unhealthy" ;;
  esac
  sleep 4
done
[ "$etat" = healthy ] || echo "::warning::état de santé non déterminé ($etat) — l'API répond pourtant aux tests"

echo "Tous les tests de l'image sont passés."
