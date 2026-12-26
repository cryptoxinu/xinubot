set +e
bad=0
pnpm typecheck > "$OUT/types.txt" 2>&1 & T=$!
pnpm lint > "$OUT/lint.txt" 2>&1 & L=$!
wait $T && echo "types ok" || { echo "types RED"; tail -40 "$OUT/types.txt"; bad=1; }
wait $L && echo "lint ok" || { echo "lint RED"; tail -40 "$OUT/lint.txt"; bad=1; }
pnpm check:workflows > "$OUT/workflows.txt" 2>&1 && echo "check:workflows ok" || { echo "check:workflows RED"; tail -20 "$OUT/workflows.txt"; bad=1; }
swift --version 2>&1 | head -1
S=$(grep -rlE "runs (on GitHub's Mac|by hand|in prove)" apps --include=*.swift)
swift format lint --strict $S > "$OUT/swift-format.txt" 2>&1 && echo "swift format ok ($(echo $S | wc -w) files)" || { echo "swift format RED"; head -30 "$OUT/swift-format.txt"; bad=1; }
mkdir -p "$RUNNER_TEMP/traits/Tests/TTests"; cat > "$RUNNER_TEMP/traits/Package.swift" <<'P'
// swift-tools-version:6.0
import PackageDescription
let package = Package(name: "T", targets: [.testTarget(name: "TTests")])
P
cat > "$RUNNER_TEMP/traits/Tests/TTests/T.swift" <<'P'
import Testing
let on = false
@MainActor @Suite("a", .enabled(if: on, "why; runs on GitHub's Mac"), .serialized, .timeLimit(.minutes(3))) struct A { @Test func x() {} }
struct B {
  @Test(.enabled(if: on, "why; runs on GitHub's Mac")) func y() {}
  @Test("z", .disabled(if: !on, "why; runs by hand: it")) func z() {}
  @Test(.enabled(if: on, "why; runs on GitHub's Mac"), arguments: ["p", "q"]) func w(s: String) {}
}
P
(cd "$RUNNER_TEMP/traits" && env -u DEVELOPER_DIR -u SDKROOT swift test > "$OUT/traits.txt" 2>&1); [ $? = 0 ] && echo "the traits take a reason" || { echo "traits RED"; tail -20 "$OUT/traits.txt"; bad=1; }
grep -E "skipped" "$OUT/traits.txt" | head -5
files=$(git grep -lE "ON_MAC|noChrome|onMac|byCommand|notYet|NO_LANE_FILE|\bmac\b, " -- 'daemon/test/**/*.test.ts' 'evals/test/**/*.test.ts' 'tools/test/**/*.test.ts' 'cli/test/**/*.test.ts' 'relay/test/**/*.test.ts' | grep -vE "test/kept|-long/|test/update/")
files="$files tools/test/runner/runner.test.ts evals/test/tasks/learnt.test.ts evals/test/tasks/frame.test.ts evals/test/tasks/mail.test.ts evals/test/runner/results.test.ts"
cat > "$RUNNER_TEMP/some.ts" <<P
import { ROOT } from '$PWD/tools/src/lib.ts';
import { runTests } from '$PWD/tools/src/run-tests.ts';
process.exitCode = runTests(ROOT, [...new Set(process.argv.slice(2))]);
P
echo "files: $(echo $files | wc -w)"
node "$RUNNER_TEMP/some.ts" $files > "$OUT/near.txt" 2>&1; e=$?
grep -E "^ℹ (tests|pass|fail|cancelled|skipped)|^✖|nobody says|^[a-z]+/test/.*\"" "$OUT/near.txt" | sort | uniq -c | head -60
[ $e = 0 ] && echo "near ok" || { echo "near RED"; grep -A25 "failing tests" "$OUT/near.txt" | head -120; bad=1; }
grep "﹣" "$OUT/near.txt" | sed -E 's/.* # //' | sort | uniq -c | sort -nr | cut -c1-260
echo "without a reason: $(grep "﹣" "$OUT/near.txt" | grep -c '# SKIP')"
sh relay/test/family.sh > "$OUT/family.txt" 2>&1; e=$?; grep -E "^ℹ (pass|fail|skipped)" "$OUT/family.txt"; [ $e = 0 ] && echo "family.sh ok" || { echo "family.sh RED"; tail -30 "$OUT/family.txt"; bad=1; }
pnpm evals --suite composition > "$OUT/composition.txt" 2>&1; e=$?; grep -E "journey.S6|SKIPPED|left out|FAILED" "$OUT/composition.txt" | head; [ $e = 0 ] && echo "composition ok" || { echo "composition RED"; tail -30 "$OUT/composition.txt"; bad=1; }
# What the first time of K46 costs.
cp evals/src/tasks/learnt.ts "$RUNNER_TEMP/learnt.ts"
sed -i 's/\.\.\.budgetFailures(K46, o\.first)/...(process.stderr.write(`K46FIRST ${JSON.stringify({ steps: o.first.steps, costMicro: o.first.costMicro, second: [o.steps, o.costMicro] })}\\n`), budgetFailures(K46, o.first))/' evals/src/tasks/learnt.ts
cmp -s evals/src/tasks/learnt.ts "$RUNNER_TEMP/learnt.ts" && { echo "K46 not patched"; bad=1; }
timeout 400 node --test --test-name-pattern='tasks.k46' evals/test/tasks/learnt.test.ts > "$OUT/k46.txt" 2>&1; grep -o "K46FIRST.*" "$OUT/k46.txt" | sort | uniq -c
cp "$RUNNER_TEMP/learnt.ts" evals/src/tasks/learnt.ts
# Red proofs: each fault is put in and has to be found.
red() { local what=$1 file=$2 change=$3; shift 3
  cp "$file" "$RUNNER_TEMP/was"; sed -i -E "$change" "$file"
  cmp -s "$file" "$RUNNER_TEMP/was" && { echo "NOT CHANGED $what"; bad=1; return; }
  timeout 400 "$@" > "$OUT/red-$what.txt" 2>&1; local e=$?; cp "$RUNNER_TEMP/was" "$file"
  [ $e != 0 ] && { echo "red as it should be: $what"; grep -E "^✖ [a-z]|nobody says|^[a-z]+/test/.*\"" "$OUT/red-$what.txt" | sort -u | grep -v "failing tests" | head -4 | cut -c1-200; } || { echo "GREEN BUT WRONG: $what"; bad=1; }; }
SK="node --test tools/test/runner/skips.test.ts"
red no-reason daemon/test/support/sandbox-lab.ts "s/&& onMac\('the sandbox is a part of macOS'\)//" node "$RUNNER_TEMP/some.ts" daemon/test/tools/path-guard.test.ts
red not-told tools/src/ran-reporter.ts "s/skip !== undefined\)$/skip === null)/" $SK
red s6-nowhere evals/src/suites.ts "s/, 'evals\/test\/journey-s6\/\*\.chrome\.test\.ts'//" $SK
red no-step .github/workflows/ci.yml "s/run: sh relay\/test\/family\.sh/run: 'true'/" $SK
red swift apps/mac/Packages/HelperCore/Tests/PairingTests.swift "s/isAvailable, \"no Secure Enclave[^\"]*\"/isAvailable/" $SK
red long-unnamed tools/src/skips.ts "/backup-long\/size/d" $SK
red own-place tools/src/skips.ts "s/if \(here\.isMacOfGitHub\)/if (false)/" $SK
red k46-first evals/src/tasks/again.ts "s/costMicro = spent\(\) - run\.since\.spent/costMicro = 1e9 + spent() - run.since.spent/" node --test --test-name-pattern=tasks.k46: evals/test/tasks/learnt.test.ts
git status --short | head
[ $bad = 0 ] && echo "RESULT: GREEN" || echo "RESULT: RED"
exit $bad
