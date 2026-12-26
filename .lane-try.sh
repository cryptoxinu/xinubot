set +e
cat > /tmp/reds.mjs <<'EOS'
// node reds.mjs <list.json>: takes out one repair after the other and shows that its test is red without it.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
const all = JSON.parse(readFileSync(process.argv[2], 'utf8'));
let bad = 0;
for (const { name, file, from, to, test, only } of all) {
  const was = readFileSync(file, 'utf8');
  if (was.split(from).length !== 2) { console.log(`NOT FOUND ${name}`); bad += 1; continue; }
  const run = () => spawnSync('node', ['--test', '--test-timeout=120000', '--test-reporter=spec', ...(only ? [`--test-name-pattern=${only}`] : []), ...[test].flat()], { encoding: 'utf8' });
  const before = run();
  // A test that is red anyway proves nothing.
  if (before.status !== 0 || !/ℹ pass [1-9]/.test(before.stdout)) { console.log(`RED ALREADY ${name}\n${before.stdout.slice(-1500)}`); bad += 1; continue; }
  writeFileSync(file, was.replace(from, () => to));
  console.log(execFileSync('git', ['diff', '--stat']).toString().trim());
  const r = run();
  const said = r.stdout + r.stderr;
  const isRed = r.status !== 0 && /ℹ fail [1-9]/.test(said);
  console.log(`${isRed ? 'RED as it should be' : 'STILL GREEN'}: ${name} | ${[...said.matchAll(/^ℹ (?:tests|pass|fail) \d+/gm)].map((m) => m[0].slice(2)).join(', ')}`);
  const first = /failing tests:[\s\S]*?(\w*Error[^\n]*\n?[^\n]*)/.exec(said);
  console.log(`   ${first?.[1]?.replaceAll('\n', ' ').slice(0, 200) ?? said.slice(-300)}`);
  if (!isRed) bad += 1;
  execFileSync('git', ['restore', file]);
}
console.log(`${all.length - bad} of ${all.length} are red without their repair`);
process.exit(bad === 0 ? 0 : 1);

EOS
cat > /tmp/list.json <<'EOS'

EOS
node /tmp/reds.mjs /tmp/list.json > /tmp/redsaid 2>&1; r=$?; cat /tmp/redsaid; grep -q "without their repair" /tmp/redsaid || exit 9; exit $r
