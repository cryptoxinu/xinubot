bad=''
run() { # folder, name, files
  d=$1; n=$2; shift 2
  (cd $d && node --test "$@") > "$OUT/$n.log" 2>&1 && s=green || s=red
  echo "== $n: $s"; grep -E '^(ℹ |# )(tests|pass|fail)|^not ok|✖' "$OUT/$n.log" | sort -u | head -30 || true
  [ $s = green ]
}
types() { pnpm -r typecheck > "$OUT/types.log" 2>&1 || { grep 'error TS' "$OUT/types.log" | head -40; return 1; }; echo "== types: green"; }
lint() { node_modules/.bin/eslint daemon/src/audit daemon/src/connections daemon/src/gateway daemon/src/ledger daemon/src/link daemon/src/restore daemon/src/update daemon/test/audit daemon/test/connections daemon/test/gateway daemon/test/ledger daemon/test/link daemon/test/restore daemon/test/support daemon/test/update > "$OUT/lint.log" 2>&1 || { tail -60 "$OUT/lint.log"; return 1; }; echo "== lint: green"; }
types & a=$!
lint & b=$!
{ run proto proto $(cd proto && git ls-files test | grep '\.test\.ts$'); } & c=$!
{ run tools plan $(cd tools && git ls-files test | grep 'plan.*\.test\.ts$'); } & e=$!
wait $a || bad="$bad types"; wait $b || bad="$bad lint"; wait $c || bad="$bad proto"; wait $e || bad="$bad plan"
# Alone, as these start real daemons and have deadlines.
run daemon daemon $(cd daemon && git ls-files test/audit test/connections test/gateway test/ledger test/link test/restore test/update test/runtime/claude-plan/billing.test.ts | grep '\.test\.ts$') || bad="$bad daemon"
echo "bad:$bad"; [ -z "$bad" ]
