set +e
bad=0
(cd daemon && npx tsc --noEmit > $OUT/types.log 2>&1 || touch $OUT/bad) &
(npx eslint daemon/src/documents daemon/src/tools/sheet daemon/test/documents > $OUT/lint.log 2>&1 || touch $OUT/bad) &
npx prettier --check "daemon/src/documents/**/*.ts" "daemon/test/documents/**/*.ts" | tail -3
echo "== tests"
cd daemon
node --test test/documents/*.test.ts > $OUT/tests.log 2>&1 || bad=1
grep -E "^(✖|ℹ (tests|pass|fail))" $OUT/tests.log
echo "== fresh seeds"
for s in 1 2 3; do
  RANDOM_TABLES=2500 RANDOM_FROM=$((s*70000)) node --test test/documents/lists.test.ts > $OUT/lists-$s.log 2>&1 &
done
RANDOM_TABLES=2500 RANDOM_FROM=410000 node --test test/documents/fits.test.ts > $OUT/fits.log 2>&1 &
wait
RANDOM_TABLES=3000 RANDOM_FROM=520000 node --test test/documents/random.test.ts > $OUT/random.log 2>&1
cat $OUT/types.log $OUT/lint.log; [ -e $OUT/bad ] && bad=1
grep -E "^✖" $OUT/lists-*.log $OUT/fits.log $OUT/random.log | sort -u
echo "== speed, old and new in turn"
mkdir -p .old && git fetch -q --depth 1 origin 9affc5dd395232ad5b389104073ce5300bbc7797 2>/dev/null
git archive FETCH_HEAD src | tar -x -C .old
cat > .old/bench.ts <<'TS'
const [, , root, kind] = process.argv;
const { oneSheet } = await import('../test/fixtures/workbooks/book.ts');
const { open } = await import(`${root}/documents/parse.ts`);
const { runQuery } = await import(`${root}/documents/query/run.ts`);
const C = ['Rome', 'Bonn', 'Oslo', 'Turin', 'Ghent'];
const bytes = oneSheet([['Date', 'City', 'Customer', 'Amount', 'Count', 'Note'],
  ...Array.from({ length: 100_000 }, (_, i) => [{ v: 45_000 + (i % 700), z: 'yyyy-mm-dd' }, C[i % 5] ?? '', `Customer ${i % 9_973}`,
    { v: ((i * 7_919) % 100_000) / 100, z: '#,##0.00 "€"' }, i % 13, i % 3 === 0 ? 'paid' : null])]);
const from = process.cpuUsage();
const opened = await open(bytes, 'a.xlsx', { today: '2026-12-24' });
await runQuery(opened.book, 'x', { table: 'Data!A1:F100001', ...(kind === 'keep' ? { totals: 'keep' } : {}), groupBy: ['City', 'Date.year'],
  measures: [{ fn: 'sum', column: 'Amount', as: 'sum' }, { fn: 'avg', column: 'Amount', as: 'mean' }] });
const u = process.cpuUsage(from);
console.log(kind, root.includes('old') ? 'old' : 'new', Math.round((u.user + u.system) / 1000));
TS
for i in 1 2 3 4; do for k in keep plain; do node .old/bench.ts "$PWD/.old/src" $k; node .old/bench.ts "$PWD/src" $k; done; done | sort | tee $OUT/speed.log
exit $bad
