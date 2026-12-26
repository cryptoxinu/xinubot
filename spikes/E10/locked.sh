#!/bin/bash
# The locked half of E10, for the host itself: ./locked.sh <node> [state], in the folder that e10-locked.tar.gz was unpacked
# into. It builds and installs nothing, starts no app, opens no file but its own fixtures, sends nothing beyond 127.0.0.1,
# and runs only while the screen is in the state that is asked for (locked). It leaves result.json here and nothing else.
set -euo pipefail
cd "$(dirname "$0")"
node="${1:?usage: locked.sh <path of node 26> [locked|unlocked]}"; state="${2:-locked}"
echo "load: $(sysctl -n vm.loadavg)  pressure: $(sysctl -n kern.memorystatus_vm_pressure_level)"
[ "$(sysctl -n kern.memorystatus_vm_pressure_level)" = 1 ] || { echo "The host is short of memory. Nothing was run."; exit 3; }
exec nice -n 19 "$node" run.mjs --tool ./e10 --out . --expect "$state"
