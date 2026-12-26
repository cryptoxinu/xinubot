set +e
fails=0
(pnpm -r --no-bail typecheck > $OUT/types.log 2>&1; echo $? > /tmp/types.rc) &
(node --max-old-space-size=6144 node_modules/eslint/bin/eslint.js daemon/src/{documents,tools,connections,access,engine,policy,runtime,tasks,gateway} daemon/src/errors.ts daemon/test/{documents,support,kept,connections,tools,engine,policy,tasks,isolation/support} evals/src/tasks > $OUT/lint.log 2>&1; echo $? > /tmp/lint.rc) &
wait
(cd daemon; node --test --test-timeout=900000 test/kept/kept.test.ts > $OUT/kept.log 2>&1; echo $? > /tmp/kept.rc) &
(cd daemon; node --test --test-timeout=240000 test/documents/online*.test.ts test/connections/files/*.test.ts test/documents/{tools,edit*}.test.ts test/engine/*.test.ts test/policy/*.test.ts test/find/daemon.test.ts test/vault/documents.test.ts test/connections/*.test.ts test/mcp/remote.test.ts test/tools/outcome.test.ts test/access/*.test.ts > $OUT/own.log 2>&1; echo $? > /tmp/own.rc) &
wait
(cd evals; node --test --test-timeout=400000 test/tasks/{shared-sheet,documents,frame}.test.ts test/tasks/browser-tasks.chrome.test.ts > $OUT/evals.log 2>&1; echo $? > /tmp/evals.rc) &
(node tools/src/manifest-check.ts > $OUT/manifest.log 2>&1; echo $? > /tmp/manifest.rc; pnpm codegen:check > $OUT/codegen.log 2>&1; echo $? > /tmp/codegen.rc) &
wait
git diff --stat | tail -3
for n in types lint own kept evals manifest codegen; do rc=$(cat /tmp/$n.rc); echo "$n: $rc"; [ "$rc" = 0 ] || fails=1; done
for n in own kept evals; do echo "== $n"; grep -E '^\s*(✖|ℹ (tests|pass|fail|skipped|duration))' $OUT/$n.log | sort -u; done
grep -E 'error TS' $OUT/types.log | sort -u | head -60; grep -E 'error|/(daemon|evals)/' $OUT/lint.log | head -60; head -20 $OUT/manifest.log; tail -5 $OUT/codegen.log
grep -hoE '(sheet|doc): [0-9]+ tokens|tokens of the tool and of the answer: [0-9, ]+' $OUT/own.log
node_modules/.bin/prettier --check 'daemon/{src,test}/{documents,connections,support,kept,tools,engine,policy,access,runtime,tasks,gateway}/**/*.ts' docs/plan/CHANGES.md docs/plan/07-contracts.md docs/plan/lanes/L03-run-engine.md docs/plan/lanes/L45-workbooks-and-documents.md 'evals/src/tasks/*.ts' > $OUT/format.log 2>&1 || { fails=1; grep warn $OUT/format.log; }
for n in own kept evals; do awk '/failing tests/{p=1} p' $OUT/$n.log | cut -c1-900 | head -200; done
echo "== red proof: nobody hands the wait on"
(cd daemon; node -e "const f=require('fs'),p='src/connections/files/drives.ts',s=f.readFileSync(p,'utf8'),n=s.replace('tells === undefined ? undefined : hears','undefined');if(n===s)process.exit(3);f.writeFileSync(p,n)" && ! node --test --test-timeout=240000 --test-name-pattern='online.waits' test/documents/online-moment.test.ts > $OUT/red.log 2>&1); rc=$?
git checkout -q -- daemon/src/connections/files/drives.ts
[ $rc = 0 ] && echo "red as it should be" || { echo "NOT RED"; fails=1; }
grep -E 'AssertionError|ERR_|^\+|^-' $OUT/red.log | head -12
exit $fails
