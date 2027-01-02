#!/bin/bash
# take-project.sh <project.tar>: puts the Xcode project, as the job before this one made it, into its place in the
# checkout. The next steps run scripts of this checkout beside the certificate, so nothing else may come in with it: only
# the files that `project.yml` makes, no link, no change of a file of the commit, and in the project only lines that are
# known. `project.yml` starts no program while the app is built, has no flags for a compiler, which can load a plug-in,
# and only packages of this repository. Whoever adds a file names it here.
set -euo pipefail
cd "$(dirname "$0")/../../.."
refuse() {
  echo "error: $1" >&2
  exit 1
}

# What `project.yml` makes, by its exact name. A file with another one, as of Swift, could be built into the app.
known='^apps/ios/(Config|Config/(Identity\.xcconfig|Xinu(Phone|Notices|Share|Widgets|Watch)(-Info\.plist|\.entitlements))'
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

# The project not as XML, and no zero byte: it ends a line for one program and not for the next.
project=apps/ios/XinuPhone.xcodeproj
otherwise='the project is written in another way'
[ "$(head -n 1 "$project/project.pbxproj")" = '// !$*UTF8*$!' ] || refuse "$otherwise"
files=()
while IFS= read -r file; do
  [ "$(LC_ALL=C tr -d '\000' < "$file" | wc -c)" -eq "$(wc -c < "$file")" ] || refuse "$otherwise"
  # This one is of the commit, and was compared with it above.
  [ "$file" = apps/ios/Config/Identity.xcconfig ] || files+=("$file")
done < <(find "$project" apps/ios/Config -type f)

# A script phase, a rule or a target with a tool of its own, a step around a scheme, a package from elsewhere, and a setting
# that names a compiler or gives it words of its own. Wherever the name stands, whatever is around it.
starts='PBXShellScriptBuildPhase|PBXBuildRule|PBXLegacyTarget|XCRemoteSwiftPackageReference|PreActions|PostActions'
starts+='|ShellScriptAction|[A-Z_]+_EXEC|[A-Z_]*FLAGS|[A-Z_]*LAUNCHER|SWIFT_LOAD_BINARY_MACROS|CC|CXX|CPLUSPLUS|LD|LDPLUSPLUS'
starts+='|LIBTOOL|AR|LEX|YACC|TOOLCHAINS'
found=$(LC_ALL=C grep -rnE "(^|[^A-Za-z0-9_])($starts)([^A-Za-z0-9_]|\$)" "$project" apps/ios/Config || true)
if [ -n "$found" ]; then
  echo "$found" >&2
  refuse 'the project starts a program that main does not have'
fi

# And nothing that nobody has thought of: each line is one of those in `project-lines.txt`. There `ID` stands for the
# number of a part and the comment behind it, `NAME.swift` for a file and `FOLDER` for one folder. Both lie in the
# commit, as no other file comes in. So a new file needs no line there, and a new setting does.
unknown=''
for file in "${files[@]}"; do
  more=$(LC_ALL=C sed -E -e 's/^[[:blank:]]+//' -e 's/[0-9A-F]{24}( \/\*[^*]*\*\/)?/ID/g' \
    -e 's/path = "?[A-Za-z0-9_+-]+\.swift"?;/path = NAME.swift;/' -e 's/^path = [A-Za-z0-9]+;$/path = FOLDER;/' "$file" |
    LC_ALL=C awk -v file="$file" 'isList { if ($0 !~ /^#/) known[$0]; next }
      $0 != "" && !($0 in known) { print file ":" FNR ": " $0 }' isList=1 apps/ios/Tools/project-lines.txt isList=0 -)
  [ -z "$more" ] || unknown+="$more"$'\n'
done
if [ -n "$unknown" ]; then
  printf %s "$unknown" >&2
  refuse 'the project has a line that apps/ios/Tools/project-lines.txt does not'
fi
