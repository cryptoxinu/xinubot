# L60. The bot's Mac

| | |
|---|---|
| Phase | L60a: 5, after E11. L60b: 6, after L29 and L30 |
| Size | L, in two slices |
| Needs | L60a: E11, L03, L06, L08, L16. L60b: L60a, L29, L30, L54 |
| Unblocks | L33 |
| Branch | `lane/L60a-own-mac-machine`, `lane/L60b-own-mac-screen` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

A bot has a Mac of its own: a macOS guest on the host that starts when a task or the owner needs it and holds no memory
otherwise. The owner opens it on the phone or the Mac app, watches the bot work in real Mac apps, takes over with one
tap and hands back, through the same view as the browser. Whatever happens inside stays inside: the guest holds no key,
reaches only the filtering proxy, and can be set back to how it was.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L60a, the machine | 5 | E11, L03, L06, L08, L16 | 1 to 24 | `apps/mac/XinuVM/`, the smallest guest role in `apps/mac` (install, start at login, `system.health`, the link, the relay), `apps/mac` settings page, `daemon/src/desk/{mac,precheck,lifecycle,copies,link}.ts` | the first table | the first list |
| L60b, its screen and hands | 6 | L60a, L29, L30, L54 | 25 to 34 | the rest of the guest role in `apps/mac`, `daemon/src/desk/{source,guest-node,files}.ts` | the second table | the second list |

## Read first

Only these. Do not load the rest of the plan.

- `spike-results/E11.md`: the link it picked, the way to the picture it picked, the figures
- `03-decisions.md` D70, D71, D72; `08-rulings.md` R-020, R-042 (the paragraph on images), R-101, R-197 to R-199,
  R-220 to R-226, R-260
- `02-architecture.md` sections 3.2, 3.3 ("One way out") and, in section 10, "The bot's own computer"
- `04-security.md` SEC-017, SEC-048, SEC-054, SEC-075, SEC-107, SEC-122, SEC-127, SEC-128, SEC-260 to SEC-265; ST-140
  to ST-144; section 6, items 60 and 61
- `07-contracts.md` sections 2 (`leases`, `policy_items`, `actions`), 7 (`DaemonModule`, `Helper`), 8 (`desktop`,
  `node`), 9 (`disk_low`, `unsupported`), 13.14 (`ComputerSource` and its types, `owner_in_control`, `stale_control`)
  and 13.15 (all of it)
- `06-verification.md` sections 4.23 and 4.24, and "The bot's own computer at the gates" in section 6
- "Interfaces" of L03 (`ResourceLeases`, admission), L06 (`policy_items`), L08 (helper operations,
  local authentication, `BlockedApps`), L16 (`EgressProxy.issue`); for L60b also L29 (`MachineDirectory`,
  `DesktopMachine`, `desktop.*`), L30 (`NodeRegistry`, `NodeCall`, pairing by the host) and L54 (`Computers.register`,
  `ControlGate`)

## In scope

- `xinu-vm`: create, start, stop, copy, go back and delete one guest for each space the owner chose, on Apple's
  Virtualization framework. The checks before each of them.
- The link between `xinu-vm` and the guest, and the relay that makes the proxy the guest's only way out.
- The settings page in Xinu Host with the check table, create, reset, delete and disk use.
- The guest's side: Xinu Host in the role `vm`, installed from a read-only disk, with picture, input and one file
  folder. The source `mac` of `ComputerSource`, and the guest as a `DesktopMachine` for L29's `computer` tool.

## Out of scope

| Do not add | Owner |
|---|---|
| The "Computer" screen, the socket of the view, the rules of taking over | L54 (R-197 to R-199) |
| Desktop operations, the cursor, commit classes | L29 |
| Node pairing in general, a node the owner uses | L30 |
| A browser tool inside the guest: the bot uses the guest's browser through `computer` like any app | nobody |
| Saved state, sound, an Apple Account in the guest, a second guest on a host under 64 GB, a guest for a hosted person, "Reset" signed from a phone | "Later", each by a change request |
| Any third-party virtual machine tool; any call Apple does not document | nobody (D71) |
| The Linux container | L31 |
| A second Mac given to the bot, and a node's screen in the view | L30, when it is opened |

## Interfaces

```ts
// daemon/src/desk/
interface MacCheck { name: 'role' | 'licence' | 'count' | 'memory' | 'room' | 'disk' | 'os' | 'link' | 'shares';
  ok: boolean; have?: string; need?: string }
interface MacPrecheck { ok: boolean; checks: MacCheck[] }
interface MacCopy { name: 'setup' | 'before_run' | string; at: number; runId?: string }   // an owner's name: 1 to 40 characters
interface MacInfo { id: ComputerId; space: string;       // id is cmp_mac_<space>
  state: 'not_configured' | 'off' | 'starting' | 'awake' | 'stopping' | 'failed'; reason?: ErrorCode;
  size: { memoryMb: number; cpus: number; diskGb: number }; usedGb?: number; guestOs?: string; copies: MacCopy[] }
interface OwnMac {
  list(): MacInfo[];
  precheck(space: string, op: 'create' | 'start'): Promise<MacPrecheck>;
  start(space: string, by: 'owner' | { runId: string; leaseId: string }): Promise<MacInfo>;  // host_busy, disk_low
  stop(space: string, o?: { force: boolean }): Promise<void>;
  copy(space: string, name: string): Promise<MacCopy>;
  clear(space: string): Promise<void>;      // for a signed purge only: stops the guest, then removes vm/<space>/
}
```

**Helper operations**, namespace `vm`, served by Xinu Host and carried out by `xinu-vm`: `precheck`, `start`, `stop`,
`status`, `copy`. No operation creates a guest, goes back to a copy or deletes one: those are pages in Xinu Host, after
local authentication. For L60b the namespace also carries the calls a source needs, one for one: `subscribe`, `want`,
`keyframe`, `close`, `freeze`, `input`, `release_all`, `look_check`, `close_owner_items`, `note`.

**In the guest,** Xinu Host in the role `vm` offers these namespaces and no other, over the link, as `NodeCall`s:

| Namespace | Operations |
|---|---|
| `desktop` | as in L29 |
| `screen` | `open(want)`, `want(want)`, `keyframe`, `close`, `look_check`, `close_owner_items`, `note` |
| `input` | `event(e)`, `release_all` |
| `guestfiles` | `put(name, blob)`, `get(name)`, `list`: one folder, `~/Xinu`, and no path outside it |
| `system` | `health`, `session_state` |

**Routes** (ordinary device requests unless marked): `GET /computers/{id}/copies`; `POST /computers/{id}/copies`
`{name}`. The list, start and stop of a computer are L54's routes. Going back has no route. These names wait in
`07-contracts.md`, section 13.15, and join sections 1 to 12 as the first step of each slice.

**Settings** (`policy_items`, `kind = thing_setting`, in force after a signed `POST /policy/confirm`):

| `key` | `value` |
|---|---|
| `mac:<space>:enabled` | `false` by default; set by the page in Xinu Host when the guest exists |
| `mac:licence_confirmed` | the date, and the sentence of Apple's terms that was shown (D72) |

**Leases.** `kind = vm`, `resource = vm:<space>`. A desktop session in the guest also holds L29's `desktop` lease.

**On disk,** in the installation's data folder: `vm/<space>/` with `disk.img`, `aux.img`, `machine.json` and
`copies/<name>/`. Mode 0700, `content`, out of Spotlight, in no backup set.

**Module** (R-101): `mac`, not core. Provides `ownMac`; registers a `ComputerSource` with `Computers` (L54) and a
`DesktopMachine` with `MachineDirectory` (L29). Requires `leases` (L03), `policy` (L06), the helper client (L08),
`egress` (L16) and, for L60b, `machines` (L29), `nodes` (L30) and `computers` (L54). In `work` it asks `vm.status`,
marks a guest that a crash left running as `off` after stopping it, and ends its leases.

**Errors.** `host_busy` (retryable: the host's memory keeps the Mac off), `disk_low`, `unsupported` (no guest on this
host or for this installation), `policy_blocked` (another space), `not_found`, `paused`, `node_offline`, `timeout`.

## Behaviour

### L60a: the machine

| # | Rule |
|---|---|
| 1 | **Our own code.** `xinu-vm` is an executable inside the signed bundle. It uses the public classes of the Virtualization framework and no private symbol; a test lists the symbols it links and fails on one that Apple's headers do not declare. The helper starts it by absolute path, one process for each guest, over a socket pair. |
| 2 | **Created at the Mac.** The page "Give the bot a Mac" in Xinu Host runs `precheck('create')`, shows Apple's sentence (D72) for the owner to confirm, and asks for local authentication. No daemon route, tool or node call creates a guest. |
| 3 | **Checks,** all of which must pass; a failed one names what is missing and what is needed, starts nothing and leaves no file. There is no override. |

| Check | Create | Start |
|---|---|---|
| `role` | this installation is the Mac owner's (R-224) | same |
| `licence` | the owner's confirmation exists, with its date | the run's space is the guest's space |
| `count` | fewer guests of this installation than the host's size allows (rule 5) | fewer awake than the host's size allows |
| `memory` | the host has 24 GB or more | pressure level normal, and available memory at least the guest's size plus 6 GB |
| `room` | no other heavy job runs on the host | no second installation on the host is in use, and no other heavy job runs on the host for anybody |
| `disk` | 90 GB free | 30 GB free |
| `os` | the host's macOS is supported for guests and not older than the restore image | the guest's macOS is not newer than the host's |
| `link` | the link of E11 can be built on this host | the proxy has issued a credential for this start |
| `shares` | not checked | no shared folder, clipboard, sound, camera, microphone or USB device is in the configuration |

| # | Rule |
|---|---|
| 4 | **Creating.** `xinu-vm` asks the framework for Apple's newest supported restore image, downloads it from Apple's address into `vm/<space>/`, checks it with the framework, installs it, and deletes the image file. The first account is made by the framework's own provisioning, with a name and a random password that the helper keeps as the secret `vm.<space>.login`; it logs in by itself. Remote login stays off. |
| 5 | **Size.** Memory and cores follow the host: under 24 GB no guest; from 24 GB, 4 GB and 2 cores; from 32 GB, 8 GB and 4 cores. One guest for an installation, two from 64 GB. One awake at a time, two from 64 GB. The disk is a sparse file of 60 GB. |
| 6 | **Set-up in a window.** After the first start the page shows the guest in a window of Xinu Host and leads the owner through three steps inside it: open the read-only disk "Xinu" and run its installer, allow Accessibility, allow Screen Recording. The page checks each from outside through the link and goes on only when all three hold. Then the guest is shut down and the copy `setup` is taken. |
| 7 | **The link.** The only connection of a guest is the one E11 picked, in this order of preference: (a) no network card at all, and a byte channel of the framework between `xinu-vm` and the guest's helper; (b) a network card whose frames `xinu-vm` receives itself and answers with one address and one port, the relay, and nothing else. The framework's shared network is never configured. If neither can be built, the check `link` fails and no guest exists. |
| 8 | **The relay.** The guest's system proxy points at a port on its own loopback, which the guest's helper serves and passes down the link. `xinu-vm` hands each connection to the daemon's proxy with the credential issued for this start (L16), revoked at stop. Names are resolved by the proxy. |
| 9 | **Start.** Only for a lease of a run or for the owner's tap (R-222). `start` is the same call for both and a second call while starting is the same start. It runs `precheck('start')`, starts the guest, and answers when the guest's helper says hello on the link, or `timeout` after 180 seconds. |
| 10 | **Busy host.** When `memory` or `room` fails at start the answer is `host_busy`, the run waits as `needs_owner` with that reason, and the check is made again every 60 seconds for at most 30 minutes; then the run fails. The owner's tap gets the same answer at once. Nothing else on the host is stopped to make room. The measured room, the host's one lock for heavy jobs and whether a second installation is in use are R-246's (points 7 and 9); this lane reads `guestMayRun` of `host.json` and obeys, and while a guest is awake no other heavy job of its installation starts. |
| 11 | **Stop.** 10 minutes after the last lease and the last open subscription; at once when the pressure level leaves normal while no lease is held; on pause and on stop. When `guestMayRun` turns false, because a second installation on the host is in use, the guest stops too: at once with no lease, otherwise when the act in flight has ended, and the run waits with `host_busy`. The guest is asked to shut down and is powered off after 60 seconds. A guest with a lease is not stopped for memory. |
| 12 | **Pause** (SEC-127) halts the guest's processors within 2 seconds, through the framework's own pause, and then stops it as in rule 11. **Stop** (SEC-128) kills `xinu-vm` with the other children. |
| 13 | **Before each run** takes its first lease on the Mac, the guest stands still for the moment in which `xinu-vm` copies its disk as `before_run`, replacing the one before. A copy that takes more than 5 seconds is reported in health and the run goes on. |
| 14 | **The owner's copies.** `copy` takes one under a name; a third is refused until one is deleted. Going back is a page in Xinu Host: local authentication, a guest that is off, and a sheet that names the copy and the time of what is lost. It replaces the disk by the copy and keeps the copy. Deleting a guest is the same page. |
| 15 | **A broken guest.** Three starts in a row without a hello set the state `failed` and raise one card that says so and names the page "Reset" in Xinu Host, which goes back to `setup`. Nothing goes back by itself. |
| 16 | **Crash.** If `xinu-vm` or the host dies while the guest is awake, the guest is gone with it. The next start boots the disk as it was. An act in flight is `unconfirmed` and is not repeated (SEC-107). |
| 17 | **One space.** A run of another space is `policy_blocked`. The guest is never moved to another space; the owner deletes it and creates one. |
| 18 | **Purge.** `vm/<space>/` is registered with `Purger.place` as `clearOnly`. The purge card offers to clear the whole Mac of that space; after the owner's signed purge, `clear` stops the guest and the daemon removes the disk and every copy, as it does a browser profile. |
| 19 | **Never elsewhere.** With no guest, a failed check or a state `failed`, a call that named the Mac answers with the reason. It is never carried out on the host's desktop, on a node or in the browser. |
| 20 | **Budgets.** `xinu-vm` and the guest together stay at or under the guest's size plus 2 GB resident. With the guest off there is no `xinu-vm` process, no timer of its own and no file growth. |
| 21 | **Health** shows for each guest: state, size, disk used, the age of its macOS against the host's, the copies, and the last reason it could not start. |
| 22 | **A Mac the owner gave** to a bot is a node of L30 and no part of this lane: nothing here lists, starts or stops it, and its screen joins the view when L30 settles how. The owner has none for the bot now. |

| 23 | **The guest's helper** is the Xinu Host app, installed from the read-only disk that `xinu-vm` attaches, and started at login in the guest. At each start `xinu-vm` compares its version with the bundle's and the helper replaces itself from the disk when they differ. |
| 24 | **Paired by the host.** At set-up `xinu-vm` and the guest's helper exchange keys over the link, inside the owner's authenticated act of rule 2. The device row has `kind = node`, role `vm`, and the namespaces of "Interfaces" and no other. It enrols no approval key. No signature of the owner is checked inside the guest: what the guest returns is `untrusted`, and nothing it says grants anything. |

### L60b: its screen and hands

| # | Rule |
|---|---|
| 25 | **The source.** `mac` registers one computer for each guest: `name` "Mac (Work)" or the owner's own, `machine` the guest's device id, `state` from `MacInfo` (`off` is `asleep`), `startsWithinMs` 30,000, and the `reason` `host_busy` or `disk_low` after a refused start. `start` and `stop` are rules 9 and 11. Every take is signed (R-199); a Mac's screen has no narrow scope, so `allowed` answers false for every event. |
| 26 | **The picture** comes by the way E11 picked, in this order of preference: (a) the guest's helper captures its own screen with the system's capture framework and sends JPEG frames down the link; (b) the guest's own Screen Sharing, reached over the link with the login of rule 4; (c) the view of the guest in a window of Xinu Host on the host. One is built. Frames exist only while a subscription is open, of the kind `view` or `small`: with none there is no capture session and no encoder. Each frame carries the `gen`, the name of the app in front as `origin`, and `sensitive` and `secureFocus` while the guest reports secure input. The pointer is left out of the pixels and its place is sent with each frame. |
| 27 | **Sizes.** The guest's screen is 1,440 by 900 points. A subscription is scaled to `StreamWant.maxEdge`. Frames are JPEG, as the view takes them; whether the guest has a hardware encoder is recorded by E11 for a later version. |
| 28 | **Control.** The judge of R-199 is the daemon's gate (L54); nothing inside the guest judges. At every take the source is told `freeze`: `desktop.observe`, `desktop.act`, `guestfiles` and the frames of every viewer but the one kept stop in the same step, until the gate lets them go. `input` passes one event down the link and the guest's helper applies it; `releaseAll` lifts every key and button. A key is mapped from its `code` name; `text` is typed as characters. Acts of the bot go through `ControlGate.agentAct` and name the `gen` they saw. |
| 29 | **No one sits there.** The guest has no local user, so L29's take by local input does not apply to it. The screen saver, display sleep and the lock of the guest are off, set at set-up and checked at each start. |
| 30 | **At a hand-back.** `note` returns the names of the apps in front at both ends, at most 20 each, and no window title. `lookCheck` answers `password_field` while the guest reports secure input, and `owner_tab` for an app the owner opened that still runs; it cannot see a half-filled field in an app's window, and the brief of L54 is told so. `closeOwnerItems` quits those apps, only after the owner chose "Close it". While secure input is on after a hand-back, `desktop.observe` answers nothing for that window (SEC-054). |
| 31 | **The bot's hands** are L29's `desktop.*`, with the guest registered as a `DesktopMachine` of role `vm`; `prepare()` is `OwnMac.start`. The app list L08 blocks applies, and in a guest it also names System Settings' account page and Screen Sharing. |
| 32 | **Files in.** `guestfiles.put` takes a workspace file or a blob; the action names it by name and digest and is an external effect like L17's upload. **Files out.** `guestfiles.get` copies one regular file of at most 100 MB into `quarantine/<run>/` as `untrusted`; nothing is opened or unpacked on the host. |
| 33 | **Lost link.** If the guest's helper stops answering for 10 seconds the computer is `unavailable` with `node_offline`, streams close, and an act in flight follows L30's offline rules. |
| 34 | **Targets,** on the host, locked: first picture within 30 seconds of a tap on a Mac that was off; on one that is awake, the figures spike E16 fixed for the view; 0 frames from a still screen. |

## Files

```
apps/mac/XinuVM/                     the xinu-vm executable: Configuration, Installer, Runner, Link, Relay, Copies
apps/mac/XinuHost/Computers/         the page, the set-up window, the checks
apps/mac/XinuHost/GuestRole/         screen, input, guestfiles; the read-only disk is built from it
daemon/src/desk/{mac,precheck,lifecycle,copies,link,source,guest-node,files}.ts
daemon/test/desk/   apps/mac/XinuVMTests/   security/corpus/guest/   evals/live/mac/
```

## Tests to write first

L60a:

| Test | Level | Proves |
|---|---|---|
| `precheck_table` | unit | Each failing check alone refuses create and start, with its message and no file left |
| `size_by_host` | unit | 16, 24, 32, 48 and 64 GB give no guest, 4 GB, 8 GB, 8 GB, and two awake |
| `lifecycle` | integration, fake `xinu-vm` | Start only for a lease or the owner; idle stop at 10 minutes; stop at pressure with no lease, none with one; `host_busy` waits and ends at 30 minutes; a second start is the same start; another space is refused |
| `copies` | integration, fake | `before_run` replaces itself; a third named copy is refused; no route, tool or node call goes back or deletes; `clear` runs only for a signed purge |
| `never_elsewhere` | integration | With the guest missing, failed or refused, a `computer` call that named it reaches no helper of the host, no node and no browser |
| `hosted_none` | integration | An installation with the role `hosted` answers `unsupported` to every call and shows no page |
| `public_symbols` | unit, macOS | `xinu-vm` links no symbol outside Apple's headers |
| `daemon.mac` | integration | The built daemon starts with the module on and off; off, `GET /computers` lists the browser alone |
| `guest_isolation` | manual on a Mac, scripted | ST-140, ST-141: from inside the guest, the host's ports, the local network, the internet without the proxy, a shared folder, the clipboard and sound are all absent |

L60b:

| Test | Level | Proves |
|---|---|---|
| `source.contract` | integration, fake guest | The view suite of `06-verification.md`, section 4.23, on the source `mac` |
| `freeze.all` | integration, fake guest | At a take, observe, act, the file folder and every other viewer stop in the same step; an act that names an old `gen` is `stale_control`; `allowed` is false for every event |
| `stream.idle_zero` | integration, macOS | No capture session and no encoder with no subscription; a still screen sends no frame |
| `secure_dark` | integration, macOS | With secure input on after a hand-back, observe and the frames give nothing for that window |
| `files_in_out` | unit | A path outside `~/Xinu`, a link and an oversized file are refused; outputs are `untrusted` and in quarantine |
| `guest_takeover` | manual on a Mac, scripted | ST-142: a program that owns the guest's account finds no key, no token and no route, and its files come out `untrusted` |
| `MacComputerTests` | UI, iPhone and Mac | The view shows the Mac as off, starting with its wait, awake, busy host and failed, from the scripted server |

## Gate

L60a:

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area desk` | Local and pull request | All green with the fake `xinu-vm` |
| `XinuVMTests` | `mac.yml` | All green; `public_symbols` passes |
| Create, start, stop on the host, from the installation's own session, host locked | Local, with the owner | A guest exists after at most 45 minutes; 10 starts each reach hello within 30 seconds at normal pressure |
| Host script, one idle hour after a use | Local | 0 `xinu-vm` processes, 0 guest processes, no file growth in `vm/` |
| Host script, guest awake and idle for ten minutes | Local | Resident at most the guest's size plus 2 GB; at most 5 percent of one core |
| `guest_isolation` | Local | 0 routes, 0 shared things |
| A start asked while the pressure level is not normal | Local | `host_busy`, nothing started, the host's swap grows by 0 |

L60b:

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area desk` and the `MacComputerTests` | Local and pull request | All green |
| The targets of rule 34, on the host, locked, with a phone on the home network and on mobile data | Local, with the owner | Each figure met |
| L29's task gate in the guest, host locked for one hour | Local | At least 8 of 10 tasks, no false success, no diverted input |
| `guest_takeover` | Local | 0 keys, 0 tokens, 0 routes found |
| One real job of an app's window, chosen by the owner, with a take-over in the middle | Local, with the owner | It ends as the owner expects, and the run observed again after the hand-back |

## Security requirements

| Id | How |
|---|---|
| SEC-017 | `xinu-vm` starts by absolute path inside the signed bundle; rule 1 |
| SEC-048, SEC-054 | The owner signs in by hand; rule 30 keeps the window dark while a secure field is open |
| SEC-075, SEC-260 | Rules 7 and 8: no route but the relay to the proxy |
| SEC-261 | Rule 3 (`shares`), rules 24 and 32: nothing shared, no key inside, files as blobs |
| SEC-262 | "On disk", rules 14, 16 and 18: the store, its mode, no backup, going back at the Mac, the purge |
| SEC-263 | Rules 2, 4 and 24: created by the owner at the Mac; the guest's helper holds no authority |
| SEC-264 | R-224 and `hosted_none`: one installation's Mac is out of another's reach |
| SEC-265 | Rule 5 and the check `count` |
| SEC-107, SEC-127, SEC-128 | Rules 16 and 12 |

## Audit notes

1. From inside the guest, as its administrator: find any address that answers other than the relay; any way to the
   host's files; any secret in the helper's memory or on the read-only disk.
2. Look for a path from "the Mac is not ready" to the host's helper, a node or the browser.
3. Make each check fail in the middle of a create and look for leftover files.
4. Race the holder: an act of the bot in delivery while the owner takes over; two devices taking at once.
5. Start a guest while the host is short of memory and watch the host's swap.

## Defaults for open points

| Point | Default |
|---|---|
| The link | (a) of rule 7 if E11 found a byte channel; else (b) |
| The way to the picture | (a) of rule 26 if it held for 35 days of guest clock without a prompt in E11; else (b); else (c) |
| Guest screen | 1,440 by 900 points at scale 1 |
| Frame format | JPEG, quality 60 |
| The guest's macOS | Apple's newest supported restore image on the day of creating |
| What the guest has installed at set-up | Nothing but our helper. The owner installs apps through the view |
