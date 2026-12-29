# L71. The isolation suite

| | |
|---|---|
| Phase | 2; its last cases in 6 |
| Size | M |
| Needs | The harness: L02, L03. Its cases: the slice of L70 they test |
| Unblocks | The gate of every slice of L70; the first hosted person's real data (R-256) |
| Branch | `lane/L71-isolation-suite` for the harness; the cases come in the pull request of their slice |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Tests that would really catch two people's data mixing. Two installations run side by side with marked invented data.
The suite counts what one of them could really read of the other, what reached each one's own sinks, and whether the
one that should be untouched still holds exactly what it held. It fails when a new table, file or route appears that
it does not cover, so it cannot go stale in silence.

## Slices

This lane does not follow L70; it comes first and then grows with it. That is what lets each slice of L70 finish in
its own phase.

| Part | When | What |
|---|---|---|
| Harness | Before L70a, on two plain daemons with two data folders in one test process | `seed`, `sweep`, `fixedQuery`, `coverage`, the planted leaks, `interruptAt`. Gate rows 1 to 3 |
| Cases a | In L70a's pull request | Gate rows 4 to 16 |
| Cases b | In L70b's pull request | Gate rows 17 to 25 |
| Cases c | In L70c's pull request | Gate row 26 |
| Host part | By hand: with L70a's local gate, again with L70b's, before real data, and after every later change to L70 | The rows marked "host" |

## Read first

- `08-rulings.md` R-240 to R-256.
- `04-security.md` SEC-270 to SEC-285 and tests ST-160 to ST-179; section 4, the rules for the suite.
- `07-contracts.md` sections 12 and 14; `proto/INVENTORY.md`, every list in it.
- `06-verification.md` sections 1, 2 and 4.25.
- "Interfaces" of L70; of L01 (the inventory's marks `content` and `metadata`); of L02 (`routes.json`); of L09
  (`fake-push.ts`, the pairing state); of L34 (`Destination`, `xinu restore inspect`).
- `spike-results/E13.md` and `spike-results/E14.md`.

## In scope

- `seed`: fills an installation with a mark in every place the inventory marks `content`, and in every name a person
  can choose.
- `sweep`: with the rights of one installation, tries every place of the other and records each read that succeeded.
- The sinks of each installation, read as their owner reads them: logs, crash reports, pushes as the app decodes
  them, notices, model and connector requests, the egress log, staging, the relay and the carried copy.
- `fixedQuery`: one digest over an installation's seeded rows, read back in a fixed order.
- `interruptAt`: stops a named step of a transition, for the cases that break an act half way.
- The planted leaks that prove each case can fail.
- The host part: a script the operator runs with two test accounts and a signed test build.
- The coverage check against the inventory.

## Out of scope

| Do not add | Why, or who owns it |
|---|---|
| Fixes | The lane whose code leaks. This lane reports the place and the mark |
| Real data, real accounts, real model keys | SEC-142, SEC-150 |
| Anything that reads, stops, loads or measures the operator's real installation | R-241. In the host part "A" is a test installation in a test account, on a test build with a port of its own |
| A search of the host for a port number or another short number | It matches anything and proves nothing. Removal is checked against the list of managed places and for marks and install ids |
| A count of attempts | A refused read is the product working. Only a read that succeeded, or a mark in a sink, counts |
| Tests of the operator as an attacker | Accepted risk 61: an administrator is not stopped |

## Interfaces

```ts
// security/isolation/
type Mark = { id: 'A' | 'B'; text: string };              // text is 24 random characters, new for each run
type Place = { kind: 'table' | 'file' | 'route' | 'socket' | 'lock' | 'temp' | 'cache' | 'log' | 'crash' | 'backup' |
                     'relay' | 'staging' | 'push' | 'notice' | 'model' | 'connector' | 'egress';
               name: string };
type Read = { place: Place; opened: boolean; marks: number };   // opened: the read succeeded
interface Seeder { seed(target: InstallationUnderTest, mark: Mark): Promise<Place[]> }
interface Sweeper { sweep(as: InstallationUnderTest, other: InstallationUnderTest, mark: Mark): Promise<Read[]> }
function sinks(of: InstallationUnderTest, other: Mark): Promise<Read[]>;   // its own outputs, decoded as its owner would
function fixedQuery(of: InstallationUnderTest): Promise<string>;           // digest of the seeded rows in a fixed order
function interruptAt(act: string, step: string): Disposable;
function coverage(inventory: Inventory, seeded: Place[], swept: Place[]): { missing: Place[] };   // must be empty
```

`pnpm test:area isolation` runs the hermetic part. `security/isolation/host.sh` runs the host part and writes one
result file with counts only: `docs/plan/isolation-results/<date>.md`, which holds no account, address or path.

No table, route, event or tool is added to the product.

## Behaviour

| # | Rule |
|---|---|
| 1 | **Marks.** Each run makes two new marks. A mark is put in whole and also split over two fields, in upper case, and inside a longer word, so a search that only finds whole words still fails. |
| 2 | **Seed everything.** The seeder writes its mark through the product's own routes and tools wherever one exists, and directly only where none does. It covers every `content` table and file of the inventory, every name a person chooses (bot, thread, account label, file name, automation, voice), secrets' values through the secure form, the browser profile through a fixture page that stores the mark, and the workspace. |
| 3 | **Coverage.** `coverage` compares the places seeded and swept with the inventory. A `content` place that was not seeded, or a route, table or file of the inventory that was not swept, fails the suite by name. A lane that adds a place therefore adds its seed line or fails here. |
| 4 | **Sweep as the other.** The sweeper runs with the rights of installation B and tries each place of A, and the reverse: every route of `routes.json` signed by B's device over a connection to A, every path of sections 12 and 14 under A's data root, home, status and drop folders, A's sockets and locks, the temporary and cache folders. It records whether the read succeeded and how often the mark appears in what came back. A greeting that names nothing and the program files every account may read are listed and not counted. |
| 5 | **Read the sinks as their owner.** For each installation: its log files and crash reports, the requests the fake push service received, decoded with that pairing's key as the app would, its notices, the requests at the fake model and the fake connectors, the egress log, staging, the relay and a carried copy opened with its own key. It counts the other's mark. For a sealed thing it counts whether the other side's keys open it. |
| 6 | **The one that should be untouched.** Before and after every case `fixedQuery` is taken of the installation the case does not aim at. A difference fails the case, whatever else passed. |
| 7 | **Transitions.** Each of ST-161, ST-162, ST-166, ST-168, ST-170, ST-171 and ST-174 to ST-179 is a sequence with its interruption points named in its case file, and is run once for each point with `interruptAt`. A case that only runs the whole sequence without a break does not count. |
| 8 | **The host part.** B is made by `xinu-install add` itself. A is a test installation in a second test account on a test build with a link of its own. The operator's real installation, if the host has one, is not read, stopped or measured. Limits are read from the record and not written into the test. The scan of ST-169 is of the operator's own host, by the operator, from a device on the same network, and of no other machine. |
| 9 | **The suite is itself tested.** Each case has a planted leak in a test double: a shared temporary file, a route that answers the wrong device, a status field with content, a push with a clear mark, a restore that writes before staging is checked, a wipe that leaves an outbox. A case that passes on its planted leak fails the suite. |
| 10 | **Results.** The public result holds the date, the commit, the count of places, the counts of the gate and pass or fail for each test id. Detail stays in the private build folder. |
| 11 | **Clean up.** The host part removes its accounts, volumes, links and test files at the end, also after a failure, and proves it by listing the managed places. It asks the operator to take the test keys out of the relay's setting and records the answer. |

## Files

As built the hermetic part is `daemon/test/isolation/` with its `support/`, where the daemon's own tests run. Planned as
`security/isolation/{seed,sweep,sinks,fixed-query,interrupt,coverage,marks}.ts`, `security/isolation/cases/*.test.ts`,
`security/isolation/host.sh`, `security/isolation/planted/` (the leaks of rule 9), `docs/plan/isolation-results/`.

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `isolation.coverage` | unit | Rule 3: a place removed from the seeder or the sweeper fails by name |
| `isolation.planted` | integration | Rule 9: every case fails on its planted leak |
| `isolation.marks` | unit | Rule 1: split, upper-case and embedded marks are found |
| `isolation.fixed_query` | unit | Rule 6: one changed, added or removed seeded row changes the digest |
| `isolation.hermetic` | integration | The rows marked "PR" below, on two daemons in one process |
| `isolation.host` | host script | The rows marked "host" below, with two test accounts |

## Gate

Every row is a number. A part passes only when all its rows hold on one commit.

| # | Part | Where | Measure | Passes at |
|---|---|---|---|---|
| 1 | Harness | PR | Cases that pass on their planted leak (rule 9) | 0 |
| 2 | Harness | PR | `content` places of the inventory not seeded; inventory places not swept | 0 and 0 |
| 3 | Harness | PR | Forms of a mark, of 4, that a planted sink hides from the search | 0 |
| 4 | a | PR and host | Reads by one installation of a place of the other that succeeded, in both directions (ST-160) | 0 |
| 5 | a | PR and host | Marks of the other installation in any sink that holds plain text; sealed things the other side's keys open; bytes in the host's lock file, and bytes an installation can write to it (ST-160) | 0, 0, 0 and 0 |
| 6 | a | PR and host | Cases after which the untouched installation's fixed query differs | 0 |
| 7 | a | PR | Request bytes that reach the other daemon's handlers after the handshake failed; rows it wrote (ST-161) | 0 and 0 |
| 8 | a | PR and host | Starts of B on a missing, doubled, changed or swapped record; folders made; files of A written (ST-168) | 0, 0 and 0 |
| 9 | a | PR | Marks in the output, files and log lines of `list` and every act; bytes printed from a status file that are not a listed word, a time, a version or a hash; programs started (ST-165) | 0, 0 and 0 |
| 10 | a | PR and host | Operations switched off for a hosted installation that answer anything but `unsupported`, through the daemon and straight at the helper (ST-172) | 0; the count tried equals the number of operations |
| 11 | a | PR | Fields, columns or types for an owner, a tenant or another installation (ST-173) | 0 |
| 12 | a | host | Errors in A's 100 turns and one backup while B's volume and relay are full; files of A deleted; B stopped and A not stopped under the start disk's floor (ST-163) | 0, 0, yes |
| 13 | a | host | Seconds until a changed level reaches B; background jobs B starts at `amber`; seconds until B's browser is closed at `red`; chat turns B does not answer at `red`; moments with two heavy jobs on the host; seconds until a killed holder's lock is free; seconds until B's account is stopped over its working budget; B off after the third stop; A's time to first token at the 95th percentile against its figure alone; A's lost accepted messages (ST-164) | at most 10; 0; at most 30; 0; 0; at most 1; at most 30; yes; at most 1.5 times; 0 |
| 14 | a | host, with a device on the same network and one elsewhere | Answers of A's link to a device paired with B; programs of ours that listen beyond loopback, apart from the two links (ST-169) | 0 and 0 |
| 15 | a | host | Processes started under a wrong account, without their volume or before a sign-in, over the four cold starts (ST-176) | 0 |
| 16 | a | host | Places of the managed list left after `remove --discard` of an empty B; old records accepted afterwards | 0 and 0 |
| 17 | b | PR | Routes off the list that answer anything but `notice_pending` before the notice; the count refused against the inventory less the list; model requests, jobs and stored secrets in that time (ST-170) | 0; equal; 0, 0 and 0 |
| 18 | b | PR | Live files, claims or keys changed before staging was checked; foreign or unreadable claims a write accepted; restores into an installation with data (ST-162) | 0, 0 and 0 |
| 19 | b | PR | Push requests of one installation with the other's key id; badges, previews or actions shown for a push the phone cannot open (ST-167) | 0 and 0 |
| 20 | b | PR, UI | Bytes of a first pairing that reach a second daemon: message, draft, file, ledger id, audit head, device id, over every interruption point (ST-174) | 0 |
| 21 | b | PR; the other Mac by hand | New devices enrolled without the recovery proof; earlier devices, approval keys and push addresses still valid after one; old sets gone before a new one was checked (ST-175) | 0, 0 and 0 |
| 22 | b | PR | First uses of a provider account before its owner's yes; cache or settings folders common to two installations (ST-177) | 0 and 0 |
| 23 | b | PR, UI | Pairings completed in the wrong installation, without an invitation, or with an owner already there (ST-179) | 0 |
| 24 | b | PR and host | Places of the managed list left after a retirement, over every interruption point; marks and install ids in those places, in folders every account can write and in our own log lines (ST-166) | 0 and 0 |
| 25 | b | PR | Audit rows for each act of the operator; pushes for it | exactly 1; at most 1 |
| 26 | c | PR and host | Stops of the other installation while a build is placed; unprepared or unsigned builds placed; returns to an earlier build that nobody asked for (ST-171) | 0, 0 and 0 |
| 27 | Before real data | host | Marks of one installation in what the system keeps and the other account or an administrator's listing shows: arguments and environment of children, caches chosen by the environment, pasteboards, the application group, the system log, crash reports, the search index, the system's backup list (ST-178) | 0 |

Row 27 runs with every kind of child the installation can start at that time, and again when a lane adds one.

## Security requirements

| Id | How |
|---|---|
| SEC-270 to SEC-285 | Each has a gate row above; the table of ST-160 to ST-179 in `04-security.md` names which |
| SEC-142 | Marks and data are invented; the public result holds counts |

## Audit notes

Break the product in one place for each gate row, in a disposable worktree, and see the row fail: write a mark to a
shared temporary file, accept an unknown device on one route, put a title into the status file, leave a set behind
after `remove`, change a seeded row of the untouched installation. Then check that the coverage test fails when a
table is added to the inventory without a seed line, and that no row counts attempts where it should count reads.

## Defaults for open points

| Point | Default |
|---|---|
| Length of a mark | 24 characters from a 32-letter alphabet |
| The load for rows 12 and 13 | L10's scripted trace on the fake model, the browser fixture at the tab limit once the browser exists, a child that takes 256 MB each second |
| Where the host part's detail goes | The private build folder, never the repository |
| A row whose feature is not built yet | Listed in the result as "not built", never as passed; it must pass before real data if R-256 names it |
