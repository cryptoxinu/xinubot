#!/bin/bash
# trial-sign.sh <app>: signs a built Xinu Host with a certificate that is made here, trusted on this machine for the
# signing alone and thrown away. So a job of GitHub can try out what is in the app before there is a Developer ID.
#
# It changes what the machine trusts, so it runs on one of GitHub's own only, which is gone after the job. An app that is
# signed so is for nobody: Xinu Host itself refuses to start with it, and only its daemon can be tried.
set -euo pipefail
app="${1:?usage: trial-sign.sh <app>}"
if [ "${GITHUB_ACTIONS:-}" != true ] || [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; then
  echo "trial-sign: only on a machine of GitHub's" >&2
  exit 1
fi
here="$(cd "$(dirname "$0")/.." && pwd)"
umask 077
work=$(mktemp -d)
keychain="$work/trial.keychain-db"
SYSTEM=/Library/Keychains/System.keychain
before=()
while IFS= read -r line; do before+=("$line"); done \
  < <(security list-keychains -d user | sed -e 's/^ *"//' -e 's/"$//')
tidy() {
  security list-keychains -d user -s ${before[@]+"${before[@]}"} || true
  security delete-keychain "$keychain" 2>/dev/null || true
  sudo security delete-certificate -c 'Xinu Trial' "$SYSTEM" 2>/dev/null || true
  rm -rf "$work"
}
trap tidy EXIT

cat > "$work/request.cnf" <<'CONFIG'
[req]
distinguished_name = name
x509_extensions = use
prompt = no
[name]
CN = Xinu Trial
[use]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
CONFIG
password=$(/usr/bin/openssl rand -hex 24)
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 2 -config "$work/request.cnf" \
  -keyout "$work/trial.key" -out "$work/trial.pem" 2>/dev/null
/usr/bin/openssl pkcs12 -export -inkey "$work/trial.key" -in "$work/trial.pem" -name 'Xinu Trial' \
  -out "$work/trial.p12" -passout "pass:$password"
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -t 3600 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$work/trial.p12" -k "$keychain" -P "$password" -T /usr/bin/codesign >/dev/null
security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain" ${before[@]+"${before[@]}"}
sudo security add-trusted-cert -d -r trustRoot -p codeSign -k "$SYSTEM" "$work/trial.pem"

node "$here/tools/src/host-app.ts" sign "$app" --trial
echo "trial-sign: signed by nobody"
