set +e; mkdir -p "$OUT"; bad=0
part() { ( cd daemon && timeout 1300 node --test --test-reporter=spec $(find $2 -name "*.test.ts" | grep -v chrome.test) ) > "$OUT/$1.log" 2>&1; echo $? > "$OUT/$1.code"; }
part one "test/store test/backup test/engine test/model-control" & part two "test/gateway test/scheduler test/bots" & part three "test/connections test/tools test/house test/policy" &
wait
part kept "test/kept test/retention test/memory/purge.test.ts" & part vault "test/vault test/isolation" &
wait
for n in one two three kept vault; do x=$(cat "$OUT/$n.code"); echo "== $n: $x $(grep -E '^ℹ (tests|pass|fail|skipped) ' "$OUT/$n.log" | tr '\n' ' ')"; [ "$x" = 0 ] || { bad=1; sed -n '/failing tests/,$p' "$OUT/$n.log" | cut -c1-260 | head -150; }; done
[ $bad = 0 ]
