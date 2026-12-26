#!/bin/zsh
# day.sh <MB> <hours> [options]: one start an hour, tried for half an hour when the host has no room; awake for 50 minutes in
# each fourth hour, else shut down after the first page and a picture. One line for each event in day.out. `day.hold` keeps
# it from starting, `day.stop` ends it.
cd ${0:A:h}; mb=$1 hours=$2; shift 2; export E11_WAIT=25; rm -f day.stop; began=$(date +%s)
say() { print "$(date '+%d %H:%M:%S') $1 | $(./reading.sh | head -1 | cut -d' ' -f2-)" >> day.out }
running() { pgrep -qf "^$PWD/e11vm run" }
sleep_until() { while (( $(date +%s) < $1 )) && [ ! -e day.stop ]; do sleep 5; done }
for h in {0..$((hours - 1))}; do
  sleep_until $((began + h * 3600)); [ -e day.stop ] && break
  while [ -e day.hold ] && [ ! -e day.stop ]; do sleep 5; done
  t0=$(date +%s); refused=$(wc -l < room.log)
  if ./wait-start.sh $mb "$@" > day.start; then
    t=$SECONDS; until [[ $(./tell.sh g sh "curl -s -m 15 -o /dev/null -w '%{http_code}' -x http://127.0.0.1:3128 https://example.com" | head -1) == 200* ]] || (( SECONDS - t > 90 )); do sleep 1; done
    say "hour $h up: $(sed -n '1p;/helper\|desktop/p' day.start | tr '\n' ',') page after $((SECONDS - t)) s, $(./tell.sh g layers $PWD/day.jpg | grep 'by the view')"; rm -f day.jpg
    (( h % 4 == 0 )) && for m in {1..50}; do sleep 58; running || break; [ -e day.stop ] || [ -e day.hold ] && break; (( m % 10 == 0 )) && say "hour $h minute $m $(./reading.sh | grep -o 'VirtualMachine footprint.*' | cut -d' ' -f8-)"; done
    if running; then
      touch guard.stop; t=$SECONDS; ./tell.sh g sh "shutdown -h now" > /dev/null 2>&1; while running && (( SECONDS - t < 60 )); do sleep 1; done
      running && say "hour $h hard stop" ; ./tell.sh g kill > /dev/null 2>&1; say "hour $h off after $((SECONDS - t)) s"
    else say "hour $h given up: $(grep STOPPED guard-run.log)"; fi
  else say "hour $h not up: $(tail -1 day.start), checks refused $(( $(wc -l < room.log) - refused ))"; ./tell.sh g kill > /dev/null 2>&1; fi
  zsh job.sh stop run > /dev/null
done
say "ended"
