set +e
run() { n=$1; shift; timeout ${LONG:-900} "$@" > "$OUT/$n.log" 2>&1; echo "$n $?" >> "$OUT/summary.txt"; }
files() { node --input-type=module -e 'import { runTests } from "./tools/src/run-tests.ts"; process.exitCode = runTests(process.cwd(), process.argv.slice(1));' "$@"; }
export -f files
( run types pnpm -r typecheck; for g in seams parity descriptors licences leaks secrets workflows manifest released; do run $g pnpm -s check:$g; done; run codegen pnpm -s codegen:check ) &
run lint pnpm -s lint &
wait
LONG=1000 run t-parts bash -c 'files $(ls daemon/test/{models,model-control,connections,backup}/*.test.ts daemon/test/tools/sandbox*.test.ts)'
run t-tools node tools/src/run-tests.ts --package tools
grep -hE "error TS|✖|not ok|left files|no test ran|^ℹ (tests|pass|fail|cancelled|skipped)" "$OUT"/*.log | sort | uniq -c | head -70
cat "$OUT/summary.txt"; ! grep -qv " 0\$" "$OUT/summary.txt"
