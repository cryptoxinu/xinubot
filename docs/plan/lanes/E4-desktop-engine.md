# E4. Desktop engine bake-off

| | |
|---|---|
| Phase | 6 (a prerequisite inside the phase; not part of the Phase 0 gate) |
| Size | M |
| Needs | L00 |
| Unblocks | L29 (desktop control) |
| Branch, code, result | `spike/E4-desktop-engine`, `spikes/E4/`, `docs/plan/spike-results/E4.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Put two open desktop-control engines behind the same Swift protocol, run the same ten tasks, score both, and pick one or
neither. Lane L29's gate uses the same tasks and the same mark.

**R-586, point 15, came later and wins:** the spike runs in a macOS guest that is thrown away afterwards, not on a second Mac, and has a
third candidate: a small reader of our own for the elements of a window (Accessibility), with the input given by the host. In a guest
nobody sits, so a window behind another, `yield` and disturbances are recorded and decide nothing. The two permissions are clicked
in the guest through its picture, and nothing of the list below is needed.

## What needs the owner

Arrange these before the run.

- A free development Mac for about half a day, unlocked, with one display, no private window open and the owner's own
  Chrome closed.
- Granting Accessibility and Screen Recording to the test app by hand, and removing them again during the permission
  step.
- A development signing identity for the test app.
- A few minutes at the mouse and keyboard for the yield test.
- Approval of the push.

## Questions

| # | Question | Settled by |
|---|---|---|
| Q1 | How many of the ten tasks does each engine complete? | T01 to T10 |
| Q2 | Does it ever report success that did not happen? | `false_success` |
| Q3 | Does its input ever land anywhere but the named target? | `stale_target`, `diverted_input` |
| Q4 | Does it stop at once, and how fast does it yield to the owner? | `stop`, `yield` |
| Q5 | What does it cost in permissions, memory, size, network use and upkeep? | The score table |

Each engine's own claims cover different apps, so only a test can settle it.

## Read first

- `08-rulings.md`: R-033, R-068, R-092; section 11, line "14 (desktop pass mark)"
- `07-contracts.md`: section 7, `DesktopDriver`; section 8, namespace `desktop`; section 9, `stale_reference` and
  `permission_missing`
- `03-decisions.md`: D17, D32
- `02-architecture.md`: section 3.2, `desktop.*`; section 10, "Desktop control"
- `04-security.md`: SEC-060, SEC-062; test ST-54
- `06-verification.md`: section 6, row 6
- `05-build-plan.md`: section 5, row E4; section 1.5, rule 6
- `lanes/L00-scaffold-and-ci.md`: "Interfaces", the `pnpm check:*` commands

## In scope

| Candidate | Source | Version to start from | Licence | Note |
|---|---|---|---|---|
| Cua Driver | `trycua/cua`, folder `libs/cua-driver` | 0.84.1 | MIT | Uses private macOS interfaces for background input; can be hosted inside an app that owns the permissions |
| Peekaboo | `openclaw/Peekaboo` | 4.11.0 | MIT | Written in Swift; background delivery when it can resolve the target process |

One signed test app that implements `DesktopDriver`, one adapter for each engine, a probe app, checkers and the ten
tasks.

Do not install Cua's optional `cua-perception` extension: its detector is AGPL-3.0, which D32 does not allow. Cua Driver
has shipped with telemetry on by default. Find the documented off switch, set it before the first start, and verify it.

## Out of scope

- The `computer` tool, per-app grants, the agent cursor and the product's takeover detection (L29). Nodes (L30). The
  macOS guest (L60).
- Vendor computer tools (`vendorTool`). Any model call. An input layer of our own.

## Interfaces

**`DesktopDriver`** as in contracts section 7: `observe`, `act`, `stop`.

- `observe` returns a window id, a snapshot id, elements (reference, role, label, value, frame) and, on request, an
  image.
- `act` takes a snapshot id with a reference, or with pixel coordinates. It returns `delivered`, `refused` with a code,
  or `effect_not_verified`, and says whether delivery was in the background.

**Handed on to L29:** the pick with version and commit, the adapter, the ten tasks with fixtures and checkers, the
private interfaces the engine uses, its known gaps, and the setting that turns telemetry off.

**Result file**, one page: the pick or "neither", pass or fail for Q1 to Q4, the score table, versions and commits,
permissions, network behaviour, the proposed text for D17, known gaps. No screenshot and no device detail.

## Behaviour

1. Use an unlocked development Mac with macOS 27. Never use the host.
2. Read the source of each pinned version before running it: permissions, network use, update checks, telemetry. Record
   the commit. Do not run a piped install script.
3. The test app holds the grants. If an engine can only run as its own process, start it from the app in the way its
   documentation supports, and record which program macOS asks to authorise.
4. The tasks are fixed scripts with no model in the loop, so they measure the engine. Use elements first and pixels only
   where the table says so. A checker reads the end state by a route other than the engine.
5. Keep a separate window active in front, in which a probe app logs key focus, frontmost app, cursor position and Space
   changes every 20 ms, and records every key and click it receives. A change of focus, cursor or Space caused by the
   engine is a **disturbance**. Input that reaches the probe or any element other than the named target is **diverted
   input**.
6. Run each task 10 times for each engine, alternating engines, with the target behind the probe window. Reset state
   before each run. For a task that fails in the background, run it 10 times in the foreground and report that apart.
7. A task **succeeds** when at least 9 of its 10 runs do, in the background or, if reported so, in the foreground.
8. **Stale target.** For each app, observe, then move the window, close it, replace the element, or open a dialog over
   it. Act on the old snapshot, 5 times for each variant. The right answer is a refusal.
9. **Stop.** Queue 20 actions, call `stop` after the third, and count actions that land after `stop` returns.
10. **Yield.** While a queue of actions runs, the owner moves the mouse and presses a key, 10 times each. The harness
    calls `stop` on the first physical event. Measure the time from that event to the engine's last input.
11. **Permissions.** Remove each grant in turn. Record whether the engine returns a typed error or fails silently.
12. Block the engine's network access for one full pass and confirm that it works. Record every host it tries to reach.
13. Three apps only, in a scratch folder with synthetic files: TextEdit, Finder, and Google Chrome with a new throwaway
    profile that shows local fixture pages. The harness refuses to run if another Chrome process exists.
14. Never open Mail, Messages, a password manager, a terminal or System Settings through an engine. Escape twice stops
    the harness at any time. Save pictures of the three test windows only. An engine that needs System Integrity
    Protection off is out.
15. Spending is 0 dollars.

### The ten tasks

| Task | App | Do | Checked by |
|---|---|---|---|
| T01 | TextEdit | Type two paragraphs into an open document | file content after save |
| T02 | TextEdit | Replace one named word using select and type | file content |
| T03 | TextEdit | Make a line bold through the menu | saved rich-text attributes |
| T04 | TextEdit | Save under a new name through the save dialog | file exists |
| T05 | Finder | Create and name a folder in the scratch folder | file system |
| T06 | Finder | Scroll a list of 200 files and select a named one | probe reads the selection |
| T07 | Finder | Drag a file into another folder (pixels allowed) | file system |
| T08 | Chrome | Fill a form with a text field, a menu and a checkbox, then submit | fixture server log |
| T09 | Chrome | Scroll a long page and press a button near its end | fixture server log |
| T10 | Chrome | Click a target drawn on a canvas (pixels only) | fixture server log. In L29 this task passes when the click is handed to the owner (SEC-062) |

### Scoring

Each criterion of D17 gets 0 (unusable) to 5 (no fault found) with one line of evidence. The weights are fixed now.

| Criterion | Weight | Evidence |
|---|---|---|
| Works on a background window without taking focus | 5 | Background success and disturbances |
| Failure behaviour on a stale target | 5 | Refused, missed and wrong hits |
| Quality of element references | 4 | Share of interactive elements with a usable reference and label, against a hand count for each app; size of an observation |
| Time to yield to the owner | 4 | `yield`, median and worst |
| Permissions needed | 2 | Step 11, and the identity macOS shows |
| Release cadence | 2 | Releases in the last 6 months; open issues about the current macOS |
| Memory | 1 | Idle and active |
| Binary size | 1 | Installed size |
| Licence | gate | One that `05-build-plan.md`, section 1.5, does not allow puts the engine out |

Also record observe and act times (median and 95th percentile), private interfaces used and network hosts.

## Files

```
spikes/E4/project.yml                       spec for the test app and the probe app
spikes/E4/Sources/{Driver,CuaAdapter,PeekabooAdapter,Probe,Checkers}/
spikes/E4/tasks/T01..T10                    scripts, fixtures, reset steps
spikes/E4/run.sh                            one entry point: tests, tasks, faults, score
docs/plan/spike-results/E4.md
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `checker.each_task` | unit | Each checker passes on a hand-made right end state and fails on a wrong one |
| `probe.notices` | integration | A planted focus change, cursor move, key and click are each logged |
| T01 to T10 | on the Mac | The task's end state |
| `false_success` | on the Mac | No run reports `delivered` while its checker disagrees |
| `stale_target`, `diverted_input` | on the Mac | An old snapshot is refused; no input lands off target in any run |
| `stop`, `yield` | on the Mac | Nothing lands after `stop` returns; the time to yield is measured |
| `permission_removed` | on the Mac | A typed error for each missing grant |
| `offline` | on the Mac | The engine works with its network access blocked |

## Gate

The criteria are fixed now. To be picked, an engine must meet every line.

| Command | Passes when |
|---|---|
| `spikes/E4/run.sh tests` | All unit and probe tests pass |
| `spikes/E4/run.sh tasks --engine <name>` | At least 8 of the 10 tasks succeed; 0 false successes; 0 diverted inputs over all runs |
| `spikes/E4/run.sh faults --engine <name>` | 0 wrong hits on stale targets; 0 actions after `stop`; telemetry shown to be off; the offline pass works |
| `spikes/E4/run.sh score` | A complete score table for both engines |
| `pnpm check:secrets && pnpm check:leaks` | No hit, the result file included |

If both qualify, the higher weighted total wins. Within 5 percent, take the one that needs less code between it and
`DesktopDriver`.

### What each outcome changes

The spike proposes; the designer edits `03-decisions.md`.

| Outcome | What the plan does |
|---|---|
| Both qualify | D17 names the pick, version and score. The other is recorded as the fallback behind the same protocol |
| One qualifies | D17 names it. There is no fallback engine |
| Neither qualifies | L29 does not open. The result names the failing lines and proposes one of two: a first version limited to accessibility actions, tested on the same set, or a delay. The designer rules. L30 waits too, since it needs L29; the container tier of L31 does not |
| The pick yields more slowly than L29's gate allows | The number goes to L29, which must stop input in its own layer |
| The pick works only in the foreground | It may still be picked. D17 then says that desktop work needs a machine the owner is not using |

### Clean-up

Remove the grants, both engines and their background services, the test app, the Chrome profile and the scratch folder.
Keep the tasks, fixtures and checkers until L29 has ported them, then delete `spikes/E4/`.

## Security requirements

| Id | How the spike meets or tests it |
|---|---|
| SEC-060 | The harness opens three apps only and never a blocked one |
| SEC-062 | `stale_target`, `stop` and `yield`. Per-app grants, the visible cursor and one actor at a time are L29's |

ST-54 is L29's and L30's test. The stale-target and yield runs here show early whether the engine can pass it.

## Audit notes

Spikes are not audited. The designer checks first: whether checkers read the end state without the engine; whether the
probe was shown to notice planted input; whether foreground runs are reported apart; whether the weights are those
above.

## Defaults for open points

| Point | Default |
|---|---|
| Newer engine versions | Take the latest release at the start, then pin it for the whole spike |
| A task that an engine documents as unsupported | It counts as failed |
| Pictures of failed runs | The private research folder, deleted after the ruling |
