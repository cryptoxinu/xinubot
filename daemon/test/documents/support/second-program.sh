#!/bin/sh
# second-program.sh <folder>: puts LibreOffice into this folder, at one version that its digest names, and prints the path
# of its program. Only a trial on a Linux machine asks for it (CHANGES 1158): nothing of it is installed or shipped.
set -eu
folder=$1
version=26.2.7.3
digest=8cd04a88396a9230264ff784ec89cc090cbfd0960c192483ba2b80fa53939416
name="LibreOffice_${version}_Linux_x86-64_deb.tar.gz"
mkdir -p "$folder"
curl --fail --silent --show-error --location --retry 3 --output "$folder/$name" \
  "https://downloadarchive.documentfoundation.org/libreoffice/old/$version/deb/x86_64/$name"
echo "$digest  $folder/$name" | sha256sum --check --quiet >&2
mkdir "$folder/packages" "$folder/program"
tar -xzf "$folder/$name" -C "$folder/packages"
for package in "$folder"/packages/*/DEBS/*.deb; do dpkg-deb --extract "$package" "$folder/program"; done
rm -r "$folder/$name" "$folder/packages"
ls "$folder"/program/opt/libreoffice*/program/soffice
