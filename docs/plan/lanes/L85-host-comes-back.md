# L85. The host stays up, and comes back

| | |
|---|---|
| Phase | L85a: 0. L85b: 2 |
| Size | L85a: S. L85b: M |
| Needs | L85a: E6. L85b: L85a, L08, L09b |
| Unblocks | The Phase 2 gate; journeys OJ1 and OJ11 to OJ13 |
| Branch | `lane/L85a-host-measured`, `lane/L85b-host-comes-back` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner uses the bot from elsewhere, and nobody sits at the host. The host is a laptop that is locked, with its lid
closed, with disk encryption and no automatic login. When this lane is done the Mac stays awake by settings that code
checks, a power cut is carried by the battery and said before it ends, a restart is one signed act that every device
knows about, and the plan says truthfully which sign-ins a restart needs and from where they can be made.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L85a, measured on the host | 0 | E6 | 1 to 7 | first list | none: a measurement | "Gate, L85a" |
| L85b, the build | 2 | L85a, L08, L09b | 8 to 23 | second list | the table | "Gate, L85b" |

## Read first

- `08-rulings.md` R-332 (this lane), R-331 point 11, R-122 (the quiet notice and "Dates"), R-260 (the account and the
  volume), R-118 ("Set up"), R-343 points 5 and 7
- `04-security.md` SEC-018, SEC-340, SEC-341; ST-217 and ST-218; section 5.2, the rows on a restart
- `02-architecture.md` sections 3.2 and 15
- `07-contracts.md` section 13.17; section 8, `system.*`
- `06-verification.md` section 4.27, OJ1 and OJ11 to OJ13
- "Interfaces" of L08 (`system.*`, Health, the supervisor), L09b ("Set up", the quiet notice), L03 (pause)
- `lanes/E6-packaging.md`, its result file; `lanes/E14-data-volume.md`, its result file, for the unlock of the volume

## What is there already

Read on `build/next` after the vault was merged (L80a). Where the plan and the code differ, the code is the fact.

| Fact | Where | What follows |
|---|---|---|
| The helper's `system.keep_awake` is built in Xinu Host. No part of the daemon asks for it yet | `proto/schema/helper.json`, `daemon/src/helper/host-ports.ts` | Rule 11 adds the request, its renewal and the line in Health. "Interfaces" calls the operation new; it is not, and `system.readiness` and `system.power` are |
| A pause with an expected time, the parking of runs and the signed resume are built | `daemon/src/engine/pause.ts`, `rows.ts` | Rules 12, 13 and 16 call the built pause and add no second one. The act of rule 13 is a pause with a reason and a card |
| `system.health` and `system.session_state` are built, and Health takes rows it does not know | `proto/schema/helper.json`, R-343 point 7 | The rows of rule 8 need no change of the route |
| The route `POST /host/restart/prepare`, the events `host.restarting` and `host.low_power` and the card `host_restart` are not in the schema | 07 section 13 | L85b adds them, in its first commit |
| The spike E6 was measured on a development Mac, not on the server Mac, and names what it could not measure | `spike-results/E6.md` | L85a is the first measurement on the real host. Nothing of rules 1 to 6 may be taken from E6 as answered |

## What only the owner can give

| What | When | Without it |
|---|---|---|
| His go-ahead for each step of L85a on the server Mac, and his own hand for the administrator's password, which nobody else holds | L85a | The step is not run, and rule 7 counts it as a no |
| A second Mac on another network for rules 4 and 5 | L85a | The door is "none", and rule 20 holds |
| Whether the power settings that L85a found to work stay, or the earlier ones are put back | End of L85a | The earlier ones are put back, and Health shows the rows as wrong |
| Whether a sign-in from elsewhere is wanted at all. Recommended: yes, only through the system's own screen sharing over his private network, as rule 4 tries it; a Mac that restarts in the night is otherwise down until somebody is at it | End of L85a | "none": after every restart someone signs in at the Mac |

## In scope

- **L85a.** A measurement on the real host and a result file. No product code.
- **L85b.** The readiness rows and their walk; the keep-awake assertion; the battery steps; "Restart the Mac"; the
  guide for the administrator's restart and the sign-ins; the expected time on every device.

## Out of scope

| Do not add | Owner |
|---|---|
| The way from the apps to the daemon | L88 (R-350) |
| Automatic login, a stored password for the disk or an account, a root service of ours that signs anybody in | nobody (SEC-018, R-332 point 7) |
| A change of a system setting by our code | nobody: each row names the setting and the owner changes it |
| The update of our own apps | L86 |
| The restart of a hosted installation's account alone | L70a (`xinu-install stop`, `start`) |

## Interfaces

**Result file of L85a:** `docs/plan/spike-results/L85a.md`, one page: yes or no with a figure for each question, the
settings found to hold, the door for a sign-in from elsewhere or "none", the versions of macOS used. No host name,
account name, address or serial number.

**Helper, `system.*`** (L08's namespace; these operations are new, read-only except the last):

| Operation | Returns |
|---|---|
| `system.readiness` | `{ rows: { id, ok, value, want, since }[] }` for the ids `mains`, `battery`, `sleep`, `lid`, `autorestart`, `os_updates`, `clock`, `login_door` |
| `system.power` | `{ onMains, percent, minutesLeft? }`, and an event when it changes by 5 points or crosses 20 or 10 |
| `system.keep_awake` | holds or drops the system's assertion; held while the daemon runs |

**Routes.** `GET /health` gains the rows above (it takes rows it does not know, R-343 point 7).
`POST /host/restart/prepare` `{ expectedBackAt }`, device and approval key: pauses with that time and answers when
the daemon is ready to stop. Event `host.restarting` `{ expectedBackAt }`. No route restarts the Mac.

**Card** `host_restart`: the steps for the administrator, the expected time, and after the return what was missed.

## Behaviour

### L85a: measured on the host

Each step has the owner's go-ahead. Existing settings are written down first and put back at the end unless the owner
keeps the new ones.

| Rule | |
|---|---|
| 1 | **Awake.** With the lid closed, locked, on mains and no display: which power settings keep the Mac from sleeping for 24 hours, by the system's own power log. The same with a display or a display plug, if the first fails. Record the idle power draw. |
| 2 | **Restart after a power failure.** With `autorestart` on: pull mains with the battery near empty in a controlled test, or note that it could not be tried on this model and why. |
| 3 | **The authenticated restart.** As an administrator: `fdesetup authrestart`. Is the disk open afterwards, what does the login window show, which system services answer before anybody signs in. |
| 4 | **A sign-in from elsewhere.** From a Mac on another network: reach the login window through the system's own screen sharing over a network service that starts at boot, sign in the installation's account and a second test account, lock the screen, disconnect. Do both sessions stay signed in behind the lock, and does Xinu Host start in each. Record what had to be switched on for it. |
| 5 | **A cold start.** With the disk locked: unlock over the system's remote login with the password, from a second device on the same network (`apple_ssh_and_filevault`). Does the Mac then reach the login window of rule 4. |
| 6 | **Times.** From the restart to the login window, to each sign-in, to the daemon's first answer. |
| 7 | **The result** names the rows of rule 8 that hold on this host and the door for R-332 point 4, or "none". An open question, or a step cut short, is a no. |

### L85b: the build

| Rule | |
|---|---|
| 8 | **Readiness rows** are read by the helper from the system's own tools and shown in Health with one sentence and the setting's place: mains and battery; sleep on mains off; the lid and display state L85a found; restart after a power failure; automatic installing of macOS updates off; the clock within 30 seconds; the door for a sign-in from elsewhere, on or "none". |
| 9 | A row that is wrong raises one `notice` and stays in Health. It is read again at each start and each hour, with no process kept for it. Nothing is changed for the owner. |
| 10 | **"Set up"** gains the row `host`, after `permissions`: it walks the wrong rows one at a time and is done when all are right or the owner said "leave it" to one, which Health then shows as chosen. |
| 11 | **Awake.** The helper holds the system's keep-awake assertion from the daemon's start to its stop. The daemon asks for it at its start and renews it in the look at the host that it takes every 5 minutes anyway, each time for 15 minutes, so that one missed round loses nothing. Xinu Host lets go when the daemon's channel closes, and macOS when the time is over. A daemon in rescue holds it too. When the system refused it, Health says "This Mac may fall asleep". The hold keeps off idle sleep alone: a closed lid, "Sleep" in the menu and an empty battery it cannot stop, and the row says that. |
| 12 | **On battery.** The daemon goes on. Under 20 percent: no new background work, one `notice`. Under 10 percent: pause with `expectedBackAt` empty, wait for dispatches in flight, and the event `host.low_power` to every device. Back on mains above 15 percent, or after 30 minutes on mains in which the level did not fall, also when it cannot be read: the battery lets go of its own hold, and whatever else holds stays (CHANGES 1366, R-665). The owner's "Resume" lifts it at once on mains; on the battery it says in one line that the battery still holds. While it holds and the Mac is not plugged in, the Mac is not kept awake. A UPS of a Mac without a battery has the same steps and words of its own. Readings carry a number in the order in which Xinu Host took them, and an older one never replaces a newer one. "No new background work" is one gate for all that begins by itself, system jobs too: see "What goes on". |
| 13 | **"Restart the Mac"** is an act in both apps, signed with the approval key. The daemon pauses with the expected time (twice what L85a measured from a restart to the daemon's first answer, and 10 minutes ahead where nothing was measured, unless the owner says another), waits up to 30 seconds for dispatches in flight, parks runs as a pause does (L03, rule 18), emits `host.restarting`, and shows the card `host_restart`. "Do not restart it" lets go of the restart's hold alone. When the Mac was not restarted 30 minutes after the expected time, that hold ends by itself: the time is stored with the pause and is compared with the clock every 30 seconds and at each start of the daemon, and a look that failed is made again. |
| 14 | **The restart itself is the administrator's hand:** the card gives the one command and says where it is typed, at the Mac or through the door of L85a. No bot, tool, route, schedule or node can restart the Mac, and the daemon never holds an administrator's password. |
| 15 | **Every device knows.** `nextExpectedAt` is the expected time, so the phone's quiet notice fires 10 minutes after it (R-122). The app shows "The Mac is restarting. Back about [time]." and the outbox holds: a message of the owner waits visibly and goes out after it. A nearly empty battery is said in plain words. |
| 16 | **After the return** the first event names the gap. Missed runs follow L19a's rule; in-flight actions are `unconfirmed` (L03). One card says what was missed and that nothing was sent twice. It is written when nothing holds the work back any more and what was due has come to an end, at the latest 30 minutes after that; it counts apart what was made up for, had nothing to do, failed, was left out, is still at work and has not begun; and it counts as told only when there is a card. Without the scheduler it says that this is not known. |
| 17 | **A restart nobody planned** is seen from the boot time (04, section 5.2). The same card, with "The Mac restarted by itself at [time]". |
| 18 | **A hosted installation** gets the same event from its own daemon when the operator used `xinu-install stop` with a time. After a restart the operator signs in that account too (R-342); Health of the operator's installation shows "waits for a sign-in" for it from the registry's status file, and nothing more. |
| 19 | **The guide.** `docs/operations/host-restart.md`: the readiness settings, a planned restart, the sign-ins, a cold start, each in numbered steps with what the screen shows. The card and "Set up" open the same text. |
| 20 | **If L85a found no door,** the rows and the acts are built the same; the card says "Someone has to sign in at the Mac", and the gate records it. |
| 21 | **Said to a bot.** "I am going to restart the Mac", with or without a time, is answered by a `notice` whose action `open` opens the act of rule 13 with that time filled in. Nothing is paused before his signature there, and rule 14 stands: the bot has no tool that prepares or restarts. "Is the Mac ready to be left alone?" is answered from the rows of rule 8 by code, wrong rows first. |
| 22 | **The record of being up.** Once every 30 seconds the daemon writes the time and the level of the host to a small record of its own, kept for 14 days. It calls no model and wakes no bot. Health says from it when the host was last away and for how long, and OJ13 is judged by it. This part may be built ahead of the rest of L85b. |
| 23 | **When the disk is short,** code first clears what can be made again: caches, workspaces past their time, old logs. The notice then lists the rest by size, each with one tap. Nothing the owner made goes unasked. It clears before it tells, also under 500 MB and when it gets worse, and again at most once an hour while there is too little room. Only `tmp/` and `logs/` themselves are cleared, and only when each is the folder that it was at the start and no link. Age alone is no proof: whatever was touched since the oldest living run or program of ours began stays, and so does what cannot be read. |

## What goes on

Work that begins by itself passes one gate, `daemon/src/engine/background.ts` (CHANGES 1366). A battery under 20 percent
and a restart that is being prepared close it for all but what is over in a moment; a pause of the owner or of an update
closes it for all but this table. What waits runs once when the gate opens.

| Job | Why it goes on in a pause | On a low battery too |
|---|---|---|
| `backup-nightly` | it saves what there is, and a pause may last for weeks | no |
| `backup-housekeeping` | it makes up for a backup that is late, and says when there is none | no |
| `retention` | what the owner wants gone after a time goes at that time | no |
| `policy.audit_chain` | it finds out whether the record of what was done is whole | no |
| `policy.renewal` | it says which leave of the owner ends soon | no |
| `policy.upkeep` | a leave ends at its time | yes |
| `telegram.expire` | a question that is too old can be answered no more | yes |
| `drafts-expire` | a draft that is too old can be sent no more | yes |
| `connections.renew` | an offer to sign in ends at its time | yes |
| `connections.health` | it takes away what an ended sign-in has left | no |
| `host-look` | it finds out that the Mac is plugged in again, or was not restarted | yes |
| `bots.outside_edits` | a change by hand to the files of a bot counts at once | yes |
| `talks.wake` | a talk that the owner put aside is back at its time | yes |
| `update-night` | it goes on with what the owner has signed, and waits for its own pause | no |
| `update-tidy` | it ends the pause of an update that is over | no |
| `try-tidy` | it ends a try-out whose time is over | no |

## Files

```
L85a  docs/plan/spike-results/L85a.md
L85b  apps/mac/Packages/Helper/Sources/System/{Readiness,Power,KeepAwake}.swift
      daemon/src/host/{readiness,power,restart}.ts   daemon/src/gateway/routes/host.ts
      apps/shared/Packages/*/Sources/Host/ (the rows, the act, the card; iPhone and Mac)
      proto/schema/ (the names of 13.17)   docs/operations/host-restart.md   daemon/test/host/
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `readiness.rows` | integration, macOS | Each setting wrong in turn: its row, one notice, no second notice while it stays wrong; right again: the row clears |
| `awake.held` | integration | The hold is there after the start, is renewed before its time is over, a refusal becomes a row in Health and goes when the hold is back, and it is gone when the daemon ends (rule 11) |
| `up.record` | integration | The daemon is held for 90 seconds: the record shows one gap with its length. A restart shows one too. After 14 days a line goes (rule 22) |
| `disk.makes_room` | integration | On a full test volume caches, old workspaces and old logs go first; the notice lists the rest by size; a file of the owner goes only by its own tap (rule 23) |
| `power.steps` | integration | A scripted battery from 100 to 5 and back: the line at 20, pause and `host.low_power` at 10, the return above 15; 0 effects lost or doubled (ST-217) |
| `restart.prepare` | integration | A signed act pauses with the time, waits for a dispatch in flight, emits `host.restarting`; the device key alone, a bot, a tool, the CLI and a node are refused (ST-218) |
| `restart.known` | integration, UI | Both apps show the time; the quiet notice is set to 10 minutes after it; the outbox holds and sends once after the return |
| `restart.return` | integration | Planned and unplanned: the gap is named, missed runs folded, in-flight actions `unconfirmed`, 0 second sends |
| `restart.hosted` | integration | A hosted daemon gets its own event; the operator's Health shows the fixed words and no content |
| `journey.OJ11`, `journey.OJ12` | journey | The hermetic parts of section 4.27 |
| `restart.said` | integration | Rule 21: the sentence with a time gives one `notice` that opens the act with that time; the daemon is not paused; a scripted model finds no tool that prepares; the question about readiness is answered from the rows with 0 model requests beyond the bot's turn |
| `daemon.host_returns` | whole daemon | The daemon as `modules.ts` starts it, with the fake helper: a signed prepare pauses with its time and parks a running run; the process is ended and started with a later boot time; the first event names the gap, the parked run goes on once, a dispatch that was in flight is `unconfirmed` and is not sent again, and one card says what was missed. Ended without a prepare, the same card says that the Mac restarted by itself |

## Gate

**Gate, L85a:** the result file answers rules 1 to 6 with yes or no and a figure, and names the rows and the door.

**Gate, L85b**

| Passes when |
|---|
| `pnpm test:area host` and `pnpm check` are green |
| `restart.prepare`: 0 restarts started by anything but the owner's signed act; 0 accepted messages lost in 100 planned stops |
| On the host, with the owner: OJ11, OJ12 and OJ13 pass, OJ12 from another network when L85a found a door |

## Security requirements

| Id | How |
|---|---|
| SEC-340 | Rules 13 and 14 |
| SEC-341 | Rules 4, 8 and 20; the door is the system's own, for an administrator only |
| SEC-018 | Out of scope, rows 2 and 3 |

## Audit notes

1. Try to start a restart from a bot, a skill, an automation, a node and the CLI.
2. Read every row's text for a host name, an account name or an address.
3. Kill the daemon between pause and `host.restarting`, and after it.
4. Leave the door of rule 4 on and scan the host from a device that is not the owner's.

## Defaults for open points

| Point | Default |
|---|---|
| The expected time of a restart | Twice the time L85a measured, and 10 minutes ahead where none was measured; the owner may set up to 2 hours |
| The battery marks | 20 and 10 percent, back at 15 |
| The clock | within 30 seconds of the time in the answers that the daemon gets anyway over TLS: one company that agrees while none contradicts is "right", two that agree with each other are "wrong" (R-665); no request is made for it alone |
| Sources | Apple's manual pages `pmset` (`autorestart`), `fdesetup` (`authrestart`) and `apple_ssh_and_filevault`, read on macOS 27 on 2026-12-23; the vendor's table of what runs before login, https://tailscale.com/kb/1065/macos-variants, read 2026-12-23. If the host behaves otherwise in L85a, the measurement wins |
