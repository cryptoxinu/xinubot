#!/bin/bash
# mac.sh <folder for the result>: the second look on a Mac of GitHub's, in the sandbox that ships. Before it, outside of any
# sandbox and with nobody signed in, it is noted which programs the vendor's program starts when it is asked who is signed
# in: that says how it reaches the keychain. Nothing is put into a keychain and no list of permissions is written to.
set -euo pipefail
[ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] || { echo 'on a machine of GitHub only' >&2; exit 1; }
out="${1:?usage: mac.sh <folder>}"
here="$(cd "$(dirname "$0")" && pwd)"
at=$(cd "$(mktemp -d)" && pwd -P)
trap 'rm -rf "$at"' EXIT
sw_vers -productVersion
node "$here/fetch.ts" "$at" | grep -v '^  '
case "$(uname -m)" in arm64) platform=darwin_arm64 ;; *) platform=darwin_amd64 ;; esac
program=$(find "$at/$platform" -type f -size +1M | head -1)
chmod +x "$program"
echo '## what it starts and opens when it is asked who is signed in, outside of the sandbox'
mkdir -p "$at/home"
sudo -n eslogger exec > "$at/exec.json" 2> "$at/exec.err" & watcher=$!
sleep 3
perl -e 'alarm 20; exec @ARGV' env -i HOME="$at/home" PATH=/usr/bin:/bin AGY_CLI_DISABLE_AUTO_UPDATE=true HTTPS_PROXY=http://127.0.0.1:9 "$program" login --status 2>&1 | head -5 || true
sleep 2
sudo -n pkill eslogger || true
wait "$watcher" 2>/dev/null || true
head -2 "$at/exec.err" || true
python3 - "$at/exec.json" <<'P' || true
import json, sys
for line in open(sys.argv[1]):
    try: e = json.loads(line)
    except ValueError: continue
    if 'antigravity' in json.dumps(e['process'].get('executable', '')).lower() or 'agy' in json.dumps(e['process'].get('executable', '')).lower():
        print('  starts:', ' '.join(e['event']['exec'].get('args', []))[:300])
P
find "$at/home" | head -30 | sed "s#$at#<trial>#"
GITHUB_ACTIONS=true TMPDIR="$at" node "$here/stream.ts" "$program" "$out"
