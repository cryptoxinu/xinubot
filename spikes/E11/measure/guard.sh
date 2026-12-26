#!/bin/zsh
# guard.sh <command to stop with>: watches the host while a guest exists and stops it at once when the pressure level
# leaves 1, swap has grown by 1 GB, or less than 122 GB of disk are free (other work stops at 120). Ends when `guard.stop` appears.
cd ${0:A:h}; rm -f guard.stop
swap() { sysctl -n vm.swapusage | awk '{print int($6)}' }
at0=$(swap); began=$SECONDS
while [ ! -e guard.stop ]; do
  level=$(sysctl -n kern.memorystatus_vm_pressure_level) disk=$(df -k / | awk 'NR==2{print int($4 * 1024 / 1e9)}') grown=$(( $(swap) - at0 ))
  if (( level != 1 || disk < 122 || grown > 1024 )); then
    print "$(date '+%H:%M:%S') STOPPED level $level disk $disk swap grown $grown"; eval "$1"; exit 1
  fi
  (( (SECONDS - began) % 60 < 1 )) && ./reading.sh
  sleep 1
done
