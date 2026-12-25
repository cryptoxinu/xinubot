set +e; set -u
( pnpm --filter @xinu/daemon typecheck > $OUT/types.log 2>&1; echo "types $?" ) &
( npx eslint daemon/src/bots/delegation daemon/test/delegation daemon/src/backup > $OUT/lint.log 2>&1; echo "lint $?" ) &
( pnpm codegen:check > $OUT/codegen.log 2>&1; echo "codegen $?" ) &
wait
cd daemon
one() { node --test test/delegation/$1.test.ts > $OUT/$2$1.log 2>&1; echo "$2$1 $? $(grep -E '^ℹ (pass|fail)' $OUT/$2$1.log | tr '\n' ' ')"; }
for f in order-words ordered kept-back told; do one $f '' & done; wait
for f in week sensitive handoff consult; do one $f '' & done; wait
cd ..; git fetch -q --depth=1 origin b368af3d81aabe1fe81634a86f47ac65ff175781 && git checkout -q FETCH_HEAD -- daemon/src && rm daemon/src/bots/delegation/../../store/migrations/0025_told_facts.sql && cd daemon
echo "== without the repair"
for f in order-words ordered kept-back told; do one $f old- & done; wait
grep -hE '^✖' $OUT/old-*.log | grep -v failing | sort | uniq | cut -c1-170
exit 0
