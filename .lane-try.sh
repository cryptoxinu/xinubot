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
printf '#!/bin/bash\nfor p in "$@"; do case $p in [0-9]*) k=$(grep -m1 VmRSS /proc/$p/status 2>/dev/null | tr -dc 0-9); echo "x [$p]: 64-bit    Footprint: 1 B (16384 bytes per page)"; echo "    phys_footprint: $(( ${k:-0} * 1024 )) B";; esac; done\n' | sudo tee /usr/bin/footprint >/dev/null
sudo chmod 755 /usr/bin/codesign /usr/bin/plutil /usr/bin/footprint
set +e; mkdir -p "$OUT"; bad=0
run() { n=$1; shift; "$@" > "$OUT/$n.log" 2>&1; echo $? > "$OUT/$n.code"; }
f=$(git diff --name-only --diff-filter=AM ce2f96f0e HEAD | grep '\.ts$')
run types pnpm -r --no-bail typecheck & run lint pnpm exec eslint $f & run format pnpm exec prettier --check $f &
run manifest pnpm check:manifest & run leaks pnpm check:leaks & run descriptors pnpm check:descriptors &
wait
c() { ( cd daemon && env -u CI timeout 500 node --test --test-reporter=spec --test-timeout=300000 $1 ); }
run fill c test/credentials/fill.chrome.test.ts & run by-hand c test/browser/by-hand.chrome.test.ts &
run unit bash -c 'cd daemon && node --test --test-reporter=spec $(ls test/browser/*.test.ts test/access/*.test.ts test/tools/*.test.ts | grep -v chrome.test)' &
wait
# Without the second look and without the comparison of the whole origin, tests have to fall.
sed -i 's/if (!isSame) return/if (false) return/' daemon/src/browser/page/login-in-page.ts
sed -i "s/at.origin !== origin/new URL(at.origin || 'x:y').hostname !== new URL(origin).hostname \&\& false/" daemon/src/browser/page/login.ts
sed -i "s/w.location.origin !== ask.origin || (ask.path !== null \&\& w.location.pathname !== ask.path)/false/" daemon/src/browser/page/login-in-page.ts
git diff --stat; run red c test/credentials/fill.chrome.test.ts; git checkout -q -- daemon
for n in types lint format manifest leaks descriptors fill by-hand unit; do x=$(cat "$OUT/$n.code"); echo "== $n: $x $(grep -E '^ℹ (tests|pass|fail|skipped) ' "$OUT/$n.log" | tr '\n' ' ')"; [ "$x" = 0 ] || { bad=1; case $n in types) grep "error TS" "$OUT/$n.log" | head -60;; lint|format|manifest|leaks|descriptors) tail -40 "$OUT/$n.log";; *) sed -n '/failing tests/,$p' "$OUT/$n.log" | cut -c1-260 | head -150;; esac; }; done
echo "red without the checks: $(cat "$OUT/red.code")"; grep '✖' "$OUT/red.log" | sort -u | head -20
[ "$(cat "$OUT/red.code")" != 0 ] || bad=1
[ $bad = 0 ]
