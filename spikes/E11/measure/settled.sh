#!/bin/zsh
# settled.sh <MB> [minutes]: a running guest of this size, once a minute until it is quiet (load under 2) or the minutes are
# over; then at rest, with four apps and two pages, closed again; then stopped, with the host's free memory before and after.
cd ${0:A:h}; mb=$1; most=${2:-12}
free() { ./reading.sh | awk 'NR==1{print $7}' }
both() { print "$1: $(./tell.sh g sh '/usr/local/bin/guest-load.sh read; vm_stat | grep -E "Swapins|Swapouts" | tr -d "\n"')"; ./reading.sh | sed 's#/[^ ]*/##g' }
print "== $mb MB"
for i in {1..$most}; do
  l=$(./tell.sh g sh "sysctl -n vm.loadavg" | awk '{print $2}'); both "minute $i"
  (( ${l:-9} < 2 )) && break; sleep 55
done
./tell.sh g sh "/usr/local/bin/guest-load.sh quit" >/dev/null; sleep 10; both "at rest"
./tell.sh g sh "/usr/local/bin/guest-load.sh apps https://www.apple.com https://en.wikipedia.org/wiki/Macintosh" >/dev/null
sleep 10; both "apps, 10 s"; sleep 20; both "apps, 30 s"; sleep 30; both "apps, 60 s"
./tell.sh g sh "/usr/local/bin/guest-load.sh quit" >/dev/null; sleep 15; both "closed again"
touch guard.stop; sleep 2; a=($(free) $(free) $(free)); ./tell.sh g kill; zsh job.sh stop run; sleep 1; b=($(free) $(free) $(free))
print "host free and cache before the stop: $a; after it: $b"
