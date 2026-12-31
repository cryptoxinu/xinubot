#!/bin/bash
# Hosted disposable Mac only. The second launch receives no document and no path.
set -euo pipefail
dir=$(mktemp -d)
home=$(mktemp -d "$HOME/E21.XXXXXXXX")
trap 'rm -rf "$dir" "$home"' EXIT
bundle="$dir/Trial.app"
mkdir -p "$bundle/Contents/MacOS"
cat > "$bundle/Contents/Info.plist" <<'PLIST'
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>dev.example.e21.trial</string>
<key>CFBundleExecutable</key><string>Trial</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleDocumentTypes</key><array><dict>
<key>CFBundleTypeRole</key><string>Viewer</string>
<key>LSItemContentTypes</key><array><string>public.folder</string></array>
</dict></array></dict></plist>
PLIST
cat > "$dir/access.plist" <<'PLIST'
<plist version="1.0"><dict>
<key>com.apple.security.app-sandbox</key><true/>
<key>com.apple.security.files.user-selected.read-write</key><true/>
<key>com.apple.security.files.bookmarks.app-scope</key><true/>
</dict></plist>
PLIST
plant() {
  mkdir "$1"
  for n in {1..20}; do echo sunflowercobalt > "$1/E21name$n.txt"; done
  for n in {1..200}; do echo pebble > "$1/E21load$n.txt"; done
}
echo sunflowercobalt > "$home/E21nameOutside.txt"
plant "$home/indexed"
plant "$home/plain.noindex"
mdutil -s / || true
mdimport "$home/indexed" || true
swiftc spikes/E21/main.swift -o "$bundle/Contents/MacOS/Trial"
codesign --force -s - --entitlements "$dir/access.plist" "$bundle"
for folder in indexed plain.noindex; do
  echo "E21 $folder"
  mdfind -onlyin "$home/$folder" 'kMDItemFSName == "E21name*"' | wc -l
  mdfind -onlyin "$home/$folder" 'kMDItemTextContent == "*sunflowercobalt*"cd' | wc -l
  if ! "$bundle/Contents/MacOS/Trial" "$home/$folder" panel; then
    echo "E21 using Launch Services folder grant"
    open -n -W --stdout "$dir/first" -a "$bundle" "$home/$folder"
    cat "$dir/first"
    grep -q "E21 bookmark initial" "$dir/first"
  fi
  "$bundle/Contents/MacOS/Trial" restart
done
