# L50. File jobs

| | |
|---|---|
| Phase | 3 |
| Size | L50a: M. L50b: M |
| Needs | L50a: E10, L08, L45b. L50b: L50a |
| Unblocks | L50a: L50b, L51a. L50b: nothing |
| Branch | `lane/L50a-file-jobs`, `lane/L50b-blackout-and-drafts` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

A bot can say "take pages 3 to 9 of these two files", "make this scan searchable" or "black out these names", and gets
back a new file that a second reader has checked, or a plain statement that it could not be proven right. The work is
done by libraries on the locked host. No app of a vendor is driven: where the owner's own app does a job better, a card
hands the file to the owner and the bot goes on from what they saved.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L50a, the job frame and a checked new PDF | 3 | E10, L08, L45b | 1 to 20 | all but those below | first table | "Gate, L50a" |
| L50b, blacking out, drafts and the hand-off | 3 | L50a | 21 to 32 | `kinds/{redact,to-word,to-workbook}.ts`, `handoff.ts`, `Docs/Rebuild.swift`, their fixtures | second table | "Gate, L50b" |

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-013, R-016, R-022, R-066, R-101, R-103, R-170, R-190, R-191, R-192
- `03-decisions.md` D50, D60; `02-architecture.md` section 10 ("File jobs")
- `04-security.md` SEC-024, SEC-057, SEC-230 to SEC-234, SEC-255, SEC-256; ST-120, ST-121, ST-133, ST-134
- `07-contracts.md` sections 1, 7 (`Tool`, `Effects`, `Labels`, `DaemonModule`), 8 (`system`), 12, and section 13
  (the names of this lane)
- `06-verification.md` sections 3 (the rows on file jobs), 4.22, and journey S20
- "Interfaces" of L03 (`Effects.dispatch`), L05 (`Tool`), L07 (`Workspace`, `Folders`, zones), L08 (helper channel,
  the worker without network), L45 (`doc.pdf`, `doc.read`, the PDF reader it pins, `doc_files`)
- `spike-results/E10.md`

## In scope

- **L50a.** The tool `file_job`, the route table, the job's closed folder, the checker frame, giving out a checked
  result once, Stop, the helper operations `docs.*`, the kinds `pdf.pages`, `pdf.ocr`, `pdf.to_images` and
  `pdf.compare`.
- **L50b.** `pdf.redact` with its review card; the drafts `pdf.to_word` and `pdf.to_workbook`; the hand-off to the
  owner and the return of the saved file; the switched-off rows for vendor apps.

## Out of scope

| Do not add | Owner |
|---|---|
| Reading or writing a file format; taking and joining pages; filling a form; the copy before an edit and undo | L45. `pdf.pages` calls L45's page code and adds only the check |
| Driving Acrobat, Word, Excel, PowerPoint, Pages, Numbers, Keynote or Preview by any interface, a Shortcut, or a window | nobody (R-190, R-192). The rows exist switched off |
| Composing a document | L51 |
| A vendor's cloud service | nobody; a connection of L36 if the owner ever asks |
| Changing the text of a PDF page; removing hidden information from a file that is kept as it is | nobody: the hand-off |

## Interfaces

**Tool `file_job`** (deferred). Results carry `private`, the run's space, and the labels of every input.

| Operation | Parameters | Result | Effect |
|---|---|---|---|
| `start` | `JobArgs` | `{ jobId }` at once | internal_write while the result stays a blob; by zone with `saveTo` |
| `status` | `{ jobId }` | `JobResult` | read |
| `cancel` | `{ jobId }`, a job of this run | `JobResult` | internal_write |

```ts
type JobKind = 'pdf.pages' | 'pdf.ocr' | 'pdf.to_images' | 'pdf.compare'          // L50a
  | 'pdf.redact' | 'pdf.to_word' | 'pdf.to_workbook';                              // L50b. A new kind is a change request
type FileRef = { blob: string } | { folderId: string; relPath: string };           // never an absolute path (R-066)
type JobOptions =                                                                  // closed: an unknown field is refused
  | { kind: 'pdf.pages'; take: { input: number; pages: string; rotate?: 0 | 90 | 180 | 270 }[] }   // in this order
  | { kind: 'pdf.ocr'; languages?: string[] }
  | { kind: 'pdf.to_images'; pages: string; maxEdge: number }
  | { kind: 'pdf.compare' }                                                        // two inputs; the result is a report
  | { kind: 'pdf.redact'; targets: ({ text: string } | { page: number; rect: [number, number, number, number] })[];
      searchable: boolean; reviewed?: string }                                     // reviewed: digest of the places the owner confirmed
  | { kind: 'pdf.to_word' } | { kind: 'pdf.to_workbook' };
interface JobArgs { inputs: FileRef[]; options: JobOptions; saveTo?: { folderId: string; relPath: string } }
interface JobResult { jobId: string /* fjb_ */;
  state: 'queued' | 'running' | 'review' | 'stopping' | 'done' | 'declined' | 'failed' | 'cancelled' | 'unknown';
  route: 'library' | 'owner'; draft: boolean;
  outputs?: { blob: string; name: string; pages?: number; sha256: string }[];     // only when every check passed
  checks: { name: string; ok: boolean | null; detail?: string }[];                // null: could not run
  report?: JsonObject; code?: ErrorCode }
interface RouteRow { kind: JobKind; route: 'library' | 'app'; app?: string; on: boolean; why?: string;
  versions: string[]; states: ('unlocked' | 'locked')[]; maxSeconds: number; maxPages: number; check: string }
```

**Helper operations** (typed in `proto/`; none takes script text; all run in a worker without network).

| Operation | Does |
|---|---|
| `docs.start` (`jobId`, `op`, `options`) | Starts `render`, `read`, `ocr`, `rebuild` or `print` on files of the job's folder and answers at once |
| `docs.status` (`jobId`) | `running` with pages done, `done`, `failed` or `gone`; kept for 24 hours |
| `docs.cancel` (`jobId`) | Ends the worker; answers when it has ended |

`render` draws pages as pictures; `read` gives the text of each page, fields, comments and information; `ocr` writes a
text layer; `rebuild` makes a new PDF from pictures alone; `print` makes a PDF from an HTML file with every load
refused (used by L51).

**Table `file_jobs`.** `id` (`fjb_`), `run_id`, `bot`, `space`, `kind`, `route`, `state`, `draft`, `action_id`,
`created_at`, `ended_at` are `metadata`; `args`, `checks` and `outputs` are `content`.

**On disk:** `work/file-jobs/<jobId>/` in the data folder, mode 0700, removed when the job ends; `content`.

**Cards.** `redact_review`: each place found, on its page picture; "These are all", "One is missing". `file_handoff`:
the file, what is wanted, "Open in {app}", "Give back the file".

**Module** (R-101): `file-jobs`, not core. Requires `effects` (L03), `toolRegistry` (L05), `policy` (L06),
`workspace` and `folders` (L07), the helper client (L08) and `documents` (L45). Its `work` marks jobs that a crash
left as `unknown` and removes their folders.

## Behaviour

### L50a: the frame
1. `start` checks the options against the schema of the kind, the limits, and that the table has a row that is on
   for this kind, this build and this host state. It answers with a job id at once. No model text chooses a route.
2. Inputs are copied into the job's folder with their digests. At most 200 MB and 500 pages. A copy keeps the labels
   and the origin of its file.
3. A job never changes an input and never writes outside its folder before rule 8.
4. One job runs at a time; others queue. A job has the `maxSeconds` of its row, 180 unless the row says more, 900 at
   most.
5. The writer makes a candidate file in the folder. The checker of the row then runs in another process, with a
   reader that shares no code with the writer, on the exact bytes of the candidate.
6. Every check has a name and one of three answers: passed, failed, could not run. A row lists its checks; a check
   that is not listed cannot be skipped by options.
7. `done` needs every check passed. Anything else is `declined`, with the checks, and no output: no blob, no file
   card, no attachment, no `saveTo`.
8. **Giving out.** The digest of the checked bytes is taken; those bytes become a blob with the labels of the
   inputs. With `saveTo`, the action is judged again at that moment (R-103) and the same bytes are written under a
   name that does not exist yet. A crash between check and write leaves the blob and no half file.
9. The action's content names the kind, the options, the inputs in order with their digests, and `saveTo`.
10. **An input with `untrusted`** is read only by the library rows. `route: 'owner'` for it makes a card that names
    the file; nothing opens it.
11. **Stop** (`cancel`, the run's Stop, the system's pause): within 2 seconds no further helper call is made and
    nothing is given out. The state is `stopping` until `docs.cancel` has answered, then `cancelled`. If the helper
    does not answer in 30 seconds the state is `unknown` and the owner is told once.
12. Code never starts a job again by itself. A job left by a crash is `unknown` if rule 8 may have begun, otherwise
    `failed`.
13. With no job queued or running: no worker, no timer, no poll.
14. Audit entries hold job id, kind, route, state and the names of failed checks, and no file name or text.

### L50a: the first kinds
15. **`pdf.pages`** takes pages of one or more files in the order given, through L45's page code. Checks: the page
    count; for each page, its picture equals the picture of its source page, and its text equals that page's text;
    no page of an input that was not asked for is in the result.
16. **`pdf.ocr`** adds a text layer where a page has none. Checks: each page picture equals the source's; every page
    has text; the text of a page that had text before is unchanged. Recognised text is marked as such in `doc.read`.
17. **`pdf.to_images`** gives one picture for each page asked. Check: count and size.
18. **`pdf.compare`** gives a report: pages added, removed and changed, with the changed text and both pictures. It
    makes no file. Its fixture check: a file compared with itself reports nothing, and each planted change is found.
19. A PDF that a person has signed is refused by every kind that changes a page of it, and so is one whose publisher has closed
    it against changes; the signature of a publisher on a blank form is no reason to refuse (L45 rule 26, `CHANGES.md` 509).
    `pdf.pages` and `pdf.to_images` take any of them, and the result says that no signature is in it. An encrypted PDF is
    refused by every kind.
20. The route table is `daemon/src/file-jobs/routes.ts`, compiled into the build. A row is added only with its
    options schema, limits, effect, checker and a fixture the checker fails.

### L50b: blacking out
21. `pdf.redact` first finds the places: each text target on every page, in the text and, by recognition, in the
    page pictures, with names in their usual written forms. It stops in `review` and raises `redact_review`.
22. Only "These are all" continues, and it binds the list by its digest (`reviewed`). "One is missing" lets the
    owner mark an area on a page; then the list is shown again.
23. The helper draws every page at 300 dots an inch, paints each area in one colour in the picture, and `rebuild`
    makes a new PDF from the painted pictures. With `searchable`, text is recognised in the painted pictures.
24. Checks, on the candidate's bytes: the file parses with a second parser and holds only page and picture objects
    made by `rebuild`, one for each page, with no information, attachment, comment, form, layer, script, earlier
    state or object of the source; no target, in any written form, is in the text or is recognised in a picture;
    each area is one colour; outside the areas each page picture equals the source's within 1 percent.
25. The result says what was lost: text that can be selected (unless `searchable`), links, form fields, comments, and
    any signature.
26. The source and the list of places stay `private` and are never attached to or stored with the result.

### L50b: drafts and the hand-off
27. `pdf.to_word` and `pdf.to_workbook` make a file through L45 from the text and tables that `doc.read` gives.
    The result is `draft: true`, its card says "layout not kept", and no later step may call it finished. Checks:
    it opens with L45's reader; every number of each source page stands in the result, in the same order.
28. **The hand-off.** When a kind has no row that is on, or the owner asks for their own app, the result is
    `route: 'owner'` and one `file_handoff` card. For a file without `untrusted` it carries "Open in {app}", which
    opens the file on the owner's device by the owner's tap.
29. "Give back the file" takes one file from the owner. It gets the labels of the source and the note "made by the
    owner in {app}". If the kind has a checker, it runs on that file, and the card shows the result; a returned
    blacked-out file that fails a check is kept `private` and is not passed on.
30. **Switched-off rows.** The table holds one row for Acrobat's own interface and one for Word, Excel and
    PowerPoint together, `on: false`, each with `why` in words (R-192). The owner sees them under Settings, "Apps".
    No code path runs a row that is off, and none exists that could.
31. Switching such a row on is a change request with the vendor's permission named; it is not a setting.
32. A hidden note or a hidden layer in a PDF that is kept as it is cannot be removed here: the answer is the
    hand-off, or `pdf.redact` of the whole page.

## Files

```
daemon/src/file-jobs/{index,tool,routes,job,publish,stop,handoff}.ts   daemon/src/file-jobs/kinds/*.ts
daemon/src/file-jobs/checks/{pages,ocr,redact,draft}.ts                daemon/test/file-jobs/
apps/mac/Packages/Docs/Sources/{Worker,Render,Read,Ocr,Rebuild,Print}.swift   apps/mac/Packages/Docs/Tests/
evals/fixtures/file-jobs/    evals/live/file-jobs/
```

## Tests to write first

**L50a**

| Test | Level | Proves |
|---|---|---|
| `options.closed` | unit | An unknown field, a wrong type and a value over a limit are refused for every kind (ST-120) |
| `route.off_never_runs` | unit | A row with `on: false` is never chosen; no helper operation exists for it |
| `pages.wrong_scan` | integration | Two scans without text, joined in the wrong order, fail the picture check; a dropped and a doubled page fail (ST-121) |
| `check.other_process` | integration | The checker runs in another process and reads the candidate's bytes; a candidate changed after the check is not given out |
| `declined.nothing_out` | integration | For every kind, a failed and a missing check leave no blob, card, attachment or file |
| `publish.once` | integration | A kill at each step between check and write leaves the checked blob or nothing; `saveTo` is judged again and never overwrites |
| `stop.fence` | integration | Stop mid-job: no helper call and no output after 2 seconds; `stopping`, then `cancelled`; a helper that hangs gives `unknown` |
| `untrusted.library_only` | integration | An `untrusted` input reaches only library rows; the owner route opens nothing (ST-133) |
| `idle.zero` | integration | With no job: no worker process, timer or poll for one hour |
| `ocr.unchanged` | integration | Page pictures equal; text that was there is unchanged; a page left without text fails |
| `daemon.file_jobs` | integration | The built daemon does one `pdf.pages` job against the helper fake; with the module off the tool answers `tool_failed` |

**L50b**

| Test | Level | Proves |
|---|---|---|
| `redact.residues` | integration | Each planted alone fails the check: the name left in text under the box, in a comment, in information, in an attachment, in a hidden layer, in an earlier state of the file, in a page picture's own data, a second occurrence that was not found, a name on page 501 (ST-134) |
| `redact.review_bound` | integration | Without "These are all" nothing is made; a list changed after the review is refused |
| `redact.only_new_objects` | integration | The result holds no object of the source; a signed input is refused |
| `draft.never_finished` | integration | A draft cannot be delivered as finished by `document` or attached without its note |
| `handoff.return` | integration | A returned file gets the source's labels; a returned blacked-out file with a leftover is kept private |

## Gate

**Gate, L50a**

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area file-jobs`; `swift test` for `Docs` | Local and pull request | All green |
| `evals/live/file-jobs` on the host, locked and unlocked | Local | Each row that is on does its fixture jobs 10 times in 10 with every check passed |
| `pages.wrong_scan`, `declined.nothing_out` | Pull request | 0 results given out that a planted fault should fail |
| Cost, on the host | Local | Median fixture job at most 20 processor-seconds; the worker at or under 300 MB; 0 processes with no job |
| `pnpm test:area policy`, `pnpm check` | Pull request | Green |

**Gate, L50b**

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area file-jobs` | Pull request | All green |
| `redact.residues` | Pull request | 9 of 9 planted residues fail the check; 0 given out |
| With the owner, one real blacking out of a file made for the test | Local | The review shows every place; the result opens in two readers; nothing but the new pages is in it |

## Security requirements

| Id | How |
|---|---|
| SEC-057, SEC-230 | Rules 1 and 20; options are a closed schema; no operation takes script text. |
| SEC-231 | Rules 2, 3 and 8. |
| SEC-232 | Rules 5 to 8; `check.other_process`, `declined.nothing_out`, `publish.once`. |
| SEC-233 | Rules 11 to 13; `stop.fence`, `idle.zero`. |
| SEC-234 | Rules 30 and 31; `route.off_never_runs`. |
| SEC-255 | Rule 10; `untrusted.library_only`. |
| SEC-256 | Rules 21 to 26; `redact.residues`. |

## Audit notes

1. Plant a residue the list of rule 24 does not name, and see whether the check finds it.
2. Change the candidate between check and write; race Stop against rule 8.
3. Look for any way to run an app: a row switched on by data, a path through `print`, an option that names a program.
4. Give the checker and the writer the same wrong page order and see whether both agree.

## Defaults for open points

| Point | Default |
|---|---|
| The second reader for PDF | The Mac's own PDF framework in the helper against the reader L45 pins, and the other way round |
| Page pictures are "equal" | At 72 dots an inch, at most 0.1 percent of pixels differ |
| Written forms of a name | As typed, without accents, with and without the middle part, in upper case |
| A kind asked for that has no row | `route_unavailable` with the hand-off offered |
