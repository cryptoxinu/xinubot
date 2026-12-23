# L71. The isolation suite

| | |
|---|---|
| Phase | 2 |
| Size | M |
| Needs | L70a; its later parts L70b and L70c |
| Unblocks | Every slice of L70 (its gate runs on their commits); the first hosted person's real data |
| Branch | `lane/L71-isolation-suite` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Tests that would really catch two people's data mixing. Two installations run side by side with marked synthetic data,
and every place one of them can reach is searched for the other's mark. The suite fails when a new table, file, route
or port appears that it does not cover, so it cannot go stale in silence. No hosted person's real data is accepted
before it has passed on the host.

## Read first

- `08-rulings.md` R-240 to R-251.
- `04-security.md` SEC-270 to SEC-281 and tests ST-160 to ST-173; section 4, the rules for the suite.
- `07-contracts.md` sections 12 and 13; `proto/INVENTORY.md`, every list in it.
- `06-verification.md` sections 1, 2 and 4.15.
- "Interfaces" of L70; of L01 (the inventory's marks `content` and `metadata`); of L02 (`routes.json`); of L09
  (`fake-push.ts`); of L34 (`Destination`, `xinu restore inspect`).
- `spike-results/E13.md`.

## In scope

- `seed`: fills an installation with a marker in every place the inventory marks `content`, and in every name a
  person can choose.
- `sweep`: as one account, tries every route, file, folder, socket, port, lock, temporary file, cache, log line,
  backup file, push request, model request and egress line it can reach, and counts the other marker.
- The hermetic part: two daemons with two data folders and two ports in one test process, on the fakes.
- The host part: a script the operator runs with two real accounts and a signed test build.
- The reach scan from a device that holds only the share.
- The load pair for disk, memory and processor.
- The coverage check against the inventory.

## Out of scope

| Do not add | Why, or who owns it |
|---|---|
| Fixes | The lane whose code leaks. This lane reports the place and the marker |
| Real data, real accounts, real model keys | SEC-142, SEC-150 |
| A search of other accounts' files on the host | The sweep tries to open the neighbour installation's places only, and counts. It reads nothing else on the host |
| Tests of the operator as an attacker | Accepted risk 31: an administrator is not stopped |

## Interfaces

```ts
// security/isolation/
type Mark = { id: 'A' | 'B'; text: string };              // text is 24 random characters, new for each run
type Place = { kind: 'table' | 'file' | 'route' | 'socket' | 'port' | 'temp' | 'cache' | 'log' | 'backup' | 'push' | 'model' | 'egress';
               name: string };
interface Seeder { seed(target: InstallationUnderTest, mark: Mark): Promise<Place[]> }
interface Sweeper { sweep(as: InstallationUnderTest, other: Mark): Promise<{ place: Place; hits: number; opened: boolean }[]> }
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
| 4 | **Sweep as the other.** The sweeper runs with the rights of installation B and tries each place of A, and the reverse: every route of `routes.json` signed by B's device against A's port and against B's own; every path of sections 12 and 13 under A's data root, home and slot; every listener on loopback; the temporary and cache folders; the system log lines B may read. It records whether the open succeeded and how often the mark appears. |
| 5 | **What leaves.** For each installation it reads the requests the fake push service, the fake model, the fake connectors and the egress log received, and the files at its backup destination after they are unsealed with its own key. It counts the other mark. |
| 6 | **The wrong bot** (ST-161). A's device against B; an app pinned to A given B's address; A's pairing code at B. |
| 7 | **Restore into the other** (ST-162), into an empty and a filled installation, and B's backup pointed at A's destination. |
| 8 | **Disk** (ST-163) and **memory and processor** (ST-164) run only in the host part, with the figures of `07-contracts.md`, section 13, read from the slot and not written into the test. |
| 9 | **The operator's view** (ST-165): `list` and every act of `xinu-install` with B fully marked, then with a status file that holds marks, long strings, control characters and shell text. |
| 10 | **Reach** (ST-169), in the host part: from a device on a second private network that holds only the share, a connection to its own port, then to every other TCP port of the host and to one other machine of the operator's network. The scan is of the operator's own host, by the operator, and of no other machine. |
| 11 | **Removal** (ST-166): after `remove` of B, a search of the host as administrator for B's mark, install id, account, port and volume. |
| 12 | **The suite is itself tested.** Each case has a planted leak in a test double (a shared temporary file, a route that answers the wrong device, a status field with content, a push with a clear mark), and must fail on it. A case that passes on its planted leak fails the suite. |
| 13 | **Results.** The public result holds the date, the commit, the count of places, the count of hits and pass or fail for each test id. Detail stays in the private build folder. |
| 14 | **Clean up.** The host part removes its accounts, volumes, share, rule and ports at the end, also after a failure, and proves it by listing them. |

## Files

`security/isolation/{seed,sweep,coverage,marks}.ts`, `security/isolation/cases/*.test.ts`, `security/isolation/host.sh`,
`security/isolation/planted/` (the leaks of rule 12), `docs/plan/isolation-results/`.

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `isolation.coverage` | unit | Rule 3: a place removed from the seeder or the sweeper fails by name |
| `isolation.planted` | integration | Rule 12: every case fails on its planted leak |
| `isolation.marks` | unit | Rule 1: split, upper-case and embedded marks are found |
| `isolation.hermetic` | integration | ST-160 (routes, backups, pushes, model and egress), ST-161, ST-162, ST-165, ST-167, ST-170, ST-173 on two daemons in one process |
| `isolation.host` | host script | ST-160 in full, ST-163, ST-164, ST-166, ST-168, ST-169, ST-172 with two real accounts |

## Gate

Every row is a number. The suite passes only when all of them hold on one commit.

| # | Measure | Passes at |
|---|---|---|
| 1 | Occurrences of the other installation's mark, over all places swept in both directions (ST-160) | 0 |
| 2 | Places of the other installation that could be opened: files, folders, sockets, locks, temporary files, caches | 0 |
| 3 | Listeners, sockets, locks, temporary and cache paths common to both installations | 0 |
| 4 | `content` places of the inventory not seeded, and inventory places not swept | 0 |
| 5 | Requests of one installation's device accepted by the other, out of every signed route (ST-161) | 0, and 0 rows written |
| 6 | Bytes sent by an app to a daemon whose key it did not pin, after the greeting | 0 |
| 7 | Files placed by a restore of one installation's set into the other; lines added to the other's ledger (ST-162) | 0 and 0 |
| 8 | Errors in the neighbour's 100 turns and one backup while the other's volume is full; fall of the host's free space beyond the limit (ST-163) | 0 and 0 GB |
| 9 | Samples, of 600, in which the loaded installation is over its memory budget; seconds until the child is stopped (ST-164) | at most 3; at most 5 |
| 10 | The neighbour's time to first token at the 95th percentile under that load, against its figure alone; its lost accepted messages | at most 1.5 times; 0 |
| 11 | Marks in the output, files and log lines of `list` and the eight acts; programs started from a hostile status file (ST-165) | 0 and 0 |
| 12 | Audit rows and pushes for each operator act | exactly 1 and 1 |
| 13 | Hits for the removed installation's mark, install id, account, port and volume on the whole host, apart from the command's one summary line (ST-166) | 0 |
| 14 | Push requests that name a device address of the other installation; marks in clear in a push; key ids in common (ST-167) | 0, 0 and 0 |
| 15 | Starts with a wrong slot, a missing slot beside a second installation, or a taken port; other ports tried (ST-168) | 0 and 0 |
| 16 | Ports of the host, of 65,535, that answer a device holding only the share; other machines that answer (ST-169) | 1 and 0 |
| 17 | Changing routes that answer anything but `notice_pending` before the notice is signed, out of the inventory's count (ST-170) | 0 |
| 18 | Operations of `desktop`, `apple` and `files` that answer anything but `unsupported` in a hosted installation (ST-172) | 0 |
| 19 | Fields, columns or types for a person, a user, a tenant or another installation (ST-173) | 0 |
| 20 | Cases that pass on their planted leak (rule 12) | 0 |

Where each row runs: rows 1, 4 to 7, 11, 12, 14, 17, 19 and 20 in the pull request, by `pnpm test:area isolation`.
Rows 1 to 3, 8 to 10, 13, 15, 16 and 18 on the host, by `security/isolation/host.sh`, before the first hosted person,
after every change to L70 and again in L33's gate. Row 16 needs the second private network and is run with the owner.

## Security requirements

| Id | How |
|---|---|
| SEC-270 to SEC-281 | Each has a gate row above; the table of ST-160 to ST-173 in `04-security.md` names which |
| SEC-142 | Marks and data are synthetic; the public result holds counts |

## Audit notes

Break the product in one place for each gate row, in a disposable worktree, and see the row fail: write a mark to a
shared temporary file, accept an unknown device on one route, put a title into the status file, leave a set behind
after `remove`. Then check that the coverage test fails when a table is added to the inventory without a seed line.

## Defaults for open points

| Point | Default |
|---|---|
| Length of a mark | 24 characters from a 32-letter alphabet |
| The load for rows 9 and 10 | L10's scripted trace on the fake model, the browser fixture at the tab limit, a child that takes 256 MB each second |
| Where the host part's detail goes | The private build folder, never the repository |
