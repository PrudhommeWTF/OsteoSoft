#!/bin/sh
# Cherche dans un dossier ce qui ne doit jamais se trouver dans l'image : .env, base de donnees,
# sauvegarde, cle. Affiche les fichiers trouves ; code 1 s'il y en a.
# Lance DANS l'image par image-test.sh (donc sh, pas bash).
#
# Usage : image-content.sh DOSSIER
set -eu
dossier="$1"
[ -d "$dossier" ] || { echo "Dossier absent : $dossier" >&2; exit 2; }

# Exceptions : les exemples de code livres par Angular (une base SQLite de documentation) et les
# paquets de l'extension Doctolib proposes au telechargement.
par_nom="$(find "$dossier" \( -type f -o -type l \) \( \
    -name '.env' -o -name '.env.*' \
    -o -name '*.db' -o -name '*.db-*' -o -name '*.sqlite' -o -name '*.sqlite3' -o -name '*.sqlite-*' \
    -o -name '*.osteobackup' -o -name '*.zip' -o -name '*.bak' \
    -o -name '*.pem' -o -name '*.key' -o -name '*.p12' -o -name '*.pfx' -o -name 'id_rsa*' -o -name 'id_ed25519*' \
  \) \
  ! -path '*/node_modules/@angular/*/code-examples.db' \
  ! -path '*/dist/OsteoSoft/browser/downloads/osteosoft-doctolib-*.zip')"

# Meme sous un autre nom : une base SQLite ou une cle privee se reconnait a son contenu.
# grep : 0 = trouve, 1 = rien, 2 = erreur de lecture (a ne pas prendre pour « rien »).
par_contenu="$(grep -rlaE --exclude-dir=node_modules -e '^SQLite format 3' -e '-----BEGIN [A-Z ]*PRIVATE KEY-----' "$dossier" || [ $? -eq 1 ])"

[ -z "$par_nom$par_contenu" ] && exit 0
printf '%s\n%s\n' "$par_nom" "$par_contenu" | sed '/^$/d' | sort -u
exit 1
