bad=0
say() { echo "== $*"; }
unit() { swift test --package-path "apps/shared/Packages/$2" ${3:+--filter "$3"} > "$OUT/$1.txt" 2>&1; }
errs() { grep -E "error:|✘|Test run with|Executed" "$OUT/$1.txt" | cut -c1-260 | sort -u | head -45 || true; }
green() { if unit "$@"; then say "$1 green"; else bad=1; say "$1 RED"; fi; errs "$1"; }
NEW='aWordKeepsTheAge|whatOthersAskedFor|anOldTemperature|aButtonDoesWhat|aHouseThatIsNotFollowed|nobodyWaitsForAHouse|whatHasLeftIsNotKnown|whoGoesBackIsNotAsked|anAddingThatNobody|theCodeOfAnApp|aCardOfAGate|anAddingThatIsUnderWay|aValueBeyond|onlyNumbersStand|whoWantsLessMovement'
red() {
  if unit "$@"; then bad=1; say "$1 GREEN, and should be red"; else say "$1 red, as it should be"; fi
  if grep -qE "Test run with [1-9]" "$OUT/$1.txt"; then :; else bad=1; say "$1 did not run"; fi
  errs "$1"
}
passed() { grep -oE "Test ($NEW)[A-Za-z]*\([^ ]* (with [0-9]+ test cases )?passed" "$OUT/$1.txt" | sort -u || true; }
out() { python3 - <<'PY'
P='apps/shared/Packages/'
def sub(path,*pairs):
    s=open(P+path).read()
    for a,b in pairs:
        assert s.count(a)==1,(path,s.count(a),a)
        s=s.replace(a,b)
    open(P+path,'w').write(s)
R='XinuRooms/Sources/XinuRooms/'
sub(R+'HouseTold.swift',('at: word.at, age: word.age)','at: word.at)'),('isOfNow(id) || !(','true || !('))
sub(R+'RoomsPartSheet.swift',('part.target == nil || !part.answers','part.target == nil'),('{ model.act(part.id, flip) }','{ _ = flip; model.tap(part.id) }'))
sub(R+'RoomsModel.swift',('    _ = await (heard, linked)\n    stops()\n','    _ = await (heard, linked)\n'))
sub(R+'AddingModel.swift',('private weak var rooms','private var rooms'),('where error == .noWord || (','where false && (error == .noWord) || (false && '),('step = .code(nil, shows)','_ = shows; step = .code(nil, nil)'))
sub(R+'HouseValue.swift',('    case .cover where !value.fields.isEmpty: return value\n',''))
sub('XinuSync/Sources/XinuSync/WorkspaceHouse.swift',('.notSent where isUnderWay','.notSent where false && isUnderWay'))
sub('XinuCards/Sources/XinuCards/Text/MarkdownView.swift',('    row.enumerated().map { column, value in','    row.prefix(rows.first?.count ?? 0).enumerated().map { column, value in'))
sub('Look/Sources/Look/Avatar/Avatar.swift',('before = holds ? nil :','before = false ? nil :'),('(isChanging, isFinished) = (!holds, false)','(isChanging, isFinished) = (true, false)'))
PY
}
for p in XinuRooms Look XinuCards; do green "new-$p" $p; passed "new-$p"; done
green new-XinuSync XinuSync 'HouseTests'; passed new-XinuSync
phone() {
  local name=$1; shift; local only=(); for t in "$@"; do only+=("-only-testing:XinuPhoneUITests/$t"); done
  xcodebuild test -project apps/ios/XinuPhone.xcodeproj -scheme XinuPhone "${only[@]}" \
    -destination "platform=iOS Simulator,OS=$SIM_OS,name=$SIM_DEVICE" \
    -derivedDataPath "$RUNNER_TEMP/dd" CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO > "$OUT/$name.txt" 2>&1
}
ptell() { grep -E "error:|^Test Case .*(passed|failed)|Executed" "$OUT/$1.txt" | cut -c1-260 | sort -u | head -40 || true; }
if phone phone-new HouseUITests; then say "phone-new green"; else bad=1; say "phone-new RED"; fi; ptell phone-new
out; git diff --stat
for p in XinuRooms Look XinuCards XinuSync; do red "without-$p" $p "$NEW"; done
# The old gestures, on a phone that is busy at each touch.
python3 - <<'PY'
import re
f='apps/shared/Packages/Look/Sources/Look/HouseControls.swift'
s=open(f).read()
s,n=re.subn(r"      \.onPress\((?:.|\n)*?\n  \}\n", """      .onTapGesture { configuration.trigger() }
      .onLongPressGesture(minimumDuration: 0.4) {
        hold()
      } onPressingChanged: {
        isPressed = $0
      }
  }
""", s, count=1)
assert n==1
open(f,'w').write(s)
PY
if phone phone-old-gestures HouseUITests/testAHoldNeverActsHoweverBusyTheAppIs; then bad=1; say "phone-old-gestures GREEN, and should be red"; else say "phone-old-gestures red, as it should be"; fi
ptell phone-old-gestures
exit $bad
