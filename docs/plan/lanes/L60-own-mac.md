# L60. The bot's Mac

| | |
|---|---|
| Phase | L60a: 5, after E11. L60b: the owner's view after L54, the bot's hands in 6 after E4 and the guest's part of L29. L60c: after L60a |
| Size | L, in three slices |
| Needs | L60a: E11, L03, L06, L08, L16. L60b, the view: L60a, L54. L60b, the bot's hands: E4, L29's part for the guest. L60c: L60a, L07, L16 |
| Unblocks | L33 |
| Branch | `lane/L60a-own-mac-machine`, `lane/L60b-own-mac-screen`, `lane/L60c-own-mac-shell` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

A bot has a Mac of its own: a macOS guest on the host. Kept always ready it stands still between uses and wakes at once; in
spare hours it starts when a task or the owner needs it and holds no memory otherwise (R-586). The owner opens it on the phone or the Mac app, watches the bot work in real Mac apps, takes over with one
tap and hands back, through the same view as the browser. Whatever happens inside stays inside: the guest holds no key,
reaches only the filtering proxy, and can be set back to how it was.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L60a, the machine | 5 | E11, L03, L06, L08, L16 | 1 to 23 | `apps/mac/Packages/OwnMac/`, `apps/mac/XinuVM/`, the small helper of the guest, the page in Xinu Host, `daemon/src/desk/{size,precheck,room,lifecycle,ready,inside,health,home,kept-places,pace,way-out,settings,module}.ts` | the first table | the first list |
| L60c, a shell and foreign code | 6 | L60a, L07, L16 | R-586, points 10 to 13 | `apps/mac/XinuVM/` (the guest's helper), `daemon/src/desk/shell.ts`, `daemon/src/tools/shell/` | `shell.guest_*`, `relay.by_account` | the row of `05-build-plan.md` |
| L60b, its screen and hands | 6 | the view: L60a, L54; the hands: E4 and L29's part for the guest | 24 to 34 | the rest of the guest role in `apps/mac`, `daemon/src/desk/{source,guest-node,files}.ts` | the second table | the second list |

L60b has two parts. The view, picture and input of the owner alone, needs L60a and L54. The bot's hands need E4 and the part of
L29 for the guest as well, and not L30.

**R-586 came after this brief was written and wins.** The way "always ready" (its points 1 to 9) is part of L60a and is built when
Xinu Host runs `xinu-vm`; rules 5, 9 and 11 below are the way for spare hours. L60c, the shell, is its points 10 to 13 and gets
its own tables here before it is opened. The guest is no node: rule 24 keeps its limits and loses the pairing and the device row.

**What the shell tells the bot,** in the guest (L60c) and on the host (L07) in the same words. `<...>` is filled by code; names of
programs and commands are the bot's own or the system's and are shown on one line.

| When | Sentence |
|---|---|
| A program is missing, and a package may bring it | "`<program>` is not installed here. Ask for the package that has it; the owner is asked the first time." |
| A program is missing, and it needs an administrator | "`<program>` is not installed here, and only the owner can install it. Tell the owner what you need it for, or do it another way." |
| A program is missing, and nothing is known of it | "`<program>` is not installed here. Check the name, or do it with what is there: `<list>`." |
| A command left something running | "Ended with the command, as nothing it starts may outlive it: `<names>`." In the guest it goes on: "Start a server as one that stays." |
| A server that stays was ended by something else | "The server `<name>` was ended after `<time>`: `<reason>`. It is not running now." |

Reasons: "it used more than its `<memory, processes, disk or output>`", "everything was paused", "the bot's Mac was started again", "it ended by itself with code `<n>`".

## Read first

Only these. Do not load the rest of the plan.

- `spike-results/E11.md`: the link it picked, the way to the picture it picked, the figures
- `03-decisions.md` D70, D71, D72; `08-rulings.md` R-020, R-042 (the paragraph on images), R-101, R-197 to R-199,
  R-220 to R-226, R-260, R-560, R-561, R-586
- `02-architecture.md` sections 3.2, 3.3 ("One way out") and, in section 10, "The bot's own computer"
- `04-security.md` SEC-017, SEC-048, SEC-054, SEC-075, SEC-107, SEC-122, SEC-127, SEC-128, SEC-260 to SEC-265; ST-140
  to ST-144; section 6, items 60 and 61
- `07-contracts.md` sections 2 (`leases`, `policy_items`, `actions`), 7 (`DaemonModule`, `Helper`), 8 (`desktop`,
  `node`), 9 (`disk_low`, `unsupported`), 13.14 (`ComputerSource` and its types, `owner_in_control`, `stale_control`)
  and 13.15 (all of it)
- `06-verification.md` sections 4.23 and 4.24, and "The bot's own computer at the gates" in section 6
- "Interfaces" of L03 (`ResourceLeases`, admission), L06 (`policy_items`), L08 (helper operations,
  local authentication, `BlockedApps`), L16 (`EgressProxy.issue`); for L60b also L29 (`MachineDirectory`,
  `DesktopMachine`, `desktop.*`), and L54 (`Computers.register`,
  `ControlGate`)

## In scope

- `xinu-vm`: create, start, stop, pause, go back to `setup` and delete the one guest, for the space the owner chose, on
  Apple's Virtualization framework. The checks before each of them.
- The link between `xinu-vm` and the guest, and the relay that makes the proxy the guest's only way out.
- The settings page in Xinu Host with the check table, create, reset, delete and disk use.
- The guest's side: Xinu Host in the role `vm`, installed from a read-only disk, with picture, input and one file
  folder. The source `mac` of `ComputerSource`, and the guest as a `DesktopMachine` for L29's `computer` tool.
- L60c: a shell in the guest for the bot, and foreign code there (R-586, points 10 to 13).

## Out of scope

| Do not add | Owner |
|---|---|
| The "Computer" screen, the socket of the view, the rules of taking over | L54 (R-197 to R-199) |
| Desktop operations, the cursor, commit classes | L29 |
| Node pairing in general, a node the owner uses | L30 |
| A browser tool inside the guest: the bot uses the guest's browser through `computer` like any app | nobody |
| Saved state, sound, an Apple Account in the guest, a second guest, a third size, copies under a name, updates of macOS inside the guest, a guest for a hosted person, "Reset" signed from a phone, clearing the guest by a purge | "Later", each by a change request |
| Any third-party virtual machine tool; any call Apple does not document | nobody (D71) |
| The Linux container | L31 |
| A second Mac given to the bot, and a node's screen in the view | L30, when it is opened |

## Interfaces

```ts
// daemon/src/desk/
interface MacCheck { name: 'role' | 'licence' | 'count' | 'enabled' | 'memory' | 'room' | 'volume' | 'disk' | 'os' |
  'link' | 'shares'; ok: boolean; have?: string; need?: string }
interface MacPrecheck { ok: boolean; checks: MacCheck[] }
interface MacCopy { name: 'setup' | 'before_run'; at: number; runId?: string }       // before_run from L60b on
interface MacInfo { id: ComputerId; space: string;       // id is cmp_mac_<space>
  state: 'not_configured' | 'off' | 'starting' | 'awake' | 'stopping' | 'failed'; reason?: ErrorCode; attempt?: number;
  size: { memoryMb: number; cpus: number; diskBytes: number }; usedBytes?: number; guestOs?: string; copies: MacCopy[] }
interface OwnMac {
  list(): MacInfo[];
  precheck(space: string, op: 'create' | 'start'): Promise<MacPrecheck>;
  start(space: string, by: 'owner' | { runId: string; leaseId: string }): Promise<MacInfo>;  // host_busy, disk_low
  stop(space: string, o?: { force: boolean }): Promise<void>;
}
```

**Helper operations**, namespace `vm`, served by Xinu Host and carried out by `xinu-vm`: `precheck`, `start`, `stop`,
`pause`, `status`. `start` and `stop` answer at once with the number of the attempt; `status` says how far it is. No
operation creates a guest, goes back to a copy or deletes one: those are pages in Xinu Host, after local authentication.
For L60b the namespace also carries `copy` (for `before_run`) and the calls a source needs, one for one: `subscribe`,
`want`, `keyframe`, `close`, `freeze`, `input`, `release_all`, `look_check`, `close_owner_items`, `note`.

**In the guest,** from the second part of L60b on, Xinu Host in the role `vm` offers these namespaces and no other, over
the link, as `NodeCall`s:

| Namespace | Operations |
|---|---|
| `desktop` | as in L29 |
| `screen` | `open(want)`, `want(want)`, `keyframe`, `close`, `look_check`, `close_owner_items`, `note` |
| `input` | `event(e)`, `release_all` |
| `guestfiles` | `put(name, blob)`, `get(name)`, `list`: one folder, `~/Xinu`, and no path outside it |
| `system` | `health`, `session_state` |

**Routes:** none of its own. The list, start and stop of a computer are L54's routes. Going back and deleting have no
route. The other names wait in `07-contracts.md`, section 13.15, and join sections 1 to 12 as the first step of each slice.

**Settings** (`policy_items`, `kind = thing_setting`, in force after a signed `POST /policy/confirm`):

| `key` | `value` |
|---|---|
| `mac:<space>:enabled` | `false` by default; chosen on the page in Xinu Host and signed on a device before the guest is made |
| `mac:<space>:always_ready` | `false` by default, else `{ memoryMb, quietHour }` with 4096 or 8192 (R-586, points 1, 2 and 6) |
| `mac:kept_places` | names that the owner adds to the banks and mail services, at most 200 (R-586, point 14) |
| `mac:licence_confirmed` | the date, and the sentence of Apple's terms that was shown (D72) |

**Leases.** `kind = vm`, `resource = vm:<space>`. A desktop session in the guest also holds L29's `desktop` lease.

**On disk,** on the guest's own encrypted volume where the setup made one (R-561), else in the installation's data folder:
`vm/<space>/` with `live/` and `copies/<name>/`, each a whole set: `disk.img`, `aux.img` and `machine.json`. Mode 0700, `content`, out of Spotlight, in
no backup set.

**Module** (R-101): `mac`, not core. Provides `ownMac`; registers a `ComputerSource` with `Computers` (L54) and a
`DesktopMachine` with `MachineDirectory` (L29). Requires `leases` (L03), `policy` (L06), the helper client (L08),
`egressProxy` (L16; without it no guest starts), `ports.bigPieces` (L03, R-560) and, for L60b, `machines` (L29) and `computers` (L54). In `work` it asks `vm.status`,
marks a guest that a crash left running as `off` after stopping it, and ends its leases.

**Errors.** `host_busy` (retryable: the host's memory keeps the Mac off), `disk_low`, `unsupported` (no guest on this
host or for this installation), `policy_blocked` (another space), `not_found`, `paused`, `node_offline`, `timeout`.

## Behaviour

### L60a: the machine

| # | Rule |
|---|---|
| 1 | **Our own code.** `xinu-vm` is an executable inside the signed bundle. It uses the public classes of the Virtualization framework and no private symbol; a test lists the symbols it links and fails on one that Apple's headers do not declare. The helper starts it by absolute path, one process for each guest, over a socket pair, in a sandbox: a guest that runs has its live set without the copies, the disk with its helper to read, the proxy's one socket and the framework's process, and no other file, socket, network or service of the account, the Keychain least of all. The one that makes a guest, or asks Apple what there is, needs a window and Apple's servers, so it is closed to the home folder, the bot's data and every other volume, the Keychain, other programs and their sockets, and every port but 443. |
| 2 | **Created at the Mac.** The page "The Bot's Mac" in Xinu Host shows Apple's sentence (D72), the size to keep ready and the checks of `precheck('create')`. The Mac signs nothing: what was chosen goes to the owner's devices as one change to sign, and only then the checks `licence` and `enabled` pass: a guest is made only for the space and the size to keep ready that were signed together. Until the second audit of this lane has read how a guest is made, the check `version` fails and the page says so in plain words, whatever was signed (`MAKING_IS_OPEN` in `daemon/src/desk/module.ts`, CHANGES 1217). "Make" asks for local authentication. The place that the daemon kept is good for this one making and only while the same daemon speaks with Xinu Host; one that nobody took within three minutes is called off there too. No daemon route, tool or node call creates a guest. |
| 3 | **Checks,** all of which must pass; a failed one names what is missing and what is needed, starts nothing and leaves no file. There is no override. |

| Check | Create | Start |
|---|---|---|
| `version` | this build makes guests (`MAKING_IS_OPEN`) | not checked |
| `role` | this installation is the Mac owner's (R-224) | same |
| `licence` | the owner's confirmation exists, with its date | the run's space is the guest's space |
| `count` | this installation has no guest yet | none is awake |
| `enabled` | the owner's signature is there for exactly this space with this size to keep ready, or with none | the owner's signed setting is on |
| `memory` | the host has 24 GB or more | same |
| `room` | `bigPieces.take('machine', ...)` said yes. It is given back when the process of the guest has ended, not when it was asked to. No second installation on the host is in use (R-246) | same |
| `volume` | where the setup made a folder `mac`, the volume with its key is open on it. Otherwise nothing is made, started, changed or deleted, and no other folder is used. The same holds for going back and deleting | same |
| `disk` | 54 GB free on the guest's volume and 119 GB on the start disk beside it: 9 for what the installer unpacks, and the 110 that a start leaves free (R-560, point 6); 173 GB where both are one | what the disk may still grow by, and what the copies may still keep of their 8 GB, fits the volume and leaves 110 GB of the start disk free |
| `os` | the host's macOS is supported for guests and not older than the restore image | the guest's macOS is not newer than the host's |
| `link` | the link of E11 can be built on this host | the proxy has issued a credential for this start |
| `home` | not checked | the home's outer address is known, or was within the last day (R-604) |
| `shares` | not checked | no shared folder, clipboard, sound, camera, microphone or USB device is in the configuration |

| # | Rule |
|---|---|
| 4 | **Creating.** `xinu-vm` asks the framework for Apple's newest supported restore image, refuses one that is newer than the host, downloads it from Apple's addresses (`apple.com` and `cdn-apple.com` over HTTPS, no other, also not by a redirect) into `vm/<space>/`, checks it with the framework, installs it, and deletes the image file. A connection that breaks is taken up where it broke. An image that needs more than 4 GB, two cores or 30 GB is refused. **No step hangs:** 2 minutes to ask Apple, 8 hours to load, 2 to install, 4 for the owner's part and 6 minutes to shut down, and under 2 GB free on the volume it ends; the page says which it was. Nothing is a guest before it has shut down in order after we asked it to: a window that was closed, a guest that broke down and one that shut down by itself leave nothing. **What is left** of a making that was cut short, in either space, goes with its password before anybody looks how much is free, once no process holds its disk. A set that stands keeps its password, also when its program ended before it could say so; one that somebody has damaged is never removed by itself. The first account is made by the framework's own provisioning, with a name and a random password that the helper keeps as the secret `vm.<space>.login`; it logs in by itself. Remote login stays off. |
| 5 | **Size.** 4 GB of memory and 2 cores on a host of 24 GB or more; under that no guest. 3 GB is under the minimum that Apple states for the image. 8 GB and 4 cores come with "always ready", as a size the owner signs; the same guest takes either (R-586, points 1 and 2). One guest for an installation, one awake. The disk is a sparse file of 50 GiB, 53,687,091,200 bytes. |
| 6 | **Set-up in a window.** After the first start `xinu-vm` shows the guest in a window of its own at the Mac: Apple's view needs the machine in the same process. The owner opens the read-only disk "Xinu Bot" and runs `Install.command` once; a button in the window types the password of the guest's account. Closing the window ends the making and leaves nothing. Doing it without a click is not part of this version. The page sees from outside, by the hello on the link, that the helper stands. Then the guest is shut down and the copy `setup` is taken. Picture and input ask the owner for nothing inside the guest. |
| 7 | **The link** is the framework's socket device between `xinu-vm` and the guest's helper, and the only way in or out. Beside it the guest has a network card with a fixed address, only because macOS lets no app ask the proxy without one: `xinu-vm` counts its frames, throws them away and never answers one. The framework's shared network is never configured. If this cannot be built, the check `link` fails and no guest exists. |
| 8 | **The relay.** The guest's system proxy points at a port on its own loopback, which the guest's helper serves and passes down the link. `xinu-vm` hands each connection to the daemon's proxy, over a Unix socket and no port of the host (R-586, point 5), with the credential issued for this start (L16), revoked at stop. Names are resolved by the proxy. Of all ports of the socket device only the relay's answers. For the proxy a guest is a client of its own, `machine`: every public name on ports 80 and 443, no address given as a number, no address of this Mac or the home network, no local model, and no bank or mail service (R-586, point 14). Its names are looked up one at a time, apart from everybody else's, and one that still waits at a Pause or when its credential is taken back is not looked up at all. Every request with its credential counts before anything else is done for it. Its credential is good at the socket alone. The credential goes to `xinu-vm` in a message, never as an argument, and never into the guest. It is taken back when the guest is off, a start failed, the link to `xinu-vm` was lost, or at a Pause. **How much:** more than 1,200 connections or 600 different sites in a minute, or more than 2 GB sent in an hour, close the way out at once, with all that is open. Without encryption the address and the lines of a request count as its body does. Ten heavy pages opened together stay below the first two, and an hour of a video call below the third. The owner gets one notice that says which it was; its button "Let it go on", or a start at the Mac, opens the way again. |
| 9 | **Start.** Only for a lease of a run or for the owner's tap (R-222). `start` is the same call for both and a second call while starting is the same start. It runs `precheck('start')` and starts the guest. `vm.start` and `vm.stop` answer at once with the number of the attempt; how far it is stands in `vm.status`: `started`, `hello`, `desktop`, `ready`, `off` or `failed`. `ready` means that the helper of this build speaks, somebody is signed in inside, the desktop stands, and the helper has got the proxy's own page through the relay since it last connected. A guest whose helper has gone is not ready: no act begins, the helper has a minute to come back, and then the guest is ended. An order to start waits for the disk with its helper; a Stop, a Pause or the end of the daemon meanwhile calls it off, and that attempt has its end in `vm.status` like any other. No size above 8 GB and 4 cores is started. The owner's signature is looked at again at each wake and at each look at a guest that is there; without it the guest goes. What comes for an older attempt changes nothing. After 180 seconds without `ready` the attempt has failed and the guest is ended. |
| 10 | **Busy host.** The answer is `host_busy` or `disk_low` with the reason, nothing was started, and the owner may tap again. (L60b:) a run that needs the Mac waits by R-560, point 7: a wait of its own kind that costs no worker and no deadline, looked at every 60 seconds, without a card and without an end; a message or a Stop of the owner ends it. Nothing else on the host is stopped to make room. |
| 11 | **Stop,** in spare hours; one that is always ready follows R-586, points 3 to 8. 10 minutes after the last lease and the last open subscription; on pause and on stop. When `guestMayRun` turns false, because a second installation on the host is in use, the guest stops too: at once with no lease, otherwise when the act in flight has ended, and the run waits with `host_busy`. The guest is asked to shut down and is powered off after 60 seconds. At `tight` a guest at work goes after the act in flight, at once when idle (R-560, point 3). One that is always ready and gets ready while memory is short rests at once, and one that has ended does not start before that is over, though its place is its own. While the guest is awake its volume is looked at every 10 seconds; under 2 GB free it is told to shut down like at `tight`. |
| 12 | **Pause** (SEC-127) does not wait for leases. When the switch is written, the module calls `vm.pause` for every guest that starts or runs, as the way out to the web does. `xinu-vm` closes the relay and the input, lifts every key, and halts the processors, all within the 2 seconds; if the halt is not confirmed, it ends the guest by force. Then, with relay and input still closed, the guest goes on only to shut down, and is ended by force after 60 seconds. A guest that was starting is ended by force. Nothing opens the relay again but a new start. **Stop** (SEC-128): Xinu Host writes `xinu-vm` into its run folder as `machine` before the guest boots, and ends it at once when that cannot be written; so Stop ends it without the daemon. **Apple's process,** in which the guest's processors run, is no child of ours and stands in no record. It is found by the guest's disk that it holds. Before it has gone the guest is not `off`, its place is not free, and nothing starts on the disk, sets it back or deletes it; it has five seconds after `xinu-vm`, and then it is ended by force. Stop looks for it too, and says that something still runs while it does. When the daemon's channel closes, the guest is shut down the same way, and no late call of that daemon starts one. When Xinu Host itself ends, it waits 15 seconds for that; `xinu-vm` goes on alone, its record stays, and no second one starts on that disk before it has ended. |
| 13 | **Copies.** `xinu-vm` keeps the state at the end of set-up (`setup`) and, once runs work in the guest (L60b), the state before the run (`before_run`), which replaces the one before and is taken while the guest stands still for a moment. All copies together may hold 8 GB beyond the disk. Above that `before_run` goes first; if it is still too much, no start happens, the answer is `disk_low`, and the page at the Mac offers to make the guest anew. A copy is the whole set that starts together: the disk, the start storage, the model and the identity, made under a new name and renamed when it is whole. Going back replaces the whole set. A copy is like the disk after a power cut; what an app had not saved is not in it. |
| 14 | **The page** offers "Start" for a guest that is off, "Wake" and "Shut Down" for one that rests, and "Shut Down" for one that is on. **Going back** to `setup` is on it too: local authentication, a guest that is off, and a sheet that names what is lost: everything in the guest since then, sign-ins included. It keeps the copy. Deleting the guest with its copies is the same page. Copies under a name of the owner's come later. |
| 15 | **A broken guest.** Three attempts in a row without `ready` set the state `failed` and raise one card that says so and names the page "Reset" in Xinu Host, which goes back to `setup`. A refusal for room, a closed volume or a Pause does not count. Nothing goes back by itself. |
| 16 | **Crash.** If `xinu-vm` or the host dies while the guest is awake, the guest is gone with it. The next start boots the disk as it was. An act in flight is `unconfirmed` and is not repeated (SEC-107). |
| 17 | **One space.** A run of another space is `policy_blocked`. The guest is never moved to another space; the owner deletes it and creates one. |
| 18 | **Purge.** `vm/<space>/` is named on the card as a place that is not searched, and the card says that the guest with all its copies can be deleted at the Mac, in Xinu Host. No route clears it, and a purge neither waits for that nor claims it. |
| 19 | **Never elsewhere.** With no guest, a failed check or a state `failed`, a call that named the Mac answers with the reason. It is never carried out on the host's desktop, on a node or in the browser. |
| 20 | **Budgets.** The guest and `xinu-vm` together hold at most the guest's size plus 0.5 GB, read as footprint: `ps` counts the guest's pages twice. At most 10 percent of one core over an idle ten minutes. With the guest off there is no `xinu-vm` process, no timer of its own and no file growth. |
| 21 | **Health** shows for the guest: state, size, disk used, the macOS inside and for how many days it has been seen older than the host's, the copies, and why it was not there last time, until it is ready again. Of a volume that is closed it says nothing while no space is switched on. It says when the guest's macOS is 60 days behind; the way is to make the guest anew at the Mac, where the page names what is lost and deletes the old one first, as there is no room for two. macOS inside is not updated in this version, and its own download is off. A guest newer than its host does not start. |
| 22 | **A Mac the owner gave** to a bot is a node of L30 and no part of this lane: nothing here lists, starts or stops it, and its screen joins the view when L30 settles how. The owner has none for the bot now. |
| 23 | **The guest's helper** of this slice is a small program of ours, installed from the read-only disk that `xinu-vm` attaches, and started by the guest's system. It serves the proxy's port on the guest's own loopback and passes it down the link, says hello, says when somebody is signed in and the desktop stands, sets the clock from the host, says each minute how the guest is doing, and shuts it down when asked. It holds no key and carries out nothing else, takes no connection but the host's, and ends at once on a Mac that is not a virtual one. At each start `xinu-vm` compares its version with the bundle's, and the helper replaces itself from the disk when they differ, once in the life of its process, and only with a program that is signed as it is itself. Until the right one speaks it gets no way out, and the guest is not ready. The disk is made on the host from the signed app, once for each build and once in the life of Xinu Host; one that this process has not made itself is made anew. **What the helper says is held to a measure:** no time beyond 2^53, one report a second to Xinu Host, 100 lines in ten seconds, and one that says nothing for 90 seconds is called anew. |

### L60b: its screen and hands

The host gives picture and input; what stands in front, whether a secure field has the focus, and the fields of an act
come only from a helper inside, after one click of the owner there. Without it the owner sees and steers, and the bot
neither sees nor acts. The checks of L29 on the owner's signature, the grant and the blocked apps are made on the host,
by Xinu Host, and once more right before the act; what the guest reports can only refuse, never allow. `origin`,
`sensitive` and `secureFocus` are `unknown` when the helper is silent, and unknown counts as secret for everybody but the
owner who holds control.

| # | Rule |
|---|---|
| 24 | **No node** (R-586, point 15). One guest hangs on one link that the host made; that link says who speaks. No pairing, no key, no device row. It offers the namespaces of "Interfaces" and no other. No signature of the owner is checked inside the guest: what the guest returns is `untrusted`, and nothing it says grants anything. The journal of acts of a guest lies on the host, outside every copy. After going back, whoever watches, every input that waits and every lease ends, and an act without a result stays `unconfirmed`. |
| 25 | **The source.** `mac` registers one computer for each guest: `name` "Mac (Work)" or the owner's own, `machine` the guest's device id, `state` from `MacInfo` (`off` is `asleep`), `startsWithinMs` 60,000, and the `reason` `host_busy` or `disk_low` after a refused start. `start` and `stop` are rules 9 and 11. Every take is signed (R-199); a Mac's screen has no narrow scope, so `allowed` answers false for every event. |
| 26 | **The picture** comes from the host: `xinu-vm` keeps Apple's view of the guest in a window that stays out of sight, draws it when it changes, and sends the owner's input to it. It runs in the signed-in session and needs no permission. Frames exist only while a subscription is open, of the kind `view` or `small`: with none nothing is drawn or packed, and a still desktop costs nothing either way. Each frame carries the `gen`, the name of the app in front as `origin`, and `sensitive` and `secureFocus` while the guest reports secure input. The pointer is left out of the pixels and its place is sent with each frame. |
| 27 | **Sizes.** The guest's screen is 1,440 by 900 points. A subscription is scaled to `StreamWant.maxEdge`. Frames are JPEG, as the view takes them; whether the guest has a hardware encoder is recorded by E11 for a later version. |
| 28 | **Control.** The judge of R-199 is the daemon's gate (L54); nothing inside the guest judges. At every take the source is told `freeze`: `desktop.observe`, `desktop.act`, `guestfiles` and the frames of every viewer but the one kept stop in the same step, until the gate lets them go. `input` gives one event to the view, which hands it to the guest; `releaseAll` lifts every key and button. A key is mapped from its `code` name; `text` is typed as characters, and its line breaks arrive as line breaks in every app; in a field that sends at Return a break is given as Shift and Return, so that typing never sends. Acts of the bot go through `ControlGate.agentAct` and name the `gen` they saw. |
| 29 | **No one sits there.** The guest has no local user, so L29's take by local input does not apply to it. Sleep of the system and the display, the screen saver and the lock of the guest are off, set at set-up and checked at each start. |
| 30 | **At a hand-back.** `note` returns the names of the apps in front at both ends, at most 20 each, and no window title. `lookCheck` answers `password_field` while the guest reports secure input, and `owner_tab` for an app the owner opened that still runs; it cannot see a half-filled field in an app's window, and the brief of L54 is told so. `closeOwnerItems` quits those apps, only after the owner chose "Close it". While secure input is on after a hand-back, `desktop.observe` answers nothing for that window (SEC-054). When something was typed since the take, or the helper cannot say, the screen stays covered for the bot until the owner says 'Let the bot see this'. |
| 31 | **The bot's hands** are L29's `desktop.*`, with the guest registered as a `DesktopMachine` of role `vm`; `prepare()` is `OwnMac.start`. The app list L08 blocks applies, and in a guest it also names System Settings' account page and Screen Sharing. |
| 32 | **Files in.** `guestfiles.put` takes a workspace file or a blob; the action names it by name and digest and is an external effect like L17's upload. **Files out.** `guestfiles.get` copies one regular file of at most 100 MB into `quarantine/<run>/` as `untrusted`; nothing is opened or unpacked on the host. Bytes of a file never go through the lines of the helper. The daemon and `xinu-vm` hand over a file by its path on the host, and it travels to the guest in pieces on a channel of its own; it counts only when size and digest are right. |
| 33 | **Lost link.** If the guest's helper stops answering for 10 seconds the computer is `unavailable` with `node_offline`, streams close, and an act in flight follows L30's offline rules. |
| 34 | **Targets,** on the host, locked: first picture within 60 seconds of a tap on a Mac that was off; on one that is awake, the figures spike E16 fixed for the view; 0 frames from a still screen. |

## Files

```
apps/mac/Packages/OwnMac/            all of xinu-vm that needs no guest: GuestRun, Configuration, Card, Relay; and MacCore, which
                                     Xinu Host uses too: the messages and the files of a guest; GuestCore for its helper
apps/mac/XinuVM/, apps/mac/XinuGuest/   the xinu-vm executable, and the small helper of the guest
apps/mac/Packages/DaemonHost/Sources/Machine/   MachineKeeper: starts, records and ends xinu-vm
apps/mac/App/                        the page, the set-up window, the checks
apps/mac/XinuHost/GuestRole/         L60b: screen, input, guestfiles
daemon/src/desk/{size,precheck,room,lifecycle,ready,inside,health,home,kept-places,pace,way-out,settings,module}.ts
                                                                     L60b: {source,guest-node,files}.ts
daemon/test/desk/   security/corpus/guest/   evals/live/mac/
```

## Tests to write first

L60a:

| Test | Level | Proves |
|---|---|---|
| `precheck_table` | unit | Each failing check alone refuses create and start, with its message and no file left |
| `size_by_host` | unit | 16 GB give no guest; 24, 32, 48 and 64 GB give 4 GB and 2 cores; 8 GB and 4 cores are there from 32 GB, for a guest that is always ready |
| `room.first_start`, `room.copies_over` | unit | A new guest starts on its volume of 64 GB; copies over 8 GB lose `before_run` first, and still over is `disk_low` |
| `start.lost_answer`, `start.no_desktop`, `start.disabled`, `create.reserves` | integration, simulated guest and clock | One process for one attempt; a hello is no desktop; three attempts without `ready` are `failed`; a setting that is off starts nothing; making a guest takes the reservation too |
| `pause.no_lease`, `pause.slow_cancel`, `pause.while_starting` | integration, simulated | The guest stands still within 2 seconds whoever started it, also when a run holds on for all of them, and one that starts is ended |
| `stop.late_hello`, `lifecycle` | integration, simulated | What an older attempt says changes nothing; idle stop at 10 minutes; `tight`; a crash; the reservation is given back at the end of the process |
| `shares.none`, `card.answers_nothing`, `relay.only_one_port`, `copies.whole_set` | unit, macOS | Each of the six kinds of sharing alone refuses the configuration; the card answers no frame; one port answers; a copy cut after any file leaves the old one standing |
| `machine.recorded`, `stop.ends_machine` | unit, macOS | No record, no guest; one process for one attempt; Stop ends it with a daemon that hangs, and it never outlives the daemon that asked for it |
| `stop.before_it_starts`, `machine.of_the_system` | unit, macOS | A Stop, a Pause or another daemon while the disk with the helper is made: nothing starts, and the attempt has its end; Apple's process has gone before the guest is off, before anything touches the disk, and before Stop says that all is still |
| `machine.make`, `machine.fetch`, `machine.made_at_the_mac` | unit, macOS | Each step has its end; a full disk, a closed window and a guest that broke down leave nothing; what a power cut left goes before the look at the disk, with its password |
| `machine.run` | unit, macOS | A helper of another build, one that has gone, one that is silent and one that never stops: none of them leaves a guest ready or keeps Xinu Host busy |
| `create.disk`, `lifecycle`, `ready.tight`, `ready.signature` | integration, simulated | Rules 9 and 11: a helper that has gone, a signature that has gone, memory that gets short during a start |
| `health.mac` | integration | Rule 21, each fact, and nothing of a closed volume that nobody uses |
| `machine.ports`, `machine.private`, `credential.ends`, `relay.no_port` | unit, integration | Rule 8, and the credential after each of its five ends; it is good at the socket and at no port, and the socket is there only while one is out |
| `machine.kept_places` | integration | R-586, point 14: refused from each of the four sources, and the line once |
| `page.closed`, `create.signed` | unit, integration | The build that ships makes none, whatever is signed; another space or another size to keep ready is another signature |
| `machine.names` | integration | Names that never answer hold up nobody but the guest; at a Pause and at the end of a credential none that waits is looked up |
| `dialer.home_look` | unit | One look for all, within each one's own ten seconds; the last answer counts meanwhile, and not in another network |
| `dialer.moved` | unit | A network that this Mac came into while somebody waited is refused as its own |
| `home.unknown`, `home.looked` | unit, integration | R-604: a day at most without the address, also over a restart, for a start and for a wake |
| `pace.limits`, `pace.held` | unit, integration | Rule 8: each of the three limits alone closes the way out, what is open ends, one notice, over the next credential and a restart, until one tap |
| `machine.sandbox` | unit, macOS | Rule 1, with common programs in the place of `xinu-vm`: no other file, no other socket, no network, no service of the Keychain |
| `ready.*`, `setup.proposes_ready`, `memory.kept` | unit, integration, simulated guest and clock | R-586, points 1 to 8 and 16 |
| `own_mac.volume`, `purge.names_the_mac` | integration | A closed volume starts nothing and holds up no purge |
| `never_elsewhere` | integration | With the guest missing, failed or refused, a `computer` call that named it reaches no helper of the host, no node and no browser |
| `hosted_none` | integration | An installation with the role `hosted` answers `unsupported` to every call and shows no page |
| `guest.helper`, `guest.passage` | unit, macOS | The clock is set before the first word; every change of the desktop is said at once and a word each minute; nothing but its three orders does anything; the newest connection of the host counts |
| `public_symbols` | unit, and the built release | `xinu-vm` and `xinu-guest` link no symbol outside Apple's headers, and no call that finds one by its name; `host-app.ts check` looks at every release |
| `daemon.mac` | integration | The built daemon starts with the module on and off; off, `GET /computers` lists the browser alone |
| `guest_isolation` | manual on a Mac, scripted | ST-140, ST-141: from inside the guest, the host's ports, the local network, the internet without the proxy, a shared folder, the clipboard and sound are all absent |

L60b:

| Test | Level | Proves |
|---|---|---|
| `own_mac.waits` | integration | A run waits for room for 40 minutes and over a restart, and goes on once |
| `source.contract` | integration, fake guest | The view suite of `06-verification.md`, section 4.23, on the source `mac` |
| `freeze.all` | integration, fake guest | At a take, observe, act, the file folder and every other viewer stop in the same step; an act that names an old `gen` is `stale_control`; `allowed` is false for every event |
| `stream.idle_zero` | integration, macOS | Nothing drawn or packed with no subscription; a still screen sends no frame, also with a view whose surface cannot be found |
| `secure_dark` | integration, macOS | With secure input on after a hand-back, observe and the frames give nothing for that window |
| `input.line_breaks` | in the guest | Three lines with an empty one between them arrive whole in TextEdit, in a text field of a page and in a field that sends at Return, where nothing is sent |
| `awake.never_sleeps` | in the guest | Sleep, screen saver and lock are off after set-up, are put right at a start when somebody has changed them, and an hour without use leaves the guest awake |
| `files_in_out` | unit | A path outside `~/Xinu`, a link and an oversized file are refused; outputs are `untrusted` and in quarantine |
| `guest_takeover` | manual on a Mac, scripted | ST-142: a program that owns the guest's account finds no key, no token and no route, and its files come out `untrusted` |
| `MacComputerTests` | UI, iPhone and Mac | The view shows the Mac as off, starting with its wait, awake, busy host and failed, from the scripted server |

## Gate

L60a:

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area desk` | Local and pull request | All green with the fake `xinu-vm` |
| the tests of `OwnMac` and `DaemonHost` | `mac.yml` | All green; the check of the built app, with `public_symbols`, passes |
| Create, start, stop on the host, from the installation's own session, host locked | Local, with the owner | A guest exists after at most 45 minutes; 10 starts each reach `ready` within 60 seconds at normal pressure |
| Host script, one idle hour after a use | Local | 0 `xinu-vm` processes, 0 guest processes, no file growth in `vm/` |
| Host script, guest awake and idle for ten minutes | Local | Footprint at most the guest's size plus 0.5 GB; at most 10 percent of one core |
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
| SEC-262 | "On disk", rules 14, 16 and 18: the store, its mode, no backup, going back at the Mac, a purge that names it as not searched |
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
| Guest screen | 1,440 by 900 points at scale 1 |
| Frame format | JPEG, quality 60 |
| The guest's macOS | Apple's newest supported restore image on the day of creating |
| What the guest has installed at set-up | Nothing but our helper. The owner installs apps through the view |
