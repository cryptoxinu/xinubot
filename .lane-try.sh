bad=0
P=apps/shared/Packages
t() { swift test --package-path "$P/$1" ${2:+--filter "$2"} 2>&1 | grep -E 'atal error|error:|✘|Test run with' | sort -u | cut -c1-300 | head -60; return "${PIPESTATUS[0]}"; }
for p in XinuStore XinuSync XinuSync XinuLink XinuFeatures Look; do echo "== $p"; t $p || bad=1; done
echo "== HelperCore"
swift test --package-path apps/mac/Packages/HelperCore 2>&1 | grep -E 'atal error|error:|✘|Test run with' | sort -u | cut -c1-300 | head -40
[ "${PIPESTATUS[0]}" = 0 ] || bad=1
without() { # name, package, filter, file, sed
  echo "== without $1, which has to fail"
  sed -i '' "$5" "$P/$4"
  if git diff --quiet -- "$P/$4"; then echo "NOTHING CHANGED: $1"; bad=1; fi
  t "$2" "$3" && { echo "STILL PASSES: $1"; bad=1; }
  git show "HEAD:$P/$4" > "$P/$4"
}
if [ $bad = 0 ]; then
  without "the share of a part" XinuLink "link.parts" XinuSync/Sources/XinuSync/Transport.swift '/request.sent = /d'
fi
exit $bad
