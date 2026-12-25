# The new test on the code as it is, and then without the repair, where it has to be red.
cd daemon
bad=0
t() { node --test --test-name-pattern="$2" test/restore/daemon.test.ts > "$OUT/$1.txt" 2>&1; }
t new 'restore\.' || bad=1
sed -i "s/ ?? host.store.readTx(reportIn);/;/" src/restore/module.ts
git diff --stat | cat
t without 'report_lost' && { bad=1; echo 'error: without is green'; }
for f in new without; do echo "== $f"; grep -E "(✔|✖) restore|ℹ (pass|fail)|AssertionError|TypeError|waited in vain" "$OUT/$f.txt" | sort -u || true; done
exit $bad
