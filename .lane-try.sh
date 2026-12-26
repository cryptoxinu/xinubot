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
set +e; mkdir -p "$OUT"
cat > daemon/test/browser/probe.test.ts <<'EOT'
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { macBrowserSystem } from '../../src/browser/chrome/system.ts';
import { browserLab } from '../support/browser-lab.ts';
import { Ends } from '../support/chrome-lab.ts';
import { page } from '../support/fixture-web.ts';
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const SHOP = 'https://shop.example.com';
describe('probe', () => {
  let x: any; const ends = new Ends();
  after(() => ends.run());
  before(async () => { x = await browserLab(ends, { ads: ['a.example.net'] }); x.web.set('/', { body: page('Shop', 'Open') }); });
  test('probe', { timeout: 900000 }, async () => {
    const running = async () => (await Promise.all(['work', '.check-0', '.check-1'].map((k) => macBrowserSystem.processesOf(join(x.p.f.dir.root, 'profiles', k))))).flat();
    const from = Date.now(); let n = 0; let bad = 0; const how = new Map<string, number>(); let most = 0;
    while (Date.now() - from < 800000 && bad < 2) {
      n++; const ms = Math.floor(Math.random() * 1400);
      let step = 'close';
      const one = (async () => {
        await x.browser.running.close();
        step = 'take'; const o = await x.browser.take({ runId: null, space: 'work', as: 'public' }, { wait: true });
        const opening = x.browser.visit(o, `${SHOP}/`).then(() => 'open', (e: any) => `ended: ${String(e?.message).slice(0, 60)}`);
        step = 'process'; while ((await running()).length === 0) await wait(5);
        await wait(ms); step = 'pause'; const at = Date.now(); await x.browser.pause(); most = Math.max(most, Date.now() - at);
        step = 'opening'; const h = await opening; how.set(h, (how.get(h) ?? 0) + 1); step = 'done';
      })().catch(async (e) => { bad++; console.log(`HANG #${n} threw in ${step}: ${e}`); await wait(1000); });
      const r = await Promise.race([one.then(() => 'ok'), wait(20000).then(() => 'hang')]);
      if (r === 'hang') { bad++; const s = [...((globalThis as any).__at ?? [])].map((k: any) => `${k.n}(${Date.now() - k.at})`); console.log(`HANG #${n} ms=${ms} in ${step}; at: ${s.join(' ')}; tabs ${x.browser.tabs.all.length}`); (globalThis as any).__at?.clear(); }
    }
    console.log(`PROBE rounds ${n}, hung ${bad}, longest pause ${most} ms, ${JSON.stringify([...how])}`);
    assert.equal(bad, 0);
  });
});
EOT
for i in 1 2 3; do ( cd daemon && env -u CI timeout 1000 node --test --test-reporter=spec --test-timeout=950000 test/browser/probe.test.ts > "$OUT/p$i.log" 2>&1 ) & done; wait
grep -hE "HANG|PROBE|threw|Error" "$OUT"/p*.log | sort | uniq -c | cut -c1-700 | head -60
! grep -qE "HANG" "$OUT"/p*.log
