set +e
run() { n=$1; shift; timeout ${LONG:-900} "$@" > "$OUT/$n.log" 2>&1; echo "$n $?" >> "$OUT/summary.txt"; }
files() { node --input-type=module -e 'import { runTests } from "./tools/src/run-tests.ts"; process.exitCode = runTests(process.cwd(), process.argv.slice(1));' "$@"; }
export -f files
LONG=1080 run t-runtime node tools/src/run-tests.ts --package daemon --area runtime
# Without the digests the test of OWN-9 has to fail.
sed -i "s/digest('plan.email', email)/email/; s/digest('plan.organization', organization)/organization/" daemon/src/runtime/claude-plan/billing.ts
git diff --stat | cat
timeout 200 node --test --test-timeout=60000 --test-force-exit daemon/test/runtime/claude-plan/billing.test.ts > "$OUT/without.txt" 2>&1; echo '== without the digests'; grep -E '^ *✖' "$OUT/without.txt" | sort -u
grep -hE "error TS|✖|not ok|left files|no test ran|^ℹ (tests|pass|fail|cancelled|skipped)" "$OUT"/*.log | sort | uniq -c | head -70
cat "$OUT/summary.txt"; ! grep -qv " 0\$" "$OUT/summary.txt"
