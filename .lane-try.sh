set -o pipefail
echo "node=$(node -v)"
# The trial's own helper is no file of the lane.
git update-index --force-remove .lane-own.yml 2>/dev/null || true
one() { local n=$1; shift; if "$@" > "$OUT/$n.txt" 2>&1; then echo "GREEN $n"; grep -hE 'ℹ (tests|pass|fail|skipped)' "$OUT/$n.txt" | sed "s/^/  $n /"; else echo "RED $n"; tail -60 "$OUT/$n.txt"; echo "$n" >> "$OUT/red"; fi; }
one lint pnpm lint & one types pnpm typecheck & one codegen pnpm codegen:check &
wait
for check in workflows seams parity leaks; do one $check pnpm check:$check & done
for file in parity/parity workflows/workflows pictures/pictures pictures/mac-screens owners/not-the-owners; do (cd tools && one test-${file##*/} node --test test/$file.test.ts) & done
(cd proto && one proto node --test) &
wait
(cd daemon && one daemon-gateway node --test --test-concurrency=2 "test/gateway/*.test.ts") &
(cd daemon && one daemon-push node --test --test-concurrency=1 "test/push/*.test.ts") &
(cd daemon && one daemon-reminders node --test --test-concurrency=1 "test/reminders/*.test.ts") &
wait

# Each new test has to go red without its part of the repair.
red() { local n=$1 file=$2 from=$3 to=$4 test=$5 name=$6; cp "$file" "$OUT/$n.kept"; FROM="$from" TO="$to" perl -0pi -e 's/\Q$ENV{FROM}\E/$ENV{TO}/' "$file"
  if cmp -s "$file" "$OUT/$n.kept"; then echo "RED $n: nothing was changed"; echo "$n" >> "$OUT/red"
  elif (cd daemon && node --test --test-name-pattern="$name" "$test") > "$OUT/$n.txt" 2>&1; then echo "RED $n: it stayed green"; echo "$n" >> "$OUT/red"
  else echo "GREEN $n: red as it should be"; grep -m2 -E 'AssertionError|ERR_|✖' "$OUT/$n.txt"; fi
  cp "$OUT/$n.kept" "$file"; }
S=daemon/src/gateway/push/sender.ts M=daemon/src/gateway/push/macs.ts T=test/push/macs.test.ts
red proof-holds-up $S "AND id NOT IN (SELECT value FROM json_each(?))" "AND id NOT IN (SELECT value FROM json_each(?)) AND 0" $T 'holds up no phone'
red proof-unheard $S "WHERE id = ? AND state = 'ended'" "WHERE id = ? AND state = 'nothing'" $T 'without the word'
red proof-begin $S "WHERE state = 'sending' AND device_id IN (SELECT id FROM devices WHERE kind = 'mac')" "WHERE state = 'nothing'" $T 'without the word'
red proof-ended $S 'this.macs.gone(deviceId, ended);' 'void ended;' $T 'what comes while a Mac sleeps'
red proof-late $S "isLate ? 'passive' : level" 'level' $T 'what comes while a Mac sleeps'
red proof-held $S 'for (const deviceId of [...this.#phones(t), ...this.#listening(t)]) {
      if (deviceId === card.resolvedBy' 'for (const deviceId of this.#phones(t)) {
      if (deviceId === card.resolvedBy' $T 'a reminder that a Mac holds'
red proof-kind $M "if (c.kind !== 'mac') return socket.close(CLOSE.refused);" '' $T 'only a Mac listens'
red proof-left $M 'this.#left(deviceId);' '' $T 'only a Mac listens'
[ ! -e "$OUT/red" ]
