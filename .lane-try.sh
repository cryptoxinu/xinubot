# The new tests on the code as it is, and then without each repair, where the test of that repair has to be red.
cd daemon
bad=0
t() { node --test --test-name-pattern="$2" test/restore/daemon.test.ts > "$OUT/$1.txt" 2>&1; }
t new 'restore\.' || bad=1
sed -i "s/^      return checks !== undefined \&\& .*/      return false;/" src/restore/module.ts
git diff --stat | cat
t without-br30 'first_set' && { bad=1; echo 'error: without-br30 is green'; }
git checkout -q HEAD -- src
sed -i "s/^    return isObject(r) \&\& isCount(r\['epoch'\]) .*/    return r as T | null;/" src/restore/journal.ts
git diff --stat | cat
t without-br35 'report_damaged' && { bad=1; echo 'error: without-br35 is green'; }
for f in new without-br30 without-br35; do echo "== $f"; grep -E "(✔|✖) restore|ℹ (pass|fail)|AssertionError|TypeError|waited in vain" "$OUT/$f.txt" | sort -u || true; done
exit $bad
