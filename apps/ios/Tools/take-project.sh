#!/bin/bash
# take-project.sh <project.tar>: puts the Xcode project, as the job before this one made it, into its place in the
# checkout. The next steps run scripts of this checkout beside the certificate, so nothing else may come in with it: only
# files and folders of the project and of its settings, no link, and no change of a file of the commit.
set -euo pipefail
cd "$(dirname "$0")/../../.."
refuse() {
  echo "error: $1" >&2
  exit 1
}

names=$(tar -tf "$1")
kinds=$(tar -tvf "$1")
[ -n "$names" ] || refuse 'the project is empty'
while IFS= read -r name; do
  [[ $name =~ ^apps/ios/(XinuPhone\.xcodeproj|Config)(/[A-Za-z0-9_.+-]+)*/?$ && ! $name =~ (^|/)\.\.?(/|$) ]] ||
    refuse 'the project holds a file for another place'
done <<< "$names"
while IFS= read -r line; do
  [[ $line == [d-]* ]] || refuse 'the project holds a link'
done <<< "$kinds"

tar -xf "$1"
git diff --quiet -- apps/ios || refuse 'the project changes a file of the commit'
