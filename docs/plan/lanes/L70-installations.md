# L70. Installations on one host

| | |
|---|---|
| Phase | 2 (L70a, L70b); 6 (L70c) |
| Size | M |
| Needs | L70a: E13, L02, L08, L09b. L70b: L70a, L34. L70c: L70b, L33 |
| Unblocks | L71; a hosted person's first evening |
| Branch | `lane/L70a-slot`; `lane/L70b-join`; `lane/L70c-update-move` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The operator of a host can give another person an installation of their own with one command, and take it away
without a trace. The two installations share nothing by accident, the operator sees health and never content, and the
hosted person has read what the operator can technically do before they type a word. Nothing here changes what one
installation is: it stays a product for one owner.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L70a | 2 | E13, L02, L08, L09b | 1 to 16 | rows marked a | rows marked a | list a |
| L70b | 2 | L70a, L34 | 17 to 27 | rows marked b | rows marked b | list b |
| L70c | 6 | L70b, L33 | 28 to 33 | rows marked c | rows marked c | list c |

L70a is the smallest useful slice: a second installation on trial data, reached from the person's own phone, on their
own model key. No lane of the owner's own phase that is ready waits for a slice of this lane (R-251).

## Read first

- `08-rulings.md` R-240 to R-251; R-080, R-101, R-111, R-118.
- `03-decisions.md` D80 to D85.
- `04-security.md` SEC-270 to SEC-281; SEC-003, SEC-004, SEC-010, SEC-013, SEC-015 to SEC-017, SEC-124, SEC-128,
  SEC-144, SEC-156; accepted risks 12, 30, 31 and 32; section 5.2, the five rows on installations.
- `07-contracts.md` section 13 in full; section 12; section 11, the rows on quotas and the free disk floor.
- `06-verification.md` section 4.15 and journey S30; `ST-160` to `ST-173`.
- `spike-results/E13.md`.
- `CHANGES.md`, entries 80 to 89: what the earlier lanes left open for this one. Where one was not taken up, this
  lane makes that change itself and says so in its hand-over.
- "Interfaces" of L01 (`Host.health`, the data folder check), L02 (rule 1, the port; `Host` list; the QR payload), L08
  (`system` operations, rules 1 to 4, 19 and 23, `xinu-stop`, the posture check), L09 (rules 1, 28 and 30; "Set up"),
  L34 (`Destination`, `claim.age`, rule 22), and for L70c of L33 (the update flow, the snapshot).

## In scope

- `xinu-install`, a command in the signed app, with the eight acts of R-249.
- The slot: its file, its reading by the helper and the daemon, and the refusal to start on a mismatch.
- The data volume of an installation: made by `add`, checked and mounted by the helper.
- Limits: the volume's size, the daemon's and the browser's memory figures, priority, runs at once, the nightly hour.
- The status file the helper writes and the acts file it reads; the audit rows and pushes for the operator's acts.
- The notice: its route, its signed body, the gate on every changing route, the screen in both apps.
- The hosted profile of the helper (R-250).
- One bot for each app: the refusal of a second code.
- The push key of kind `hosted`.
- Export, move and the order of an update.

## Out of scope

| Do not add | Why, or who owns it |
|---|---|
| A column, field, route or screen that names a person or another installation | R-240. Never |
| Any act of the command that reads a store, a key, a log or a screen | R-247. Never |
| A channel between two installations, or a hosted bot in the operator's roster | R-249 rule 7. "Later", with a design of its own |
| Two bots in one app | D83. "Later" |
| A hosting service: sign-up, billing, a list of people, more than two hosted installations | R-251. Not this product |
| A private-network client for each installation, a relay, a public address | D82 |
| A push relay for the host | D83 |
| Changing the host's network rules, sharing the machine or publishing the port | The operator, by hand: the command prints the steps and checks the result |
| A virtual Mac as the home of an installation | D81. The bot's own computer has a design of its own |
| A pairing done from a terminal | "Later". The first version uses "Pair a phone" in Xinu Host of that account |
| Texts, calendar, contacts and notes of the Mac for a hosted person | R-250. They use the Google and Microsoft connections |

## Interfaces

Everything in `07-contracts.md`, section 13: `Slot`, the three files beside it, the acts and output of `xinu-install`,
`GET /installation`, `POST /installation/notice`, `notice_pending`, `installation.changed`, the audit kinds, the two
helper operations and the defaults.

```ts
// daemon/src/installation/slot.ts
interface Installation {
  slot(): Slot | null;                         // null: the only installation, with the defaults
  hosted(): boolean;
  notice(): 'none' | 'pending' | 'signed';
  requireNotice(): void;                       // throws notice_pending; called by Mutations before any handler
  operatorActs(since: number): { n: number; kind: OperatorAct; at: number }[];
}
type OperatorAct = 'stopped' | 'started' | 'updated' | 'limits' | 'exported' | 'removed';
```

Module entry (R-101): `installation`, core. It provides `installation` and `setupRows` (the notice row, first on "Set
up" of a hosted installation) and requires `helper`, `store`, `audit` and `push`.

Swift, in `apps/mac/Packages/Installations`: `SlotStore` (read only for the helper), `StatusWriter`, `ActsReader`,
`VolumeGuard` (identity, owner, encryption, mount, the "Locked" state), `HostedProfile` (the namespaces that answer
`unsupported`), and the command target `xinu-install`.

New signed body: `OwnerBody` of kind `hosted_notice` `{ version, textDigest }`, with its case in `proto/vectors/`.

Phone and Mac surface: one screen, "Who runs this computer", shown after pairing with a hosted installation and from
Settings; a row in Settings with the operator's acts.

No new table. `meta.hosted_notice` and `meta.operator_acts_n` are `metadata`.

## Behaviour

| # | Rule |
|---|---|
| 1 | **Slot or defaults** (R-242). The helper reads the slot file once at start and gives the data root, the port and the published name to the daemon in the start arguments it already checks; the daemon reads the rest through `system.slot`. With no slot file on the machine the defaults hold. With slot files for other accounts and none for this one, nothing starts and Xinu Host says "This installation is not set up for this account". |
| 2 | **Mismatch.** A slot whose `uid` is not the running account, or whose `dataVolume` is not the volume that holds `dataRoot`, stops the start with the reason `slot`. It is not counted as a crash and not tried again until the file changes. |
| 3 | **The installation cannot write its slot.** The file belongs to root. The helper never asks for more rights, and a slot that the account itself can write is a posture fault. |
| 4 | **Port.** The gateway listens on `slot.port` and accepts the `Host` values `127.0.0.1:<port>`, `localhost:<port>` and `slot.serveName` only. A taken port stops the start as today (SEC-010). The QR payload's `host` is `slot.serveName`. |
| 5 | **Volume.** Before any writer starts, `VolumeGuard` checks that the data volume is the one the slot names, is encrypted, is owned by this account, has a root folder of 0700 and is marked never to be indexed. If one is wrong the state is `locked` and nothing is written anywhere. It never makes a folder on another disk in its place. |
| 6 | **Temporary files.** The helper gives the daemon and every child a temporary folder under `dataRoot/tmp`, emptied at each start. No code of ours names `/tmp`, `/private/tmp` or `/Users/Shared`; a lint proves it. |
| 7 | **Disk.** The volume's size limit is the outer limit. Inside it the quotas and the floor of section 13 apply to a hosted installation. A write that the system refuses for lack of space is `storage_full` for that kind and never an unhandled error. |
| 8 | **Memory.** The helper restarts a daemon whose resident memory stays above `limits.daemonMB` for 60 seconds, and counts it as one start of the supervisor limit. The browser watchdog uses `limits.browserMB`. Children keep the shell limits of section 11. |
| 9 | **Priority and runs.** With `priority: 'lower'` the helper starts the daemon, and the daemon its children, one step below the default priority. The run engine admits at most `limits.runs` at once. |
| 10 | **Nightly hour.** Every job that section 11 puts "at night" starts in the hour `slot.nightlyHour`. |
| 11 | **Status.** The helper writes `run/status.json` at each change of state and every 5 minutes: the fields of section 13 and the number of the last operator act that was written to the audit log. It holds no name, count or text. |
| 12 | **`add`.** In this order, each step undone if a later one fails: check the host's disk floor and the reserved memory; make the standard account with a home of 0700; make the encrypted volume with its size limit, owned by the account; write the slot; register the login item; print the slot number, the four steps for the operator and the listeners of the host that answer every account. The operator accepts those by typing their number; the accepted list is kept in `host.json`. A second `add` while the limit of hosted installations is reached is refused. |
| 13 | **`list`.** Reads the slots, each status file, each volume's size and use, and the memory and processor of each account's processes. It prints the fields of R-247. A value from a status file that is not on its list, not a well-formed time or version, or longer than 64 characters is printed as `?`. The command holds no device key and opens no connection to any gateway: each act leaves the `devices` rows of every installation as they were (R-241). |
| 14 | **`stop` and `start`.** `stop` writes the act, waits up to 10 seconds for the status file to show it as written, then runs `xinu-stop` as that account. `start` removes the stopped marker and writes its act. Neither touches another slot. |
| 15 | **`limits`.** Changes the slot and writes the act. A disk limit below the space in use is refused. The new limits hold from the next start. |
| 16 | **One owner in the names** (R-240). A test reads the schema inventory, the protocol and the file formats and fails on a field, column or type for a person, a user, a tenant or another installation. |
| 17 | **Hosted profile** (R-250). When `slot.hosted` is true the helper answers `unsupported` to every operation of `desktop`, `apple` and `files` and to the storing of an approval key for a Mac that runs Xinu Host, before any permission is read. Their switches are not shown. |
| 18 | **The notice gate** (R-247). In a hosted installation `Mutations` calls `requireNotice` before every handler except pairing and `POST /installation/notice`. Until a signed notice is stored the answer is `notice_pending`, no model request is made and no secret is stored. |
| 19 | **The words** are a resource of the app with a version. The app shows them when `GET /installation` says `hosted` and `pending`, and whatever else the daemon sends is ignored. The owner taps "I have read this" and signs with the approval key; the body holds the version and the digest of what was shown. |
| 20 | **After signing** the daemon stores the body, writes `notice.signed` to the audit log and sends `installation.changed`. "Who runs this computer" stays in Settings with the words and the operator's acts of the last 90 days. An installation that is not hosted shows neither. |
| 21 | **Operator acts reach the person.** The daemon asks `system.operator_acts` at start and when the helper signals a new line. For each new line it writes one audit row `operator.<kind>` and one push with a fixed sentence, then raises `operator_acts_n`. A line is never written twice. An act done while the daemon was down is written at the next start. |
| 22 | **One bot for each app** (R-245). A paired app refuses to scan a second code and says "This app already belongs to a bot. Unpair first." Unpair wipes as rule 28 of L09 says. |
| 23 | **Push key.** At `add`, a slot gets `pushKey: 'hosted'` when it is hosted. The secure form of that installation takes the push key; the helper refuses to store, in a hosted installation, the key id that `host.json` records for the operator's own. |
| 24 | **Join** (R-249 rule 2). The first device of a hosted installation is a phone, paired in Xinu Host of that account with the code of five minutes and the six digits on both sides. Nothing new is built for it. "Set up" then shows the notice row first, then the rows every owner has. |
| 25 | **Own accounts** (R-248). A hosted installation offers every guide "set up once" as for any owner and has no entry that uses a registration from outside itself. A vendor plan is offered only as its owner's own sign-in. |
| 26 | **`export`.** The command writes the act; the daemon runs one backup as L34 does and reports its name in the status file; the command copies that sealed set and its blobs from the installation's destination into the folder. The command never holds a recovery key. |
| 27 | **Backups apart** (SEC-279). A destination whose claim names another install id is refused, and a restore whose set names another install id than the slot's installation expects, or into a data folder that is not empty, is refused before a file is placed. This is L34's rule 22 with the slot added. |
| 28 | **`update`** (R-249 rule 4), after the checks of SEC-144: write the act for every slot; stop all; each takes its snapshot; replace the one copy of the app; start slot 1 and wait for health; then start the others in slot order, each waiting for the one before. |
| 29 | **A failed update.** If slot 1 is not healthy within 3 minutes, the previous app is put back and every installation starts on it; no hosted one has started on the new build. If a later one fails, it is restored from its snapshot, stays down as `needs_operator`, and the rest go on. |
| 30 | **One previous build.** With slots, the previous build of the app is kept once, by root, in `/Library/Application Support/XinuHost/previous/`. Each installation keeps only its own snapshot. |
| 31 | **Move.** `export` here; `add` on the other machine; the restore of L34 there, typed in by the person with their recovery key; `remove` here. The person pairs again and signs in to every account again, as after any restore. |
| 32 | **`remove`** (R-249 rule 6). Write the act and wait up to 30 seconds for the push; stop; ask the daemon's own removal of each connection to finish for up to 5 minutes (SEC-156); delete the volume, the account with its Keychain and home, the slot, the acts file, the login item, the snapshot and the sets in folders the command made; print the published port, the share and the rule for the operator to end, and what remains with other parties. |
| 33 | **Apart** (R-249 rule 7). No route, event, card or tool takes or returns an install id other than its own, and no tool can name another installation's port or address: the proxy refuses the host's own addresses. |

## Files

| Slice | Path |
|---|---|
| a | `apps/mac/Packages/Installations/Sources/{Slot,Volume,Status,Limits}/`, `apps/mac/Tools/xinu-install/` (`add`, `list`, `stop`, `start`, `limits`), `daemon/src/installation/{slot,limits}.ts`, `daemon/test/installation/`, `apps/mac/Packages/Installations/Tests/` |
| b | `daemon/src/installation/{notice,acts}.ts`, `apps/shared/Packages/*/Sources/Installation/` (the notice screen, the Settings row, the refusal of a second code), `apps/mac/Packages/Installations/Sources/{HostedProfile,Acts}/`, `apps/mac/Tools/xinu-install/` (`export`), `proto/` (the two routes, the event, the body, the vector) |
| c | `apps/mac/Tools/xinu-install/` (`update`, `remove`), `apps/mac/Packages/Installations/Sources/Update/` |

## Tests to write first

| Slice | Test | Level | Proves |
|---|---|---|---|
| a | `slot.read`, `slot.mismatch`, `slot.second_without`, `slot.not_writable` | integration | Rules 1 to 3 (ST-168) |
| a | `port.from_slot`, `host.names` | integration | Rule 4: the neighbour's port is never taken; another `Host` value is refused |
| a | `volume.guard` | integration, macOS | Rule 5: each wrong property gives `locked` and zero files written elsewhere |
| a | `tmp.on_volume`, `lint.no_shared_paths` | unit | Rule 6 |
| a | `disk.full`, `memory.restart`, `runs.limit`, `nightly.hour` | integration | Rules 7 to 10 |
| a | `operator.no_role` | integration, macOS | Rule 13 (R-241): over all eight acts, zero connections to a gateway port and the same `devices` rows before and after |
| a | `status.fixed_fields`, `list.hostile_status` | unit, Swift | Rules 11 and 13: markers, long strings, control characters and shell text print as `?` |
| a | `add.undo`, `add.refuses`, `stop.one_slot` | integration, macOS, against a fake of the system calls | Rules 12, 14 and 15 |
| a | `one_owner.schema` | unit | Rule 16 (ST-173) |
| b | `hosted.unsupported` | unit, Swift | Rule 17 (ST-172) |
| b | `notice.gate`, `notice.words_from_app`, `notice.once`, `notice.not_hosted` | integration, UI | Rules 18 to 20 (ST-170) |
| b | `acts.once`, `acts.while_down` | integration | Rule 21 |
| b | `app.one_bot` | UI | Rule 22 |
| b | `push.key_kinds` | integration | Rule 23 (ST-167, this lane's part) |
| b | `hosted.own_accounts` | integration | Rule 25 |
| b | `export.sealed`, `restore.other_install` | integration | Rules 26 and 27 (ST-162) |
| c | `update.order`, `update.first_fails`, `update.later_fails` | integration, macOS, fake system calls | Rules 28 to 30 (ST-171) |
| c | `lifecycle.add_remove`, `remove.leaves_nothing` | integration, macOS | Rules 31 and 32 (ST-166, this lane's part) |
| c | `apart.no_channel` | integration | Rule 33 |

## Gate

| Slice | Command, and where | Passes when |
|---|---|---|
| a | Pull request: `pnpm test:area installation`, `pnpm check`, `mac.yml` | Green. `list.hostile_status` prints zero bytes that came from the status file other than listed words, times and versions |
| a | Local, on the host: `xinu-install add --hosted`, pair a spare phone, ask one question on the fake model, `xinu-install list` | A first answer in the second installation; the first installation's store digest unchanged; `list` shows 9 fields for each slot |
| b | Pull request: `pnpm test:area installation`, `pnpm test:area push`, the UI tests of both apps | Green. `notice.gate` counts as many refusals as the inventory has changing routes |
| b | Local: journey S30 with a second person's phone on a second private network | The person's first answer within 20 minutes of the call's start, at most 12 taps of the operator at the host |
| c | Pull request: `pnpm test:area installation`, `mac.yml` | Green |
| c | Local, on the host: update with three installations; remove one | ST-171 and ST-166 pass |

L71's gate, the isolation suite, must pass on the same commit before a slice of this lane is `done`.

## Security requirements

| Id | How |
|---|---|
| SEC-270 | No new table; rule 16 |
| SEC-271 | Rules 5 and 12 |
| SEC-272 | Rules 1 to 4 |
| SEC-273 | Rules 6 and 33; the lint |
| SEC-274 | Rule 4; the reach itself is proven in L71 |
| SEC-275 | Rules 7 to 10 and 12 |
| SEC-276 | Rules 11, 13, 14 and 21; the command has eight acts |
| SEC-277 | Rules 18 to 20 |
| SEC-278 | Rule 23 |
| SEC-279 | Rules 26 and 27 |
| SEC-280 | Rules 17 and 25 |
| SEC-281 | Rules 28 to 32 |

## Audit notes

Attack first: a status file that makes `list` print or run something; a daemon that writes its own slot or another
port; a hosted installation that reaches a route before the notice; the app showing words the daemon sent; a `remove`
that leaves a Keychain item, a snapshot or a set behind; an `update` that starts a hosted installation before slot 1 is
healthy; any place where a second installation is found by a fixed name and not by its slot.

## Defaults for open points

| Point | Default |
|---|---|
| Account names | `xinu1` to `xinu9`, hidden from the login window's list of faces only if the operator asks |
| Port | 47615 plus the slot number less one |
| Volume name | `XinuData` and the slot number |
| How the helper unlocks the volume at sign-in | What E13 found; else the operator unlocks it in step one after a restart |
| Priority step | The value E13 measured; else one step |
| Fixed sentences of the pushes | "The person who runs this computer stopped your bot", and the same for started, updated, changed its limits, exported it, is removing it |
| Language of the command | English, one line for each fact, no colour |
