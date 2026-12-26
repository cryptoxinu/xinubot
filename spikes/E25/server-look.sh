#!/bin/zsh
# E25 at the server, part 1. Reads the routing table and nothing else: no question of macOS appears, nothing is sent to the
# network, nothing outside this folder is written. A few seconds. Run it before and after the restart of the sitting too.
set -eu
umask 077
lab=~/xinu-lab
cd "${0:A:h}"
[[ "$PWD" == "${lab:A}"/* ]] || { echo "the kit has to lie in ~/xinu-lab"; exit 2 }
mkdir "$lab/.lock" 2>/dev/null || { echo "somebody else has the lab"; exit 3 }
trap 'rm -f "$lab/.lock/who"; rmdir "$lab/.lock"' EXIT
print "E25 look $(date '+%F %T')" > "$lab/.lock/who"
source "$lab/env.sh"
echo "E25 load $(sysctl -n vm.loadavg), pressure $(sysctl -n kern.memorystatus_vm_pressure_level), up $(( ($(date +%s) - $(sysctl -n kern.boottime | sed -E 's/.*sec = ([0-9]+),.*/\1/')) / 3600 )) h"
mkdir -p marks
nice -n 19 node mark.mjs "$PWD/marks"
