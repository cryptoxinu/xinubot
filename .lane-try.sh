# Real Chrome of the Linux machine, for the tests that look for it where a Mac has it. Only this machine is changed.
real=$(readlink -f "$(command -v google-chrome || command -v google-chrome-stable)"); echo "chrome: $real"; google-chrome --version
bin="$HOME/Applications/Google Chrome.app/Contents/MacOS"; mkdir -p "$bin"; chmod -R go-w "$HOME/Applications"
printf '#!/bin/bash\nexec /opt/google/chrome/chrome "$@"\n' > "$bin/Google Chrome"; chmod 755 "$bin/Google Chrome"
v=$(google-chrome --version | grep -oE '[0-9]+(\.[0-9]+){3}')
[ -x /usr/bin/lsof ] || sudo apt-get install -y -q lsof >/dev/null
[ -x /usr/sbin/lsof ] || sudo ln -s /usr/bin/lsof /usr/sbin/lsof
[ -x /usr/sbin/sysctl ] || sudo ln -s "$(command -v sysctl)" /usr/sbin/sysctl
printf '#!/bin/bash\nexit 0\n' | sudo tee /usr/bin/codesign >/dev/null
printf '#!/bin/bash\necho %s\n' "$v" | sudo tee /usr/bin/plutil >/dev/null
printf '#!/bin/bash\nfor p in "$@"; do case $p in [0-9]*) k=$(grep -m1 RssAnon /proc/$p/status 2>/dev/null | tr -dc 0-9); echo "x [$p]: 64-bit    Footprint: 1 B (16384 bytes per page)"; echo "    phys_footprint: $(( ${k:-0} * 1024 )) B";; esac; done\n' | sudo tee /usr/bin/footprint >/dev/null
sudo chmod 755 /usr/bin/codesign /usr/bin/plutil /usr/bin/footprint
set +e; mkdir -p "$OUT"; bad=0
run() { n=$1; shift; "$@" > "$OUT/$n.log" 2>&1; echo $? > "$OUT/$n.code"; }
c() { ( cd daemon && env -u CI timeout 500 node --test --test-reporter=spec --test-timeout=300000 $1 ); }
run fill c test/credentials/fill.chrome.test.ts & run whole c test/credentials/daemon.chrome.test.ts &
wait
run by-hand c test/browser/by-hand.chrome.test.ts & run start c test/browser/start.chrome.test.ts & run challenge c test/browser/challenge.chrome.test.ts &
wait
run service c test/browser/service.chrome.test.ts & run tool c test/browser/tool.chrome.test.ts & run site c test/browser/site.chrome.test.ts &
wait
for n in fill whole by-hand start challenge service tool site; do x=$(cat "$OUT/$n.code"); echo "== $n: $x $(grep -E '^ℹ (tests|pass|fail|skipped) ' "$OUT/$n.log" | tr '\n' ' ')"; [ "$x" = 0 ] || { bad=1; case $n in types) grep "error TS" "$OUT/$n.log" | head -60;; lint|format|codegen|manifest|leaks|descriptors) tail -40 "$OUT/$n.log";; *) sed -n '/failing tests/,$p' "$OUT/$n.log" | cut -c1-260 | head -260;; esac; }; done
[ $bad = 0 ]
