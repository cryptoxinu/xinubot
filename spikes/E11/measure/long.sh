#!/bin/zsh
# long.sh <MB> <minutes> [options]: one guest left alone for so long. First the seconds until a page comes through the relay,
# then one line a minute: footprint and resident memory of the guest, its processor time since the last line, a page, the host.
cd ${0:A:h}; mb=$1 most=$2; shift 2; export E11_WAIT=25
./wait-start.sh $mb "$@" || exit 1
page() { ./tell.sh g sh "curl -s -m 15 -o /dev/null -w '%{http_code} %{time_total}' -x http://127.0.0.1:3128 https://example.com" | head -1 }
t=$SECONDS; until [[ $(page) == 200* ]] || (( SECONDS - t > 120 )); do sleep 1; done; print "first page $((SECONDS - t)) s after the desktop"
p=; for q in $(pgrep -f com.apple.Virtualization.VirtualMachine); do lsof -p $q 2>/dev/null | grep -q "$PWD/g/" && p=$q; done
used() { ps -o time= -p $p | awk -F: '{s = 0; for (i = 1; i <= NF; i++) s = s * 60 + $i; print s}' }
last=$(used)
for i in {1..$most}; do
  sleep 55; now=$(used); [ -n "$now" ] || { print "the guest is gone"; tail -3 guard-run.log; exit 1; }
  m=($(footprint -p $p 2>/dev/null | awk '/phys_footprint(_peak)?:/{print $2}'))
  print "$i footprint $m rss $(( $(ps -o rss= -p $p) / 1024 )) cpu_s $((now - last)) page $(page) guest $(./tell.sh g sh "echo \$(sysctl -n vm.loadavg kern.memorystatus_vm_pressure_level) \$(sysctl -n vm.swapusage | cut -d' ' -f7)" | head -1) host $(./reading.sh | head -1) guestdisk $(du -sm g | cut -f1)"
  last=$now
done
touch guard.stop; t=$SECONDS; ./tell.sh g sh "shutdown -h now" > /dev/null; while kill -0 $p 2>/dev/null && (( SECONDS - t < 60 )); do sleep 1; done
print "off after $((SECONDS - t)) s"; ./tell.sh g kill > /dev/null 2>&1; zsh job.sh stop run
