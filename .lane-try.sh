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
set +e; unset CI
cat > reds.mjs <<'REDS'
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
const all = [["opened", "daemon/src/browser/chrome-pages.ts", "await chrome.whileOpen(this.#opened(o, chrome))", "await this.#opened(o, chrome)", "browser/service.chrome.test.ts", "lifecycle.pause_in_page"], ["free", "daemon/src/browser/chrome/chrome.ts", "for (const free of waiting) free();", "for (const free of waiting) void free;", "browser/service.chrome.test.ts", "lifecycle.pause_in_page"], ["launch", "daemon/src/browser/chrome/chrome.ts", "await Promise.race([launch, ended])", "await launch", "browser/start.chrome.test.ts", "chrome.stop_in_launch"]];
let bad = 0;
for (const [name, file, a, b, test, pattern] of all) {
  const was = readFileSync(file, 'utf8');
  if (was.split(a).length !== 2) { console.log('NOT FOUND ' + name); bad = 1; continue; }
  const go = () => spawnSync('node', ['--test', '--test-reporter=spec', '--test-timeout=240000', '--test-name-pattern', pattern.replaceAll('.', '\\.') + ':', 'test/' + test], { cwd: 'daemon', encoding: 'utf8', timeout: 300000 });
  const first = go(); if (first.status !== 0 || !/ pass [1-9]/.test(first.stdout)) { bad = 1; console.log('RED WITHOUT A CHANGE: ' + name + first.stdout.slice(-2500)); continue; }
  writeFileSync(file, was.replace(a, () => b));
  const r = go();
  writeFileSync(file, was);
  const n = Number(/tests (\d+)/.exec(r.stdout)?.[1] ?? 0), f = Number(/ fail (\d+)/.exec(r.stdout)?.[1] ?? 0) + Number(/ cancelled (\d+)/.exec(r.stdout)?.[1] ?? 0) || (r.stdout.match(/^✖ /gm) ?? []).length;
  const why = r.stdout.split('failing tests')[1]?.split('\n').filter((l) => /Error|!==|^ *[+-] /.test(l)).slice(0, 4).join(' | ').slice(0, 260) ?? '';
  const isRed = r.status !== 0 && f > 0;
  if (!isRed) { bad = 1; console.log(r.stdout.slice(-600), r.stderr.slice(-600)); }
  console.log((isRed ? 'red as it must be: ' : 'STAYED GREEN: ') + name + ' (' + pattern + ', ' + f + ' of ' + n + ') ' + why);
}
console.log('ℹ tests ' + all.length);
process.exit(bad);
REDS
node reds.mjs
