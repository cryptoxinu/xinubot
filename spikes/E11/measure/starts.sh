#!/bin/zsh
# starts.sh <MB> <times> [options]: starts the guest that often, waits for its desktop, asks one page through the relay and
# shuts it down in order; one line for each start. Waits for room before each.
cd ${0:A:h}; mb=$1 times=$2; shift 2; good=0
for i in {1..$times}; do
  ./wait-start.sh $mb "$@" > starts.out || { print "$i: $(tail -1 starts.out)"; ./tell.sh g kill >/dev/null 2>&1; zsh job.sh stop run >/dev/null; continue; }
  page=$(./tell.sh g sh "curl -s -m 20 -o /dev/null -w '%{http_code}' -x http://127.0.0.1:3128 https://example.com" | head -1)
  t=$SECONDS; touch guard.stop; ./tell.sh g sh "shutdown -h now" >/dev/null 2>&1
  while pgrep -qf "e11vm run" && (( SECONDS - t < 60 )); do sleep 0.5; done
  off=$((SECONDS - t)); pgrep -qf "e11vm run" && { off="more than 60"; ./tell.sh g kill >/dev/null; }
  zsh job.sh stop run >/dev/null
  print "$i: $(grep -E 'refused|helper|desktop' starts.out | tr '\n' ',') page $page, off after $off s; $(./reading.sh | head -1)"; [[ $page == 200 ]] && good=$((good + 1)); sleep 2
done
print "$good of $times"
