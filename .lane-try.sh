bad=''
(pnpm -r typecheck > "$OUT/types.log" 2>&1) || { bad="$bad types"; grep 'error TS' "$OUT/types.log" | head -40; }
node_modules/.bin/eslint daemon/src/audit daemon/src/connections daemon/src/gateway daemon/src/ledger daemon/src/restore daemon/src/update daemon/test/audit daemon/test/connections daemon/test/gateway daemon/test/ledger daemon/test/restore daemon/test/support daemon/test/update > "$OUT/lint.log" 2>&1 || { bad="$bad lint"; tail -60 "$OUT/lint.log"; }
run() { # folder, name, files
  d=$1; n=$2; shift 2
  (cd $d && node --test "$@") > "$OUT/$n.log" 2>&1 && s=green || s=red
  echo "== $n: $s"; grep -E '^(ℹ |# )(tests|pass|fail)|^not ok|✖' "$OUT/$n.log" | sort -u | head -30 || true
  [ $s = green ]
}
run daemon daemon $(cd daemon && git ls-files test/audit test/connections test/gateway test/ledger test/restore test/update test/runtime/claude-plan/billing.test.ts | grep '\.test\.ts$') || bad="$bad daemon"
run proto proto $(cd proto && git ls-files test | grep '\.test\.ts$') || bad="$bad proto"
run tools plan $(cd tools && git ls-files test | grep 'plan.*\.test\.ts$') || bad="$bad plan"
echo "bad:$bad"; [ -z "$bad" ]
