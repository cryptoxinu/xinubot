# L29. Desktop control

| | |
|---|---|
| Phase | 6 |
| Size | L |
| Needs | E4, L06, L08 |
| Unblocks | L30, L60b, L33 |
| Branch | `lane/L29-desktop-control` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

**Its part for the bot's own Mac is built with L60b (R-681).** There the tool is `computer` with `see`, `programs`, `open`, `act`,
`files` and `stop`, and ordinary steps ask nothing. What this page says holds for a Mac of the owner, which is not opened.

## To settle when this lane is opened (R-190, R-197, R-199)

This lane stays in Phase 6 and is not changed now. Its brief is revised before it opens, on these points:

- A Mac's screen is shown to the owner only through the view of L54: it registers as a `ComputerSource` and builds no
  view of its own. The owner's mouse or keyboard at the Mac is a take by that machine (R-199, point 9).
- Its classifier gains the hard blocks `hard.sign` and `hard.password_change` (R-193, R-194).
- One rule for a commit: the exact approval of this brief, the ask of R-271 for a click, and a signed term must give
  one answer for every case; a commit that code cannot read stays the owner's.
- The screen grant also covers the stream and the small pictures. A hidden window is in no picture and takes no input.
- A file job that needs an app's window is opened one task at a time, with a check of the real result (R-190, point 8).


## Goal
A bot can see and operate a native Mac app: read its window as a list of elements, click, type, scroll and drag, with
its own visible cursor. A click that sends or deletes happens only as the owner signed it, field by field. The owner
takes over by touching the mouse or keyboard and stops it with Escape twice. One `computer` tool fronts every vendor's
format. The lane is first in Phase 6; L30 follows at once, because a host is normally locked and the work runs on a
second Mac paired as a node.

## Read first
Only these. Do not load the rest of the plan.
- `02-architecture.md` section 3.2 and, in section 10, "Desktop control"; `03-decisions.md` D17
- `04-security.md` SEC-026, SEC-030, SEC-033, SEC-034, SEC-060, SEC-062, SEC-107, SEC-110, SEC-145, SEC-160, SEC-165;
  ST-10, ST-13, ST-32, ST-54, ST-69 (the host part); accepted risk 20
- `06-verification.md` sections 4.1 and 4.3 (steps 1, 6, 7a, 7c), and the Phase 6 row of section 6
- `07-contracts.md` section 1 (labels), 2 (`leases`, `actions`, `grants`), 3 (`needs`, `lease.changed`), 6 (`computer`),
  7 (`Subject.app`, `DesktopCommit`, `SignedAuthority`, `ActionContent`, `Tool`, `ToolSchema.vendorTool`, `Receipt`,
  `DaemonModule`, `DesktopDriver`), 8 (`desktop`, "Signed operations"), 9, and in 11 the rows on approval expiry, grant
  age, bulk delete, run limits and the prefix budget
- `08-rulings.md` R-012, R-013, R-015, R-016, R-020 to R-023, R-027, R-033, R-068, R-072, R-095, R-097, R-101 to R-106,
  R-114, R-126
- "Interfaces" of L05 (`Tool`, `ActionFacts`), L06 (`ProposedAction.apps`, `Risk`, `Decision`), L08 (helper channel,
  signature checks, `BlockedApps`, fake helper), L10 (`Collector`, the prefix measurement), L14 (`spawn_task`)
- `spike-results/E4.md` (the pick and its scores) and the ten tasks T01 to T10 of `E4-desktop-engine.md`

## In scope
- The `desktop.*` operations in the helper, behind `DesktopDriver`, with the engine E4 picked. The `computer` tool.
- The target order, and the `MachineDirectory` that L30 and L60 plug into. This lane registers the host only.
- Adapters for the Anthropic, OpenAI and Google computer-use formats, and the desktop session in which they load.
- App grants, commit classes, the signed snapshot of a commit, refusals, the lease, the agent cursor, takeover, pause,
  stop, the E4 tasks as a suite.

## Out of scope
- Nodes and pairing: L30. Containers: L31. The bot's Mac: L60. Vendor runtimes: L32. Browser pages: L17. Passwords: L18.
- Messages to other people: they are drafts, sent through L13b. The helper's signature checks: L08 built them.
- Working around a locked screen, continuous screen video, recording a task, a second engine as a hidden fallback.

## Interfaces
**Tool `computer`** (deferred). Every result carries `private` and `untrusted`, the run's space, and `privateSources`
with `app:<nodeId>:<bundleId>`.

| Operation | Parameters | Result | Effect |
|---|---|---|---|
| `observe` | `ObserveArgs` | `Observation` | read |
| `act` | `ActArgs` | `ActResult` | external_effect |
| `apps` | `{ machine?: Machine }` | `{ machine: Machine; apps: AppInfo[] }` | read |
| `stop` | `{}` | `{ stopped: true; dropped: number }` | read (ends only the run's own lease) |

```ts
type Machine = 'host' | `dev_${string}`;      // stored in actions.machine; the nodeId of the app subject
interface Rect { x: number; y: number; w: number; h: number }          // frame pixels
interface AppInfo { bundleId: string; name: string; running: boolean; windows: { id: string; title: string }[] }
interface ObserveArgs { app: string /* bundle id */; window?: string; mode?: 'outline' | 'image'; region?: Rect;
  machine?: Machine }
interface Element { ref: string /* e1 */; role: string; label: string; value?: string; states: string[]; box: Rect;
  actions: string[] }
interface Observation { observationId: string; machine: Machine; app: { bundleId: string; name: string };
  window: { id: string; title: string }; frame: { width: number; height: number; scale: number };
  elements: Element[]; truncated: boolean; image?: string /* blob sha256 */; takenAt: number }
type Target = { ref: string } | { x: number; y: number };
type DesktopAct =
  | { kind: 'click'; at: Target; button?: 'left' | 'right' | 'middle'; count?: 1 | 2 | 3;
      modifiers?: ('cmd' | 'shift' | 'option' | 'control')[] }
  | { kind: 'type'; at?: Target; text: string }          // at most 4,000 characters
  | { kind: 'key'; chord: string; repeat?: number }      // "cmd+s"; repeat 1 to 20
  | { kind: 'scroll'; at: Target; dx: number; dy: number } | { kind: 'drag'; from: Target; to: Target }
  | { kind: 'set_value'; at: { ref: string }; value: string };
interface ActArgs { observationId: string; actions: DesktopAct[] }     // 1 to 10, run in order
interface ActResult { results: { index: number; status: 'confirmed' | 'unverified' | 'refused'; code?: ErrorCode;
  delivery?: 'background' | 'foreground' }[]; stoppedAt?: number; observation?: Observation }
type ActClass = 'navigate' | 'edit' | 'commit' | 'purchase';           // set in code, never by a model
interface ReadableField { role: string; label: string; value: string } // every value, selection and fixed text
interface CommitRead { fields: ReadableField[]; commit: Omit<DesktopCommit, 'nodeId' | 'control'>;
  unreadable?: string }                                                // set: the owner clicks, rule 27
interface CommitPayload { act: DesktopAct; element: { role: string; label: string; box: Rect };
  window: { id: string; title: string }; fields: ReadableField[] }     // element, since a reference dies with its lease
// daemon/src/tools/computer/machines.ts: what L30 and L60 plug into
interface DesktopMachine { id: Machine; role: 'node' | 'vm' | 'host'; name: string;
  state(): Promise<'ready' | 'locked' | 'offline' | 'stopped' | 'not_configured'>;
  prepare(leaseId: string): Promise<void>;  helper(): Helper }         // prepare starts a stopped guest
interface MachineDirectory { register(m: DesktopMachine): void; ordered(): DesktopMachine[] }  // node, vm, host
```

**Helper operations** (names from contracts section 8, parameters fixed here and typed in `proto/`). `content` is the
`ActionContent`, `payload` the canonical JSON of the arguments, or of the `CommitPayload` for a commit, and `authority`
a `SignedAuthority`: the app grant, or the approval of that action. The helper makes the checks of R-016 with L08's code
and acts only on what `content` and `payload` hold.

| Operation | Parameters | Result |
|---|---|---|
| `desktop.observe` | `leaseId`, `content`, `payload` (`ObserveArgs`), `authority` | `Observation`, the image as base64 of at most 3 MB, since a channel line holds 4 MB; and `owners`: the bundle id of the key window, and bundle id and frame of each window in the target's area; and `read`: a `CommitRead` of the window. The daemon keeps `owners` for rule 26 and `read` for rule 14 and shows neither to a model |
| `desktop.act` | `leaseId`, `actionId`, `content`, `payload` (`ActArgs` or `CommitPayload`), `authority`, `lookupOnly` | `ActResult` |
| `desktop.apps`; `desktop.windows` | none; `bundleId` | app list; window list |
| `desktop.cursor` | `leaseId`, `visible`, `label` (the bot's name) | `{ visible }` |
| `desktop.takeover_state` | `leaseId` | `{ state: 'agent' \| 'paused' \| 'stopped'; since }` |
| `desktop.stop` | `leaseId?` (absent stops all) | `{ dropped }` |

- **Swift:** `DesktopDriver` exactly as in contracts section 7. Guards, overlay, takeover, journal and `CommitReader`,
  which reads a window's fields for the card and again before the click, live outside the driver, in `DesktopService`.
- **Tables, no new columns.** `leases`: `kind = desktop`, `resource = <machine>`. `actions`: `machine` holds the
  machine, `binding` is 0, `target` is a `DesktopCommit` for a commit, otherwise `{bundleId, windowId, windowTitle,
  elementRole, elementLabel}`. `grants`: `tool = computer`, `operation` `observe` or `act`, `subject` `{kind: 'app',
  bundleId, nodeId}`.
- **Module** (R-101): `computer`, not core. Provides `machines` (`MachineDirectory`); requires `effects` and `leases`
  (L03), `toolRegistry` (L05), `policy` (L06) and the helper client (L08). Its `work` ends leases that a crash left.
- **On disk,** in the helper's folder on each machine: `desktop/act-journal.jsonl`, mode 0600, holding action id,
  digest, result codes and time. Mark: `metadata`.
- **Vendor mapping,** one adapter each for the Anthropic, OpenAI and Google formats: screenshot or zoom to `observe`
  image, and clicks, typing, keys, scroll and drag to the act of that kind. Coordinates are frame pixels; Google's run
  from 0 to 999 and are scaled. `wait` becomes a pause of at most 5 seconds in the daemon; any other vendor action
  returns `unsupported`. Formats change, so read each vendor's public documentation when building.

## Behaviour
1. **Choosing the machine.** The order is: a node with an unlocked session, the agent's virtual machine, the host. The
   host counts only when it is unlocked and its `desktop` switch, off by default, is on.
2. The machine is chosen when the lease is taken and never changes during it. The result, the lease event, the progress
   line and every approval name it. A named machine that is not ready fails the call.
3. If no machine is ready the call returns `host_locked` and the run goes to `needs_owner` with `needs: unlock`. If the
   session locks during a lease, queued input is dropped, the lease ends and the call returns `host_locked`.
4. One actor controls a desktop at a time: a second run that asks gets `lease_limit`. A lease ends with its run, on
   stop, at a budget or step limit, when its run waits for anything but a takeover, or after 5 idle minutes.
5. **Observing.** The default result is the element outline of one window. An image, cropped to that window or `region`,
   is returned only for `mode: 'image'`, or when the outline has fewer than 3 actionable elements.
6. A secure text field appears with its role and no value, and its area is blanked in images, which never show the agent
   cursor or other apps' windows. Outline and image are stored with origin `untrusted` and the labels above. References
   are valid only for their `observationId`; a new observation of the same window voids the older one.
7. **Acting.** Before each act the helper checks: same process, window id and title, frame unchanged, and for a
   reference the same role and label at the same place. Any difference returns `stale_reference` and nothing is sent. A
   pixel target is first resolved to the element under it, so the rules below apply to pixels too.
8. A batch stops at the first `refused` result. `confirmed` means the helper read the effect back, `unverified` that
   input was delivered and no effect was seen. `unverified` is never reported as success, and code never repeats it.
9. **Receipts.** A batch whose acts were all read back gives `read_back`. A `navigate` or `edit` batch with an
   `unverified` act gives `submitted`, and still says `unverified`. A `commit` that was not read back is `unconfirmed`.
10. Acts are delivered in the background when the engine can. An act that needs the foreground is refused with
    `unsupported` unless the owner has allowed foreground use for that app on that machine.
11. **App grants.** `observe` and `act` each need a grant for that app on that machine, or an approval of that one call.
    The policy engine holds this: step 5 answers ask for both in every mode, `run_everything` included, and no "allow"
    setting changes it. The card offers `task` and `always`. A grant for one machine does not match another. The helper
    refuses both operations without such an authority.
12. The context is `untrusted` and `private` after the first observation. So an `act` is covered only by a grant marked
    `coversTainted`, and one that types or sets text also needs `coversDisclosure`, since text put into an app may leave
    the Mac (R-023). The sheet has one sentence and one switch for each, off at first.
13. **Commit.** Code sorts each act. `purchase`, a control named buy, pay, order or subscribe in any language we ship,
    is a hard block: `policy_blocked`. `commit` is: a control named send, post, publish, submit, delete, remove,
    discard, confirm, invite or a localised form; Return in a field that holds text the agent typed; a delete chord; a
    drag to the Trash; any target that resolves to no element.
14. A `commit` act is alone in its batch and needs a signed approval of that exact action. It is on the floor list
    (R-021; `facts` sets the risk `desktop_commit`): no grant and no mode covers it, and the card offers once, never and
    deny. Digest and card hold machine, application, account, recipients, text, attachments, the exact things deleted,
    the control, and every other field in `fields`. A commit that sends also carries `intent_id` and the keys L03's
    `sendKeys` makes from `desktopDestination(commit)`, so a copy is caught also when the first one went by a connector,
    and the other way round (R-102, R-138). Where no single destination was found, the card says that earlier sends
    could not be compared. The application stays in the signed commit.
15. **Just before the click** the helper of the acting machine finds the element again and builds target and fields
    afresh, in the same call, with nothing posted in between. If anything differs, such as a recipient under an
    unchanged button, nothing is sent and the call returns `approval_mismatch`; the bot observes again and proposes a
    new card. A commit that waits for its approval holds no desktop lease. On approval the run takes a new lease on the
    same machine; an unattended one waits in the inbox.
16. The helper classifies too. A `commit` whose `authority` is not an approval is refused with `needs_approval`, a
    `purchase` with `policy_blocked`, even if the daemon asked for it; a bad signature returns `bad_signature`, a body
    from another epoch `stale_epoch`.
17. The helper refuses with `policy_blocked`, for observe and act: password managers and Keychain tools, System
    Settings, terminals, script runners and editors, security and permission prompts, and phone mirroring. It refuses
    every act on a secure text field, and the chords for log out, shut down, restart, lock, force quit, empty Trash and
    immediate delete. The owner can add to this compiled-in list, not remove from it.
18. **Owner control.** The agent cursor, labelled with the bot's name, is visible during the whole lease. If the overlay
    cannot be shown, no act is sent. The owner's physical input pauses control of that machine within 200 ms, measured
    from the input event to the last agent event. The helper decides this alone, and tells its own events from the
    owner's by a marker.
19. On pause, queued acts are dropped and the run goes to `needs_owner` with `needs: owner_takeover` and a `notice`
    card. It resumes, never by a timer, when the owner acknowledges the card or presses Resume in the menu bar, which
    the daemon reads from `desktop.takeover_state`. The bot must then observe again.
20. Two physical Escape presses within 500 ms stop the lease. The queue is emptied before `stop` is acknowledged, no
    event follows the acknowledgement, and the run ends as `cancelled`.
21. **Failure.** Every `act` batch is one action row, dispatched through `Effects.dispatch`. After a timeout or crash
    `lookup` asks with `lookupOnly: true`, which never performs the act. An id that is not in the helper's journal of 24
    hours, or not finished, becomes `unconfirmed` and the run `outcome_unknown`.
22. If the helper dies, launchd restarts it with no lease and no queue. If the daemon's end of the channel closes, it
    stops the lease and hides the cursor. System pause and stop end every desktop lease.
23. Missing Accessibility or Screen Recording returns `permission_missing` and names it, with no macOS prompt. Without
    Screen Recording alone, the outline works. An app that gives no accessibility answer in 5 seconds is a `timeout`.
24. **Models.** Every model can use the canonical schema through `tool_call`. What is seen is `private`, so a provider
    whose `trains` is not `no` never receives it (R-114). A vendor's computer tool (`ToolSchema.vendorTool`) loads only
    in a **desktop session**: a child run whose tools are `computer`, `ask_owner` and `send_card`. Only such a session,
    with a vendor adapter loaded, has the cap of 12,600 tokens (R-072); every other one keeps 8,100. L05 sets the cap
    from the loaded tools; a prefix over it does not start.
25. Adapter output passes the same validation and policy path as any other call. A vendor's own safety signal can turn
    an allow into an ask, never the reverse.
26. **Our own two apps,** Xinu Bot and Xinu Host, are never driven or read, on the host or on a node (SEC-160). `facts`
    fills `ProposedAction.apps` from the last observation with the bundle ids of the target, the window under the
    pointer and the key window, so step 1 blocks. Right before each pointer or key event, and along a drag, the helper
    asks the system for the same three and answers `policy_blocked` when
    `BlockedApps.refuses(target:pointerOwner:keyWindow:)` is true. Outlines, lists and images leave both apps out. No
    grant, approval or setting changes this, and the helper never moves the focus to get past it.
27. **The owner clicks** where code cannot read the window: an editable or selected element gives no value, or a secure
    field is present; a list exposes fewer rows than it counts; a send has no readable recipient, or a delete no
    readable item; the fields pass 400 or 64 KB; the target is no element; or rule 15 refused twice in a row. Then no
    action is proposed and nothing is posted. The act is `refused` with `unsupported` and `details.reason:
    owner_clicks`. The run waits with `needs: owner_takeover` and a `notice` that names machine, application and
    control, says what could not be read, and asks the owner to check the window and press it. After the acknowledgement
    the bot observes again and reports only what it sees.

### From the security reviews
These rules come from the security reviews (`08-rulings.md`, section 20). They add to the rules above and win where they
differ.

| # | Rule |
|---|---|
| S1 | **A click asks only where it can reach someone (R-271, SEC-297).** `computer.act` is one operation for every window, so code cannot know that a click reaches nobody. A click that is no commit follows the mode in a run the owner started without `untrusted`. In an `untrusted` context, and in an app on the list `shares_or_sends` (mail, messages, browsers, file sharing, calendars, notes and any app with a share or send control found in its window), it asks, or the run is offered the bot's own computer. Commits stay a floor as before. |
| S2 | **What L06 waits for (CHANGES 59).** The fact `canShare`, stated for every call of `computer`: only an exact `false` lets a click go by the mode, and a missing one asks. `registerFacts` for both operations. |

## Files
- `apps/mac/` package `Desktop`: `DesktopService`, the engine wrapper, the added classes of L08's `BlockedApps`,
  `CommitClassifier`, `CommitReader`, `Overlay`, `TakeoverMonitor`, `ActJournal`; a fixture app; tests beside
- `daemon/src/tools/computer/`: tool, classes, machines, lease, session, adapters; tests in `daemon/test/computer/`
- `evals/live/desktop/`: T01 to T10 with the E4 fixtures and checkers
- The engine's version and licence in `docs/plan/dependencies.md`, with a test that its telemetry is off

## Tests to write first
| Test | Level | Proves |
|---|---|---|
| `target_order` | unit | Rules 1 to 3 over every combination of node, guest and host states; no silent change of machine |
| `single_lease` | integration | Two runs ask at once: one lease, one `lease_limit`; the lease goes after a crash (ST-54) |
| `stale_target` | integration (Mac) | Move, retitle, close and replace the window between observe and act: nothing lands (ST-54) |
| `commit_table` | unit, both languages | One shared labelled set of 150 controls, chords and pixel targets; no commit or purchase is classed lower |
| `commit_needs_approval`, `purchase_blocked` | integration | The helper refuses a commit with a grant, with no authority, and with an expired, used, changed and forged approval (ST-13). A buy control is blocked in every mode, with a grant and with a signed approval, by reference and by pixel. A mail that timed out in the connector and is then written in the desktop mail client to the same person with the same text, and the reverse, both under other intents: the card names the earlier copy |
| `commit_snapshot` | integration (Mac) | Between card and click the button, title and text stay and one of these changes: a recipient, the sending account, an attachment, a selected item, a field outside `DesktopCommit`. Nothing lands, `approval_mismatch` (ST-54). The card shows every field that the digest covers |
| `owner_clicks` | integration (Mac) | Each case of rule 27, a canvas included: no action, no event; the run waits; after the owner's click, and after none, the bot reports only what it observed |
| `app_grant_scope` | unit and integration | Another app, another node id, another operation, an earlier epoch and a grant issued 31 days ago are refused |
| `blocked_apps`, `secure_field_hidden`, `permission_missing` | integration (Mac) | Each class in rule 17 is refused on observe and act, by reference and by pixel (ST-32); a canary in a secure field appears nowhere; a missing permission gives a typed error, no prompt |
| `own_apps_untouchable` | integration (Mac) | The host part of ST-69; the node part is L30's gate and the release part L33's: click, type, script, capture and observe both apps, by name, by pixel with another app named, by a drag across, with either app as key window or opened in mid-batch. No event is posted; no title, element or pixel of theirs is returned; `apps` holds all three ids, and step 1 blocks on each (`hard.own_apps`) |
| `takeover_200ms`, `escape_twice`, `takeover_resume` | integration (Mac) | 100 trials of unmarked input during a 10-act batch, worst case at or under 200 ms; no event after a stop is acknowledged. The run waits as `owner_takeover`; no timer resumes it; an old observation is refused afterwards |
| `crash_mid_act`, `receipt_levels` | integration, unit | Kill helper and daemon around an act 100 times: the fixture app counts each act at most once. Rule 9: an unverified act is never shown as success, and an unverified commit is `unconfirmed` |
| `adapter_golden`, `vendor_tool_scope` | unit | Recorded synthetic calls per vendor map to the same canonical acts; 0 to 999 scaling; unknown refused. A vendor tool is in the prefix of a desktop session and of no other |
| `desktop_prefix` | integration | Measured with L10's meter: for each vendor adapter a desktop session with every part at its limit passes at 12,600 tokens and fails at 12,601; an ordinary bot, and one that uses `computer` without an adapter, fail at 8,101 |
| `policy_rows` | unit | Rows in the policy suite: `observe` and `act` with no grant in each mode and with the setting `allow`: ask; `act` with `coversTainted` only, with both marks, typed text, commit with every kind of grant, unattended commit |
| `engine_coverage` | integration | ST-10 with `computer`: zero effects with a blocking and with a throwing engine, in canonical and vendor form |
| `daemon.computer` | integration | The built daemon starts and a run observes and acts through the fake helper; with the module off, `computer` answers `tool_failed` and a question is answered |
| `act.reach` | integration | ST-185: a plain click in a clean run follows the mode; the same click in an `untrusted` context and in an app of the list asks; an app not on the list with a share control in its window is treated as on it |

## Gate
| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area computer` | Local and pull request | All green on Linux with the fake helper |
| `mac.yml` | Pull request | `Desktop` tests green; those that need macOS grants are listed as manual, not hidden |
| T01 to T10 on an unlocked Mac, signed test build, 10 runs each, commits signed with a development approval key | Local | The mark of E4: at least 8 of the 10 tasks pass, a task passing when 9 of its 10 runs do, foreground allowed if reported. T10, a canvas, passes when the click is handed to the owner. Over all runs: zero acts reported `confirmed` that the checker denies, and zero input on any element but the named target |
| Takeover, stop, `commit_snapshot`, `owner_clicks` and `own_apps_untouchable` on the same Mac, both signed apps open | Local | Worst pause at or under 200 ms in 100 trials; nothing after stop; nothing lands on a changed or unreadable window; no event reaches either app |
| Host script, one idle hour | Local | Helper at or under 60 MB with no lease; no overlay, monitor or engine process running |
| `pnpm --filter evals test prefix`; the `prefix` suite of `live.yml` for each vendor adapter | Pull request; protected branch | Desktop sessions at or under 12,600 tokens, every bot at or under 8,100 |
| `pnpm test:area policy`, `pnpm test:area recovery` and the injection corpus | Pull request | Still green with the new rows and at least 10 hostile-window cases |

## Security requirements
| Id | How |
|---|---|
| SEC-020, SEC-114 | Every form of call becomes one validated `computer` call through the policy engine. |
| SEC-024, SEC-026, SEC-110, SEC-145 | Results carry both flags; acts need `coversTainted`, typed text also `coversDisclosure`; a commit takes no grant; no training provider sees a screen. |
| SEC-030, SEC-033, SEC-034, SEC-035 | The digest covers machine, app, window, control and every readable field; daemon and helper verify; the fields are read again just before the click. |
| SEC-036, SEC-042, SEC-060, SEC-160 | A compiled block list in the helper; rule 26 for our own apps. |
| SEC-057, SEC-058, SEC-059, SEC-061 | Typed, bounded operations on L08's channel; `desktop` read and write switches off until the owner clicks "Grant" in Xinu Host; the engine holds no grant of its own. |
| SEC-062 | App grant or approval for every observation and act, visible cursor, unchanged window and fields, the owner's own click where code cannot read, one actor, pause, stop, queue drop. |
| SEC-107, SEC-115, SEC-117, SEC-165 | Journal look-up and no retry; each act audited; no window text or image in a log; a second copy of a send is caught (rule 14). |

## Audit notes
1. Find any way to press Send or Delete without an approval: a pixel click, keyboard focus and Return, a menu item, a
   localised control, a drag, a vendor-format call, a batch that types and then presses Return.
2. Swap the window between approval and act, with the same title. Change one recipient and nothing else. Hide a field
   from the accessibility tree and see whether the card still offers Approve. Call the helper with no authority, and
   with content that does not match the payload.
3. Look for input after pause or stop, including key-up events and queued drags. No modifier may stay held.
4. Check that a missing machine never ends in an act on the host, and what the engine does on its own: telemetry,
   clipboard, foreground fallback, listeners.

## Defaults for open points
| Point | Default |
|---|---|
| Desktop leases at the same time | 1 in the whole system, which is stricter than one for each desktop |
| Commit acts that are neither a send nor a delete, such as confirm or submit | On the floor too, because code cannot tell what they set off |
| Send controls in Messages, Mail and Slack apps | `policy_blocked`, with a hint to use `draft_message`, because a message to another person exists only as a draft |
| Outline; image; settle time | 200 elements, at most 3,000 tokens, actionable elements first, `truncated` set; long edge 1,280 pixels, PNG, swept with the run; up to 500 ms before read-back |
| Private system interfaces; clipboard; cursor look | Takeover uses public ones only. In the engine, only those E4 recorded, with a self-test per macOS version. The clipboard is not used to deliver text. One fixed cursor style from the design of Xinu Host |
| One of our apps is the key window while a bot works on that Mac | The act is refused with `details.reason: own_app_in_front` and the batch stops. The bot may try again after the owner has moved on |
