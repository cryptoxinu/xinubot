#!/bin/zsh
# reading.sh: the host's state, to be written beside every figure
set -u
page=16384
v=$(vm_stat); n() { print -r -- "$v" | awk -F: -v k="$1" '$1==k {gsub(/[ .]/,"",$2); print $2}' }
free=$(( ($(n 'Pages free') + $(n 'Pages speculative') + $(n 'File-backed pages')) * page / 1048576 ))
print "$(date '+%H:%M:%S') load $(sysctl -n vm.loadavg | awk '{print $2}') level $(sysctl -n kern.memorystatus_vm_pressure_level) free_and_cache ${free} MB swap $(sysctl -n vm.swapusage | awk '{print $6}') compressor $(( $(n 'Pages occupied by compressor') * page / 1048576 )) MB disk $(df -k / | awk 'NR==2{print int($4 * 1024 / 1e9)}') GB"
for p in $(pgrep -f 'com.apple.Virtualization.VirtualMachine|e11vm run'); do
  # Only the guest's own process: its parent is not told, so it is known by the files it holds open.
  lsof -p $p 2>/dev/null | grep -q "${E11_FOLDER:-xinu-lab/e11}" || continue
  print "  $(ps -o rss=,%cpu=,comm= -p $p | awk '{printf "%d MB resident, %s percent, %s", $1/1024, $2, $3}') footprint now and at its highest $(footprint -p $p 2>/dev/null | awk '/phys_footprint(_peak)?:/{printf "%s %s  ", $2, $3}')"
done
