NEAR='daemon/test/access/*.test.ts daemon/test/memory/purge.test.ts daemon/test/ledger/content-tables.test.ts "daemon/test/kept/*.test.ts" daemon/test/store/migrate.test.ts daemon/test/gateway/{permissions,private,named,under-question,disowned}.test.ts daemon/test/vault/withdraw-*.test.ts daemon/test/backup/{set,daemon}.test.ts'
set +e
T=daemon/test/views
s() { echo "$1 $2" >> "$OUT/sum.txt"; }
(pnpm codegen:check > "$OUT/codegen.txt" 2>&1; s codegen $?
 pnpm -r --no-bail typecheck > "$OUT/types.txt" 2>&1; s types $?
 node tools/check-seams.ts > "$OUT/seams.txt" 2>&1; s seams $?
 pnpm check:manifest > "$OUT/manifest.txt" 2>&1; s manifest $?
 pnpm check:leaks > "$OUT/leaks.txt" 2>&1; s leaks $?) &
(node_modules/.bin/eslint daemon/src/views daemon/test/views daemon/src/tools daemon/src/documents daemon/src/memory/purge daemon/src/vault daemon/src/gateway daemon/test/kept daemon/test/memory/purge.test.ts tools/src > "$OUT/eslint.txt" 2>&1; s eslint $?
 node_modules/.bin/prettier --check "daemon/src/**/*.ts" "daemon/test/views/*.ts" "daemon/test/kept/**/*.ts" "tools/src/*.ts" docs/plan/07-contracts.md docs/plan/08-rulings.md docs/plan/CHANGES.md > "$OUT/prettier.txt" 2>&1; s prettier $?) &
(node --test --test-timeout=180000 "$T/*.test.ts" > "$OUT/tests.txt" 2>&1; s views $?) &
wait
NEAR="$NEAR"
eval "node --test --test-timeout=300000 --test-concurrency=3 $NEAR" > "$OUT/near.txt" 2>&1; s near $?
node --test --test-timeout=300000 "proto/test/**/*.test.ts" > "$OUT/proto.txt" 2>&1; s proto $?
K=daemon/src/views
red() { # name, tests, file, what stands there, what takes its place
  python3 - "$3" "$4" "$5" <<'P' && node --test --test-timeout=180000 $2 > "$OUT/red-$1.txt" 2>&1
import sys
p,a,b=sys.argv[1:]
s=open(p).read()
assert s.count(a)==1,(p,a,s.count(a))
open(p,'w').write(s.replace(a,b))
P
  echo "without $1: red is right $?" >> "$OUT/red.txt"; git checkout -q -- "$3"
}
red outside $T/keep.test.ts $K/learn.ts "if (view.untrusted) return;" ""
red device $T/routes.test.ts $K/kept-routes.ts ".filter((v) => sees.thread(v.threadId))" ""
red nearest $T/keep.test.ts $K/help.ts "n > 0 || !isOwn" "n >= 0 || !isOwn"
cat "$OUT/sum.txt" "$OUT/red.txt"; grep "error TS" "$OUT/types.txt" | sort -u | head -40; grep -hE "^ℹ (tests|pass|fail) " "$OUT/tests.txt" "$OUT/near.txt" "$OUT/proto.txt"; grep -h "✖" "$OUT/tests.txt" "$OUT/near.txt" "$OUT/proto.txt" | sort -u | head -50; tail -40 "$OUT/eslint.txt"; for f in prettier codegen seams manifest leaks; do tail -8 "$OUT/$f.txt"; done; for f in "$OUT"/red-*.txt; do echo "$f"; sed -n '/failing tests/,$p' "$f" | grep "✖" | head -6; done
grep -q ' [1-9][0-9]*$' "$OUT/sum.txt" && exit 1
exit 0
