D="$RUNNER_TEMP/dd"; A="$D/Build/Products/Debug/Xinu Bot.app/Contents/MacOS/Xinu Bot"; export OUT A
X=(-project apps/mac-client/XinuMac.xcodeproj -scheme XinuMac -destination platform=macOS -derivedDataPath "$D" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO)
xcodebuild build-for-testing "${X[@]}" > "$OUT/build-mac.txt" 2>&1 || { grep -E 'error:|BUILD' "$OUT/build-mac.txt" | sort -u | tee "$OUT/build-errors.txt"; exit 1; }
echo "built after $SECONDS s"
cat > "$RUNNER_TEMP/screen.swift" <<'S'
import CoreGraphics
let id = CGMainDisplayID()
let all = [kCGDisplayShowDuplicateLowResolutionModes: true] as CFDictionary
let modes = (CGDisplayCopyAllDisplayModes(id, all) as? [CGDisplayMode] ?? []).filter { $0.isUsableForDesktopGUI() }
for m in modes { print("mode", m.width, m.height, "pixels", m.pixelWidth, m.pixelHeight) }
let fits = modes.filter { $0.width >= 1280 && $0.height >= 900 }
if let best = fits.max(by: { ($0.pixelWidth / $0.width, $0.pixelWidth) < ($1.pixelWidth / $1.width, $1.pixelWidth) }) {
  var change: CGDisplayConfigRef?
  CGBeginDisplayConfiguration(&change)
  CGConfigureDisplayWithDisplayMode(change, id, best, nil)
  print("chosen", best.width, best.height, best.pixelWidth, CGCompleteDisplayConfiguration(change, .forSession) == .success)
}
S
swift "$RUNNER_TEMP/screen.swift" || true
echo "reduceTransparency: $(defaults read com.apple.universalaccess reduceTransparency 2>&1 | tail -1)"
defaults write com.apple.universalaccess reduceTransparency -bool false || true
shot() { # name scene place layer size letters dark
  look=light; [ "$7" = 1 ] && look=dark
  file="$OUT/$1-$look.png"
  export XINU_DEMO="$2" XINU_PICTURE="$file" XINU_SIZE="$5" XINU_DARK="$7" XINU_WAIT=3500
  [ "$3" = - ] || export XINU_PLACE="$3"
  [ "$4" = - ] || export XINU_LAYER="$4"
  for try in 1 2; do
    perl -e 'alarm shift; exec @ARGV' 60 "$A" -textSize "$6" -AppleShowScrollBars WhenScrolling -AppleLocale en_GB -AppleICUForce24HourTime YES > /dev/null 2>&1 || true
    [ -s "$file" ] && return 0
  done
  echo "MISSING $1-$look"
}
export -f shot
cat > "$RUNNER_TEMP/pages" <<'P'
m1 scene.mac.talk bot.poppy - 1280x800
m2 scene.mac.work bot.poppy computer 1280x800
m2full scene.mac.work bot.poppy computer.full 1280x800
m3 scene.mac.work vault - 1280x800
m4sign scene.mac.work bot.mara sign 1280x800
m5 scene.mac.work bot.ledger sign 1280x800
m6 scene.mac.trip can-do.atlas - 1280x800
m7 scene.mac.trip bot.atlas comparison 1280x800
botpage scene.mac.work page.poppy - 1280x800
you scene.mac.work you - 1280x800
mac scene.mac.work mac - 1280x800
device scene.mac.work device - 1280x800
inbox scene.mac.work inbox - 1280x800
draft scene.mac.draft bot.post - 1280x800
unpaired unpaired - - 1280x800
empty empty - - 1280x800
small scene.mac.talk bot.poppy - 900x600
smallsign scene.mac.work bot.mara sign 900x600
connections scene.connections connections - 1280x800
choice scene.mac.choice bot.poppy - 1280x800
rooms scene.house rooms - 1280x800
many scene.mac.many bot.poppy - 1280x800
update scene.mac.update update - 1280x800
updatesign scene.mac.update update sign 1280x800
unfinished scene.mac.unfinished update - 1280x800
P
cat > "$RUNNER_TEMP/large" <<'P'
update scene.mac.update update - 1280x800
m1 scene.mac.talk bot.poppy - 1280x800
m2 scene.mac.work bot.poppy computer 1280x800
m3 scene.mac.work vault - 1280x800
m3item scene.mac.work vault item 1280x800
m4sign scene.mac.work bot.mara sign 1280x800
m6 scene.mac.trip can-do.atlas - 1280x800
m6item scene.mac.trip can-do.atlas item 1280x800
m7 scene.mac.trip bot.atlas comparison 1280x800
botpage scene.mac.work page.poppy - 1280x800
inbox scene.mac.work inbox - 1280x800
empty empty - - 1280x800
small scene.mac.talk bot.poppy - 900x600
smallsign scene.mac.work bot.mara sign 900x600
connections scene.connections connections - 1280x800
choice scene.mac.choice bot.poppy - 1280x800
rooms scene.house rooms - 1280x800
many scene.mac.many bot.poppy - 1280x800
P
{ while read -r n s p l z; do for d in 0 1; do echo "$n $s $p $l $z 1 $d"; done; done < "$RUNNER_TEMP/pages"
  while read -r n s p l z; do for d in 0 1; do echo "$n-large $s $p $l $z 2 $d"; done; done < "$RUNNER_TEMP/large"
} | xargs -P 3 -L 1 bash -c 'shot "$@"' _
echo "drawn after $SECONDS s: $(ls "$OUT"/*.png | wc -l) of 86"
bad=0
for i in 1 2; do
  perl -e 'alarm shift; exec @ARGV' 240 xcodebuild test-without-building "${X[@]}" > "$OUT/window-tests-$i.txt" 2>&1 || bad=1
  echo "== window tests, time $i, after $SECONDS s"; grep -aE '^(✘|✔) Test|recorded an issue|^↳' "$OUT/window-tests-$i.txt" | cut -c1-600 | head -50 || true
done
for package in Look XinuRooms XinuFeatures XinuPlatform; do
  try() { (cd "apps/shared/Packages/$package" && perl -e 'alarm shift; exec @ARGV' 420 xcodebuild test -scheme "$package" -destination platform=macOS \
    -derivedDataPath "$D" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO); }
  fine=1; try > "$OUT/package-$package.txt" 2>&1 || { fine=0; bad=1; }
  echo "== $package after $SECONDS s"; grep -aE '✘|issue at|error:|Test run with' "$OUT/package-$package.txt" | cut -c1-300 | sort -u | head -40 || true
  if [ $fine = 0 ] && ls -d "apps/shared/Packages/$package"/Tests/*/Pictures > /dev/null 2>&1; then
    TEST_RUNNER_XINU_RECORD_LOOK=1 try > /dev/null 2>&1 || true
    git ls-files -mo --exclude-standard -- apps/shared/Packages | grep '\.png$' | while read -r f; do mkdir -p "$OUT/redrawn/$(dirname "$f")"; cp "$f" "$OUT/redrawn/$f"; done
    git checkout -q -- apps/shared/Packages
  fi
done
perl -e 'alarm shift; exec @ARGV' 600 xcodebuild build -project apps/ios/XinuPhone.xcodeproj -scheme XinuPhone -destination 'generic/platform=iOS Simulator' -derivedDataPath "$RUNNER_TEMP/dd-ios" \
  ARCHS=arm64 ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO > "$OUT/build-phone.txt" 2>&1 || bad=1
echo "== iPhone app after $SECONDS s"; grep -aE 'error: |BUILD (SUCC|FAIL)' "$OUT/build-phone.txt" | sort -u | cut -c1-300 | head -30 || true
# The repairs taken out again: their tests have to fail, and the steps lie over the screen.
L=apps/shared/Packages/Look/Sources/Look
sed -i '' 's/VStack(alignment: .leading, spacing: Space.s) { content }/content/' $L/Mac/Panel.swift
sed -i '' -e 's/\.onTapGesture { hasKeyboard = true }//' -e 's/\.focusable(interactions: \.edit)/.focusable()/' $L/ChoiceRow.swift
sed -i '' 's/max(Size.line, 1 \/ max(displayScale, 1))/Size.line/' $L/Rows.swift
sed -i '' 's/toEnd: nil)/toEnd: toEnd)/' apps/shared/Packages/XinuFeatures/Sources/Signing/MacSigning.swift
# The test of the steps says what it measured.
sed -i '' 's/steps > 2 \* Compat.grown(20)/steps > 99_999/' apps/mac-client/Tests/WindowTests.swift
git diff --stat
xcodebuild build-for-testing "${X[@]}" > "$OUT/build-without.txt" 2>&1 || grep -E 'error:' "$OUT/build-without.txt" | sort -u
shot m2-large-without scene.mac.work bot.poppy computer 1280x800 2 0
perl -e 'alarm shift; exec @ARGV' 240 xcodebuild test-without-building "${X[@]}" > "$OUT/window-tests-without.txt" 2>&1 || true
echo "== without the repairs, after $SECONDS s (letter, scroll and steps have to fail)"; grep -aE '^(✘|✔) Test|recorded an issue|is left in|^↳' "$OUT/window-tests-without.txt" | cut -c1-600 || true
(cd apps/shared/Packages/Look && perl -e 'alarm shift; exec @ARGV' 300 xcodebuild test -scheme Look -only-testing:LookTests/WholePictureTests -destination platform=macOS -derivedDataPath "$D" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO) > "$OUT/look-without.txt" 2>&1 || true
echo "== hairline without its repair, after $SECONDS s (has to fail)"; grep -aE '✘|✔ Test|recorded an issue' "$OUT/look-without.txt" | cut -c1-300 | sort -u || true
exit $bad
