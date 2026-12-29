#!/bin/bash
# Only GitHub's temporary job token can see the draft here. Nothing from it belongs in a log.
set -euo pipefail
umask 077
[[ $GITHUB_REF_NAME =~ ^mac-v[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 1
[[ $1 =~ ^[0-9]+$ ]] || exit 1
exec >/dev/null 2>&1
gh run download "$1" --name fingerprints --dir "$RUNNER_TEMP/check"
gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" \
  --jq '.[] | [.tag_name,.draft,.name] | @tsv' > "$RUNNER_TEMP/list"
version=${GITHUB_REF_NAME#mac-v}
awk -F '\t' -v tag="$GITHUB_REF_NAME" -v name="Xinu Host $version" '
  $1 == tag { n++; if ($2 == "true" && $3 == name) right++ }
  END { exit !(n == 1 && right == 1) }' "$RUNNER_TEMP/list"
gh release download "$GITHUB_REF_NAME" --dir "$RUNNER_TEMP/out"
cd "$RUNNER_TEMP/out"
LC_ALL=C; export LC_ALL
shasum -a 256 -- * > "$RUNNER_TEMP/seen"
cmp "$RUNNER_TEMP/check/fingerprints" "$RUNNER_TEMP/seen"
