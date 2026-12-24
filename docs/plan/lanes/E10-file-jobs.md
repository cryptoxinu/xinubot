# E10. File jobs by library on the locked host

| | |
|---|---|
| Phase | 3 (a prerequisite inside the phase; not part of the Phase 0 gate) |
| Size | S |
| Needs | L00, E6 |
| Unblocks | L50a |
| Branch, code, result | `spike/E10-file-jobs`, `spikes/E10/`, `docs/plan/spike-results/E10.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Show on the host, with fixture files only, which file jobs the Mac's own frameworks and open libraries do ten times
in ten, locked and unlocked, and what each costs. No app of a vendor is started, read or driven: what a vendor's terms
do not clearly allow is not probed (R-192).

## What needs the owner

- The go-ahead to run on the host, under the rules for tests there, and about half an hour.
- Nothing is installed for the whole Mac and no document of the owner is opened: the spike brings its own files.

## Questions

| # | Question | Settled by |
|---|---|---|
| Q1 | Does a worker of the signed helper draw pages and read text with the Mac's PDF framework while the host is locked? | 10 runs in each state |
| Q2 | Does text recognition find every planted name in the scan fixtures, in the languages of the fixtures, locked? | The recognition runs |
| Q3 | Does a PDF rebuilt from painted pictures hold nothing of its source, as a second parser sees it? | The object census |
| Q4 | Does the helper make a PDF from an HTML file with every load refused, locked, with the house fonts? If not, does Chrome in an empty context? | The print runs |
| Q5 | What does each job cost in time, processor-seconds and memory, and is anything left running? | The measurements |
| Q6 | Are two readers that share no code available for each check? | The pairings |

## Read first

- `08-rulings.md` R-190 to R-193; `03-decisions.md` D60
- `lanes/L50-file-jobs.md`: "Interfaces", rules 15 to 18 and 21 to 27
- `spike-results/E6.md`: the helper, its worker and the capability table

## In scope

- A worker in a test build of the helper with the operations `render`, `read`, `ocr`, `rebuild` and `print`.
- The fixture set: PDFs with text, scans, forms, comments, attachments, layers, earlier states and planted names.
- The measurements, recorded for each system version and each host state apart; "not supported" is a result.

## Out of scope

- Acrobat, Word, Excel, PowerPoint, Pages, Numbers, Keynote, Preview, Shortcuts: not started, not asked for their
  dictionaries, not probed in any way.
- Any file of the owner. Any network call.

## Interfaces

The result file holds two tables. **Rows:** kind, the libraries used, system version, host state, passes of 10, the
checks that ran. **Cost:** kind, median and worst time, processor-seconds, peak memory. It holds no file name and no
text of a fixture.

## Behaviour

1. Every run uses fixture files in the spike's own folder and removes what it made.
2. A row counts only with every check of L50 for that kind passed, 10 times in 10, in that state.
3. Q3: nine residues are planted one at a time; the census must find each. A residue it misses is reported as open.
4. The spike ends only processes it started, and removes only what it made.

## Files

`spikes/E10/` (the worker, the checks, the fixtures); `docs/plan/spike-results/E10.md`.

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `fixtures.synthetic` | unit | No fixture is a real document: each is made by the spike's own script |
| `no_vendor_app` | unit | The spike's code names no bundle id of a vendor's app and sends no Apple event |

## Gate

| Step | Passes when |
|---|---|
| Q1, Q2, Q4 | A yes or no for each state. A no for the locked state means that kind waits for an unlocked session, and the result says so |
| Q3 | 9 of 9 residues found, or `pdf.redact` has no row until they are |
| Q5 | The figures are recorded; over 20 processor-seconds for the median job is reported to the designer |
| Rule 4 | Nothing of the spike is left on the host |

## Security requirements

| Id | How |
|---|---|
| SEC-234 | No vendor's app is touched. |
| R-092 | The result holds no owner data. |

## Audit notes

Spikes are not audited. The designer checks that L50 has no row the result does not show.

## Defaults for open points

| Point | Default |
|---|---|
| Recognition misses a planted name | The review card of L50, rule 21, stays the proof; the miss rate is recorded |
| Printing works only unlocked | L51 uses Chrome in an empty context, once L17 is there; until then it builds while unlocked |
