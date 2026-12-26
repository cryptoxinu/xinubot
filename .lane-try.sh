set +e
echo "== made first"; pnpm codegen 2>&1 | tail -1; pnpm manifest:write 2>&1 | tail -1; git add -A proto apps daemon/src/access; git diff --cached --stat | tail -6; git diff --cached --binary > "$OUT/made.patch"
echo "== typecheck"; pnpm typecheck 2>&1 | grep -E "error|Failed" | head -40
for c in codegen:check check:descriptors check:released check:seams check:leaks check:parity check:manifest; do pnpm $c > "$OUT/${c/:/-}.txt" 2>&1; r=$?; echo "== $c $r"; [ $r = 0 ] || tail -25 "$OUT/${c/:/-}.txt"; done
cd daemon
node --test --test-reporter=spec $(ls test/house/*.test.ts test/connections/*.test.ts test/access/*.test.ts test/store/by-number.test.ts) > "$OUT/tests.txt" 2>&1
echo "== tests $?"; sed -n '/failing tests/,$p' "$OUT/tests.txt" | cut -c1-300 | head -200; grep -E "^ℹ (tests|pass|fail|skipped)" "$OUT/tests.txt"
exit 0
