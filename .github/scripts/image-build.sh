#!/usr/bin/env bash
# Construit l'image Docker d'OsteoSoft (linux/amd64) avec ses informations standard (labels OCI).
# Commun a docker-image.yml (controle des PR) et release.yml (publication). Ne publie rien.
#
# Usage : image-build.sh DOSSIER_DES_SOURCES NOM_DE_L_IMAGE
set -euo pipefail

sources="$(cd "$1" && pwd)"
image="$2"
outils="$(cd "$(dirname "$0")/../.." && pwd)"

# Sources d'une ancienne version : son .dockerignore laissait entrer les sauvegardes de test. Seule la
# liste des fichiers ecartes change, le code reste celui du tag.
if [ "$sources" != "$outils" ]; then cp "$outils/.dockerignore" "$sources/.dockerignore"; fi

version="$(node -p 'require(process.argv[1]).version' "$sources/package.json")"
commit="$(git -C "$sources" rev-parse HEAD)"

docker build --platform linux/amd64 --provenance=false \
  --label "org.opencontainers.image.title=OsteoSoft" \
  --label "org.opencontainers.image.source=https://github.com/PrudhommeWTF/OsteoSoft" \
  --label "org.opencontainers.image.version=$version" \
  --label "org.opencontainers.image.revision=$commit" \
  --label "org.opencontainers.image.licenses=Elastic-2.0" \
  --tag "$image" "$sources"
