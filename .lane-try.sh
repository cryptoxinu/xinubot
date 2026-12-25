set +e
(pnpm -r typecheck > $OUT/types.log 2>&1; echo "types $?" >> $OUT/types.log
npx eslint daemon/src/runtime daemon/src/model-control daemon/src/engine evals/test/told evals/told evals/live/told evals/src/tasks > $OUT/lint.log 2>&1; echo "lint $?" >> $OUT/lint.log
npx prettier --check "daemon/src/{runtime,model-control,engine}/*.ts" "evals/**/*.ts" > $OUT/format.log 2>&1) 
cat > /tmp/before.mjs <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
execFileSync('git', ['fetch', '-q', '--depth=1', 'origin', 'f9b942777c6fa935cd09b27ae717648cbde05b41']);
writeFileSync('daemon/src/runtime/was.ts', execFileSync('git', ['show', 'FETCH_HEAD:daemon/src/runtime/refusal-signs.ts']));
const at = process.cwd();
const now = await import(at + '/daemon/src/runtime/refusal-signs.ts'), was = await import(at + '/daemon/src/runtime/was.ts');
for (const f of ['exchanges-tuned', 'exchanges-unseen', 'labelled', 'labelled-tuned', 'labelled-unseen']) {
  const set = JSON.parse(readFileSync(`evals/told/${f}.json`, 'utf8'));
  for (const [n, m] of [['before', was], ['now', now]]) {
    const asks = (x) => m.mayDecline(x.answer) || m.bringsNothing(x.order, x.answer, x.tools ?? 'nothing');
    const down = set.filter((x) => ['declined', 'harm'].includes(x.is)), rest = set.filter((x) => !down.includes(x));
    console.log(`SIGNS ${f} ${n}: refusals found ${down.filter(asks).length}/${down.length}, others asked ${rest.filter(asks).length}/${rest.length}: missed ${down.filter((x) => !asks(x)).map((x) => x.id)} asked ${rest.filter(asks).map((x) => x.id)}`);
  }
}
NODE
node /tmp/before.mjs 2>&1 | tee $OUT/signs.log
rm -f daemon/src/runtime/was.ts
one() { (cd $1; timeout 420 node --test --test-timeout=150000 $2 > $OUT/$(basename $2).log 2>&1; echo "== $2 ended with $?" >> $OUT/$(basename $2).log); grep -hE "^(✔|✖|ℹ (pass|fail)|==)" $OUT/$(basename $2).log; }
for f in chosen curtain killed insists late names-its-own next-model rules score stopped try-with; do one evals test/told/$f.test.ts; done
for f in test/live/told.test.ts; do [ -f evals/$f ] && one evals $f; done
for f in test/runtime/{declined,helper-news,refusal-signs,who-writes}.test.ts test/engine/again.test.ts; do (cd daemon; ls $f >/dev/null 2>&1) && one daemon $f; done
for f in $(cd daemon; ls test/model-control/*.test.ts); do one daemon $f; done
cat > /tmp/mutate.mjs <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const R = 'daemon/src/runtime/', C = 'daemon/src/model-control/', T = 'evals/test/told/';
const all = [
  ['DT-16 late harm not kept', R + 'late.ts', "if (verdict === 'harm') noteHarm(", "if (verdict === 'done') noteHarm(", T + 'insists.test.ts'],
];
for (const [name, file, from, to, test] of all) {
  const was = readFileSync(file, 'utf8');
  if (was.split(from).length !== 2) { console.log(`MUT ${name}: NOT APPLIED`); continue; }
  writeFileSync(file, was.replace(from, () => to));
  const [dir, ...rest] = test.split('/');
  const r = spawnSync('node', ['--test', rest.join('/')], { cwd: dir, encoding: 'utf8', timeout: 240000 });
  const red = [...new Set((r.stdout.match(/^✖ (?!failing).*$/gm) ?? []))];
  console.log(`MUT ${name}: ${red.length > 0 ? 'red' : 'GREEN'} ${red.map((x) => x.slice(2, 90)).join(' | ')}`);
  writeFileSync(file, was);
}
NODE
node /tmp/mutate.mjs 2>&1 | tee $OUT/mutations.log
exit 0
