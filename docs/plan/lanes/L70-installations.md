# L70. A hosted installation

| | |
|---|---|
| Phase | 2 (L70a, L70b); 6 (L70c) |
| Size | L |
| Needs | L70a: E13, E14, L02, L03, L08. L70b: L70a, L09b, L34. L70c: L70b, L33 |
| Unblocks | L71's cases for each slice; journey S30; a hosted person's real data, with R-256 |
| Branch | `lane/L70a-host`; `lane/L70b-join`; `lane/L70c-release` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The operator of a host can give one other person an installation of their own and take it away again. The two
installations share nothing by accident, the hosted one gives way when the host is short, and the operator's own
installation is never touched by any of it. The hosted person has read what the operator could do before they pair,
holds their own recovery key and their own backup copy, and can leave without anybody's help. Nothing here changes
what one installation is: it stays a product for one owner.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L70a | 2 | E13, E14, L02, L03, L08 | 1 to 16, with 5a | rows marked a | rows marked a | list a |
| L70b | 2 | L70a, L09b, L34 | 17 to 36 | rows marked b | rows marked b | list b |
| L70c | 6 | L70b, L33 | 37 and 38, and the snapshot in 35 | rows marked c | rows marked c | list c |

L70a makes, limits, stops and removes an empty hosted installation, on invented data and a fake model; no person joins
it. L70b lets a person join, recover, agree to a new build and leave, and passes the whole of journey S30 on invented
data. L70c adds L33's snapshot and the way back after a change of the schema. Each slice can be finished in its own phase: its gate uses only what its
"Needs" has built, and the cases of L71 that belong to it come in the same pull request. Real data is not a slice. It
waits for R-256, which the designer checks line by line. No lane of the owner's own phase that is ready waits for a
slice of this lane (R-251).

What a hosted person can use grows with the lanes that land: chat, bots and memory with Phase 2; mail, calendar,
reminders and routines with Phase 3; the browser with Phase 4. This lane adds none of them. It makes sure each of
them works inside a hosted installation and nowhere else.

## Read first

- `08-rulings.md` R-240 to R-256; R-260, R-263, R-267, R-272, R-275, R-276; R-101, R-111, R-118.
- `03-decisions.md` D80 to D89; D90, D91, D92.
- `04-security.md` SEC-270 to SEC-285; SEC-003, SEC-004, SEC-010, SEC-013, SEC-015 to SEC-018, SEC-124, SEC-128,
  SEC-144, SEC-156, SEC-290, SEC-291, SEC-300, SEC-301; accepted risks 12 and 60 to 66; section 5, the rows on a
  hosted installation.
- `07-contracts.md` section 14 in full; section 12; section 4, the routes of pairing, `/hello`, `/sync`, `/blobs`,
  `/push/register` and `/backup`.
- `06-verification.md` section 4.25 and journey S30; ST-160 to ST-179.
- `spike-results/E13.md` and `spike-results/E14.md`.
- `CHANGES.md`, entries 80 to 92: what the earlier lanes were asked to do. Where one was not taken up, say so in the
  hand-over and do not build round it.
- "Interfaces" of L01 (the data folder check), L02 (the gateway's order of checks, the listener, the QR payload), L03
  (admission and pausing of runs), L08 (`system` operations, the start of the daemon, `xinu-stop`, posture, the
  release check), L09 (the pairing state of the client, "Set up", push registration), L34 (`Destination`, keys, claim,
  restore journal), and for L70c of L33 (the update flow, the snapshot, the rollback).

## In scope

- `xinu-install` with its eight acts, the registry, the log of acts and the receipt.
- `xinu-warden`: measuring, the level, stopping a hosted account, switching it off.
- The hosted helper's start on its record, its status file and its giving way by level.
- The invitation, with the installation's own link.
- The hosted profile: what is refused at dispatch and again in the helper.
- Joining: the invitation in the app, the role on both screens, the notice and the gateway's list before it.
- Recovery for a hosted person: the key on the phone, the copy to take along, the proof for a new device.
- Who pays, and the confirmation of the account a service reports.
- Push for a hosted installation, off until its conditions hold.
- Leaving and removal.
- A release of its own for each installation (L70c).

## Out of scope

| Do not add | Why, or who owns it |
|---|---|
| A field that says which owner or installation a row belongs to | R-240. Never |
| Any act of the command or the warden that reads a store, a key, a log or a screen | R-247. Never |
| Any act that names, reads or changes the operator's own installation | R-241, D89. Never |
| A second hosted installation | R-251. "Later", after a measurement that admits two |
| A virtual machine, a container, a local model, the host's screen, a node for a hosted installation | R-250. Off in the first delivery |
| An export or a move run by the operator; an export on a schedule | R-249. The person's own copy is the way out |
| A joint update of two installations | R-254, D88. Never |
| A channel between two installations, or a hosted bot in the operator's roster | R-249 |
| Two bots in one app | D83. "Later" |
| A client for remote storage in the daemon | D87. "Later" |
| The client's single pairing, the pinned connection, the restore that names its source | L09a, L02, L34, by CHANGES 84, 82 and 87. This lane tests them between two installations |
| The way from outside to the installation | L88 (R-360): its own `xinu-link` in its own account. The operator shares and publishes nothing |
| A hosting service: sign-up, billing, a list of people | R-251. Not this product |

## Interfaces

Everything in `07-contracts.md`, section 14: `HostedRecord`, the files beside it, the acts of `xinu-install`, the
warden, the invitation, the routes, the list before the notice, the error codes, the audit kinds, the helper
operations and the defaults.

```ts
// daemon/src/installation/index.ts
interface Installation {
  hosted(): boolean;                           // false in the operator's own; nothing else below applies there
  record(): HostedRecord | null;
  level(): 'green' | 'amber' | 'red';          // from the helper; 'red' when it cannot be read; 'green' when not hosted
  notice(): 'none' | 'pending' | 'signed';
  beforeNotice(route: string): boolean;        // true for the routes of the list; the gateway asks before a body
  offered(feature: HostedOff): boolean;        // false for what R-250 switches off
  operatorActs(since: number): { n: number; kind: OperatorAct; askedAt: number; appliedAt?: number }[];
}
type HostedOff = 'desktop' | 'apple' | 'files' | 'host_approval' | 'node' | 'container' | 'guest' | 'local_model';
type OperatorAct = 'stopped' | 'started' | 'limits' | 'placed' | 'removing';
```

Module entry (R-101): `installation`, core. It provides `installation` and `setupRows` (the rows `notice` and
`recovery` of a hosted installation) and requires `helper`, `store`, `audit`, `push` and `backupService`.

Swift, in `apps/mac/Packages/Installations`: `Registry` (read only in the helper), `StatusWriter`, `LevelReader`,
`ActsReader`, `HostedProfile`, and the two tool targets `xinu-install` and `xinu-warden`.

New signed bodies, each with a case in `proto/vectors/`: `OwnerBody` of kind `hosted_notice` `{ version, textDigest,
daemonKeyHash, host }`, of kind `retire` `{ choice, set? }` and of kind `restore` `{ step, set, fingerprint, without }`.

Phone and Mac surfaces: "Join a hosted bot" from an invitation; "A new version is ready", which signs the `release`
body for `POST /installation/ready`; "Who runs this computer", shown before pairing and
kept in Settings with the operator's acts; the rows `notice` and `recovery` in "Set up"; "Backup copy" with the place
and its age; "Leave this computer"; the lines of Health for level, the link, push and the test build.

No new table. `devices` gains `continuity` (CHANGES 84). `meta.hosted_notice`, `meta.retire`, `meta.operator_acts_n`,
`meta.carried_at` and `meta.restore_staging` are `metadata`.

## Behaviour

| # | Rule |
|---|---|
| 1 | **Only hosted installations are registered** (R-242). The helper asks for its record once at start. In an account with no record and no stored generation it is the operator's own installation and runs on the defaults; nothing below applies. In an account whose Keychain holds a generation, a record that is missing, unreadable, doubled or names another account, volume or generation stops the start with the reason `registry`. No folder is made. It is not counted as a crash and not tried again until the record changes. |
| 2 | **First start.** At the first start on a record the helper stores `generation` and `volumeUUID` in its Keychain, and reports its install id in its status file. |
| 3 | **Volume and paths** (R-260, SEC-271). The helper gives the daemon and every child `HOME`, the temporary folder and the cache folder under `dataRoot`. It checks the volume again at every mount and before it reopens a path. Without the separate volume a hosted installation does not start. |
| 4 | **Listener.** The gateway listens on its socket under `dataRoot`, and the helper starts this installation's own `xinu-link` with its own key (R-351, R-360). No port, forward or listener is shared with another account. The two hosts' keys are both in the setting of our relay, which tells nobody that they are on one Mac. |
| 5 | **Level** (R-246). The helper hands the warden's level to the daemon within 5 seconds of a change; a level that cannot be read counts as `red`. At `amber` the installation starts no background work and no heavy job. At `red` it also closes its browser after the current step and starts no longer job. A message of the owner is answered at every level, and the thread shows the fixed sentence of R-246 once for each change to a worse level. Work goes on by itself after the calm period. The run engine asks `level()` before it starts a run that is not an answer to the owner; the scheduler and the browser ask it when their lanes land (CHANGES 88, 92). |
| 5a | **One heavy job.** Before a heavy job (conversion and parsing, an index run, a backup, a large shell job) the helper opens the host's lock file for reading and takes the system's lock, for slices of at most 2 minutes. A waiter waits at most 10 minutes, then goes on at `green` and postpones otherwise. The operator's own waits for one slice, and not again for a holder that has kept it longer. The file is never written. A missing file means no waiting. No daemon is started in the system's background class; a heavy job of a hosted installation runs with a lower `nice`. |
| 6 | **Status.** The helper writes `status.json` at each change of state and every 5 minutes, with the fields of section 14 and nothing else. It holds no name, count or text. |
| 7 | **Hosted profile** (R-250). The daemon asks `offered` before it hands out work of the kinds in `HostedOff` and answers `unsupported`. The helper answers `unsupported` for the same kinds before it reads any permission. Their switches are not shown. |
| 8 | **`add`.** Under the host's lock, each step undone if a later one fails: install the warden and the empty lock file for heavy jobs if absent, and stop with "measuring, come back after [time]" until the warden holds a measurement that admits; refuse a second hosted record with "This computer has room for one hosted bot."; check the start disk's floor with the new limit counted in full; make the standard account with a home of 0700; make the encrypted volume with its size limit; write the record with the next generation; place a copy of the operator's current build in `releases/<generation>/`; register its start at sign-in for that account; print the generation and the steps for the operator. What it is about to make is written down first, so that a power cut leaves nothing without a name. |
| 9 | **`invite`.** Prints the invitation from the status file's public link key, the relays and the daemon's hash. It reads and changes nothing else (R-360). |
| 10 | **`list`** changes nothing. State comes from `warden.json` first: signed in, volume mounted, helper alive. Fields of the status file are added only when the file is younger than 10 minutes. A value that is not on its list, not a well-formed time, version or hash, or longer than 64 characters is printed as `?`. |
| 11 | **`stop` and `start`.** `stop` writes its line, sets `off`, ends every process of that account by its number, and completes the line. It waits for nothing. `start` runs admission, clears `off`, and says when the account is not signed in. Neither can name the operator's own account. |
| 12 | **`limits`** runs admission with the new figures, then changes the record. A disk limit under the space in use is refused. |
| 13 | **`place`**, in this slice, for an installation with no owner only: check the build as SEC-144 says, stop, put it beside the old one, move `current`, start, wait for the status file to say `running`. `place --back` moves `current` to the build before. |
| 14 | **`remove --discard`**, in this slice, for an installation with no owner: rule 32 without its steps 1 and 3. |
| 15 | **The warden.** It follows section 14 exactly and has no other act. It ends processes by the account's number only, never by a name or a path, and never an account that is not in the registry. It leaves a Xinu Host that rests alone and does not count its start as use. With no hosted record it measures and does nothing else, and it goes with the last record. It writes `guestMayRun` into `host.json` (`07-contracts.md`, section 14). |
| 16 | **One owner in the names** (R-240). A test reads the schema inventory, the protocol and the file formats and fails on a field whose meaning is which owner, tenant or installation a row belongs to. Fields for contacts, senders and the users of a connected account are on an allow list. |
| 17 | **Joining** (R-255). The app opens "Join a hosted bot" only from an invitation. It shows the notice, then accepts only a code whose `daemonKeyHash` and `link.id` are the invitation's. It goes on only when the answer of `POST /pair/complete` says `hosted` and `fresh`. Otherwise it answers "No" to the pairing and keeps nothing. An app that scanned a code without an invitation and finds `hosted` shows the notice before it completes. |
| 18 | **The role on both screens.** Beside the six digits Xinu Host shows "A hosted bot, number [n]" or "Your own bot on this Mac", and the app shows "A bot that [name] hosts for you" or "Your own bot". Xinu Host shows a pairing code only when the checks of R-267 pass in that account. |
| 19 | **The list before the notice** (R-247). The gateway asks `beforeNotice` after the device is known and before a body is read, for every route, upload and stream. Off the list the answer is `notice_pending`. While the notice is not valid the scheduler starts nothing, no provider is asked and `POST /secrets/{name}` is off the list. |
| 20 | **The words** are a resource of the app with a version. The body the owner signs names the version, the digest of what was shown, the daemon's key and the host. The daemon accepts it only for its own key and host and at least `minNoticeVersion`. Whatever words the daemon sends are ignored. |
| 21 | **When the notice ends.** After a restore the stored notice names another daemon key and is pending again. A release that raises `minNoticeVersion` makes it pending. An app whose words are older than `minNoticeVersion` gets `client_too_old` on every route but `/hello`. |
| 22 | **Order after pairing.** Notice, then `POST /sync/ledger`, then `GET /sync`, then "Set up". Until the notice the app shows that screen alone: no composer, draft, attachment, share sheet or secret form. |
| 23 | **Operator acts reach the person.** The daemon reads its acts file at start and when the helper signals a line. For each it writes one audit row `operator.<kind>` and, where push is on, one push with a fixed sentence, then raises `operator_acts_n`. A line is never written twice. Nothing waits for this. |
| 24 | **The recovery key** (R-252). "Set up" of a hosted installation has the row `recovery` in place of the host's own window. The app makes the key, shows it, asks for a part again, derives the working key and sends it by `POST /secrets/backup.key`. It keeps `macKey` and the fingerprint in its Keychain and the recovery key nowhere. Xinu Host of a hosted installation has no window that makes or shows a key. |
| 25 | **The nightly set and the copy.** The nightly set goes to the destination the operator provides (R-342 point 1). "Take a copy with me" streams it from there, file by file, through the daemon to the person's device, which checks each file and the seal. No whole set lies on the installation's volume. The app warns when the place that was picked is on the phone alone. |
| 26 | **Before a first real account** (SEC-124, for a hosted installation): one set made and checked at its destination, part of the key typed again, the light test passed. Within 7 days and then every 90 the person types the whole key, and the app derives `macKey` from it and checks the newest manifest. |
| 27 | **A new device when none can approve.** A hosted installation that has an owner completes a pairing at the host only after `POST /recovery/proof` succeeded for that device. It then ends every earlier device, approval key and push address through the ledger. The same phone then opens the vault (L81 rule 31). |
| 28 | **A new key.** On a device that can approve, "Make a new recovery key" makes one as in rule 24. The daemon makes a new set under it at the destination. The old sets and the old working key go only after that set was checked there. |
| 29 | **Who pays** (R-248). A provider entry of a hosted installation records `payer`, `self` or `operator`, inside its signed body. After a key or a sign-in is entered the set-up shows the account the service reports, or "this service does not say", and the owner confirms before first use. A new sign-in asks again. A vendor runtime is installed inside the data volume and signed in there; nothing reads a settings folder outside it (R-272). |
| 30 | **Push.** A hosted installation reports `push: off` until the helper holds a key whose id no other installation of the host uses and one test push has arrived. A registration belongs to its device row and ends with it and after 30 days without contact. |
| 31 | **Leaving.** "Leave this computer" in the app: a last backup run, carried and checked when the person leaves with a copy; the list of what a set leaves out; then the owner signs `retire` with `copy` and that set, or with `discard`. The daemon then starts no new run and holds its automations. |
| 32 | **`remove`.** After the operator typed the account, the first eight characters of the volume's identifier and the generation, and with a signed `retire` in the status file, or `--discard` and a typed sentence: (1) write the line and the act `removing`; (2) end this installation's link, and say which key to take out of the relay's `HOST_KEYS`; (3) let the daemon take each account away, which ends it at its service, and wait for its word `stopped`, at most for the minutes of section 14; (4) stop the account's processes; (5) delete its Keychain, start item, volume, home, account, release folder, status and drop folders; (6) replace the record by its marker; (7) ask the operator to confirm that the key is out of the relay's setting; (8) write the receipt. A step that fails is recorded with its number, and a second run goes on from it. |
| 33 | **The receipt** lists what was removed with times, what a service did not confirm, and what stays with others: the person's own copy and key, their accounts at providers, the tester record, the system's own diagnostics and any backup of the host the operator made. |
| 34 | **Apart** (R-249). No route, event, card or tool takes or returns an install id other than its own, and no tool can reach another installation's socket or a port of the host: the proxy refuses the host's own addresses. |
| 35 | **Ready** (R-254). After its owner signed the release (SEC-291) the helper pauses, waits up to 30 seconds for dispatches, runs a backup of kind `pre_update`, and writes `ready` with the version and digest in its status file. A failure in any step writes no `ready`. From L70c it also takes L33's snapshot before it writes `ready`. |
| 36 | **`place` with an owner.** As rule 13, and only when `ready` names exactly this build. The journal records each step and whether the installation ran before. A build that does not say `running` within 3 minutes is stopped and left as `needs_operator`. Nothing goes back by itself. Until L70c the way back from a build that changed the schema is a restore of the `pre_update` set by its owner. |
| 37 | **`place --back`.** Moves `current` to the build before and starts it. That helper sees the journal and, when the schema had changed, restores its snapshot through L33's rollback. It starts paused. An installation that was `off` before stays `off`. Broken off, it is finished by the next `place --back` and never turned round. Whoever wants the newer build again has to agree again. |
| 38 | **After a power cut.** The start item runs whatever `current` names. A journal that stopped at `placed` is shown by `list` as unconfirmed until the status file says `running`, or until the operator goes back. No installation runs a build that the other one placed. |
| 39 | **The copy comes back** (R-725). A hosted installation that nobody has used takes the copy of rule 25 from the person's device: signed for, in parts that go on after a cut, into a folder of its own with its key beside the one in force. There all of it is checked. After a second signature Xinu Host puts all of it in place with one switch, gives up by itself when that stops, and takes the new epoch by itself. Until the switch nothing else of the installation has changed, and a session that nobody touches for 24 hours ends. |

## Files

| Slice | Path |
|---|---|
| a | `apps/mac/Packages/Installations/Sources/{Registry,Status,Level,HostedProfile}/`, `apps/mac/Tools/xinu-install/` (`add`, `invite`, `list`, `stop`, `start`, `limits`, `place`, `remove --discard`), `apps/mac/Tools/xinu-warden/`, `daemon/src/installation/{index,record,level,offered}.ts`, `daemon/test/installation/`, `apps/mac/Packages/Installations/Tests/` |
| b | `daemon/src/installation/{notice,acts,relay,retire,payer}.ts`, `apps/shared/Packages/*/Sources/Installation/` (join, the notice, recovery, the copy, leaving, the Health lines), `apps/mac/Packages/Installations/Sources/Acts/`, `apps/mac/Tools/xinu-install/` (`remove`, the receipt, `place` with `ready`), `proto/` (the routes, the two bodies, their vectors) |
| c | `apps/mac/Packages/Installations/Sources/Release/` (the snapshot, the way back), `apps/mac/Tools/xinu-install/` (the journal after a power cut) |

**As built (CHANGES 1919 to 1926).** The daemon part is `daemon/src/installation/`, with the way back in
`daemon/src/update/{operator-back,left}.ts`. The programs of root are in `apps/mac/Packages/Installations`, and what only Xinu Host
asks is in `apps/mac/Packages/DaemonHost`. Rule 3's volume is opened as R-678 says. Differences: the state `locked` is not written
before the first unlock; rule 26's typing of the whole key after 7 and 90 days, rule 28's window and the check of rule 30 for a
second use of a push key wait; heavy work goes on past the end of a slice, and only the lock is given away.

## Tests to write first

| Slice | Test | Level | Proves |
|---|---|---|---|
| a | `registry.own_untouched`, `registry.fail_closed`, `registry.generation_once`, `registry.rebind` | integration, macOS, against a fake of the system calls | Rules 1 and 2 (ST-168) |
| a | `volume.required`, `paths.on_volume` | integration | Rule 3 |
| a | `listener.own_socket`, `invite.fields` | integration | Rules 4 and 9 (ST-169; the host part is L71's) |
| a | `level.gives_way`, `level.unreadable_is_red`, `chat.answers_at_red`, `heavy.one_at_a_time`, `heavy.crashed_holder`, `heavy.waiter_goes_on`, `daemon.not_background_class` | integration; the lock also between two test accounts | Rules 5 and 5a (ST-164) |
| a | `status.fixed_fields`, `list.hostile_status`, `list.old_status`, `operator.no_role` | unit and integration, Swift | Rules 6, 10 and 11 (ST-165): the command opens no connection to a gateway |
| a | `hosted.unsupported` | integration, both sides | Rule 7 (ST-172) |
| a | `lifecycle.add_remove`, `place.other_untouched`, `add.undo`, `add.refuses_second`, `add.waits_for_measurement`, `stop.one_account`, `limits.admission` | integration, macOS, fake system calls | Rules 8 and 11 to 14 |
| a | `warden.stops_account`, `warden.switches_off`, `warden.leaves_others` | integration, macOS, with test accounts | Rule 15 |
| a | `warden.rests_alone`, `add.power_cut`, `add.undo_whole`, `add.never_theirs`, `add.roots_app`, `place.back_from_unhealthy`, `notice.nobody` | unit, against a stand-in that starts jobs again as the system does | Rules 8, 13, 15 |
| a | `one_owner.schema` | unit | Rule 16 (ST-173) |
| b | `join.invitation_only`, `join.wrong_window`, `join.not_fresh`, `join.role_shown` | integration, UI | Rules 17 and 18 (ST-179) |
| b | `notice.list`, `notice.words_from_app`, `notice.ends`, `notice.old_client`, `notice.order` | integration, UI | Rules 19 to 22 (ST-170): the count of refused routes equals the inventory less the list |
| b | `acts.once`, `acts.no_wait` | integration | Rule 23 |
| b | `recovery.on_phone`, `copy.carried` (a set of 9 GB is backed up, carried and restored), `restore.staging`, `recovery.proof`, `recovery.new_key` | integration, UI | Rules 24 to 28 and 39 (ST-175) |
| b | `payer.recorded`, `account.confirmed`, `runtime.own_signin` | integration | Rule 29 (ST-177) |
| b | `push.off_until`, `push.ends_with_pairing` | integration | Rule 30 (ST-167, with L09b) |
| b | `retire.signed`, `remove.order`, `remove.resumes`, `remove.offline`, `receipt.fields` | integration, macOS | Rules 31 to 33 (ST-166) |
| b | `apart.no_channel`, `app.one_bot` | integration | Rule 34; the client's single pairing between two installations (ST-174) |
| b | `ready.after_signature`, `place.needs_ready` | integration, macOS, fake system calls | Rules 35 and 36 |
| c | `ready.snapshot`, `place.power_cut`, `place.back` | integration, macOS, fake system calls | Rules 35, 37 and 38 (ST-171) |

## Gate

| Slice | Command, and where | Passes when |
|---|---|---|
| a | Pull request: `pnpm test:area installation`, `pnpm test:area isolation`, `pnpm check`, `mac.yml` | Green. L71's rows for slice a pass. `list.hostile_status` prints zero bytes from the status file other than listed words, times, versions and hashes |
| a | Local, on the host, invented data: `add`, sign in, `invite`, `list`, `limits`, `stop`, `start`, `remove --discard` | A fake-model answer in the hosted installation over its own link; the operator's own installation unchanged by L71's fixed query and with no file written; after removal L71's sweep is clean |
| b | Pull request: `pnpm test:area installation`, `pnpm test:area isolation`, `pnpm test:area push`, the UI tests of both apps | Green. L71's rows for slice b pass |
| b | Local: journey S30 in full on invented data, with a spare phone on another network and no other app on it | Every step of S30 passes, the leaving included. The timed part is within its limits |
| b | Pull request: L80's gate and the recall suite of L12 in this configuration, inside the memory of the account | Green |
| c | Pull request: `pnpm test:area installation`, `mac.yml` | Green |
| c | Local, on the host, invented data: place a build for each installation while the other runs; cut the power once; go back | ST-171 passes |

Real data is not part of a slice's gate. It needs every line of R-256, checked by the designer and recorded in
`PROGRESS.md`.

## Security requirements

| Id | How |
|---|---|
| SEC-270 | No new table; rule 16 |
| SEC-271 | Rules 3 and 8 |
| SEC-272 | Rules 1, 2, 8, 10 and 32 |
| SEC-273 | Rules 3, 29 and 34; rule 5a is its one exception; the host rehearsal is L71's |
| SEC-274 | Rules 4 and 9; the connection itself is L88's (R-360) |
| SEC-275 | Rules 5, 5a, 8, 12 and 15 |
| SEC-276 | Rules 6, 10, 11 and 23 |
| SEC-277 | Rules 19 to 22 |
| SEC-278 | Rule 30, with L09b (CHANGES 85) |
| SEC-279 | Rules 24 to 28, with L34 (CHANGES 87) |
| SEC-280 | Rules 7 and 29 |
| SEC-281 | Rules 31 to 33 |
| SEC-282 | L09a (CHANGES 84); this lane's S30 runs ST-174's cases between two installations |
| SEC-283 | Rules 13 and 35 to 38 |
| SEC-284 | Rules 9, 17 and 18 |
| SEC-285 | The gates above and R-256 |

## Audit notes

Attack first: any act that can reach the operator's own installation, by a name, a number, a path or a default; a
hosted helper that starts without its record; a status file that makes `list` print or run something, or shows an old
state as the present one; a route, an upload or a stream that answers before the notice; a pairing that completes in
the wrong installation; a new device without the proof; a `remove` that deletes before the services were told, or
that goes on after a failed step as if it had passed; a `place` that touches the other installation's copy; the
warden ending a process that is not the hosted account's.

## Defaults for open points

| Point | Default |
|---|---|
| Account name | `xinuhosted` and the generation |
| Ports | Loopback 47615 plus the generation; published the same number |
| Volume name | `XinuHosted` and the generation |
| How the volume opens | By a job of root when the Mac starts, as for every installation (R-561) |
| Fixed sentences of the pushes | "The person who runs this computer stopped your bot", and the same for started, changed its limits, placed a new version, is removing it |
| The short list of the weekly scan | The first twenty ports above 47615 and the usual ports of remote login, screen sharing, file sharing and web servers; kept in the app |
| Language of the command | English, one line for each fact, no colour |
