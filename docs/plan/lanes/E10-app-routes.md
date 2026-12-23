# E10. Which route to each app is proven

| | |
|---|---|
| Phase | 4 (a prerequisite inside the phase; not part of the Phase 0 gate) |
| Size | M |
| Needs | L00, E6 |
| Unblocks | L50a |
| Branch, code, result | `spike/E10-app-routes`, `spikes/E10/`, `docs/plan/spike-results/E10.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Find out, on the owner's Macs and with fixture files only, which jobs each app's own interface really does, hidden and
with nobody at the screen, and which a library does as well. The result is the first route table of L50 and the
capability table for a locked session. A route that is not proven here is not in the table.

## What needs the owner

- About two hours on the Mac that has Acrobat, Word, Excel, PowerPoint, Pages, Numbers and Keynote, and half an hour on
  the host. No document of the owner is opened: the spike brings its own files and works in its own folder.
- The Automation prompt for each app, answered once, and the removal of those grants at the end.
- One click to place the test script file in Acrobat's own script folder, and its removal at the end.
- Being signed in to Acrobat and to Office as usual. No account is made and nothing is bought.
- For Q9 only, and only if the owner wants the host to be Acrobat's home: Acrobat installed there by an administrator,
  and one sign-in to it inside the installation's own account.
- The owner's reading of Adobe's and Microsoft's current terms, recorded only as a date.
- Approval of the push.

## Questions

| # | Question | Settled by |
|---|---|---|
| Q1 | For each job kind of L50, which routes do it 10 times in 10 with a correct read-back? | The job runs |
| Q2 | Does the script route work with the app not running, running with another document, and with the screen locked? | The three states |
| Q3 | Does anything come to the front, move the pointer or show a window? | The front-app and window log |
| Q4 | What does a job cost in time, processor-seconds and memory, and is anything left running? | The measurements |
| Q5 | Which calls of Acrobat's JavaScript need a privileged context, and does `do script` with a trusted function give it? | The Acrobat probes |
| Q6 | Where can an Office app open and save a file without its file-access prompt? | The folder probes |
| Q7 | Which dialogs stop a job, and can the helper read their titles? | The planted dialogs |
| Q8 | Which library redacts for real, under a licence the project may ship? | The redaction checks |
| Q9 | On the host, inside the installation's own standard account, logged in but not on screen: does Acrobat start hidden and answer, locked and unlocked? Does its sign-in there count as a second activation on Adobe's own account page? | Only if the owner chose to install Acrobat on the host; otherwise the answer is "not tried" and Acrobat's home is the owner's Mac |

## Read first

- `08-rulings.md` R-066, R-190, R-191, R-192; `03-decisions.md` D60
- `04-security.md` SEC-057, SEC-059, SEC-060, SEC-061
- `lanes/L50-app-jobs.md`: "Interfaces" (`JobKind`, `RouteRow`) and the table of read-back checks
- `spike-results/E6.md`: the capability table and how a locked session was produced

## In scope

- A small signed test app with the helper's entitlements, one recipe for each job kind and app, and the read-back
  checks of L50 in their first form.
- Fixture files made for the spike: text and scanned PDFs, forms, a file with comments, Word, Excel and slide files
  with tables, formulas and tracked changes, and files that raise each planted dialog.
- The measurements of Q3 and Q4, and the two tables of the result.

## Out of scope

- Any file, folder or account of the owner. The screen route: that is E4 and L29. A recipe that a model writes.
- Getting past a prompt, a sign-in window or a licence check of an app. Each is recorded and left.

## Interfaces

The result file holds two tables and no file name, account, host name or screenshot.

| Table | Columns |
|---|---|
| Routes | job kind, route, app and version range, passes of 10, median seconds, median processor-seconds, peak MB, needs (`unlocked`, `front`, `signed_in`), note |
| Capability | app, recipe, unlocked, locked, after a restart before login, with the app already open |

## Behaviour

1. Every job runs 10 times in each state: app closed, app open with a fixture document that has unsaved changes, and
   screen locked. A pass is a correct read-back and, in the second state, a document left open and unchanged.
2. Before, during and after each run the spike logs the front app, the pointer position and the on-screen window list,
   and counts every change that the job caused.
3. The Acrobat probes call each JavaScript method the recipes need, first plainly through `do script` and then through
   the trusted function, and record which needs the second.
4. The folder probes open and save a fixture from each candidate job folder in each Office app and record whether the
   file-access prompt appeared.
5. Each planted dialog (a missing font, a link update, a protected file, an expired sign-in shown by a stub) is met
   with no key press; the spike records whether the job stopped, in how many seconds, and whether the title was read.
6. The dictionaries are read from files copied at build time. The spike records that asking macOS for a dictionary at
   run time started an app, with the count.
7. Redaction is judged with the checks of L50's table plus a search of the raw bytes for each string.
8. At the end every grant, the script file, every job folder and every app the spike started is removed, and the
   result says so.

## Files

`spikes/E10/` (the test app, recipes, fixtures, the measuring script); `docs/plan/spike-results/E10.md`.

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `fixtures.synthetic` | unit | Every fixture is made by the spike's own code and holds no name, address or number from outside |
| `check.planted_faults` | unit | Each read-back check fails on its planted fault before any app is involved |

## Gate

| Step | Passes when |
|---|---|
| The runs of rule 1 | The result lists every job kind with at least one route at 10 of 10, or says plainly that it has none |
| Rule 2 | For every row kept: 0 changes of the front app, 0 pointer moves, 0 windows on screen |
| Rule 8 | Nothing of the spike is left on either Mac |
| The result file | Aggregates only; the leak check is clean |

The spike passes when the tables are complete. It does not fail because an app cannot do a job: that is its answer.

## Security requirements

| Id | How |
|---|---|
| SEC-057, SEC-060 | Recipes are fixed code in the test app. |
| SEC-059 | Each permission is asked on the owner's click and removed at the end. |
| R-092 | The result holds no owner data. |

## Audit notes

Spikes are not audited. The designer checks that the route table of L50 holds no row the result does not support.

## Defaults for open points

| Point | Default |
|---|---|
| A job that passes 9 of 10 | Not in the table |
| An app version newer than the one tested | Its rows wait for a new run |
| A route that works unlocked and not locked | In the table with `unlocked` |
