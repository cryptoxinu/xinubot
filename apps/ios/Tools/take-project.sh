#!/bin/bash
# take-project.sh <project.tar>: puts the Xcode project, as the job before this one made it, into its place in the
# checkout. The next steps run scripts of this checkout beside the certificate, so nothing else may come in with it: only
# plain files and folders of the project and of its settings, no link, no change of a file of the commit, and nothing in
# the project that starts a program while it is built. `project.yml` has no such step, no flags for a compiler, which can
# load a plug-in, and only packages of this repository. Whoever adds one names it here.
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
  [[ ${name##*/} != Package.swift ]] || refuse 'the project holds a package'
done <<< "$names"
while IFS= read -r line; do
  # The tar of a Mac lists a hard link as a file, with the place that it leads to behind its name.
  [[ $line == [d-]* && $line != *' link to '* ]] || refuse 'the project holds a link'
  [[ $line == d* || ${line%% *} != *x* ]] || refuse 'the project holds a program'
done <<< "$kinds"

tar -xf "$1"
git diff --quiet || refuse 'the project changes a file of the commit'

# A script phase, a rule or a target with a tool of its own, a step around a scheme, a package from elsewhere, and a setting
# that names a compiler or gives it words of its own.
starts='PBXShellScriptBuildPhase|PBXBuildRule|PBXLegacyTarget|XCRemoteSwiftPackageReference|<(Pre|Post)Actions|ShellScriptAction'
starts+='|(^|[^A-Za-z0-9_])([A-Z_]+_EXEC|[A-Z_]*FLAGS|SWIFT_LOAD_BINARY_MACROS|CC|CXX|CPLUSPLUS|LD|LDPLUSPLUS|LIBTOOL|TOOLCHAINS)(\[[^]]*\])*"? *='
found=$(grep -rnE "$starts" apps/ios/XinuPhone.xcodeproj apps/ios/Config || true)
if [ -n "$found" ]; then
  echo "$found" >&2
  refuse 'the project starts a program that main does not have'
fi
