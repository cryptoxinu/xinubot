# R-637 to R-643 and R-589: what has to be built

| | |
|---|---|
| Holds | One short brief for each slice that follows from section 38 of `08-rulings.md`. The ruling wins over the brief |
| Names | `07-contracts.md`, section 13.27. A migration number comes from the desk when a slice opens |
| For all | Off until the owner switches it on or signs, and built, joined and tested in that state. No real account, sign-in, purchase or call in a test. Each test is written first and is named in the ruling |

## Order

"Today" means: everything it stands on is in the tree, and nothing of the owner is needed to build and test it.

| No. | Ruling | Lane, slice | What | After | Today without the owner? | What waits for the owner |
|---|---|---|---|---|---|---|
| 1 | R-637 (W18) | L39b; the sheet with L40 | The leave, turns reserved in one transaction, `admit()`, the resolver, the sheet | nothing | **Yes** | The signature on a leave |
| 2 | R-589, points 1 to 6 (W36) | L25f | `owner_place`: the signature, rounding on the phone, the port `ownerPlace` | nothing | **Yes** | The signature; one look on a real phone |
| 3 | R-641 (W42) | L25d | The real alarm: the row, one speaker, the phone's side | nothing | **Yes**; how it sounds needs a real phone | One alarm in silent mode |
| 4 | R-642 (W46) | L25e | Four health numbers, the label that keeps cloud models out, off and purge apart | nothing | **Yes**, with made-up days | The switch, and Apple's question on the phone |
| 5 | R-638 (W15) | E2 for Antigravity, then L32 | First the look at the program's tools without a sign-in; then the adapter over ACP | nothing | **The look, yes.** The adapter only when all of it was seen and is good | The first sign-in with the owner there, and the word that data use is off |
| 6 | L44, with R-108 and R-130 | L44 | The X account against a fake X; the hand-off | L42c joined | **Yes**, against the fake | The account at X, credit and a limit. A first post and answer are the owner's to try, no gate |
| 7 | R-640 (W31) | A trial on a runner; L23 for the tool; L91b for the way | Whether the sandboxed Mac app may read Notes; then the connection and three operations | The trial; the way of L91b to the owner's Mac | **The trial, yes.** The rest waits for L91b | The connection and macOS's question |
| 8 | R-639 (W30) | L92k | A look at a fake camera; later one maker's way | The fake: nothing. A maker's way: L92d | **The fake, yes** | The signature for each camera; which cameras there are |
| 9 | R-643 (W53) | L97 | The sheet, the proofs and one dialling on a fake line; then the voice | The first half: nothing. The voice: L26 | **The first half, yes** | A phone service and its limit, a lawyer's look, each call |
| 10 | R-589, W48 | L25a | Nothing new: the picture of a bot is built. Its line in L25 is corrected | | done | |
| | R-589, W51 | nobody | The watch waits for a ruling on what it can do, its pairing and key, what it shows and what it may approve | | **No** | Whether there is a watch |

Numbers 1 to 4 touch different files and can run side by side; 3 and 4 both add to the phone app's settings and join one
after the other.

## 1. L39b: a leave for a plan (R-637)

- **Files.** `daemon/src/runtime/claude-plan/admission.ts` and `runtime.ts` (`codex-plan` uses the same engine), a new
  `daemon/src/runtime/plan-leaves.ts`, the signed body with its vector, the Models page.
- **Four places keep such a run off a plan today, each by itself,** and all four have to ask `PlanLeaves.look`:
  `resolvedFor` in `daemon/src/runtime/module.ts`, the default of `laneModel` in `daemon/src/runtime/planner.ts`,
  `withoutPlans` in `daemon/src/runtime/resolve-models.ts`, and `mayUsePlans` in
  `daemon/src/model-control/automatic-facts.ts`. With one of them left out every test of admission passes and no planned
  work ever reaches a plan. `isOwnersTurn` itself stays as it is: the turn handlers, the second opinion and what Automatic
  reads of the owner's words use it for other questions.
- **Build.** `plan_leaves` and `plan_turns`. `PlanLeaves` is the only place that decides. `look` for the choice and for
  the first `admit()`, which runs before the step exists and so can ask for no reservation; `reserve` right after
  `#begin` has kept the step, as its id is a part of the identity; `send` in `#heldBack`, the last thing before
  `session.push`. `admit()` runs four times in a turn today, and none of them may take a second turn. The look-up starts
  at the root of the run and follows a hand-over to the automation that began it, by the same way as `budget.handed_on`.
  An attended root turn of the owner needs none and is not counted.
- **One chain.** `resolvedFor` asks for `talk` today, while `resolve-models.ts` gives an automation its own models or
  those of the background, and `chainFrom` in `daemon/src/runtime/worker.ts` puts the model of the lane before that
  chain. So the lane could be chosen for a plan that the automation does not name. All of them ask the one resolver for
  this run and take the first model and account of its chain; what is reserved for another account is refused.
- **After a restart** `splitAsked` in `runtime.ts` carries the question of an unfinished step into a new prompt. For a
  turn with the mark it does not: the run ends as interrupted (R-637, point 9).
- **Do not** change R-584 for the turns of the owner, the checks of space, billing and overage, or their order.
  `for-bots.ts` stays: it guards who may open the picker.
- **Done when** `plan.entry` passes on the built daemon with both stand-ins, every other test of R-637 passes with a
  kill at each step between `reserve`, `send` and `settle`, and `idle.still_day` is at 0 with a leave in place.

## 2. L25f: where the phone is, for one question (R-589)

- **Files.** The port `ownerPlace` in `daemon/src/lookups/parts.ts` exists and nobody provides it; its two callers,
  `phone` in `lookups/weather/tool.ts` and in `lookups/places/tool.ts`; `lookups/desk.ts`; the phone's location part
  beside `PhoneNotifier.swift`.
- **Build.** The signed permission. The port takes `purpose`, which each tool sets as a constant, since today both ask
  the same. The question to the phone with its id, run, purpose, revision and deadline; the phone rounds and answers, or
  says no; null after 5 seconds. Only the run of an owner's message whose device is that phone is asked for. The
  switches for the weather and for places, and full access, leave it off.
- **The cache.** `LookupDesk.ask` puts every answer into the table `cache`, under a digest of the values asked for. For a
  place of the phone it reads and writes none, fresh or old: `isKept: false` in the question, set by the two tools.
- **Asked last and once.** Both tools ask the phone before `askFirst` today, and the weather asks it once more in `goOn`.
  The phone is asked right before the request, when nothing stands before it any more. `PlaceFinder.find` looks further
  out when it found little (`AROUND`): for a place of the phone it makes one request, with the widest area at once.
- **Keep** the usual town: when the phone says nothing the weather is for it, as today.
- **Done when** every test of R-589 passes. `place.not_kept` looks for the coordinates of the test at both roundings in
  the whole data folder, and for an entry of the cache that came of them, and finds neither.

## 3. L25d: the real alarm (R-641)

- **Files.** `apps/shared/Packages/XinuReminders`, the phone's notifier, `held_firings` and the push of R-612 in the
  daemon.
- **Build.** The table `alarms`, one row a firing, written before anything is asked of a device; writing it takes the
  usual reminder from nobody. The daemon asks the one phone; the phone writes its record, sets the alarm, writes again,
  takes its own notice away, and reports; only then is it "set", and only then are the others told to give up theirs
  (`notice.gone`). Nobody waits for them; one that cannot be reached is named. No answer is `unknown`: ask what stands
  there, never set it a second time, and the usual reminder stays. Who rings in each state is the table of R-641.
- **The number of the command.** `revOf` in `daemon/src/scheduler/upcoming.ts` is a digest of text and time, without an
  order, and it comes back when a reminder is changed back. A counter for each phone goes with every command and report.
- **The push that makes up for a loss** comes through `apps/ios/NotificationService/NoticeService.swift`, which today
  takes away the phone's own notice and lets the push sound. It reads the record, which therefore lies where the
  extension can read it while the phone is locked. The trial shows whether the extension may read the system's list of
  alarms.
- **Do not** offer it for an item for which Apple's Reminders speaks, and never set one from a run that holds text from
  outside.
- **Done when** `alarm.never_silent` holds with a kill between any two steps, `alarm.one_speaker` with two phones and a
  Mac over a lost line, a late push and a restart, and both cases of `alarm.lost_answer`.

## 4. L25e: health numbers (R-642)

- **Build.** The phone reads four kinds and sends one value a day, each sending with the revision of the switch.
  `health_days` in the daemon. The answer by code where there is no model of the owner's own.
- **The restriction.** `contextPolicy()` in `daemon/src/runtime/provider-check.ts` keeps `private` and drops
  `privateSources` today, so no filter could see the label. It sets `ContextPolicy.health`; `PolicyFilter` in
  `daemon/src/models/policy-filter.ts` asks it first and lets only an endpoint pass whose socket is the installation's
  own. `daemon/src/runtime/claude-plan/tool-server.ts`, which both plans use, holds a result back before it goes to a
  running session, as it does for `train` and `space`; the turn then ends there and the run goes on with the own model
  or with code. Nobody but `contextPolicy()` makes a `ContextPolicy`, and `health.every_asker` keeps it so.
- **The talk goes on.** The label stays with its parts. `threads.labels` would hold it for the whole talk, so the
  context for a cloud model is built without those parts and with the one line in their place, before its policy is
  worked out.
- **Backups.** Leaving out `health_days` is not enough: `daemon/src/backup/snapshot.ts` copies messages, events, steps
  and every file that has a reference. In the copy, what the runs of `health_runs` made is emptied at the places that a
  purge knows (`rowPlaces` in `daemon/src/memory/purge/rows.ts`), before `readFacts` lists the files. **The update makes
  a copy of its own** in `daemon/src/update/snapshot.ts` and calls `readFacts` there itself: it calls the same function
  between `snapshotInto` and `factsOf`. The phone's mirror is out of its backups already (`Store.swift`); days that wait
  to be sent and what a widget or a notice holds must be too.
- **Off** and **delete** are two operations; the second is a purge of the kind that exists, with its card of what it
  cannot reach. In the transaction that deletes it raises the revision and sets `from`, in the switch and the ledger,
  then on the phone. The host looks at the date of each day that arrives, whatever its revision.
- **Do not** add an exception for a provider, a field for one, or a text that speaks of one.
- **Done when** every test of R-642 passes, `health.signed_cloud`, `health.midway`, `health.no_backup` and
  `health.no_rollback` first of all.

## 5. E2 and L32: Antigravity (R-638)

- **Gate 1, the look,** on a runner and without a sign-in, as was done for Codex. The list of what has to be seen stands
  in `E2-runtime-lane.md`, "Antigravity: three gates"; the result goes into `spike-results/E2.md`. It needs nothing of
  the owner.
- **Gate 2, the decision.** Only when every line was seen and is good is the adapter of L32 built: its own loop, Xinu's
  tools as the one MCP server, two folders, its vendor's hosts alone, against a stand-in, switched off. "Not seen" is no
  pass.
- **Gate 3, with the owner present:** the sign-in, the word that data use is off, the live tests.
- **Do not** make it an entry of a native chain, read its login, or send one model request at a time.
- **Done when** the tests of R-638 pass against a stand-in that can lie. That is the gate for merging; gate 3 is the
  owner's.

## 6. L44: the X account

- The brief is `L44-owners-x-account.md`, on `spike-results/L44.md`. **Begin with** the prices and reservations
  (`x.reserved`), then reading, then posting with `x.post_once`, `x.hold` and `x.series_crash`, then the hand-off, then
  the correction. The gate for merging is the fake X alone; what the owner tries later is no condition.
- **Shared with L23:** `handed_off` and the table `handoffs`. Whoever comes first writes the state for both kinds; X has
  no match in a store. `daemon/src/outbound/handoff.ts` refuses every account but `apple_messages` and lets a second copy
  through when it is named in `despite`: for `x` the first is opened, and the second never as long as the copy is
  unresolved. A confirmed copy goes the ordinary way of R-102.
- **One claim for three ways.** The interface, the browser and the hand-off call one function, which looks and writes the
  row of `x_holds` in one transaction before anything leaves. Whoever comes second gets the refusal.
- **New here:** `SeriesApprovalBody` and the state `x.looked` after a restore (`07-contracts.md`, section 13.27).
- **Do not** send a post twice to learn something, in a test at X least of all.

## 7. L23 and L91b: Notes (R-640)

- **First the trial,** on a runner with made-up notes: a sandboxed, signed build asks Notes for its folders, one note, a
  locked one and a shared one, and makes one. Which entitlement it takes, how long 5,000 notes take, what macOS asks,
  whether accounts and folders have ids that last, whether the script says for certain that a folder is the owner's
  alone, who reads a shared one, and whether it gives back the id of a new note. A no is written down, and the tool
  keeps saying why.
- **Then L91b,** with the way that it builds for Reminders: the connection `apple_notes`, `notes.find`, `get` and
  `create`. The order for a new note names Mac, account, folder, the names that were shown, generation, readers and
  digest; the Mac app reads them again right before and answers `conflict` when one is another. Where the readers cannot
  be compared it makes nothing, and the share sheet is offered. It writes the attempt under the id of the order before
  it makes the note, and the id that Notes gave back after it. An unknown outcome is said and not tried again.
- **Do not** change a note that exists, copy notes to the host, or use the helper of the host.

## 8. L92k: a look at a camera (R-639)

- **Build first with a fake camera:** `house_camera`, `house_camera_sound`, `POST /house/look` with an id good for one
  use, the revision of the camera and the open view; the frames to one device, each with the id of its look; the end by
  the clock of the house process, by the 5 seconds without a sign of the view, and by the lock, the background, the
  device's removal and the switch. `classes.ts` keeps `guarded` for all else of a camera. ST-312 is written before the
  first frame passes.
- **Then one maker's way,** when a house needs it and the maker documents it. Whether the pinned Matter library carries
  cameras is looked up then, not assumed. Ring has a documented way for developers now (R-463); whether an owner may use
  it for a house of their own is looked up then.
- **HomeKit on the phone** is a trial of its own, last.
- **Do not** write a frame anywhere, not in a test's log either.

## 9. L97: calls to businesses (R-643)

The brief is `L97-calls-to-businesses.md`.
