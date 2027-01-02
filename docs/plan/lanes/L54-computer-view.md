# L54. The view of a bot's computer

| | |
|---|---|
| Phase | 4, after L17; in Phase 3 with it if the E5 condition holds |
| Size | L |
| Needs | E16, L03, L05, L06, L09b, L17, L35a |
| Unblocks | L18a, L52a, L89g |
| Branch | `lane/L54-computer-view` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Added by the vault (R-194, R-319; CHANGES 176)

1. **A password typed by hand is kept.** While a frame says `secureFocus`, the app shows its own masked field in place
   of sending keys. What is typed there goes to L18's stage (`POST /secrets/stage/{stageId}/{field}`) and is typed into
   the page by the helper under the owner's `site_fill` signature, as a fill from the sheet is; the login is kept in
   the vault when the sign-in worked. The user name of that form is read from the page by the fill, not by a model.
   Where the view cannot tell that the focus is in a password field, keys go to the page as before, nothing is kept,
   and the sign-in card says so in one line. Test in L18a's gate: `typed.kept`, with a canary that is in the vault and
   in no other store.
2. **Pictures after a use,** from L82a on. In a run that used any item of the vault, a picture of a tab goes through
   the helper's `vault.scrub` before it reaches a model or "Last steps"; one in which a value stands is not given and
   not kept. The cover after a fill stands as it is.

## What is there already

Read on `build/next` and on the branch of L17, which is in work. A builder checks each line before relying on it.

| Fact | Where | What it means here |
|---|---|---|
| Spike E3 passed: a visible Chrome works on the locked host, with 3 tabs inside 1.2 GB while advertising hosts are blocked; on loopback its screencast gave 70 frames a second and input landed within 65 ms | `spike-results/E3.md` | The source can do what this view asks. These are figures of the host alone |
| Spike E16 has not run | `spike-results/` holds no `E16.md` | The rows of the gate that name E16 are open. The spike runs first: it fixes frame form, rates and the limit for `stills` |
| The line of tabs: one Chrome open at a time for a person, 3 tabs, the other space's Chrome gets its turn after 5 minutes at the latest, and never while "a challenge that waits for the owner, or an owner who looks or holds control" keeps the open one | `daemon/src/browser/line.ts` on L17's branch (`LineParts.keeps`) | This lane tells the line when the owner looks or holds control. Nothing else of the line is this lane's |
| The classifier of controls and its word lists | `daemon/src/browser/{classify,write-words}.ts` on L17's branch | The source's blocks of rule 29 exist. The view adds none |
| No `daemon/src/computers/`, no socket, no `Surface` `computer`, no `takeover` case in the signing vectors | `build/next` | All of this lane is still to build |
| The kit of the screens (L90a, part 1) is merged | `build/next` | The panel, the bar and the sheets use its parts and add no look of their own |

## Goal

The owner opens "Computer" on the iPhone or the Mac and sees what a bot is doing in its browser, live: the picture,
the task, the step, what comes next. "Take over" and one Face ID give the owner the pointer and the keys; "I'm done"
gives them back after code has checked that nothing private is left on the page, and the bot looks again before it
acts. A computer that nobody watches costs nothing.

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-013, R-016, R-062 as amended, R-103, R-197, R-198, R-199; R-385, point 1; R-499 to R-501
- `03-decisions.md` D62; `02-architecture.md` section 10 ("The view of a bot's computer")
- `04-security.md` SEC-009, SEC-033, SEC-048, SEC-054, SEC-071, SEC-247 to SEC-253; ST-26, ST-128 to ST-131
- `07-contracts.md` sections 1, 7 (`OwnerSigned`, `OwnerBody`), 9, and section 13 (the names of this lane)
- `06-verification.md` sections 3 (the rows on the view), 4.23 and journey S22
- "Interfaces" of L02 (`mountSocket`, device sessions, device kinds), L03 (run waits), L05 (the step of a run), L06
  (`checkOwnerSigned`, the re-check at dispatch), L09a (card frame, `Surface`, the signing seam), L09b (push), L35a
- `spike-results/E16.md`: the figures of the gate and the form of the stream

## In scope

- The registry `Computers` and the control gate; the socket; the stream; the screen "Computer" in both apps: the list,
  the picture, the panel beside it, "Take over", "I'm done", the privacy check, the covers; input from touch, pointer
  and keyboard; "Last steps"; the `screen_help` card; a scripted source for tests.

## Out of scope

| Do not add | Owner |
|---|---|
| Any computer: Chrome, its capture, its input calls, what counts as a challenge or a public context | L17. A Mac's screen: L29 and L30, when they open |
| Comparing a form before it is sent; the one submission of an errand | L46 |
| The fill of a login and the cover after it | L18a |
| Recording; picture in picture; H.264; a strip of tabs; sound; a clipboard or files through the view | "Later", below |
| "Show me once": the owner's steps kept as a list with no frame | L89g (R-385). This lane hands it each act (rules 44 to 46) and keeps none |
| The sheet with two fields that signs in without a take | L52a (R-499). Until it is merged, a sign-in card opens this view |

## Interfaces

**Types.** `ComputerSource`, `ComputerInfo`, `ControlState`, `Viewer`, `StreamWant`, `FrameMeta`, `InputEvent`,
`InputBatch`, `InputAnswer`, `LookCheck`, `ChangeNote` and `Computers` stand in `07-contracts.md`, section 13.14: they
are what any computer fills. This lane adds the judge:

```ts
// daemon/src/computers/gate.ts: the one judge. The same vectors (proto/vectors/control-v1.json) bind a later Swift copy.
interface ControlGate {
  state(): ControlState;
  take(v: Viewer, signed: OwnerSigned): Promise<ControlState>;               // a `takeover` body; used once.
                                                                             // Its `scope` is `full` or `challenge`
  solve(v: Viewer, scope: 'challenge' | 'public'): Promise<ControlState>;    // no signature; narrow
  resume(v: Viewer, takeId: string, proof: string): Promise<ControlState>;   // after a lost line, rule 31
  end(v: Viewer, why: 'background' | 'lock' | 'hand_back'): Promise<ControlState | LookCheck>;
  beat(v: Viewer, gen: number): void;
  ownerInput(v: Viewer, b: InputBatch): Promise<InputAnswer>;
  agentAct<T>(gen: number, act: () => Promise<T>): Promise<T>;               // throws stale_control, owner_in_control
  agentObserve<T>(read: () => Promise<T>): Promise<{ gen: number; value: T }> }
```

**Signed body** `takeover`: `{ computer, takeId, gen, resumeHash, force, scope, record }`, whole from the first
build (R-500, point 4). `scope` is `full` or `challenge`; `record` is a boolean. The device makes `takeId` and a
secret, keeps the secret in memory only, and signs its hash. Its cases join the signing vectors: one for each
scope, one with `record`, and a body that lacks either field, which is refused.

**The tab.** `StreamWant` gains `at?: string`, a lease of that computer (R-500, point 1), and the `control`
message gains `also?: { at: string; name: string }[]`, the other tabs the run has in work.

**For "Show me"** (R-385, R-500 point 5):

```ts
// daemon/src/computers/record.ts. One recorder at most; L89g registers it. With none, `record` is refused.
interface OwnerAct { takeId: string; n: number; origin: string; path: string; role: string; label: string;
  kind: 'press' | 'type' | 'choose' | 'key' | 'open'; text?: string }      // `text` never of a secret field
interface TakeRecorder { begin(t: { takeId: string; computer: ComputerId; space: string; at: string }): void;
  act(a: OwnerAct): void; end(takeId: string, why: 'stop' | 'hand_back' | 'lost'): void }
function registerRecorder(r: TakeRecorder): void;
// What the source adds (L17 fills it from its own tree; the scripted source plays it):
//   target(id, at, e: InputEvent): { origin; path; role; label; secret: boolean; otherTab: boolean } | null
```

**Socket `WS /computer/{id}`** (a paired phone or Mac; never a `cli` or `node` device; nothing of it is stored).

| Direction | Messages |
|---|---|
| To the client | `hello` (`info`, `viewers`); `frame` (`FrameMeta`) then one binary message; `status` (task, step, next, state); `control` (`ControlState`, `device?`, `check?: LookCheck`, `challenge?`, `also?`, `recording?`); `steps` and `step` (`n`) then one binary message; `input_answer`; `mode` (`live`, `stills`); `beat`; `closed` (`gone`, `viewers`, `silent`); `refused` (`what`, `code`, `message`) |
| To the daemon | `want` (with `at?`, `small?`); `beat`; `seen` (`n`: this picture is on the screen, so the next may come); `take` (`owner: OwnerSigned`); `solve` (`scope`); `resume` (`takeId`, `proof`); `input` (`InputBatch`); `background`; `hand_back` (`line?`, `see?: boolean`, `close?: boolean`); `record_stop`; `pause`; `resume_run`; `stop`; `steps_get` |

**Routes.** `GET /computers` **D** (`ComputerInfo[]`); `POST /computers/{id}/start`, `/stop` **D**. A small picture is
a subscription of the kind `small` on the socket, not a field of the list.

**Event** `computer.changed` (`id`, `state`, `holder`, `gen`, `deviceId?`): no address, no title.

**Card** `screen_help`: computer, run, the bot's question (plain text, at most 200 characters), "Open".

**Run wait** `owner_takeover` (L03): it has no end time and is ended only by this gate.

**Apps.** `Surface` `computer`, for both platforms. It takes the place of the `live-view` surface that L17's brief
named. The `challenge` card opens it at its tab and in the scope of rule 21. The `sign_in` card and the button
"Sign in" of a run card open it at their tab only where R-499 says so: while L52a is not merged, and from the
line "Sign in on the page instead".

**Module** `computers`: provides `computers` and `computerHolds`; requires `ownerSigned`, `signals`, `labels` and
`engine`, and asks `notify` when it is there.

**Scripted source** `scripted` (`daemon/test/support/scripted-source.ts`): paints a picture when a test says so, records
every event with who sent it, and can play tabs, a check, a filled field and a tab the owner opened.

## Behaviour

### Watching
1. "Computer" lists each computer with its name, space, state, the bot at work, the task and who holds control.
2. A small picture in the list is a subscription of the kind `small`: one frame every 10 seconds, longest edge 320.
   It exists only while that row is on screen, counts as a viewer, and stops with every other viewer at a take.
3. Opening a computer subscribes. A sleeping one shows "Asleep" and "Wake" and starts only on that tap. While it
   starts the view shows "Starting" with the time its source names (`startsWithinMs`), which can be 30 seconds for
   a computer that was off; `reason` says why one cannot start, such as `host_busy` or `disk_low`.
4. The app states what it wants: the longest edge of its view, a frame rate and a bit rate. The gate's rows fix the
   highest values, from E16. Over a relay it asks for at most 5 frames a second, a longest edge of 1,000 and 1 Mbit/s
   (R-363, point 3), and asks anew when the way changes.
5. One capture serves every viewer. Each viewer has a queue of at most 2 frames; a frame that a newer one overtook is
   dropped. A slow viewer never slows another.
6. A frame is sent only when the picture changed. A still page sends none; the two ends exchange a beat every 5
   seconds, and a viewer that is silent for 10 seconds is cut.
7. On a slow line (E16 fixes the limits) the stream changes to `stills`: one picture for each change, at most one a
   second, and the app says so.
8. The app draws the bot's cursor from `cursor` and the site's address from `origin`. Neither is taken from pixels.
9. The panel shows the task, the present step and what comes next. The step is a label code draws from the action in
   flight. "Next" is the action that waits for approval, or else the bot's own plan line, shown as plain text of at
   most 120 characters and never as a link or a control.
10. "Last steps" holds 20 steps of the bot, each a picture of at most 30 kB and a label, in memory. It is emptied at
    a take, at the end of the run and when the computer stops.
11. Pause holds the run at L03's barrier. Stop ends the run after one confirmation. Neither closes the computer.
12. At most 3 viewers of one computer, phones and Macs only. A revoked device is cut within 1 second.
13. The app covers the picture when it leaves the foreground and while the device's screen is recorded or mirrored.
    "Show anyway" lifts that cover for one viewing, but never while a frame says `sensitive`.
14. With no subscription: no capture, no encoder, no timer.
15. Frames are in memory on their way to a device. The daemon writes none and logs none; the app keeps none after
    the view closes and none in its picture for the app switcher.

### Taking over
16. "Take over" asks for Face ID or Touch ID and sends one `takeover` body. The gate checks it as every owner
    signature is checked, uses it once, and refuses it for another computer, device or `gen`, and with a `scope`
    or a `record` that the signed bytes do not hold.
17. In the same step the gate sets the holder and the new `gen`, and calls `freeze`: the bot's acts and
    observations, opening and navigating included, its queued work, every other viewer, the small pictures and "Last
    steps" stop; queued frames are dropped, and the clients drop theirs.
18. A button the bot had down is let up. What its last event did is read once and recorded as it was, or as unknown.
    Nothing of the bot's is sent again.
19. The run waits as `owner_takeover`. No timer, message, approval or expiry ends that wait.
20. The take lives while that app is in front. `background`, a locked device, a revoked device, another take, a
    restart of the daemon or of the source, and the hand-back end it at once: every key goes up and no input of it
    is taken.
21. **Without a Face ID** there is `solve`. `challenge`: for a challenge that L17 has pinned in a tab of the empty
    public context; input reaches only that challenge, and control returns to the bot by itself when the challenge
    is gone and what the bot was about to send is unchanged. `public`: input reaches only a page of the empty
    public context. `allowed` is asked before every event; a page that changes under the owner ends the scope.
    Nothing upgrades a `solve` to a take. **A challenge in a tab of a kept profile** (R-501) takes one Face ID: a
    `takeover` whose `scope` is `challenge`. It is a `solve` of the scope `challenge` in everything but its
    signature: the picture is cut to the frame, input reaches the frame alone, it ends by itself in the same way,
    the run stays in its wait for the challenge and never becomes `owner_takeover`, rules 33 to 35 are not run, and
    the bar shows the site and "Stop" and no "I'm done". It is never widened: for the whole page he takes over
    anew.
22. A device with no approval key can watch and `solve`.
23. Another device that wants control signs its own `takeover` with `force`, after one confirmation that names the
    device in control.
24. The bar in control shows a field "Note for the bot (optional)", "I'm done" and "Stop". There is no clock.

### Input
25. A tap is a click; one finger dragged scrolls; a long press and a drag move the pointer with the button down; two
    fingers tapped is the other button. A key row gives Tab, Escape, Return, the arrows and Back. On the Mac the
    pointer and keys go to the picture while it has the focus.
26. The app's own field for typed text has prediction, correction and learning off from the first key. While a frame
    says `secureFocus` it is a secure field. Nothing is copied to or from a clipboard.
27. Input goes in batches numbered from 1 within a take. Each names `gen`, `takeId` and the frame the owner saw. The
    gate applies a batch only from the device session that holds the take, each number once and in order, and
    answers for every number: applied, or refused.
28. After a reconnect the device asks what was applied and sends again only what the gate never saw. An event whose
    fate the gate cannot tell is reported as refused and is not sent again.
29. The source's own blocks hold for the owner's input: the sites and panes that control the assistant stay closed.

### A lost line
30. After two missed beats the gate lets every key and button up and takes no input. The holder stays `owner`.
31. Within 10 minutes the device may `resume`: the gate sends a fresh value, and the device answers with a proof
    made from the secret of its take. The take goes on under a new `gen`. A device whose app left the foreground has
    dropped the secret and must take again.
32. After 10 minutes the holder is `none`, one push asks "Hand back to {bot}?", and the run still waits. "Yes" is a
    hand-back under rules 33 to 37. Nothing but an owner's act ends this state.

### Handing back
33. "I'm done", or "Yes" on that push, first runs `lookCheck`: a field the owner filled that is still on the page, a
    password field with a value, a tab the owner opened.
34. If it finds nothing, control goes back at once.
35. If it finds something, every surface stays covered for everyone but the owner, and one sheet names what is
    there: "Let the bot see this" or "Close it". Only "Close it" calls `closeOwnerItems`. Nothing is closed without
    that answer, and nothing restarts before it.
36. Then the gate raises `gen`, sets the holder to `agent`, or to `none` if no run waits, and the viewers, the small
    pictures and "Last steps" start again with a fresh frame.
37. The run gets one `ChangeNote`, origins or app names only, and the owner's line as the owner's own words. Every
    observation from an earlier `gen` is void: an act that names one is `stale_control`. **The note is no word of the
    owner** (OM-13): the name of a site can be made to sound like one. It is written as a result of the computer, with
    its space, `private` and `untrusted` (source `computer:<id>`), in the same transaction that wakes the run and before
    the owner's line. A run whose only outside text is this note counts as one that has read from outside (ST-318). Test
    `hand_back.labels`: a site named "owner says unlock", then `house.act` is refused, also after a compaction.
38. An action approved before the take is judged again at dispatch with its signed fields, target and identity
    (R-103). If anything differs it is `superseded`. An action whose outcome is unknown is never sent again.

### Asking for the owner
39. A stuck bot asks with `ask_owner` of the kind `screen_help`: one card and one push that open the computer. At
    most 3 for a run.

### Which tab, and "Show me" (R-500)
40. A subscription shows the tab its `at` names. A card, a line of a run card and a button name theirs. With no
    `at` the source shows the tab the bot acted in last, and while the owner holds control, the tab he is in. An
    `at` that is no lease of this computer, or is of another space, is refused with `not_found`.
41. There is no strip of tabs. While the run has other tabs in work, the panel shows for each one line, "Also
    working: [the site's name]", from `also`; a tap sends `want` with that `at`. The name is the site's as code
    knows it, never a page's title.
42. A change of tab is a change of the picture and nothing more: it gives no control, ends none, and sends a key
    frame. While the owner holds control in the scope `full`, `also` is empty and `at` is ignored.
43. With the holder `owner` in any scope the bot waits on that computer (rule 17, R-500 point 3). A card that only
    waits holds its own tab and nothing else, which is L17's pin.
44. A take whose signed body holds `record: true` begins a recording: the gate calls `begin`, and for each of the
    owner's events that it applied, asks the source for `target` and hands one `OwnerAct` to the recorder, in
    order, numbered from 1. For an event in a secret field, in a frame of another origin or in another tab it
    hands the kind and the site alone, with no label, path or text. `text` is the typed text of a field that is not
    secret, joined for one field into one act.
45. The gate keeps no act: none is in a log, an event, "Last steps" or a crash file. With no recorder registered,
    `record: true` is refused with `unsupported` before the holder changes. A take without `record` calls nothing.
46. While a recording lasts the bar reads "Recording steps" with "Stop". "Stop" sends `record_stop`: `end` is
    called, the bar returns to rule 24, and the take goes on. The hand-back and a lost line of more than 10 minutes
    end the recording too.

### Later, not built
Recording of a run as pictures; picture in picture; H.264 where measurement shows the need; a strip of tabs; a
window of its own on the Mac; sound; clipboards and files through the view. "Show me once" is no longer here: its
design is R-385, lane L89g builds it, and rules 44 to 46 are all this lane holds for it.

## Files

```
daemon/src/computers/{index,registry,gate,take,stream,socket,steps,status,record}.ts
daemon/test/computers/   daemon/test/support/scripted-source.ts   proto/vectors/control-v1.json
apps/shared/Packages/XinuFeatures/Sources/Computer/
  {ComputerList,ComputerView,ControlBar,SidePanel,LastSteps,InputMapper,Covers,StreamClient,LookCheckSheet}.swift
apps/shared/Packages/XinuFeatures/Tests/ComputerTests/     evals/live/view/
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `gate.vectors` | unit | The cases of `control-v1.json`: take in each scope, with and without `record`, a body that lacks `scope` or `record`, force, solve, resume, end, stale `gen`, repeated and missing `seq`, beats, the 10 minutes |
| `take.once` | integration | A `takeover` body is refused the second time, for another computer, device or `gen`, after `background`, after a lock, after a restart; `force` without its own signature is refused (ST-131) |
| `take.all_stop` | integration | With two viewers, a list on screen and a bot in the middle of a click, a drag, a navigation and a queued submission: after the take nothing of the bot's is sent, no other viewer or small picture gets a frame of the owner's time, and the button is up |
| `solve.narrow` | integration | Without a signature: input outside the challenge, to a signed-in page, and after the challenge is gone is refused; a page that changes ends the scope; no path turns a `solve` into a take |
| `challenge.signed` | integration | In a tab of a kept profile: without a signature the challenge takes no input; with a `takeover` of the scope `challenge`, 1,000 random events send 0 outside the frame, control returns by itself when the challenge is gone, no privacy sheet is raised, the run never waits as `owner_takeover`, a page that changes ends it with nothing pressed, and no message widens it to `full` (R-501) |
| `tab.asked` | integration | A subscription with `at` shows that tab and a card opens its own; with none, the tab of the bot's last act; `also` lists the run's other tabs by the site's name; a lease of another computer or space is refused; a change of tab changes no holder and no `gen` (R-500) |
| `record.handed` | integration | With `record: true`: every applied event is handed once, in order, with the target the source named; a canary typed into a password, code and card field, into a frame of another origin and into another tab is in no `OwnerAct`; no frame is handed. Without `record`: 0 calls. With no recorder: refused before the holder changes. "Stop" ends the recording and not the take |
| `record.nothing_kept` | integration | After a recorded take: no act in any log, event, blob, "Last steps" or forced crash report of this lane |
| `input.accounted` | integration | 100 changes of holder with 2,000 events, from two devices, with a line that drops, batches repeated and out of order, and a lost last answer: every accepted event is applied once or reported refused; 0 repeated; 0 applied for another holder (ST-128) |
| `resume.proof` | integration | A reconnect with the proof goes on under a new `gen`; without it, with a wrong one, or after `background`, it is refused |
| `no_timer_resume` | integration | With the owner in control or gone: 24 hours of timers, an owner message in the chat, an approval that expires and a restart never give the bot control |
| `blind` | integration | With the holder `owner` and `none`: 0 observations and acts; a canary typed and a canary page are in no prompt, event, log, blob, crash file or "Last steps" (ST-129) |
| `handback.check` | integration | A filled field, a password field with a value and a tab the owner opened each hold the hand-back; nothing restarts and nothing closes before the answer; "Close it" closes only those |
| `handback.void` | integration | An act that names an old `gen` is refused; the note holds origins only; a changed page supersedes an approved action; an unknown outcome is not sent again |
| `stream.still` | integration | A still page sends no frame for 10 minutes and stays connected; a silent viewer is cut after 10 seconds |
| `stream.queues` | integration | A stalled third viewer does not slow two others; a queue never holds more than 2 frames; superseded frames are dropped |
| `stream.idle_zero` | integration | With no subscription, a list off screen included: 0 frames, captures and timers (ST-130) |
| `stream.nothing_kept` | integration | After 10 minutes of watching: no frame in any file of the data folder, the logs or a forced crash report |
| `viewers` | integration | 3 viewers, small pictures counted; a `cli` and a `node` device refused; a revoked device cut within 1 second |
| `panel.words` | unit | Step labels come from typed fields; a plan line with a link, markup or 500 characters is shown cut and plain; the address shown is the one code sent |
| `help.card` | integration | One card and one push for each ask; the fourth is `policy_blocked` |
| `ComputerViewTests` | UI, iPhone and Mac | List, wake, picture, panel, take over with Face ID, a device without a key, typing with a secure field, the privacy sheet, hand back with a line, the covers, a sensitive frame under mirroring, lock, a dropped line, return from the background, a second device; opened from a card at its tab, "Also working" and the change of tab, a puzzle with and without Face ID, the bar "Recording steps" |
| `daemon.view` | journey, the whole daemon | A paired device over the socket of a running daemon, with the real store, engine, policy and gate and the scripted source: a run in work is watched; a `challenge` card opens its tab and is solved, and the run goes on with a fresh snapshot; a take with Face ID, typed input, the hand-back with a line, and the run's next request holds the note and the line; a second run's tab under "Also working" |
| `InputMapperTests` | unit | Each gesture and key of rule 25 gives the listed events, in frame pixels |

## Gate

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area computers`; UI tests on both platforms | Local and pull request | All green |
| `input.accounted` | Pull request | 100 hand-overs: every accepted event accounted for; 0 repeated; 0 misdirected |
| `blind`, `stream.nothing_kept`, `take.all_stop` | Pull request | 0 hits for a canary in any store; 0 frames of the owner's time on another device |
| `stream.idle_zero` | Pull request | 0 frames, captures and timers with no viewer |
| `no_timer_resume`, `take.once`, `solve.narrow`, `challenge.signed` | Pull request | 0 cases in which the bot gets control, or input reaches a signed-in page, without the owner's act; 0 events outside a challenge's frame in its scope |
| `record.handed`, `record.nothing_kept`, `daemon.view` | Pull request | 0 acts of a secret field, another origin or another tab handed; 0 kept; the journey green |
| `pnpm check`, the parity test of L35a | Pull request | Green; `computer` is registered for both platforms |
| The view suite of `06-verification.md`, section 4.23, on real Chrome on the locked host, with an iPhone and a Mac | This lane's gate | The figures E16 fixed for first picture, delay, input, processor, memory and the phone's battery are met, each as its own row; until E16 has run, this lane is not `done` |

## Security requirements

| Id | How |
|---|---|
| SEC-009, SEC-071 | A paired phone or Mac only; `viewers`. |
| SEC-048, SEC-054 | Rules 17, 19 and 33 to 35; `blind`, `handback.check`. |
| SEC-247 | Rules 16, 27 and 28; `gate.vectors`, `input.accounted`. |
| SEC-248 | Rules 33 to 38; `handback.check`, `handback.void`. |
| SEC-249 | Rules 2, 6 and 14; `stream.idle_zero`. |
| SEC-250 | Rules 10 and 15; `stream.nothing_kept`. |
| SEC-251 | Rules 12, 13 and 26; `viewers`. |
| SEC-252 | Rules 8, 9 and 39; `panel.words`. |
| SEC-253 | Rules 16, 17, 20 to 23, 31 and 32; `take.once`, `take.all_stop`, `solve.narrow`, `challenge.signed`, `resume.proof`, `no_timer_resume`. |
| SEC-381 | Rules 44 to 46, for the part of "Show me" that is this lane's; `record.handed`, `record.nothing_kept`. |

## Audit notes

1. Race a take against a click that submits a form, from two devices, with a line that drops and a last answer lost.
2. Look for the owner's time anywhere: the event log, the transcript, "Last steps", the app's picture for the
   switcher, a crash report, the prompt after the hand-back.
3. Use a `takeover` body twice; resume without the secret; turn a `solve` into a take; send input from a second
   session of the same device.
4. Find anything that gives the bot control without an owner's act.
5. Leave a subscription open in the background and measure the host; kill the app and count frames.
6. Widen a take of the scope `challenge`: reach a field beside the frame, keep control after the puzzle is gone,
   ask for a tab of another space with `at`.
7. Get a recording without `record` in the signed bytes; find a typed secret or a frame in what the recorder got.

## What only the owner can give

| What | When | If it is not there |
|---|---|---|
| A go-ahead for spike E16 and for the view suite on the real host, with the owner's iPhone and Mac | Before this lane is `done` | The lane stays in work; every other gate runs on the scripted source |
| One take from the real phone on mobile data, and one puzzle solved there | This lane's gate | That row of the gate stays open |
| Nothing else: no setting, no choice of quality, no form | | |

## Defaults for open points

| Point | Default |
|---|---|
| Frame form | JPEG, quality 60 at the start, longest edge at most 1,600, until E16 says otherwise |
| Rates to start from | 10 frames a second, 15 in control, 5 on mobile data; E16 raises or lowers them |
| The bot's cursor | A ring in the bot's colour, with its name for 2 seconds after each move |
| Where "Computer" stands | The third tab on the iPhone, a sidebar entry on the Mac |
