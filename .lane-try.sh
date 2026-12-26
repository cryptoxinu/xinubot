set +e
run() { n=$1; shift; timeout ${LONG:-900} "$@" > "$OUT/$n.log" 2>&1; echo "$n $?" >> "$OUT/summary.txt"; }
files() { node --input-type=module -e 'import { runTests } from "./tools/src/run-tests.ts"; process.exitCode = runTests(process.cwd(), process.argv.slice(1));' "$@"; }
export -f files
LONG=1080 run t-engine bash -c 'files $(ls daemon/test/{engine,kept,scheduler,gateway}/*.test.ts)'
grep -hE "error TS|✖|not ok|left files|no test ran|^ℹ (tests|pass|fail|cancelled|skipped)" "$OUT"/*.log | sort | uniq -c | head -70
cat "$OUT/summary.txt"; ! grep -qv " 0\$" "$OUT/summary.txt"
