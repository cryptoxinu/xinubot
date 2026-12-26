set +e; bad=0; W="$RUNNER_TEMP/patches"; mkdir -p "$W"; LIST="$RUNNER_TEMP/list"; : > "$LIST"
swift_test() { (cd "$1" && swift test --scratch-path "$RUNNER_TEMP/sw-$(basename "$1")" "${@:3}") > "$2" 2>&1; }
# Only written down at first: every package is shown green once with all its tests, then each patch is tried.
red() { local n="$1" pkg="$2" p="${3#/Volumes/Dev/xinu/scratch/reds/}"; shift 3; local IFS='|'; printf '%s\t%s\t%s\t%s\n' "$pkg" "$p" "$n" "$*" >> "$LIST"; }
all() {
  local pkg p n tests t good args log i=0
  sort -s -t "$(printf '\t')" -k1,1 "$LIST" > "$LIST.s"
  for pkg in $(cut -f1 "$LIST.s" | uniq); do
    args=(); for t in $(awk -F'\t' -v p="$pkg" '$1==p{print $4}' "$LIST.s" | tr '|' '\n' | sort -u); do args+=(--filter "$t"); done
    good="$OUT/good-$(basename "$pkg").txt"
    if swift_test "$pkg" "$good" "${args[@]}"; then echo "== $pkg is green with the repairs: $(grep -E 'Test run with' "$good" | tail -1)"
    else echo "== $pkg IS NOT GREEN WITH THE REPAIRS"; grep -E 'error:|✘' "$good" | sort -u | head -12; bad=1
      grep -qE 'Test run with|Executed [1-9]' "$good" || { echo "LEFT OUT, $pkg does not compile: $(awk -F'\t' -v p="$pkg" '$1==p' "$LIST.s" | wc -l) proofs"; continue; }; fi
    while IFS="$(printf '\t')" read -r _ p n tests; do
      i=$((i + 1)); log="$OUT/red-$i.txt"; args=(); for t in $(echo "$tests" | tr '|' '\n'); do args+=(--filter "$t"); done
      git apply --index "$W/$p" 2> "$log.apply" || { echo "DOES NOT APPLY: $n"; bad=1; continue; }
      if swift_test "$pkg" "$log" "${args[@]}" < /dev/null; then
        if grep -qE 'Test run with [1-9]|Executed [1-9]' "$log"; then echo "STAYS GREEN WITHOUT THE REPAIR: $n"; else echo "NO TEST FOUND: $n"; fi; bad=1
      elif grep -qE '✘ Test .*(recorded an issue|failed)|Test Case .* failed' "$log"; then echo "red as it has to be: $n"
      else echo "PROVES NOTHING (did not compile, or crashed): $n"; grep -E 'error:' "$log" | sort -u | head -5; bad=1; fi
      git apply --index -R "$W/$p"
    done < <(awk -F'\t' -v p="$pkg" '$1==p' "$LIST.s")
  done
  echo "$i proofs"; [ "$i" -gt 0 ] || bad=1; return $bad
}
base64 -d <<'PATCH_END' | tar -xz -C "$W"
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
PATCH_END
red 'L35a: behind another app the owner is away' apps/shared/Packages/XinuSync L35a/behind.patch behindAnotherAppTheOwnerIsAway
red 'L35a: a Mac that wakes asks nobody' apps/shared/Packages/XinuSync L35a/wake.patch aMacThatWakesAsksNobody
red 'L35a: an app that ends takes its notices along' apps/shared/Packages/XinuSync L35a/quit.patch anAppThatEndsTakesItsNoticesAlong
red 'L35a: a stranger who calls the Mac is not believed' apps/shared/Packages/XinuSync L35a/tag.patch aStrangerIsNotBelieved
red 'L35a: a code that runs out takes its keys along' apps/shared/Packages/XinuSync L35a/keys.patch aCodeRunsOutWithItsKeys
red 'L35a: a Mac with Xinu Host asks for no approval key' apps/shared/Packages/XinuSync L35a/host.patch aMacThatCannotApproveSaysSo
red 'L35a: the phone sends the tag of the code it scanned' apps/shared/Packages/XinuSync L35a/tag2.patch thePhoneLetsTheMacIn
red 'L35a: the word of the host alone pairs nothing' apps/shared/Packages/XinuSync L35a/match.patch anyOtherEndAtTheHostLeavesNothing
red 'L35a: other digits than the two keys give pair nothing' apps/shared/Packages/XinuSync L35a/digits.patch anyOtherEndAtTheHostLeavesNothing
red 'L35a: a Mac that nobody touches closes' apps/shared/Packages/XinuSync L35a/never-idle.patch aMacThatNobodyTouchesCloses
red 'L35a: a Mac closes before it sleeps' apps/shared/Packages/XinuSync L35a/sleeps-open.patch aMacClosesBeforeItSleeps
red 'L35a: coming back asks again' apps/shared/Packages/XinuSync L35a/asks-again.patch comingBackToAMacAsksForNothing
red 'L35a: closes under the eyes of the owner' apps/shared/Packages/XinuSync L35a/under-eyes.patch aMacStaysOpenUnderTheEyesOfTheOwner
red 'L35a: the memory store goes with what was not sent' apps/shared/Packages/XinuSync L35a/lost-memory.patch theLockLosesNothingThatWasSent
red 'L35a: no time for what is on its way' apps/shared/Packages/XinuSync L35a/cuts-send.patch theTimeWaitsOnceForWhatIsOnItsWay
red 'L35a: a new key makes another device' apps/shared/Packages/XinuSync L35a/renewal-new-device.patch otherFingersGetANewKeyAndNothingElseChanges
red 'L35a: the keys of a code that ran out stay' apps/shared/Packages/XinuSync L35a/old-code-stays.patch aNewKeyThatNobodyLetsInGoesAgain
red 'L35a: any host gets the Mac back' apps/shared/Packages/XinuSync L35a/any-host-back.patch anotherHostGetsNothing
red 'L35a: a code lives on in a closed app' apps/shared/Packages/XinuSync L35a/code-over-lock.patch theCodeGoesWhenTheAppCloses
red 'L35a: it approves beside Xinu Host' apps/shared/Packages/XinuSync L35a/host-unsaid.patch aMacThatGetsXinuHostApprovesNoLonger
red 'L35a: the key goes before the daemon heard it' apps/shared/Packages/XinuSync L35a/key-goes-early.patch withoutALineTheKeyWaitsForTheDaemon
red 'L35a: what the owner signed for this Mac is not heard' apps/shared/Packages/XinuSync L35a/signed-otherwise.patch itKeepsApprovingWhereTheOwnerSignedThat
red 'L35a: a closed lid is a lost key' apps/shared/Packages/XinuSync L35a/lid-is-lost-key.patch aClosedLidIsNoLostKey
red 'L35a: an open lid is not seen' apps/shared/Packages/XinuSync L35a/lid-stays-shut.patch aClosedLidIsNoLostKey
red 'L35a: which OK is refused is not heard' apps/shared/Packages/XinuSync L35a/no-ok-unheard.patch whatWouldBeRefusedIsKnownBeforehand
red 'L35a: an open disk loses what is half written' apps/shared/Packages/XinuSync L35a/half-memory.patch theLockKeepsWhatIsBegunOnACard
red 'L35a: a locked app hears nothing' apps/shared/Packages/XinuSync L35a/notice-locked.patch aLockedAppIsToldTooAndASleepingMacIsNot
red 'L35a: two ways to the host while the app reads behind its lock' apps/shared/Packages/XinuSync L35a/notice-way.patch aLockedAppIsToldTooAndASleepingMacIsNot
red 'L35a: the line goes on after the app ends' apps/shared/Packages/XinuSync L35a/notice-quit.patch aLockedAppIsToldTooAndASleepingMacIsNot
red 'L35a: a Mac that sleeps is told' apps/shared/Packages/XinuSync L35a/notice-sleep.patch aLockedAppIsToldTooAndASleepingMacIsNot
red 'L35a: a hidden window counts as looked at' apps/shared/Packages/XinuSync L35a/notice-seen.patch aNoticeComesOverAnAppThatNobodyLooksAt
red 'L35a: a notice says its words unasked' apps/shared/Packages/XinuSync L35a/notice-words.patch aMacShowsWhatTheDaemonTells
red 'L35a: a notice from the line makes no sound' apps/shared/Packages/XinuSync L35a/notice-rings.patch aMacShowsWhatTheDaemonTells
red 'L35a: a locked Mac that was revoked keeps all' apps/shared/Packages/XinuSync L35a/notice-revoked.patch aLockedMacThatIsRevokedKeepsNothing
red 'L35a: a signature that waited goes after the no of the other device' apps/shared/Packages/XinuSync L35a/two-signature.patch aSignatureThatWaitedIsNotSentAfterTheNo
red 'L35a: what was seen on the phone still stands on the Mac' apps/shared/Packages/XinuSync L35a/two-seen.patch aNoticeGoesOnTheOtherDevice
red 'L35a: what was answered on the phone still stands on the Mac' apps/shared/Packages/XinuSync L35a/two-closed.patch aNoticeGoesOnTheOtherDevice
red 'L35a: words of a week ago still go out' apps/shared/Packages/XinuSync L35a/two-week.patch aMacThatSleptForAWeek
red 'L35a: what waited goes to a restored host by itself' apps/shared/Packages/XinuSync L35a/two-restored.patch eachDeviceComesBackByItself
red 'L48a: two changes at once make one request (SS-13)' apps/shared/Packages/XinuSync L48a/owner-state.patch twoChangesAtOnceMakeOneRequest
red 'L48a: a file and the answer of a notice leave each other the line (BR8-23)' apps/shared/Packages/XinuSync L48a/away.patch aFileAndTheAnswerOfANoticeLeaveEachOtherTheLine
red 'L48a: a file that a waiting update refuses goes later' apps/shared/Packages/XinuSync L48a/update.patch aFileThatAWaitingUpdateRefusesGoesLater
red 'L48a: the lock waits once for a file on its way' apps/shared/Packages/XinuSync L48a/lock-waits.patch theTimeWaitsOnceForWhatIsOnItsWay
red 'a view that was on its way is asked for again' apps/shared/Packages/XinuSync L80b/late-whole.patch aViewThatWasOnItsWayIsAskedForAgain
red 'what lost words loses its notice' apps/shared/Packages/XinuSync L80b/notices.patch whatLostWordsLosesItsNotice
red 'L35a: a text that somebody forgot to seal is found' apps/shared/Packages/XinuStore L35a/open-column.patch noWordLiesOpenOnTheDisk
red 'L35a: a file beside the database lies sealed too' apps/shared/Packages/XinuStore L35a/open-file.patch noWordLiesOpenOnTheDisk
red 'L35a: a sealed file that was cut off does not open' apps/shared/Packages/XinuStore L35a/cut-file.patch aFileThatWasChangedDoesNotOpen
red 'L35a: another key opens no store' apps/shared/Packages/XinuStore L35a/any-key.patch onlyItsOwnKeyOpensIt
red 'L35a: a closed store has no key' apps/shared/Packages/XinuStore L35a/keeps-key.patch withTheStoreGoesItsKey
red 'L35a: after a month the mirror goes' apps/shared/Packages/XinuStore L35a/old-mirror.patch afterAMonthTheMirrorIsReadAnew
red 'L35a: a stop for what has left' apps/shared/Packages/XinuStore L35a/stop-late.patch anActCanBeStoppedUntilItLeaves
red 'L35a: a decision goes though its card is closed' apps/shared/Packages/XinuStore L35a/late-decision.patch aSignedAnswerThatWaitsGoesWithItsCard
red 'L35a: what is half written stays after the answer' apps/shared/Packages/XinuStore L35a/half-after-answer.patch itGoesWithTheAnswerOfAnotherDevice
red 'L35a: a purge leaves what is half written' apps/shared/Packages/XinuStore L35a/half-purge.patch aPurgeTakesItAlong
red 'L48a: another Mac gets only the unsent words' apps/shared/Packages/XinuStore L48a/uploads.patch aStoreBringsAnotherMacOnlyTheUnsentWords
red 'L48a: a purge finds the pictures of a sealed store' apps/shared/Packages/XinuStore L48a/sealed-purge.patch aPurgeTakesThePicturesOfWhatItTakes
red 'L48a: a sealed file goes up opened, a part at a time' apps/shared/Packages/XinuStore L48a/sealed-parts.patch aLargeSealedFileGoesUpInParts
red 'a view that lost words is dropped' apps/shared/Packages/XinuStore L80b/drop.patch aViewThatLostWordsIsNotKept
red 'an answer from before a removal is not kept' apps/shared/Packages/XinuStore L80b/late.patch anAnswerFromBeforeARemovalIsNotKept
red 'a restore ends the copies of views' apps/shared/Packages/XinuStore L80b/copies.patch aRestoreEndsTheCopies
red 'under another Mac no copy stays' apps/shared/Packages/XinuStore L80b/copies-other.patch OutboxTests
red 'what is sent again may wait as long once more' apps/shared/Packages/XinuStore L80b/again.patch whatIsSentAgainMayWaitAsLongOnceMore
red 'L35a: a closed Messages counts as sent' apps/shared/Packages/XinuCards L35a/hand-closed.patch whatWasClosedOrFailedIsNotSent
red 'L35a: a refusal does not say where the text is open' apps/shared/Packages/XinuCards L35a/hand-where.patch aTextThatIsOpenElsewhereIsNotOpenedTwice
red 'L35a: a second tap names no earlier copy' apps/shared/Packages/XinuCards L35a/hand-named.patch anEarlierCopyIsNamedByASecondTap
red 'L35a: a copy that was named once is named for good' apps/shared/Packages/XinuCards L35a/hand-again.patch anEarlierCopyIsNamedByASecondTap
red 'L35a: the hand-off is offered without a link' apps/shared/Packages/XinuCards L35a/hand-link.patch withoutTheMacNothingOpens
red 'L35a: a host without a place on the link opens no window' apps/mac/Packages/HelperCore L35a/noplace.patch aHostWithoutAPlaceOpensNoWindow
red 'L35a: the answer of the app goes on to the daemon' apps/mac/Packages/HelperCore L35a/early.patch theAnswerOfTheAppGoesOn
red 'L35a: a notice does not name its action' apps/shared/Packages/XinuPlatform L35a/notice-action.patch aNoticeCarriesItsActionAndItsTalk
red 'L35a: a group opens the chat with one of them' apps/shared/Packages/XinuPlatform L35a/hand-group.patch aGroupHasNone
red 'L48a: the share of a file grows on its way' apps/shared/Packages/XinuLink L48a/parts.patch TransportTests/share
red 'L35a: an offer that somebody changed is none' apps/shared/Packages/XinuSecurity L35a/proof.patch anOfferThatSomebodyChangedIsNone
all; exit $?
