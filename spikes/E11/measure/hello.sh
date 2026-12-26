#!/bin/zsh
# hello.sh: starts the guest with the given options and says when its helper first answers and when its desktop stands
cd ${0:A:h}
./begin.sh "$@" || exit 1
t0=$(date +%s); at=
for i in {1..90}; do
  a=$(./tell.sh g sh "pgrep -x Dock Finder | wc -l" 2>/dev/null)
  a=${a// /}
  if [[ $a == <-> ]]; then
    [ -z "$at" ] && { at=1; print "helper after $(( $(date +%s) - t0 )) s"; }
    (( a >= 2 )) && { print "desktop after $(( $(date +%s) - t0 )) s"; exit 0; }
  fi
  sleep 1
done
print "no desktop after 90 s"; exit 1
