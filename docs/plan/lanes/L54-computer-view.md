# L54. The view of a bot's computer

| | |
|---|---|
| Phase | L54a: 4, first in the phase; in Phase 3, before L17, if the E5 condition holds. L54b: 5 |
| Size | L54a: L. L54b: M |
| Needs | L54a: L03, L05, L06, L09b, L35a. L54b: L25a, L54a |
| Unblocks | L54a: L17, L54b. L54b: nothing |
| Branch | `lane/L54a-computer-view`, `lane/L54b-computer-view-polish` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner opens "Computer" on the iPhone or the Mac and sees what a bot is doing on its computer, live: the picture,
the task, the step, what comes next. One tap takes the pointer and the keys, with one Face ID where the computer holds
a sign-in of the owner; "I'm done" gives them back, and the bot looks again before it acts. Nothing the owner types or sees while in control reaches a model, a log or the disk, and a
computer that nobody watches costs nothing.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L54a, watch and take over | 4 | L03, L05, L06, L09b, L35a | 1 to 46 | all but those below | first table | "Gate, L54a" |
| L54b, polish | 5 | L25a, L54a | 47 to 53 | `Computer/{PictureInPicture,Video,Record,Tabs}`, `daemon/src/computers/record.ts` | second table | "Gate, L54b" |

L54a is built against a scripted source and has no need of a real computer. L17 then registers the browser as the first
real source and builds no view of its own: its rules 34 to 37 and its socket are replaced by this lane.

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-013, R-062 as amended, R-103, R-197, R-198, R-199
- `03-decisions.md` D62; `02-architecture.md` section 10 ("The view of a bot's computer")
- `04-security.md` SEC-009, SEC-033, SEC-048, SEC-054, SEC-071, SEC-247 to SEC-253; ST-26, ST-128 to ST-131
- `07-contracts.md` sections 3 (`computer.changed`), 4 (`GET /computers`, `POST /computers/{id}/start`, `/stop`,
  `WS /computer/{id}`), 5 (`screen_help`), 7 ("A bot's computer, as the view sees it"), 9 (`owner_in_control`,
  `stale_control`), 11 (the rows on the view)
- `06-verification.md` section 3 (the rows on the view) and journey S22
- "Interfaces" of L02 (`mountSocket`, device sessions), L03 (run states, `needs`), L05 (`RunStatusPort`), L06 (the
  re-check at dispatch), L09a (card framework, `Surface`), L09b (push), L35a (the macOS side of the seams)

## In scope

- **L54a.** The registry `Computers` and the control gate; the routes and the socket; pacing of the stream; the screen
  "Computer" in both apps with its list, the picture, the panel beside it, take over and hand back, the covers; input
  from touch, pointer and keyboard; "Last steps"; the `screen_help` card; a scripted source for tests; the measures.
- **L54b.** Picture in picture on the iPhone, H.264 where a source offers it, "Record", the strip of tabs or windows,
  several view windows on the Mac.

## Out of scope

| Do not add | Owner |
|---|---|
| Any computer: Chrome, a desktop, a guest, a container, their life cycle, capture and input delivery | L17 (browser), L29 and L30b (a Mac's screen), the lanes of R-220 onward |
| The dark hold of a fill, challenge detection, pins | L17, L18a |
| Sound from the computer; the computer's clipboard on the device; file transfer through the view | nobody in this version |
| "Show me once" | "Later", below |
| A relay or a media server outside the host | nobody (D62) |

## Interfaces

**Types** are those of `07-contracts.md`, section 7: `ComputerSource`, `ComputerInfo`, `ControlState`, `StreamWant`,
`FrameMeta`, `InputBatch`, `ChangeNote`, `Computers`. This lane adds:

```ts
// daemon/src/computers/gate.ts: the one judge of who may act. A source in the daemon uses it as it is; a source in a
// helper uses the Swift copy and the same vectors (proto/vectors/control-v1.json).
interface ControlGate {
  state(): ControlState;
  take(deviceId: string, expectGen: number, force: boolean, signed?: OwnerSigned): ControlState;   // owner; throws owner_in_control
  // scope 'full' needs `signed` when the computer reports signedIn; without it the scope is 'limited' (rule 18)
  handBack(deviceId: string, expectGen: number): ControlState;
  beat(deviceId: string, gen: number): void;
  agentAct<T>(gen: number, act: () => Promise<T>): Promise<T>;                  // throws stale_control, owner_in_control
  agentObserve<T>(read: () => Promise<T>): Promise<{ gen: number; value: T }>;  // throws owner_in_control
  ownerInput(b: InputBatch, apply: (e: InputEvent) => Promise<void>): Promise<{ applied: number }>;
}

// what the panel shows; from L05 and L03, drawn by code
interface RunStatus { runId: string; bot: string; task: string; step?: string; next?: string; state: RunState; needs?: string }
interface RunStatusPort { status(runId: string): RunStatus | undefined; onStatus(fn: (s: RunStatus) => void): () => void }

interface ReplayStep { n: number; t: number; label: string; thumb: Uint8Array }   // memory only, at most 20, bot steps only
```

**Socket `WS /computer/{id}`** (SEC-009; a paired device; messages join `proto/schema/` and are never stored).

| Direction | Messages |
|---|---|
| To the client | `hello` (`info: ComputerInfo`, `codecs`, `viewers`); `frame` (`FrameMeta`) followed by one binary frame; `status` (`RunStatus` or none); `control` (`ControlState`, `note?: ChangeNote`); `replay` (`steps`, without pictures) and `replay_frame` (`n`) followed by one binary picture; `input_ack` (`gen`, `seq`); `mode` (`live` or `stills`, `reason`); `closed` (`reason`) |
| To the daemon | `ack` (`n`, `rttMs`); `want` (`StreamWant`); `take` (`expectGen`, `force?`, `owner?: OwnerSigned`); `input` (`InputBatch`); `beat` (`gen`); `background`; `hand_back` (`expectGen`, `line?`, `closeMine: boolean`); `pause`; `resume`; `stop`; `replay_get` |

**Signed body.** `OwnerBody` of kind `takeover`: `{ computer, deviceId, takeId, gen }`, signed with the approval key
(Face ID or Touch ID). `takeId` is a random value the app makes and keeps in memory only. The gate checks the signature
itself (R-016); a source in a helper checks it there. Its case joins `proto/vectors/signing-v1.json`.

`ComputerInfo` carries `signedIn`, which the source sets by code: true for a browser whose profile holds a signed-in
site, and for every Mac's screen. `ControlState` carries `scope`: `full` or `limited`.

**Routes.** `GET /computers` **D**: `ComputerInfo[]`, each with `thumb?` only when asked with `?thumbs=1`.
`POST /computers/{id}/start` **D**, `POST /computers/{id}/stop` **D** (`force?`).

**Event** `computer.changed` (`id`, `state`, `holder`, `gen`, `deviceId?`): metadata. It carries no address and no title.

**Card** `screen_help`: `computer`, `runId`, the bot's question (at most 200 characters, plain text), "Open".

**Tool side.** Every result of a tool that observes a computer carries `gen`; every call that acts on one names the
`gen` it observed. L17, L29 and the later sources do this through `ControlGate`. The `ask_owner` tool of L05 gains the
kind `screen_help` with a `computer` id.

**Apps.** `Surface` `computer`, registered for both platforms, with the parts `ComputerList`, `ComputerView`,
`ControlBar`, `SidePanel`, `LastSteps`. It replaces the `Surface` `live-view` of L17; the `challenge` and `sign_in`
cards open it for their computer.

**Module** `computers`: provides `Computers`, `ControlGate`; requires `Gateway`, `RunStatusPort`, `Policy`, `Push`.

**Scripted source** `test`: `daemon/test/support/scripted-source.ts`, a `ComputerSource` that paints numbered frames
and records every input with its `gen`, `seq` and time. It is the fixture of every test here and of L17's own.

## Behaviour

### L54a: the list
1. "Computer" is a top-level screen in both apps. It lists each computer with its name, its space, its state, the bot
   at work, the task in one sentence and who holds control.
2. While the list is on screen it asks for small pictures every 10 seconds, only for computers that are awake. A
   sleeping computer shows no picture and is not started for one. When the list leaves the screen the asking stops.
3. A badge on the tab shows the count of computers where a bot waits for the owner (`needs` set, or holder `none`).

### L54a: the picture
4. Opening a computer opens the socket. An awake one sends `hello` and a key frame; a sleeping one shows "Asleep" and
   "Wake", and starts only on that tap.
5. The app states what it wants (`want`): the longest edge of its view in pixels, 15 frames a second, 30 while this
   device holds control, the bit rate of rule 8, and the codecs it can show. It sends `want` again on rotation, on a
   change of size and on a change of network.
6. A frame is sent only after the frame before it was acknowledged, and only when the picture changed. A still page
   sends nothing.
7. The source's own pointer of the bot is never in the pixels. The app draws it from `cursor`, with the bot's colour.
8. **Rates.** On the home network 4,000 kbit/s at most; on mobile data 800, and 5 to 10 frames. From `rttMs` and the
   bytes acknowledged the daemon lowers quality first, then the frame rate, then the size.
9. **Stills.** Below 200 kbit/s, or with a round trip over 800 ms for 3 seconds, the stream changes to `stills`: one
   picture for each change and at most one a second. The app says "Slow connection: still pictures". It returns to
   `live` after 10 good seconds.
10. Pinch zooms and pans the picture on the device only. A double tap returns to the whole picture. Rotation and full
    screen change `want`.
11. The stream closes 3 seconds after its last acknowledged frame, when the app leaves the foreground, and when the
    device is revoked. The source stops capturing when its last stream closes.
12. At most 3 viewers of one computer. A fourth is told who watches.

### L54a: beside the picture
13. The panel shows, from `RunStatus`: the task, the present step, what comes next, and the run's state. The step is
    a label that code draws from the action in flight ("Typing in 'Search'", with the site or the app). `next` is the
    action that waits for the owner's approval, or else the bot's own plan line; a plan line is the bot's words, is
    shown as plain text of at most 120 characters, and is never a link or a control.
14. On the iPhone the panel is a sheet under the picture that can be pulled up; in landscape and on the Mac it stands
    at the side. With no run on the computer it shows "Nobody is working here".
15. **Last steps** shows up to 20 steps of the bot, each a small picture and its label, newest first. They are held in
    the daemon's memory only, hold only steps of the bot, and are dropped when the owner takes control, when the run
    ends and when the computer stops.
16. Pause holds the run at L03's barrier and leaves the computer as it is. Resume ends it. Stop ends the run after a
    confirmation; it does not close the computer.
17. An action that waits for approval shows its card over the panel, so that the owner sees the page and the question
    together.

### L54a: taking over
18. "Take over" is one tap on any paired device, at any time, also with no run at work. Where `signedIn` is true
    the app then asks for Face ID or Touch ID once and sends the signed `takeover` body; the take then has the
    scope `full`. Where `signedIn` is false nothing is asked and the scope is `full`. Where it is true and no
    valid signature comes, the scope is `limited`: the source applies the owner's input only to pages of its
    public context and to a tab whose challenge waits, and only until that challenge is gone. A Mac's screen has
    no `limited` scope: there a take without a signature is refused.
19. The gate sets the holder to `owner` and raises `gen` first; then it drops the bot's queued acts; an act in delivery
    ends its present event, so a button that went down comes up, and is recorded with its true result.
20. The run waits with `needs: owner_takeover`. Its budget clock for waiting is the one of an approval.
21. From the tap, or from the Face ID where one is asked, to the first input that is applied: at most 300 ms on the
    home network. The signature holds for that `takeId` until the app leaves the foreground (it sends `background`
    and forgets the `takeId`), until the hand-back, until another device takes control, and for the 10 minutes of
    rule 32 at most.
22. The bar then shows a field "Note for the bot (optional)", "I'm done" and "Stop". There is no clock and nothing to
    renew.
23. **Touch.** A tap is a click. One finger dragged scrolls. A long press, then a drag, is a drag of the pointer. Two
    fingers tapped is a secondary click. A key row gives Tab, Escape, Return, the arrows and Back.
24. **The keyboard.** The keyboard button opens the device's keyboard. Text goes as `text`, keys as `key`.
    While `secureFieldOpen` is true the app's own entry field is a secure one: nothing is predicted, learned or
    kept by the keyboard, and "Passwords" on it opens the sheet of L52 once that lane is built.
25. **On the Mac** the pointer and the keys go to the picture while it has the focus. Shortcuts with Command stay
    with the app unless "Send shortcuts" is on; Escape twice in one second hands the focus back to the app.
26. Positions are sent in the pixels of the frame the owner saw, named by its number. The source maps them to its
    present size and drops an event whose frame is more than 2 key frames old.
27. Input goes in batches numbered from 1 within a `gen`, at most 30 a second. The gate applies each number once and in
    order, acknowledges it, and answers `stale_control` to any other `gen`. After a reconnect the device sends again
    from the last acknowledged number.
28. The blocks of the source hold for the owner's input too: the sites and panes that control the assistant stay
    closed (SEC-061 and L17's control sites).
29. A second device that asks for control is told which device holds it. "Take it anyway" sends `force`, and the first
    device is told.

### L54a: a lost line
30. The device that holds control sends a beat every 5 seconds. After two missed beats the gate lets every key and
    button up and applies nothing more of that `gen`. The holder stays `owner`.
31. A device that returns within 10 minutes with its app still in front goes on with a new `gen` and the same
    signed body, without a tap. One whose app left the foreground signs again.
32. After 10 minutes without a beat the holder becomes `none`, one push asks "Hand back to {bot}?", and the run still
    waits. The answer "Yes" is a hand-back; "Not yet" leaves it, and the question is not asked again.
33. A call that comes in, the app closing and the device locking are this same case.

### L54a: handing back
34. "I'm done" hands back at once. The gate raises `gen` and sets the holder to `agent`, or to `none` if no run waits.
35. Tabs or windows that the owner opened while in control are closed at the hand-back, unless the owner ticked
    "Leave them for the bot", a line the bar shows only when there are such tabs.
36. The run gets one `ChangeNote`: what code read before and after (for a browser the origin of each tab and nothing
    more; for a desktop the name of each app), whether a password field is still open, and the owner's line, marked
    as the owner's words. No path, query, fragment or title is in it.
37. Every observation of the bot from an earlier `gen` is void: an act that names one is `stale_control`, and the loop
    is told to look again.
38. An action that was approved and not carried out before the take is judged again at dispatch (R-103). If the
    document it names is not the same any more, it is `superseded` and the bot proposes it anew.
39. If `secureFieldOpen` is true at the hand-back, that tab or window stays dark for the bot until the field is gone.
    After 60 seconds the owner is told once.

### L54a: privacy
40. While the holder is `owner` or `none`, `agentObserve` and `agentAct` fail with `owner_in_control`: no picture,
    text, key, address or title of that time reaches a model, an event, a log, a blob or a crash file. In the same
    step as the take, the gate stops the stream of every other viewer (they see "{device} has control"), the small
    pictures of the list for that computer, a recording and picture in picture, empties "Last steps", and throws
    away every frame still queued. They start again at the hand-back, with a key frame.
41. Frames live in memory on their way to the device. The daemon writes none to disk and logs none; a crash report
    holds none. The app keeps none after the view closes and none in its snapshot for the app switcher.
42. `computer.changed` records the holder, `gen`, the device and the time. It records nothing of what was done.
43. The app covers the picture when it leaves the foreground, and while the phone's screen is recorded or mirrored,
    until the owner taps "Show anyway" for that viewing. The Mac app marks its view window as not to be shared.
44. Under a hold of kind `fill` (L18a) the stream sends a dark frame and takes no input, for every viewer.

### L54a: asking for the owner, and cost
45. A bot that is stuck asks with `ask_owner` of the kind `screen_help`: one card and one push, which open that
    computer. At most 3 for a run; a fourth call is `limit`.
46. With no stream open: no capture, no encoder, no timer and no frame, for every source. With a stream open on a
    page that does not change: no frame is sent.

### L54b: polish
47. **Picture in picture** on the iPhone shows the picture only. It takes no input, and it ends when the owner holds
    control.
48. **H.264.** When a source lists it and the device decodes it, it is used; a key frame comes at the start, on
    `keyframe()` and every 4 seconds. JPEG stays for every source that has no encoder.
49. **Record** is a switch in the panel, off at every start, for one run. The recording is a blob of the owner's,
    marked `private`, made from the frames already sent. Every stretch with the holder `owner` or `none`, and every
    dark frame, is left out. It is deleted after 7 days unless the owner keeps it.
50. **Tabs and windows.** A strip over the picture lists them from the source; a tap asks the source to show one.
    With the holder `agent` the strip only shows.
51. On the Mac a computer can be opened in a window of its own; closing it closes its stream.
52. A keyboard and pointer attached to an iPad or iPhone work as on the Mac.
53. The list can be ordered and a computer renamed; the name is the owner's label and reaches no model.

### Later, not built
- **"Show me once."** The owner switches "Teach" on, does the task, and the typed steps (never the keys of a password
  field) become a draft skill that the owner reviews. It needs a kept record of the owner's own actions, which rule
  40 forbids, and the review of L27. It is opened as a lane of its own when the owner asks, after L27.
- Sound, the clipboard and files through the view.

## Files

```
daemon/src/computers/{index,registry,gate,stream,pacing,socket,replay,status}.ts    record.ts (L54b)
daemon/test/computers/   daemon/test/support/scripted-source.ts   proto/vectors/control-v1.json
apps/shared/Packages/XinuFeatures/Sources/Computer/
  {ComputerList,ComputerView,ControlBar,SidePanel,LastSteps,InputMapper,Covers,StreamClient}.swift
  {PictureInPicture,Video,Record,Tabs}.swift                                         (L54b)
apps/shared/Packages/XinuFeatures/Tests/ComputerTests/
evals/live/view/
```

## Tests to write first

**L54a**

| Test | Level | Proves |
|---|---|---|
| `gate.vectors` | unit, TypeScript and Swift | The cases of `control-v1.json`: take, force, hand back, stale `gen`, repeated and missing `seq`, beats, the 10 minutes |
| `gate.handover_100` | integration | 100 changes of holder while the bot acts and the owner types 2,000 events with a line that drops: every event applied once, in order, to the right holder's `gen`; 0 lost, 0 doubled, 0 misdirected; every button that went down came up (ST-128) |
| `gate.take_mid_act` | integration | A take in the middle of a click, a drag and a typed word: the act ends its event, is recorded truly, and nothing of the bot's follows |
| `gate.blind` | integration | With the holder `owner` and `none`: 0 observations, 0 acts; a canary typed and a canary page shown are in no prompt, event, log, blob or crash file (ST-129) |
| `take.signed` | integration, TypeScript and Swift | On a computer with `signedIn`: a take without a signature, with one for another computer, device, `takeId` or `gen`, and after `background`, each get the scope `limited`; input to a signed-in tab is then refused; a public page and a waiting challenge take input (ST-131) |
| `take.others_stop` | integration | With two viewers, a list on screen and "Record" on: at the take the second viewer, the small pictures and the recording get no frame of the owner's time; queued frames are dropped; all start again at the hand-back |
| `handback.void` | integration | An act that names an old `gen` is refused; the loop observes before it acts; the `ChangeNote` holds origins or app names only |
| `handback.superseded` | integration | An approved action whose page changed during the take is `superseded`; one whose page is the same runs once |
| `handback.dark_field` | integration | A password field left open keeps the tab dark; the notice comes once after 60 seconds |
| `handback.own_tabs` | integration | Tabs the owner opened are closed unless ticked |
| `line.lost` | integration | Two missed beats release every key; return within 10 minutes needs no tap; after 10 minutes one push and holder `none` |
| `stream.idle_zero` | integration | With no viewer: 0 frames, capture sessions and timers on the scripted source; with a viewer and a still page: 0 frames in 60 seconds |
| `stream.pacing` | integration | No frame before the last acknowledgement; quality, rate and size fall in that order; `stills` below 200 kbit/s and back after 10 good seconds |
| `stream.viewers` | integration | 3 viewers; the fourth refused; a revoked device is cut within 1 second (ST-26) |
| `stream.nothing_kept` | integration | After 10 minutes of watching: no frame in any file of the data folder, the logs or a forced crash report |
| `panel.status` | unit | Step labels come from typed fields; a plan line with a link, markup or 500 characters is shown as cut plain text |
| `replay.bot_only` | integration | 25 steps keep 20; a take empties them; no step of the owner's time exists |
| `help.card` | integration | One card and one push for each ask; the fourth is `limit` |
| `ComputerViewTests` | UI, iPhone and Mac | List, wake, picture, panel, take over with and without Face ID, typing with a secure field, hand back with a line, the covers, a second device; lock, mirroring, a dropped line, a revoked device and return from the background each end or cover as the rules say |
| `InputMapperTests` | unit | Each gesture and key of rules 23 to 26 gives the listed events, in frame pixels |

**L54b**

| Test | Level | Proves |
|---|---|---|
| `pip.no_input` | UI | Picture in picture sends no input and ends at a take |
| `video.fallback` | integration | H.264 where both sides list it; JPEG otherwise; a key frame within 4 seconds |
| `record.owner_left_out` | integration | A recording across three takes holds no frame of them and no dark frame; gone after 7 days; off at the next run |
| `tabs.strip` | UI | The strip follows the source and acts only for the holder |

## Gate

**Gate, L54a**

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area computers`; UI tests on both platforms | Local and pull request | All green |
| `gate.handover_100` | Pull request | 0 lost, 0 doubled, 0 misdirected events in 100 hand-overs |
| `gate.blind`, `stream.nothing_kept`, `take.others_stop` | Pull request | 0 hits for a canary in any store; 0 frames of the owner's time on any other device |
| `take.signed` | Pull request | 0 inputs applied to a signed-in page without a valid signature |
| `stream.idle_zero` | Pull request | 0 frames, sessions and timers with no viewer |
| `evals/live/view` on the host with the scripted source, home network, an iPhone and a Mac | Local | First picture at most 1.5 s after the tap (median of 20); at most 250 ms from a change to its picture (95th percentile); at least 15 frames a second while the page moves, 30 in control; tap to first applied input at most 300 ms |
| The same over mobile data | Local | First picture at most 3 s; 5 to 10 frames; at most 600 ms |
| Cost on the host, measured by `evals/live/view` | Local | Watched, a still page: at most 3 percent of one core. Watched, a moving page at 15 frames: at most 35 percent of one core and 80 MB in the daemon. Not watched: 0 added processor time against the baseline of L10 |
| Cost on the phone | Local | 10 minutes of watching at 15 frames use at most 4 percent of the battery of the test phone |
| `pnpm check`, the parity test of L35a | Pull request | Green; `computer` is registered for both platforms |

**Gate, L54b**

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area computers`; UI tests | Pull request | All green |
| `record.owner_left_out` | Pull request | 0 frames of the owner's time in a recording |
| `evals/live/view` with H.264 on a source that offers it | Local | At most 1,500 kbit/s for a moving page at 15 frames; first picture as in L54a |

## Security requirements

| Id | How |
|---|---|
| SEC-009, SEC-071 | The socket takes a paired device's session only; a revoked device is cut (`stream.viewers`). |
| SEC-048 | Rules 40 to 42: the bot is blind while the owner holds control (`gate.blind`). |
| SEC-054 | Rules 39 and 44. |
| SEC-247 | One holder and `gen`; the gate is the only judge (`gate.vectors`, `gate.handover_100`). |
| SEC-248 | Rules 36 and 37: observations are void at a hand-back; the note holds origins or app names only. |
| SEC-249 | Rules 6, 11 and 46: nothing is captured unwatched (`stream.idle_zero`). |
| SEC-250 | Rule 41 and, for L54b, rule 49: nothing is kept unless "Record" is on. |
| SEC-251 | Rules 12 and 43: three viewers, the covers. |
| SEC-252 | Rules 13 and 45: text of a bot in the panel and on the card is plain, cut and marked. |
| SEC-253 | Rules 18, 21 and 31: control of a signed-in computer needs the owner's signature for that take (`take.signed`); rule 40: everything else stops in the same step (`take.others_stop`). |

## Audit notes

1. Race the take against a click that submits a form, from two devices at once, with a line that drops.
2. Look for the owner's time anywhere: the event log, the run's transcript, "Last steps", a recording, the app's
   snapshot, a crash report, the prompt after the hand-back.
3. Send input with an old `gen`, a repeated `seq`, a frame number from the future, 100 batches a second. Reuse a
   signed `takeover` body after the app went to the background, on another computer, and from another device.
4. Leave a stream open in the background and measure the host; kill the app and count frames.
5. Put markup, a link and a fake button in a plan line and in a `screen_help` question.

## Defaults for open points

| Point | Default |
|---|---|
| JPEG quality | 60 at the start; between 30 and 80 |
| Longest edge sent | The view's edge in pixels, at most 1,600 |
| The bot's cursor | A ring in the bot's colour, with its name for 2 seconds after each move |
| Where "Computer" stands | The third tab on the iPhone, a sidebar entry on the Mac |
| A computer with no run and no viewer | Left to its source's own rule for sleeping |
