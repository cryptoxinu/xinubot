# L86. Updates from elsewhere, with a way back

| | |
|---|---|
| Phase | 3 |
| Size | M |
| Needs | L08, L09b, L34, L35a |
| Unblocks | The gate "Daily"; journey OJ17. L33 runs its tests again |
| Branch | `lane/L86-updates` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

From the gate "Daily" on the owner lives with the product, and it is updated many times before Phase 6. When this lane
is done the owner updates Xinu Host and the daemon from either app, from anywhere, with one signature; a build that is
not good is left for the one before without anybody at the host; and an app and a daemon of different ages still work
together or say plainly which side to update.

## Read first

- `08-rulings.md` R-334 (this lane), R-263 (the owner signs a release), R-044 (a rollback keeps the identity key),
  R-111, R-134, R-254 (a hosted installation's own release), R-343 point 2
- `lanes/L33-hardening-and-release.md` rules 3 to 9, 16 and 20: this lane builds them; L33 keeps every other rule
- `04-security.md` SEC-291, SEC-164, SEC-172, SEC-343; ST-49, ST-220, ST-221
- `07-contracts.md` section 13.17; section 4, `POST /hello`; section 9
- `06-verification.md` section 4.27, OJ17
- "Interfaces" of L08 (`scripts/verify-release.sh`, the supervisor), L34 (`BackupService.run`, `placeRestore`), L02
  (the greeting), L35a (the Mac app's own update)

## In scope

- The update of Xinu Host with the daemon, as an act signed in either app.
- Going back to the kept previous build, by the helper itself when the schema did not change.
- The protocol range in the daemon and both apps, and the page for a side that is too old.
- The update of the Mac chat app as L33's rule 16 has it.

## Out of scope

| Do not add | Owner |
|---|---|
| The restore drill, the soak, the release workflows' hardening, the kill-switch drill | L33 |
| The update of a hosted installation's copy | L70b, L70c (R-254); they call this lane's steps |
| A download or an install that anything but the owner's signature starts | nobody (L33, rule 3) |
| The phone's build | TestFlight and the registered build (R-090) |

## Interfaces

**Routes.** `GET /update` `{ current, available?: { version, commit, digest, notes }, previous?: { version, until } }`.
`POST /update/start` and `POST /update/back`, each with an `OwnerBody` of kind `release` or `rollback` signed by an
approval key. `POST /update/again` needs none. Events `update.state` with `checking`, `verified`, `installing`, `trial`, `good`, `went_back`,
`waits_for_owner`, `refused`, `rescue` and the reason.

**The greeting.** `POST /hello` and the first frame carry `protocol: { min, max }` from both sides. Errors
`client_too_old` and `daemon_too_old`, each with the version to reach.

**Helper.** `system.update.order`, `system.update.verify`, `system.update.install`, `system.update.back`: the helper checks
the signed body itself (SEC-291), when the update is ordered, and takes nothing else as leave to install (R-542).
`system.update.again` brings back the newer build that gave way to the one that waits. `system.update.forget` takes an
order away once the owner has said "Not tonight" (L95c).
`system.update.lay` (L95, rule 48) lays a release that is only tried. It takes no signature and installs nothing.

## Behaviour

| Rule | |
|---|---|
| 1 | **Check.** L33's rule 3: once a week, and once a day for a repair of a fault in safety alone (L95 rule 36), a request that names nobody, a notice. Nothing is fetched before the owner's signature. |
| 2 | **Start.** The owner signs `release` for one version, commit and digest in either app. The helper verifies the download as L33's rule 4 says and refuses anything else, with an audit row and a security alert. |
| 3 | **Install.** L33's rule 5, in the order of R-542: the order at the helper, the download, `BackupService.run('pre_update')` while the bots go on, pause, wait for dispatches, the local snapshot, move the current app to `previous/`, install, start, migrate, compare the grants. Every device was told `host.restarting` with a time (L85b, rule 15). |
| 4 | **Good** is L33's rule 6: the daemon serves within 3 seconds after migration, the helper answers, the health check passes. The earlier state returns, paused or not, and the build stays only after the bots have worked on it for ten minutes (R-542, point 1). |
| 4a | **A restore is no bad build** (entry 688). While a restore is under way or has stopped, `HostCore.mayChangeBuild` is false: no update begins, no build is judged and none is put in place, whatever the daemon does meanwhile. A daemon that waits for a word of the owner is `waitsForOwner` and not `down`. The time of a new build stands still meanwhile. Builds change inside `Supervisor.whileHeld` alone, so that nothing starts a daemon beside it and no restore begins. The way back of an update has the same journal and is no such restore: its owner may be far away, so what fails in it is tried again and its build is judged (R-542). |
| 5 | **Not good in 2 minutes, or fallen in its ten, schema unchanged:** the helper puts the previous build back by itself, starts it, and the event `went_back` says so with the reason. This is the one change to L33's rule 7, and it holds only when no migration ran. |
| 6 | **Not good, schema changed:** the helper starts nothing new and keeps a small listener of the previous build's helper that answers `GET /update`, `POST /update/back` and `POST /update/again` only. A build that was good gives way like this only when it has failed once more after 10 minutes (R-542, point 15). The app offers "Go back to [version]" with how much came since the snapshot. That is put aside and not lost (R-542, points 11 to 13). The owner's signature of kind `rollback` then runs L33's rule 8 with the approval key in place of local authentication at the Mac; the report is accepted in the app. |
| 7 | **Power lost midway** leaves a journal; at the next start the helper finishes the step or goes back, as rules 5 and 6 say. What fails is tried again until one of the two builds runs, and when neither does the daemon only says what is wrong (R-542, points 3 and 4). |
| 8 | **What a rollback may not undo** is L33's rule 20: the ledger is applied first. A Xinu Host from before the memory of signed rules drops that memory at its first write (CHANGES 576). Keys, devices and grants that have ended stay ended. The page that asks for the signature says that rules taken away before are no longer checked until the owner looks through them; the next newer version says it again with the notice `rules_told_anew`. |
| 9 | **Ages.** A daemon serves apps whose `max` is at most two releases behind its own. An app speaks to a daemon one release older or newer. The range is a number in `proto/`, raised only by a change that breaks a reader. |
| 10 | **Too old.** The app keeps its mirror readable, its outbox, and Stop and Deny to a Mac that proved who it is, shows one page "Update [this app, or Xinu Bot on your Mac]", and sends nothing else. An older app is never given a weaker check: a body it cannot sign in the current form is refused. |
| 11 | **The Mac chat app** updates as L33's rule 16 says: it never replaces itself; the page opens the release. |
| 12 | **One installation at a time.** On a host with a hosted installation each update is its own (R-254); nothing here switches two. |

## Files

```
daemon/src/update/{check,verify,install,back,journal,versions}.ts   daemon/src/gateway/routes/update.ts
apps/mac/Packages/Helper/Sources/Update/   apps/shared/Packages/*/Sources/Update/ (the act, the page, both apps)
proto/schema/ (the names of 13.17)   daemon/test/update/
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `update.signed_only` | integration | No signature, the device key, a bot, a tool, the CLI, an older version, each bad build of ST-49: refused, with the alert |
| `update.good`, `update.back_auto` | integration, macOS | A good build returns to the earlier state. One that does not start and one that fails its health check, schema unchanged: the previous build serves within 5 minutes with no input (ST-221) |
| `update.back_signed` | integration, macOS | Schema changed: nothing switches by itself; the listener answers three routes only; the signed way back keeps keys, devices and accounts and starts paused |
| `update.power` | integration | A kill at each step of rule 3: finished or back, never half |
| `restore.is_no_bad_build` (there already, from L34: `HostCoreTests.aStoppedRestoreIsNoBadBuild`) | Swift | Rule 4a. This lane adds the same with an update that watches a new build |
| `versions.matrix` | integration | Every pair of app and daemon within and outside the range: works, or the page, the mirror, the outbox and Stop; no weaker check for an older app (ST-220) |
| `update.again` | integration, macOS | "Stop", a quit and an orderly end are no fall. The newer build is tried again by a tap while the one before waits (R-542, points 15 to 19) |
| `release` | integration | Trial, rescue, the build that waits and the way back with releases, by a port and over the link |
| `second` | integration | A second update that fails in its copy, is refused, or is stopped leaves the way back of the first one, with its data, also when the build itself falls then (CHANGES 880, 946) |
| `WayBackTests`, `BuildSwitchTests` | Swift | One write or read that fails costs no build, and a build that was good is watched as long as there is a way back (CHANGES 883) |
| `journey.OJ17` | journey | The hermetic part of section 4.27 |

## What only a release does

A build of this tree lets things pass that a release refuses, so each line that only a release takes was asked: do the trial, the
rescue, the daemon that waits and the way back get past it? (CHANGES 830) Whoever adds such a line adds it here.
"Run" names the test that shows it, "read" is by the code alone.

| Line | Verdict |
|---|---|
| `runtime-check.ts`, called in the step `guard` of a start and of a rescue: environment, options of the runtime, arguments | The rescue did **not** pass, as `--rescue` was not known. It does now. The three others have the usual arguments. Run: `start-arguments.json` on both sides, `release.test.ts` |
| `main.ts`: without a port and a name none is opened; the data folder needs its whole path | Passes. The rescue and the one that waits are then reached over `run/gateway.sock`. Run: `release.test.ts`, once with a port and once without |
| `host.ts`: no stand-in takes the place of a part | Passes. The one that waits leaves parts out and puts none in their place, and the closed parts of a rescue are no stand-ins. Run: `release.test.ts` |
| `host.ts`, `rehearse` | Only the test of a backup uses it. No start of an update does |
| `gateway/pairing.ts`, `modules.ts` (twice `release`): an approval key comes from the Secure Enclave | Passes. Nobody pairs in a rescue or with one that waits, and what is paired is not asked again. Run: `release.test.ts` |
| `modules.ts`: the connections take no address of a test | Passes in a trial. The part is left out in a rescue and while waiting |
| `memory/embed/pinned.ts`: the embedder lies beside the daemon | Passes in a trial. Memory is left out in a rescue and while waiting |
| `tools/src/build.ts`: files and workers beside the bundle, no `FAULT` and no `SIMULATED` | Passes. The copy for the one that waits is made by `backup-worker.mjs` beside the daemon. Run: `release.test.ts`. The stops of `update.power` exist only in a build of this tree |
| `HostConfig.StartGate.refusal`, before the app begins | Passes with the names and the signature that `xinu-place` has checked. If it refuses all the same nobody judges the build, and its time runs out outside, so the one before comes back. Read |
| `StartGate.isDaemonOurs`, before each start, also of a rescue | Passes. The daemon writes nothing into its own folder. A file that was changed ends in `notOurs`, which gives way to the build before. The digests and the check of a signature are run (`LaunchTests`), our own signature is read |
| `LinkKeeper.isBuilt`: with the link no port is given | Passes, see `main.ts`. A program that gives no answer counts as built, so a rescue then has its sockets alone |
| `KeychainVault`: the access group of the entitlements | Passes: every build of one team reads the same items. Read |
| `PlacerClient`, `PlaceService`, `PlaceNames.ofThisProgram`: each side asks for the signature of the other | Passes: the rule names team and name, and no version, and the program of root is not a part of the app that changes. Read |
| `SystemBuildCheck`: Developer ID, notarised, a higher number | Asked once, before a new build is put in place. A way back and "try again" move what was checked before. Read |
| `SMAppService`, `LaunchdStarter`: the login item | Passes: the label stays the same. That launchd starts the changed app by it is to be seen on a real host |
| `#if DEBUG` in `XinuHostApp` and `xinu-link` | Only tests use them |

`evals/update/built-app.ts <app>` makes these starts with the daemon and the runtime of a built app: the trial, the rescue, a
start after it, and the way back. The release job runs it before anything is signed.

## Gate

| Passes when |
|---|
| `pnpm test:area update`, `pnpm test:area protocol` and `pnpm check` are green |
| `update.signed_only`: 0 installs without the owner's signature. `update.back_auto`: at most 5 minutes with nobody at the host |
| With the owner, from another network: one real update and one planted bad build (OJ17) |

## Security requirements

| Id | How |
|---|---|
| SEC-291, SEC-164, SEC-172 | Rules 2, 8 and 11, as in L33 |
| SEC-343 | Rules 9 and 10 |
| SEC-342 | Rule 6: the listener answers three routes, and data goes only by a signed body |

## Audit notes

1. Offer the helper a genuine, notarised build with no owner's signature, and one signed for another version.
2. Make the new build fail after its migration ran, and look for a switch that happened by itself.
3. Pair an app three releases old and try to approve.
4. Cut power between "move to `previous/`" and "install".

## Defaults for open points

| Point | Default |
|---|---|
| The two minutes | as L33's rule 7 |
| How long `previous/` is kept | as L33's rule 9 |
| The range | two releases back for apps, one either way for the daemon; widened only by a ruling |
