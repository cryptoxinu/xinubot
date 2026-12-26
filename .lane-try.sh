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
set +e; r=0
B=593721eb6dea9af922c2484cfddb197645036e38
cat > /tmp/sweep.py <<'E'
p='test/browser/service.chrome.test.ts'
s=open(p).read()
a=s.index("  test('lifecycle.pause_in_start")
b=s.index("  test('governor.churn")
s=s[:a]+"""  test('lifecycle.pause_in_start: sweep', async () => {
    const within = async <T>(what: string, work: Promise<T>): Promise<T | 'HANG'> => {
      let timer: NodeJS.Timeout | undefined;
      const r = await Promise.race([work, new Promise<'HANG'>((ok) => { timer = setTimeout(() => ok('HANG'), 45_000); })]);
      clearTimeout(timer);
      if (r === 'HANG') console.error('DIAG HANG in', what);
      return r;
    };
    const seen: Record<string, number> = {};
    for (let n = 0; n < 60; n++) {
      const ms = 250 + (n % 30) * 20;
      await within(`${ms} close`, x.browser.running.close());
      const o = await own('work');
      const from = Date.now();
      const opening = x.browser.visit(o, `${SHOP}/`).then(() => 'open', (e: unknown) => 'ended ' + String(e).slice(0, 90));
      let turns = 0;
      while ((await running()).length === 0 && turns++ < 1000) await new Promise((ok) => setTimeout(ok, 5));
      if (turns >= 1000) console.error('DIAG NEVER', ms);
      await new Promise((ok) => setTimeout(ok, ms));
      const p = await within(`${ms} pause`, x.browser.pause().then(() => 'ok', (e: unknown) => 'no ' + String(e)));
      const how = await within(`${ms} visit, pause ${p}`, opening);
      const left = (await running()).length;
      if (p !== 'ok' || how === 'HANG' || left > 0) console.error('DIAG', ms, Date.now() - from, p, how, left, x.browser.running.state('work'), x.browser.tabs.all.length);
      if (how === 'HANG' && seen['HANG'] === undefined) console.error('DIAG open', process.getActiveResourcesInfo().join());
      seen[how] = (seen[how] ?? 0) + 1;
      if ((seen['HANG'] ?? 0) > 2) break;
      if (left > 0) break;
    }
    console.error('DIAG SEEN', JSON.stringify(seen, null, 1));
  });
"""+s[b:]
open(p,'w').write(s)
E
go() { python3 /tmp/sweep.py; for i in 1 2; do timeout 420 node --test --test-reporter=spec --test-timeout=400000 --test-name-pattern='pause_in_start|a pause closes|profile.per_space' test/browser/service.chrome.test.ts > $OUT/$1$i.txt 2>&1; echo "== $1$i"; grep -A12 "DIAG" $OUT/$1$i.txt | cut -c1-200 | head -50; done; git checkout -q -- test/browser/service.chrome.test.ts; }
node tools/src/manifest-check.ts --write >/dev/null 2>&1; cd daemon
go mine
git fetch -q --depth 1 origin $B && git checkout -qf FETCH_HEAD; git log -1 --format='now at %h'
go bare
exit 0
