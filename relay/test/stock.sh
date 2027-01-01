#!/bin/sh
# Fetches the maker's relay for this Mac, by its digest and in the version of `relay/Dockerfile`, into the empty folder
# $1, and prints where the program lies. For tests: the image takes the one for Linux itself.
set -eu
version=$(sed -n 's/^ARG VERSION=//p' "$(dirname "$0")/../Dockerfile")
case "$version $(uname -m)" in
  '1.7.0 arm64') arch=aarch64; sum=6e9931ffbbcf697541bbe8ec5ce2c94e466256094a3bf655ede0b9eadb28c2ed ;;
  '1.7.0 x86_64') arch=x86_64; sum=f259d2ea088c4c8fc73a5b107ecba505fdb23edfa2899b91f1d69fcf135be7d8 ;;
  *) echo "no digest here for relay $version on $(uname -m)" >&2; exit 1 ;;
esac
curl -fsSL --retry 3 -o "$1/relay.tar.gz" \
  "https://github.com/n0-computer/iroh/releases/download/v$version/iroh-relay-v$version-$arch-apple-darwin.tar.gz"
echo "$sum  $1/relay.tar.gz" | shasum -a 256 -c - >&2
mkdir "$1/relay"
tar -xzf "$1/relay.tar.gz" -C "$1/relay"
program=$(find "$1/relay" -type f -name iroh-relay)
[ -x "$program" ]
echo "$program"
