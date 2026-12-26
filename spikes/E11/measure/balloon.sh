#!/bin/zsh
# balloon.sh <MB asked for>…: asks a running guest to give memory back and reads both sides after 15 s
cd ${0:A:h}; export E11_WAIT=15
for t in "$@"; do
  print -r -- "== asked for $t: $(./tell.sh g balloon $t)"; sleep 15
  ./tell.sh g sh "/usr/local/bin/guest-load.sh read"; ./reading.sh | sed 's#/[^ ]*/##g' | grep -v e11vm
done
