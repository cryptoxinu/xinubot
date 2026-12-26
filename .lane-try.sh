set +e
step() { local n=$1; shift; "$@" > $OUT/$n.txt 2>&1; echo "$n $?" >> $OUT/ends.txt; }
(step types pnpm --filter @xinu/daemon typecheck) & (step evals_types pnpm --filter @xinu/evals typecheck) &
(step lint pnpm exec eslint daemon/src/store daemon/src/documents daemon/src/tools/files daemon/test/delegation daemon/test/support) & wait
step format pnpm exec prettier --check "daemon/{src,test}/{store,documents,tools/files,delegation,support}/**/*.ts"
step gen pnpm codegen:check
step manifest node tools/src/manifest-check.ts
step guest bash -c 'cd daemon && node --test test/delegation/*.test.ts'
step files bash -c 'cd daemon && node --test test/store/*.test.ts test/tools/*.test.ts test/bots/*.test.ts'
for a in find memory documents pictures; do step $a pnpm test:area $a; done
cat $OUT/ends.txt
for f in guest files find memory documents pictures; do echo "$f: $(grep -E '^ℹ (tests|pass|fail|skipped) ' $OUT/$f.txt | tr '\n' ' ')"; grep -E '^\s*✖' $OUT/$f.txt | sort -u | head -12 | cut -c1-200; done
for f in types evals_types lint format gen manifest; do tail -12 $OUT/$f.txt; done
! grep -qv ' 0$' $OUT/ends.txt
