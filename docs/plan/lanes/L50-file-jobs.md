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
| L50a, the job frame and a checked new PDF | 3 | E10, L08, L45b | 1 to 20, 33, 34 | all but those below | first table | "Gate, L50a" |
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

## What is there already

Read on `build/next` after the vault was merged (L80a). Where the plan and the code differ, the code is the fact.

| Fact | Where | What follows |
|---|---|---|
| Nothing of file jobs is built. E10 is open and has no result file; L45a and L45b are not merged (E20 is done) | `PROGRESS.md`, `spike-results/` | L50a opens when E10 is `done` and L45b is merged. The tool `file_job`, the table `file_jobs` and the helper's `docs.*` are added to the schema by this lane |
| A tool call lasts 60 seconds unless its operation says otherwise, and a tool writes the progress line itself | `daemon/src/tools/registry.ts` (`TOOL_MS`), `types.ts` (`Operation.timeoutMs`, `ToolContext.progress`) | Rule 33: `start` and `status` hold their answer in code, so no model request is spent on asking whether a job has ended |
| What cannot be done says so by itself, with the lane that brings it or the one thing the owner has to do | `daemon/src/tools/types.ts` (`ToolResult.notYet`, `Unsupported`) | Rule 34: a kind of L50b, a row that is off and a row that needs the host unlocked are rows of `notYet`. Rule 1 chooses the row; it writes no text |
| The `file` card and the way a blob becomes an attachment of the answer | `proto/schema/cards.json` (`FileCard`), `daemon/src/tools/files/attachments.ts` | The result of a job is shown with what is built. `redact_review` and `file_handoff` are the two cards L50b adds |
| The ports `workspace`, `folders` and `pathGuard`, and a write judged by its place | `daemon/src/tools/core-tools.ts` | `save` goes through them; this lane resolves no path |

## What only the owner can give

| What | When | Without it |
|---|---|---|
| L50a: nothing. The files are fixtures, and a job is a sentence with a file | | |
| L50b: "These are all" or "One is missing" on the review of a blacking out | Each time, before anything is made | Nothing is made |
| L50b: one file made for the test, blacked out with him at the gate | Once | The gate stays open |
| Nothing else. No kind, route, page size or tool is chosen by him | | |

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
| `start` | `JobArgs` | `JobResult` when the job ended within 50 seconds, else `{ jobId, state }` (rule 33) | internal_write: the result is a blob |
| `status` | `{ jobId }` | `JobResult`, held as rule 33 says | read |
| `cancel` | `{ jobId }`, a job of this conversation | `JobResult` | internal_write |
| `save` | `{ jobId, to, output? }` | What a write of a document answers (L45b) | by zone, judged when it happens |

```ts
type JobKind = 'pdf.pages' | 'pdf.ocr' | 'pdf.to_images' | 'pdf.compare'          // L50a
  | 'pdf.redact' | 'pdf.to_word' | 'pdf.to_workbook';                              // L50b. A new kind is a change request
type FileRef = { path: string };      // as in `doc`: a place in an open folder or the workspace, or the digest of an attachment
type JobOptions =                                                                  // closed: an unknown field is refused
  | { kind: 'pdf.pages'; take: { input: number; pages: string; rotate?: 0 | 90 | 180 | 270 }[];     // in this order
      signed?: 'take_out' | 'blank' }                                              // the word of the owner (R-548)
  | { kind: 'pdf.ocr'; languages?: string[] }
  | { kind: 'pdf.to_images'; pages: string; maxEdge: number }
  | { kind: 'pdf.compare' }                                                        // two inputs; the result is a report
  | { kind: 'pdf.redact'; targets: ({ text: string } | { page: number; rect: [number, number, number, number] })[];
      searchable: boolean; reviewed?: string }                                     // reviewed: digest of the places the owner confirmed
  | { kind: 'pdf.to_word' } | { kind: 'pdf.to_workbook' };
interface JobArgs { inputs: FileRef[]; options: JobOptions; app?: 'acrobat' | 'office' }
interface JobResult { jobId: string /* fjb_ */;
  state: 'queued' | 'running' | 'review' | 'stopping' | 'done' | 'declined' | 'failed' | 'cancelled' | 'unknown';
  route: 'library' | 'owner'; draft: boolean;
  outputs?: { blob: string; name: string; pages?: number; sha256: string;
    leadsOut?: string[] }[];                                                       // only when every check passed
  checks: { name: string; ok: boolean | null; detail?: string }[];                // null: could not run
  report?: JsonObject; notes?: string[]; code?: ErrorCode; why?: string }
interface RouteRow { kind: JobKind; route: 'library' | 'app'; app?: string; on: boolean; why?: string;
  versions: string[]; states: ('unlocked' | 'locked')[] /* 'locked' only for a kind that E10 names */; maxSeconds: number; maxPages: number; check: string }
```

**Helper operations** (typed in `proto/`; none takes script text; all run in a worker without network).

| Operation | Does |
|---|---|
| `docs.start` (`jobId`, `step`, `op`, `files`, and what the step needs) | Starts `render`, `read`, `ocr` or `print` on files of the job's folder and answers at once. The new folder `step` in there gets what it makes. `rebuild` comes with L50b |
| `docs.status` (`jobId`) | Of the newest step: `running` with pages done, `done`, `failed` with a code, or `gone`; kept for 24 hours |
| `docs.cancel` (`jobId`) | Ends the worker; answers when it has ended |

`render` draws pages as pictures; `read` gives the text of each page, fields and comments; `ocr` gives the lines in a
picture with their corners, and the daemon writes them behind the page; `print` makes a PDF from an HTML file with every
load refused (used by L51). Each step is one process of `xinu-docs` in a sandbox (`CHANGES.md` 991).

**Table `file_jobs`.** `args`, `checks`, `outputs` and `fault` are `content`; the rest is `metadata`: `id` (`fjb_`),
conversation, run, bot, space, kind, route, state, `draft`, whether the giving out has begun, the times, the labels. A row
goes with the messages of its run. The event `filejob.changed` holds the id and the state.

**On disk:** `work/file-jobs/<jobId>/` in the data folder, mode 0700, removed when the job ends; `content`.

**Cards.** `redact_review`: each place found, on its page picture; "These are all", "One is missing". `file_handoff`:
the file, what is wanted, "Open in {app}", "Give back the file".

**Module** (R-101): `file-jobs`, not core. Requires `effects` (L03), `toolRegistry` (L05), `policy` (L06),
`workspace` and `folders` (L07), the helper client (L08) and `documents` (L45). Its `work` marks jobs that a crash
left: what was cut off begins anew (rule 22a), and the folders of the others go.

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
   card, no attachment, nothing to `save`.
8. **Giving out.** The digest of the bytes is taken before the check; those very bytes become a blob with the labels of
   the inputs. `save` is judged when it happens (R-103) and writes the same bytes under a name that does not exist yet,
   through the journal of the documents. A crash in between leaves the blob and no half file.
9. The card of a `save` names the kind, the inputs in order, the checks that passed and the place.
10. **An input with `untrusted`** is read only by the library rows. `route: 'owner'` for it makes a card that names
    the file; nothing opens it.
11. **Stop** (`cancel`, the run's Stop, the system's pause): within 2 seconds no further helper call is made and
    nothing is given out. The state is `stopping` until `docs.cancel` has answered, then `cancelled`. If the helper
    does not answer in 30 seconds the state is `unknown` and the owner is told once.
12. A job that a crash has cut off begins anew by rule 22a, also when rule 8 had begun: its files and their cards are
    written together with its end, so nothing is there twice. A file that the owner gave back is `unknown` if rule 8 may
    have begun, and otherwise it waits to be looked at again.
13. With no job queued or running: no worker, no timer, no poll.
14. Audit entries hold job id, kind, route, state and the names of failed checks, and no file name or text.

33. **No request is spent on waiting.** `start` holds its answer until the job has ended or 50 seconds have passed,
    so a job of the usual size is one tool call and its result. `status` of a job that still runs holds up to ten
    minutes: the engine ends a run at the fourth call in a row that is the same as the one before (L03 rule 6), and
    three of them last for the longest job and one before it. A job of 180 seconds costs two tool calls, and one of
    900 at most three. While it holds, code writes the progress line from the helper's count ("page 12 of 40"). Rule 13
    stands: with no job there is nothing that waits.
34. **What cannot be done here says why** (R-339). A kind of L50b asked for in L50a answers the `notYet` row
    `not_built` with lane `L50b`; a row that is off answers `not_allowed` with its `why`; a row that needs the host
    unlocked, asked while it is locked, answers `needs_you` with that one thing. None of them starts a job, makes a
    row in `file_jobs` or reaches the helper.

### L50a: the first kinds
15. **`pdf.pages`** takes pages of one or more files in the order given, through L45's page code. Checks: the page
    count; for each page, its picture equals the picture of its source page, and its text equals that page's text;
    no page of an input that was not asked for is in the result. Where a signature of a person went (R-548), the checker
    names the place, and that place alone may look otherwise.
16. **`pdf.ocr`** adds a text layer where a page has none, behind the bytes of the file, which all stay. Checks: each
    page picture equals the source's; each page has the words that were found on it, and one on which none were found is
    named; the text of a page that had text before is unchanged; nothing but words was added. Recognised text is marked as such in `doc.read`.
    What the file starts by itself when it is opened stays in it too: the result tells it as `leadsOut`, and to save such a file asks the owner (`CHANGES.md` 964).
17. **`pdf.to_images`** gives one picture for each page asked, at most 20. Check: count and size.
18. **`pdf.compare`** gives a report: pages added, removed and changed, with the changed text and both pictures. It
    makes no file. It tells of the first 40 changed pages and shows four of them. Its fixture check: a file compared with itself reports nothing, and each planted change is found.
19. A PDF that a person has signed is changed only when the owner orders it for exactly that file, and then in a copy
    from which the signature and its day are taken out; what the answer says and what is refused without the order is
    L45 rule 26 (R-548, `CHANGES.md` 696). The signature of a publisher on a blank form is no reason to refuse.
    `pdf.pages` and `pdf.to_images` take any of them, and the result says that no signature is in it. An encrypted PDF
    is refused by every kind.
20. The route table is `daemon/src/file-jobs/routes.ts`, compiled into the build. A row is added only with its
    options schema, limits, effect, checker and a fixture the checker fails.

### L50b: blacking out
21. `pdf.redact` first finds the places: each text target on every page, in the text and, by recognition, in the
    page pictures, with names in their usual written forms. It stops in `review` and raises `redact_review`.
22. Only "These are all" continues, and it binds the list by its digest (`reviewed`). "One is missing" lets the
    owner mark an area on a page, and a tap on a marked place takes it off when it was marked wrongly; then the list is shown
    again. What was taken off is not looked for in the new file.
22a. **A job goes to its own end (R-707).** When its run ends, or the daemon begins anew, it goes on, and what was cut off
    is made from the start, at most three times. Its file or its question is shown in the conversation with a notice
    (`file_job_ready`, `file_job_ended`), which says what is missing where there is no file. Only the owner's Stop ends it.
    While the Mac is locked, a kind that is not measured there waits and begins by itself; a yes of the owner has no end.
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
    PowerPoint together, `on: false`, each with `why` in words (R-192). The owner sees them under Settings, "Apps", and a bot that is asked for one of them says the row's `why` in one sentence, by code, and offers the hand-off of rule 28.
    No code path runs a row that is off, and none exists that could.
31. Switching such a row on is a change request with the vendor's permission named; it is not a setting.
32. A hidden note or a hidden layer in a PDF that is kept as it is cannot be removed here: the answer is the
    hand-off, or `pdf.redact` of the whole page.

## Files

```
daemon/src/file-jobs/{module,tool,options,routes,job,docs,picture,folder,rows,purge,handoff}.ts
daemon/src/file-jobs/kinds/*.ts   daemon/src/file-jobs/checks/*.ts   daemon/test/file-jobs/
apps/mac/Packages/Docs/Sources/{Ask,Desk,Work}/   apps/mac/Packages/Docs/{Tool,Tests}/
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
| `publish.once` | integration | A kill at each step between check and write leaves the checked blob or nothing; `save` is judged when it happens and never overwrites |
| `stop.fence` | integration | Stop mid-job: no helper call and no output after 2 seconds; `stopping`, then `cancelled`; a helper that hangs gives `unknown` |
| `untrusted.library_only` | integration | An `untrusted` input reaches only library rows; the owner route opens nothing (ST-133) |
| `idle.zero` | integration | With no job: no worker process, timer or poll for one hour |
| `ocr.unchanged` | integration | Page pictures equal; text that was there is unchanged; a page left without text fails |
| `job.no_polling`, `job.says_why` | integration | Rule 33: a job of 20 seconds is one tool call; one of 120 seconds at most three; the progress line moves without a model request; the count of model requests of the run is the same as with a job that ends at once, plus two at most. Rule 34: each of the three rows, no job row and no helper call |
| `daemon.file_jobs` | whole daemon | The daemon as `modules.ts` starts it, with this module and the helper fake. He attaches two files and writes "take pages 3 to 9 of both, in one file": one `file` card with the new file, whose pages equal the sources'. The same with a fake that drops a page: the plain statement, the failed check by name, and no file, card or attachment. With the module off the tool answers `tool_failed` |

**L50b**

| Test | Level | Proves |
|---|---|---|
| `redact.residues` | integration | Each planted alone fails the check: the name left in text under the box, in a comment, in information, in an attachment, in a hidden layer, in an earlier state of the file, in a page picture's own data, a second occurrence that was not found, a name on page 501 (ST-134) |
| `redact.review_bound` | integration | Without "These are all" nothing is made; a list changed after the review is refused |
| `redact.only_new_objects` | integration | The result holds no object of the source; a signed input is refused |
| `draft.never_finished` | integration | A draft cannot be delivered as finished by `document` or attached without its note |
| `handoff.return` | integration | A returned file gets the source's labels; a returned blacked-out file with a leftover is kept private |
| `apps.said` | integration | Rule 30: "can you do it in Acrobat?" is answered with the `why` of the row that is off, by code and in one sentence, and the hand-off card follows; no code path ran the row |
| `daemon.blackout` | whole daemon | The daemon as `modules.ts` starts it, with this module and the helper fake. He attaches a PDF and writes "black out the account number"; the review card lists each place and nothing is made; "One is missing" takes one more area; "These are all" makes the file, and it is a `file` card with what was lost; the source and the list stay `private` and are attached to nothing; the number is in no stored row of the result, in no request to the fake provider after the review, and in no picture of the result |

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
