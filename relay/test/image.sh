#!/bin/sh
# Builds the relay's image and tries it as the platform runs it. Nothing is published. Needs Docker.
set -eu
cd "$(dirname "$0")/.."
name=xinu-relay-try
HOST_SEED=$(node -p "require('node:crypto').randomBytes(32).toString('hex')")
export HOST_SEED
docker build --quiet --tag "$name" .
trap 'docker rm --force "$name" >/dev/null 2>&1 || true' EXIT
docker run --detach --name "$name" --publish 127.0.0.1:18080:8080 --memory 96m --memory-swap 96m --cpus "${CPUS:-0.25}" --read-only \
  --tmpfs /tmp:size=1m --cap-drop ALL --env "HOST_KEYS=$(node test/support/try.ts --key)" \
  --env RELAY_URL=https://relay.example --env MONTH_GB=1 "$name" >/dev/null
memory() { docker stats --no-stream --format '{{.MemUsage}}' "$name"; }
tries=0
until curl -fs -o /dev/null http://127.0.0.1:18080/healthz; do
  tries=$((tries + 1)); [ "$tries" -lt 60 ] || { docker logs "$name"; exit 1; }
  sleep 0.5
done
sleep "${REST:-3}"
echo "memory at rest: $(memory)"
node test/support/try.ts http://127.0.0.1:18080 https://relay.example/ "${MEGABYTES:-20}"
echo "memory after it: $(memory)"
[ "$(docker logs "$name" 2>&1 | wc -l)" -eq 1 ] || { echo 'it wrote more than its one line'; docker logs "$name"; exit 1; }
