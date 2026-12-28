# L33. Hardening and release

| | |
|---|---|
| Phase | 6 |
| Size | M |
| Needs | every lane that is not `dropped`, `blocked`, waiting on demand or on the owner's word; L70c comes after it. L60 does not count while its trial is open or the host has no room for its volume (R-561) |
| Unblocks | the Phase 6 gate and the owner's final sign-off |
| Branch | `lane/L33-hardening-and-release` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
The system can be updated, rolled back, stopped and lost without surprises, and there is written proof of each: Xinu
Host and the Mac chat app update only when the owner says so, a rollback brings no key or purged item back, two hardened
release workflows, a restore drill repeated on a clean account with every built lane present, a rehearsed answer to a
lost host, phone or Mac, a kill-switch drill on the real host, and seven days of the owner's real use that meet every
budget, cost and prompts included.

## Read first
Only these. Do not load the rest of the plan.
- `02-architecture.md` section 8 ("Kill switch"), 13 and 15; `03-decisions.md` D02, D29
- `04-security.md` SEC-124, SEC-125, SEC-127 to SEC-134, SEC-136, SEC-138, SEC-139, SEC-142, SEC-144, SEC-160, SEC-164,
  SEC-172, SEC-178; ST-47, ST-48, ST-49, ST-51, ST-55, ST-56, ST-69 (the release part), ST-80; section 6
- `06-verification.md` sections 3, 4.3 (prompts), 4.10 and 4.13 (`cost.day`), and the Phase 6 row of section 6
- `05-build-plan.md` section 3
- `07-contracts.md` sections 2 (`meta`, "After a restore", "Content marks"), 4 (`/health`, `/pause`, `/resume`), 9, 11
  (restore drill, backup retention, silence limit, supervisor limit, prefix budget, cache share), 12
- `08-rulings.md` R-004, R-005, R-016 (the helper's epoch), R-043, R-044, R-072, R-073, R-090, R-092, R-095 to R-097,
  R-101, R-111, R-113, R-117, R-122, R-123, R-126
- "Interfaces" of L08 (Mac release, `xinu-stop`, release verification script, helper epoch), L09b (`testflight.yml`),
  L10 (metrics, host script, baseline), L19a (unattended rules), L29 (its rule 26), L34 (all of it), L35a (its release
  job, `client.mac`, `measure.sh`)
- `spike-results/E6.md` (what survives an update)

## In scope
- The restore drill repeated on a clean account with L34's code, now that every built lane exists, and a check that
  L34's 90-day reminder works in the release build.
- The in-app update check, the update flow and rollback, for Xinu Host and for the Mac chat app Xinu Bot.
- Both release workflows hardened: `release-mac.yml` (built by L08, with the chat app's job from L35a) and
  `testflight.yml` (built by L09b).
- The "Print" window for the list of L34's loss checklist (SEC-125), and a walk-through on the finished system.
- The release checks of rule 19, with ST-69 repeated on the release builds. The kill-switch drill on the host.
- The seven-day soak and its report, and the owner's final sign-off list.

## Out of scope
- The backup set, encryption, retention, the restore procedure, its report, the revocation ledger, the weekly light
  test, the 90-day reminder, the loss checklist and `daemon.loss_list`: L34. A gap the drill finds is fixed in L34's
  code, and the pull request lists each change.
- Pause, Stop and the restart limit: L03 and L08. The host measurement script and the baseline: L10.
- A second backup format, automatic updates, new features, host settings.
- A changed budget to make the soak pass: the designer rules on that. Lanes that wait on demand (L31, L32): not awaited.

## Interfaces
```ts
interface ReleaseManifest { bundleId: string; version: string; build: number;
  commit: string; sha256: string; size: number; schemaVersion?: number; minMacos: string }  // schemaVersion: host only
// release.json, one file on each release: { host?: ReleaseManifest; clientMac?: ReleaseManifest }
// a release carries both (CHANGES 1023); a missing app has no entry, as in a release from before that
```

```swift
// apps/mac (Xinu Host), package Release
protocol UpdateChecker { func latest() async throws -> [ReleaseManifest] }             // read-only; never downloads
protocol Installer { func install(_ m: ReleaseManifest) async throws -> UpdateReport } // after local authentication
protocol Rollback { func available() -> [ReleaseManifest]
  func rollBack(_ m: ReleaseManifest) async throws -> UpdateReport }
struct UpdateReport { let from, to: String; let lostGrants: [String]; let dataLostFrom: Date?; let startedPaused: Bool }
```

**Used from L34:** `daemon.loss_list` (names, never a value), `docs/operations/loss-checklist.md`,
`BackupService.run('pre_update')`, `HomeRepo.exportAt`, `importInto`, `snapshotInto`, the transaction of its rule 24,
`placeRestore`, its journal of kind `rollback`, `daemon.backup_status`.

**State:** `meta` key `update_last_good`. No new tables. `GET /health` gains the component `update` and fills L35a's
`client.mac` with the newest version of the chat app; L34 owns `backup`, `ledger`, `restore` and `restore_test`.
**Module** (R-101): `release`, not core, provides those two components and requires nothing. The rollback itself is a
journal of kind `rollback`, written by `daemon/src/release/rollback.ts` before the start; L34's `placeRestore` and its
module `restore` carry it out.

**On disk (host),** mode 0700, never in a backup set:

| Path | Holds |
|---|---|
| `previous/Xinu Host.app` | The last good build |
| `previous/Xinu Bot.app` | The last good chat app, where it is installed on this Mac. On a node both are in the helper's folder |
| `previous/snapshot/` | The database, the `home/` pack and copy-on-write clones of the blobs from before the update; `content`, registered with L12's `Purger.place` as `clearOnly` |

**In the repository:** `docs/operations/drills.md`, and `docs/plan/soak-result.md`, which holds pass or fail and
aggregates only.

**`release-mac.yml`** has this shape. It is started by hand on a protected tag `mac-v<version>`. It ends with "waiting for
the hand trials", and nothing in it can offer the release.

| Job | Secrets | Does |
|---|---|---|
| `host_app_build`, `mac_client_build` | none | Clean checkout of the tag, locked dependencies, no cache, tests, unsigned app |
| `host_app_questions` | none | The starts of an update, the rescue too (L86), and the questions of L12's own bars, asked of the app that was just built, signed by a certificate that is thrown away. Nothing is signed for the owner before it passes |
| `directory_probe` | none | `pnpm directory:probe`. A service that is not as recorded blocks the release. "Re-run failed jobs" asks again; one that stays wrong is taken out of the build by name and with a reason, in `daemon/src/connections/directory-left-out.json` |
| `host_app`, for signing only, and for both apps: each job in the environment waits for an approval of its own | environment `release`, after the owner's approval | Sign from the inside out, notarise, staple, verify |
| `publish`, only when both apps are signed | write access to releases and attestations only | `release.json`, digest, dependency list, build provenance, draft release |
| `release_check`, on a Mac, after all others | none; it reads the checks of the commit and the logs of the run | Makes all evidence itself: what a Mac sees of both signed apps (`evals/update/evidence-mac.ts`), and what GitHub and the services say (`evidence-asked.ts`). Evidence counts for a day, and "Re-run failed jobs" keeps what a job that has passed made, so no other job makes any. It ends with `scripts/release-check.sh … --before-trials`: every line of rule 19, and only the two records of the owner may be missing |

**`release-offer.yml`** is the second half, on the same tag. The owner starts it with
`scripts/owner-setup.sh <commit> finish <owner/name> <tag>`, which hands in the trials of ST-69 and how GitHub is locked.

| Job | Secrets | Does |
|---|---|---|
| `signed` | none | Fetches the files of the newest green run of `release-mac.yml` for this tag and commit |
| `release_check` | none | As above and made anew. Here no line of rule 19 may be missing |
| `offer` | write access to releases only; environment `offer`, which holds no secret, after the owner's approval | Holds the draft against what was signed, publishes it as the latest release and reads it back as a Mac does (R-566) |

The log of every job of `release-mac.yml` is evidence. The list comes from the workflow itself, and a job that is not read stands
in `UNREAD` of `evals/update/evidence-flows.ts` with its reason. A job in neither fails the test.

A version is **published, not proven** until a run of `offer` has read it back. `pnpm release` says so and does nothing else
before that. Until a version is public, `pnpm release anew` lets go of it: its draft stays under a name that says so, and `offer`
and `finish` refuse it.

The names of the builder (`XINU_TEAM`, `XINU_PREFIX`) are secrets of the environment `release` like the seven others:
the logs are public and show a variable as it is. The unsigned build knows neither, nor where releases lie
(`XINU_REPOSITORY`): signing writes them into the list of each app. A program that needs a name of the builder reads it
there, or, as `xinu-place` outside of the app, from its own signature. The job lays `Xinu-Host.dmg`, `release.json` and
`Xinu-Host.dmg.sigstore.json` at the tag, `Xinu-Bot.dmg` with its own proof beside them, and an installed Xinu Host fetches just these once the draft is published.
Beside them lies `Xinu-Install.dmg`, what an administrator installs with, signed and notarised like the app.

## Behaviour
1. **Restore drill.** The drill restores a real backup of a seeded system on a clean macOS account with L34's restore,
   and checks every line of R-044 against the finished product: accounts, devices, grants, automations, the outbox of
   the phone and of a Mac client, `owner_state` as old as the set, the ledger, nodes, vendor logins where L32 is built,
   and that nothing is sent. A node has to be paired again, a vendor signed in to again, and a Mac client pairs only
   after a device that can approve. No profile, workspace, `runtimes/` or `vm/` content comes back.
2. The drill also checks what the owner is told: the app and `GET /backup` show the last good set, the last light test
   and the last drill, and L34's `restore_drill_due` card appears at the limit of contracts section 11. The date of this
   drill starts the next 90 days.
3. **Update check.** Xinu Host may look for a new release of both apps once a week and show a notice, and once a day
   for a repair of a fault in safety alone (R-568). The request carries no identifier of the owner or the Mac. Nothing
   is downloaded until the owner confirms the version with local authentication. No bot, tool, route or command can
   start an update.
4. Before installing either app, L08's release verification script runs on the download. All of these must match:
   Developer ID team, the bundle id of that app, notarisation, the SHA-256 in `release.json`, provenance naming this
   repository, its release workflow and the tag's commit, a version and build that are not older, and the owner's
   signature: an `OwnerBody` of kind `release` with that version, commit and digest, signed by an enrolled approval key
   and checked by the helper itself (R-263, SEC-291). A build that is genuine in every other way is refused without it. Any mismatch
   deletes the download, writes an audit row and raises a security alert.
5. For Xinu Host, then, in order: pause; wait up to 30 seconds for dispatches in flight;
   `BackupService.run('pre_update')`, whose failure stops the update; the local snapshot; move the current app to
   `previous/`; install at the fixed path; start; migrate; compare macOS grants with the record taken before.
6. The update is good when the daemon serves within 3 seconds after migration, the helper answers and the health check
   passes. The system then returns to its earlier state, paused or not. A lost macOS grant leaves only that namespace
   off and is listed.
7. If the new version does not become good in 2 minutes, or power is lost midway, the app offers the previous build. It
   never switches by itself.
8. **Rollback** is the one restore that keeps the identity key (R-044). It uses only the kept previous build, verified
   again. If the schema is unchanged the current database stays. If it changed, the snapshot is put back in place of the
   live data, after local authentication at the Mac, through a journal of kind `rollback` that L34's `placeRestore` and
   module `restore` carry out (its rules 23, 24 and 39). The steps that clear trust are skipped: identity key,
   `install_id`, `approval_keys`, paired devices and push tokens stay, and so do the connected accounts, whose secrets
   never left the Keychain. What changed in them since the snapshot (a pause, a removal, a newer sign-in) is noted in
   the journal first and holds after it (R-134, L34 rule 42). Automations and grants still wait for the owner's
   signature. The owner accepts L34's report with local authentication, which gives the helper the new epoch, and the
   clients resynchronise. The app says from when on the newer data is put aside, and how much that is (R-542). A rollback always starts paused.
9. `previous/snapshot/` holds everything the owner had. A purge deletes it at once, and it goes in any case when its
   time is up. After that a rollback across a schema change needs a backup.
10. **Release workflows.** The two signing jobs run only on the protected tag, after manual approval in the `release`
    environment. `testflight.yml` runs only by manual dispatch on `main` in the `testflight` environment. Neither has a
    schedule. No job names a self-hosted runner. Actions are pinned to a commit. Logs hold no team id, account or path.
    The release stays a draft until the job `offer` of `release-offer.yml`, after all of rule 19 and the owner's approval,
    publishes it (R-566). No other job of any workflow may. It publishes nothing when the draft holds another file than
    the release workflow has signed, or when a newer release is
    offered already, and it can be started again at any point. The registered-device phone build is made on the owner's
    Mac and never in a workflow.
11. **Loss walk-through.** The app's "Print" window shows the page `docs/operations/loss-export-retirement.md` with
    `daemon.loss_list` filled in, in the order of L34's checklist, Mac clients included: loss of a phone, a Mac client,
    the host and one provider key, restore, export, retirement, and what cannot be deleted (R-276). The page is never saved, logged or put in a backup, and the app shows when it was last printed.
    The owner keeps it off the host, because a lost host cannot print it. In the walk-through the owner follows the
    three lists, for a lost host, phone and Mac client, from another device alone and as far as a rehearsal allows. The
    page must name every account, device, node, key, vendor login and web session that exists then. A missing entry is
    fixed in L34's code.
12. **Kill-switch drill,** on the host, with a send, a shell job, a browser task, a container and, where built, a
    runtime session and a node lease active:

    | Level | Do | Passes when |
    |---|---|---|
    | Pause | From the phone, from the Mac chat app, then from the menu bar of Xinu Host; restart while paused | No dispatch after 2 seconds; children and Chrome gone; the node's lease ended; still paused after restart; resume asks for an approval key or local authentication |
    | Stop | Hang the daemon in a test build, run `xinu-stop` over the owner's remote login | No process of ours remains; none returns after a restart; the actions that may have taken effect are listed |
    | Isolate | After stop, "Isolate" in Xinu Host's menu ends `xinu-link` (SEC-129) | Neither the phone nor a Mac client can reach it; the written steps put stop first and say that isolate alone does not stop local runs |
    | Silence | Test clock past the silence limit, while pushes arrive and the phone syncs in the background | Unattended effects refused, reads and drafts continue; a message, card answer, `seen` report or decision restores them |
    | Restart limit | A daemon that fails at start | It stays down after the fifth start and says so |

13. **Soak.** Seven days in a row on the host, release build, with the owner's real use, at least three automations and
    one desktop task on the node. It starts only with the owner's go-ahead. Collection is read-only, uses no model and
    stores numbers only. The numbers stay on the host; public files carry pass or fail and aggregates.
14. Every day has a row in the metrics table with the previous day beside it. A gap of over 26 hours in the numbers, a
    missed budget, a lost message, a repeated effect or a crash loop is a failure. It is fixed at its cause, and the
    seven days start again if daemon, helper or client code changed. A planned reboot is not a failure. A number that
    was not measured, or that a provider does not report, is "unknown", never a pass.
15. Crash, disconnect and injection tests run on a test build beside the soak, never on live data.
16. **The Mac chat app** is sandboxed: it never downloads or replaces an app and gains no entitlement for it (SEC-164).
    It reads `client.mac` and shows a notice. Where Xinu Host is on that Mac, host or node, the notice opens Xinu Host.
    The owner confirms there, rules 3 and 4 apply, the chat app quits, and its bundle is replaced at `/Applications/Xinu
    Bot.app`. The daemon is not paused. On any other Mac the notice opens the release page, and the owner installs with
    `scripts/install-mac.sh`, which verifies first.
17. An update or rollback of the chat app keeps its keys, `outbox`, `ledger` and `composer`. An older build that cannot
    read the mirror drops the mirror alone and syncs by snapshot. Xinu Host rolls the chat app back from `previous/`,
    verified again. The two apps update and roll back separately, so each works with the last good build of the other.
18. **ST-69, the release part:** both apps as published, on the host and on a node, before and after an update and after
    a rollback. The bundle ids the helper refuses must be those of the shipped apps.
19. **Release checks.** `scripts/release-check.sh` runs before the draft is published and prints one line for each: all
    gates green on the tag's commit; signature, hardened runtime, notarisation and stapled ticket of both apps;
    entitlements equal the fixed list of SEC-164, and no permission text the app does not need; no software signer, test
    address, scripted data or fixture key in either bundle; the schema version matches `release.json`; the dependency
    list, its licences and no known high-severity fault without a dated exception; the leak check over bundles, notes
    and logs; `pnpm directory:probe` passes and the published `client.json` equals the build's (R-124); both workflows
    as rule 10 says; ST-69. One missing or failed line blocks the release.
    The workflows make the evidence, and the owner hands in ST-69 and the settings of GitHub. A search names each file that
    it read, and is held against the files that the app has. The check also reads the workflows: the last step of
    `release_check` has to be this script, letter by letter, and only a job behind it may publish (CHANGES 1303).
20. **What a rollback may not undo** (R-111, SEC-172). The snapshot is older than the ledger, and the ledger is never
    rolled back. In `reconcile`, before the gateway listens and before any signature is accepted, its lines are applied:
    purges and forgets, revoked devices, approval keys dropped or replaced, and approval on the host's Mac switched off.
    A key that a line retired stays `retired`, also when the snapshot holds it as `active`, and a device that was
    offline at the time learns it at its next contact. A key enrolled after the snapshot is gone from it: that device
    enrols again. If a line cannot be applied the start stops and names it.
21. **The cost of real days** (R-117). Each day's cost is read from `usage` and compared with the price list in force.
    The mean of the seven days is at most 3.25 dollars. A day above it is listed with the bot or automation that caused
    it. Rows with an estimated or unknown price are counted apart, and with any unknown the row is "unknown".
22. **Prompts on real days** (R-123). Signatures other than sends are counted by day and by the rule that asked, from
    the audit rows. The mean is at most 3 a day, or at most 8 while the owner has used the system for under six weeks.
    Over that figure the report names the rule that asked most, and the remedy is "Change this rule" or a change of the
    plan's default, decided by the owner. No grant is made to pass the soak, and a count that falls because automations
    were off does not pass.

### From the security reviews
These rules come from the security reviews (`08-rulings.md`, section 20). They add to the rules above and win where they
differ.

| # | Rule |
|---|---|
| S1 | **Signing a release (R-263).** Releasing has one more step for the owner: the phone shows version, commit and digest as the workflow printed them, and one Face ID signs the `release` body, which is published beside `release.json`. The helper accepts no other proof. The kept previous build needs no new signature for a rollback. |
| S2 | **The installation's own account (R-260).** That account cannot write `/Applications`, so rule 5 installs with an administrator's password at the Mac. This is kept: the bot can then never replace itself. The pre-update snapshot and `previous/` are on the data volume. |
| S3 | **The walk-through of rule 11** is done from another device with the printed page alone, for a lost host, a lost phone, a lost Mac client and one lost provider key, and once for export and retirement as far as a rehearsal allows. The page is kept apart from the recovery key. |

## Files
- `apps/mac/` package `Release`: `UpdateChecker`, `Installer`, `Rollback`, `UpdateView`, `LossPrintView`;
  tests beside
- `daemon/src/release/rollback.ts`; tests in `daemon/test/release/`
- `.github/workflows/{release-mac,release-offer,testflight}.yml`; `tools/src/owner-setup/finish.ts`
- `evals/update/{release-check,release-evidence,evidence-*}.ts`, `scripts/release-check.sh`; `docs/operations/drills.md`
- `evals/live/soak/{collect,report}.ts`, which reads what L10's host script writes

## Tests to write first
| Test | Level | Proves |
|---|---|---|
| `update_refusals` | integration (Mac) | ST-49 for each app: older, unsigned, other-team, altered, unproven and foreign-repository builds, and one app offered as the other, are refused before anything is replaced; a `release.json` without `clientMac` offers Xinu Host alone, with no error |
| `update_needs_owner` | unit | No tool, route, bot or CLI command reaches the updater; nothing is downloaded before local authentication |
| `update_interrupted` | integration (Mac) | A kill at each step of rule 5 leaves one working app |
| `client_update` | integration (Mac) | Rules 16 and 17: update and rollback keep keys, outbox and unsent text; nothing queued is lost or sent twice; the chat app's entitlements are unchanged; it cannot start an install |
| `own_apps_release` | integration (Mac) | The ids in the helper's list equal the signed bundle ids of both apps, before and after an update (ST-69) |
| `rollback` | integration (Mac) | Both schema cases start paused; only the kept build is accepted; the identity key, active approval keys and devices stay; every blob the snapshot names is there |
| `rollback_retired_keys` | integration (Mac) | ST-80: after the snapshot one key is dropped, one replaced, one device revoked and approval on the host's Mac switched off, one of them while its device is offline. After the rollback all four hold before the first signature is taken, at the daemon and at the helper; an old approval, a purged item and a revoked device do not come back; a kill in `reconcile` changes nothing of this |
| `release_check`, `release_command` | integration | Each line of rule 19 broken alone blocks the release and is named, by the command of the workflow itself |
| `snapshot_purged` | integration | A purge and the end of its time both remove `previous/snapshot/` |
| `release_workflow` | CI | ST-51 rules; a signing job cannot run from a branch, a fork or an unprotected tag, and a build job sees no secret; one app can fail without the other; neither workflow has a schedule |
| `restore_all_lanes` | integration | ST-48 with every lane's tables and folders seeded: nodes, runtimes, extensions, trackers; nothing is dispatched |
| `loss_print` | integration (Mac) | With every lane's accounts, nodes, vendor logins and keys seeded, each name is on the page and a canary secret is not; every kind has a step in the checklist; no entry is written to disk, only the date of printing |
| `kill_all_children` | integration | Pause and stop end a browser, container, runtime session and node lease that run together (ST-47, ST-55) |
| `soak_report` | unit | Synthetic days give the right pass, fail, unknown and restart decisions; a day of 5 dollars in a cheap week passes and is named; a mean of 3.30 fails; one unknown price is "unknown"; signatures are counted without sends and by rule |
| `update.owner_signature` | integration | ST-49's two new builds: one genuine in every way with no `release` body, one whose body names another digest. Both are refused by the helper's own check, with an audit row and a security alert; the rollback build installs without a new signature |

## Gate
| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area release`, `backup` and `restore`; `pnpm --filter evals test restore`; `mac.yml`; `pnpm check:workflows` | Local and pull request | All green |
| `release-mac.yml` and `testflight.yml`, then rule 19 on what they made | Protected branch | Every line passes |
| Restore drill on a clean macOS account from a real backup of a seeded system | Local | L34's report shows every check as passed; threads, bots, trackers and rules match; deletions applied; nothing dispatched |
| Update and rollback of both apps on a development Mac, then on the host with the owner; the chat app also on a Mac without Xinu Host | Local | Grants survive; every bad build of ST-49 is refused; rollback starts paused; `rollback_retired_keys` on the signed build |
| ST-69 on the release builds, host and node | Local | No event posted, no window of either app in any observation, nothing signed without a touch |
| Kill-switch drill; loss walk-through | Local | Every row of rule 12 passes; the owner can follow the three lists from another device |
| Seven-day soak; `pnpm evals:gate --phase 6 --host <folder>` | Local | Every row below passes; the gate command exits 0 |

| Soak row (`02-architecture.md` section 13, `06-verification.md` section 3) | Limit |
|---|---|
| Cost of a real day, mean of the seven (rule 21) | 3.25 dollars |
| Signatures other than sends a day, mean of the seven (rule 22) | 3; 8 while in use for under six weeks |
| `xinud` memory, cold and after use, Chrome apart; helper idle memory | 150 MB; 60 MB |
| Model calls and child processes in an idle hour | 0 |
| Fixed prefix of every bot; of a desktop session with a vendor adapter; always-loaded tools | 8,100 tokens, any part over its own figure reported; 12,600; 20 |
| Cache-read share from turn 3 of the fixed trace | at or over 70 percent, or "unknown" where not reported |
| Chrome 3 minutes after its last use; tabs per run and in total; restart at the memory limit | none; 3 and 3; seen or tested |
| Chrome's main process, and the size of each profile folder, once a day and before each stop (spike E3) | measured lines: a rise over the seven days is reported to the designer; the folder stays under its quota |
| Live runtime sessions, where L32 is built | 2 |
| 100 kills on a test build | 0 repeated effects and 0 lost messages |
| Reconnect and gap replay (real phone and Mac client, plus 1,000 scripted drops); inbox after reconnecting | 0 lost, 0 repeated; right within 2 seconds |
| Mac chat app: launch, memory, idle use (`measure.sh`) | the gates the designer set, else watched |
| Start to serving; nightly backup | 3 seconds; 7 of 7 good |
| Disk growth a day, idle wake-ups, push latency | watched, no gate |

**Owner's final sign-off**, recorded with dates in `PROGRESS.md`: soak report read; recovery key kept off the host and
tested; restore drill seen; kill-switch drill done; loss list printed; accepted risks (security section 6) read; every
standing grant and unattended automation reviewed; provider policy and spending limits confirmed; desktop task seen on
the node; open should-fix findings accepted or scheduled.

## Security requirements
| Id | How |
|---|---|
| SEC-115, SEC-116 | Each update, rollback and drill is an audit row; the chain is checked after a restore and a rollback. |
| SEC-123, SEC-124, SEC-147, SEC-172 | Rules 1, 2, 8 and 20, with L34's restore and ledger. |
| SEC-178 | Rule 22. |
| SEC-125, SEC-126 | Rule 11 and the printed list; a client's store is wiped on revocation and is in no backup. |
| SEC-127 to SEC-130 | Rule 12 on the real host. |
| SEC-131, SEC-132, SEC-144, SEC-164 | Rules 3 to 9, 16 and 17. |
| SEC-036, SEC-160 | Rule 18. |
| SEC-133 to SEC-136, SEC-138, SEC-139 | Rules 10 and 19, the workflow lint, the dependency list, the protected tag. |
| SEC-140 to SEC-142 | Checklists, soak numbers and logs pass the leak check; host numbers stay on the host. |

## Audit notes
1. Swap the release between the digest check and the install. Offer a valid older build with a newer version string, and
   a valid build of the chat app as Xinu Host.
2. Roll back across a schema change and try to get one effect sent twice, a purged item back, an old grant or a
   retired approval key to work.
3. Look for `previous/snapshot/` after a purge, a failed update and a crash.
4. Restore an old set beside a running copy and try to get one effect sent twice.
5. Read the soak numbers against raw samples. Check that no failed or unknown day was dropped or counted as a pass.

## Defaults for open points
| Point | Default |
|---|---|
| Provenance | The repository host's signed build attestations, checked against a pinned trust root |
| Life of `previous/snapshot/` | 7 days after a good update |
| Soak sampling | Every 5 minutes |
| Who installs the chat app | Xinu Host where it is present, otherwise the owner by hand with the script. A sandboxed app cannot replace itself |
| Rollback of the chat app on a Mac without Xinu Host | None. The owner uses the phone until a fixed build is out |
