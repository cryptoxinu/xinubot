#!/bin/zsh
# Runs in the guest as root. guest-load.sh read: one line on its memory. guest-load.sh apps <address…>: opens what a job
# in Mac apps opens, a text, a picture, the settings and the given pages. guest-load.sh quit: closes them.
user=$(stat -f %Su /dev/console); id=$(id -u $user)
as() { launchctl asuser $id sudo -u $user "$@" }
n() { vm_stat | awk -F: -v k="$1" '$1==k {gsub(/[ .]/,"",$2); print int($2*16384/1048576)}' }
case $1 in
  read) print "guest: of $(( $(sysctl -n hw.memsize) / 1048576 )) MB, free $(n 'Pages free'), file cache $(n 'File-backed pages'), wired $(n 'Pages wired down'), compressor $(n 'Pages occupied by compressor') MB, swap $(sysctl -n vm.swapusage | awk '{print $6}'), level $(sysctl -n kern.memorystatus_vm_pressure_level), load $(sysctl -n vm.loadavg | awk '{print $2}'), processes $(ps ax | wc -l | tr -d ' ')" ;;
  apps) shift
    print "A text of the test." > /Users/Shared/e11.txt
    as open -a TextEdit /Users/Shared/e11.txt
    as open -a Preview "$(ls /System/Library/Desktop\ Pictures/*.heic | head -1)"
    as open -a "System Settings"
    for a in "$@"; do as open -a Safari "$a"; done ;;
  quit) for a in TextEdit Preview "System Settings" Safari; do pkill -u $id -x "$a"; done; print closed ;;
esac
