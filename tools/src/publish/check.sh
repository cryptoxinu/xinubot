#!/usr/bin/env bash
# check.sh <folder> [part of the tests, such as 1/4]: checks the clean edition as a repository of its own with one commit.
# Without a part it runs everything but the tests. Every check runs, also after one that failed; the exit code says it all.
set -uo pipefail
cd "$1" || exit 2
bad=()
run() { echo "== $*"; "$@" || bad+=("$*"); }
pnpm install --frozen-lockfile || exit 2
pnpm exec prettier --log-level warn --write '**/*.{ts,js}' || exit 2
node proto/src/codegen.ts || exit 2
git init --quiet --initial-branch=main
git config user.name 'Xinu Bot'
git config user.email 'publish@users.noreply.github.com'
git add --all && git commit --quiet -m 'feat: Xinu Bot' || exit 2
if [ $# -gt 1 ]; then
  run pnpm test --part "$2"
else
  run pnpm lint
  run pnpm typecheck
  run pnpm codegen:check
  run pnpm build
  for check in licences secrets leaks workflows seams parity descriptors released guide vulns; do run pnpm "check:$check"; done
  run pnpm evals:log-check
  run git diff --exit-code --stat
fi
[ ${#bad[@]} -eq 0 ] || { printf 'FAILED: %s\n' "${bad[@]}"; exit 1; }
