#!/bin/bash
# take-project.sh <project.tar>: puts the Xcode project, as the job before this one made it, into its place in the
# checkout. The next steps run scripts of this checkout beside the certificate, so nothing else may come in with it: only
# the files that `project.yml` makes, no link, no change of a file of the commit, and nothing in the project that starts a
# program while it is built. `project.yml` has no such step, no flags for a compiler, which can load a plug-in, and only
# packages of this repository. Whoever adds one, or a file, names it here.
set -euo pipefail
cd "$(dirname "$0")/../../.."
refuse() {
  echo "error: $1" >&2
  exit 1
}

# What `project.yml` makes, by its exact name. A file with another one, as of Swift, could be built into the app.
known='^apps/ios/(Config|Config/(Identity\.xcconfig|Xinu(Phone|Notices)(-Info\.plist|\.entitlements))'
known+='|XinuPhone\.xcodeproj(/(project\.pbxproj|project\.xcworkspace(/contents\.xcworkspacedata)?'
known+='|xcshareddata(/xcschemes(/XinuPhone\.xcscheme)?)?))?)/?$'
names=$(tar -tf "$1")
kinds=$(tar -tvf "$1")
[ -n "$names" ] || refuse 'the project is empty'
while IFS= read -r name; do
  [[ $name =~ $known ]] || refuse 'the project holds a file that it does not have'
done <<< "$names"
while IFS= read -r line; do
  # The tar of a Mac lists a hard link as a file, with the place that it leads to behind its name.
  [[ $line == [d-]* && $line != *' link to '* ]] || refuse 'the project holds a link'
  [[ $line == d* || ${line%% *} != *x* ]] || refuse 'the project holds a program'
done <<< "$kinds"

tar -xf "$1"
git diff --quiet || refuse 'the project changes a file of the commit'

# Each file in the one way in which it is made, so that a name stands there as it is read below: the project not as XML, no
# letter behind a backslash or an entity, and no other set of letters.
project=apps/ios/XinuPhone.xcodeproj
otherwise='the project is written in another way'
[ "$(head -n 1 "$project/project.pbxproj")" = '// !$*UTF8*$!' ] || refuse "$otherwise"
! LC_ALL=C grep -rnE '\\($|[^"n])|&#|<!ENTITY' "$project" apps/ios/Config >&2 || refuse "$otherwise"
! LC_ALL=C grep -rn --exclude=project.pbxproj '[Ee]ncoding' "$project" apps/ios/Config |
  grep -v 'encoding="UTF-8"' >&2 || refuse "$otherwise"
while IFS= read -r file; do
  [ "$(LC_ALL=C tr -d '\000' < "$file" | wc -c)" -eq "$(wc -c < "$file")" ] || refuse "$otherwise"
done < <(find "$project" apps/ios/Config -type f)

# A script phase, a rule or a target with a tool of its own, a step around a scheme, a package from elsewhere, and a setting
# that names a compiler or gives it words of its own. Wherever the name stands, whatever is around it.
starts='PBXShellScriptBuildPhase|PBXBuildRule|PBXLegacyTarget|XCRemoteSwiftPackageReference|PreActions|PostActions'
starts+='|ShellScriptAction|[A-Z_]+_EXEC|[A-Z_]*FLAGS|SWIFT_LOAD_BINARY_MACROS|CC|CXX|CPLUSPLUS|LD|LDPLUSPLUS|LIBTOOL|TOOLCHAINS'
found=$(LC_ALL=C grep -rnE "(^|[^A-Za-z0-9_])($starts)([^A-Za-z0-9_]|\$)" "$project" apps/ios/Config || true)
if [ -n "$found" ]; then
  echo "$found" >&2
  refuse 'the project starts a program that main does not have'
fi
