# L50. App jobs

| | |
|---|---|
| Phase | L50a: 4. L50b: 4. L50c: 5 |
| Size | L50a: L. L50b: M. L50c: S |
| Needs | L50a: E10, L08, L23, L30a, L45a. L50b: L45b, L50a. L50c: L29, L30b, L50b |
| Unblocks | L50a: L50b, L51a. L50b: L50c. L50c: nothing |
| Branch | `lane/L50a-app-jobs`, `lane/L50b-office-and-iwork`, `lane/L50c-screen-route` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

A bot can say "combine these PDFs", "turn this PDF into a Word file" or "recalculate this workbook", and the work is
done by the cheapest route that is proven: a library on the host, the app's own interface on the Mac where the owner
has it, or its window. Code picks the route and proves the result by reading the file back. The owner's Mac is left in
peace: nothing comes to the front, nothing of theirs is touched, and one click stops it.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L50a, the router, PDF by library, Acrobat by its interface | 4 | E10, L08, L23, L30a, L45a | 1 to 30 | all but those below | first table | "Gate, L50a" |
| L50b, Office, iWork, Preview and enrolled Shortcuts | 4 | L45b, L50a | 31 to 36 | `Recipes/{Word,Excel,PowerPoint,Pages,Numbers,Keynote,Preview,Shortcuts}`, their rows and fixtures | second table | "Gate, L50b" |
| L50c, the screen route | 5 | L29, L30b, L50b | 37 to 40 | `daemon/src/app-jobs/screen.ts`, its rows | third table | "Gate, L50c" |

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-013, R-016, R-020 (steps 1 to 7), R-022, R-023, R-026, R-066, R-101, R-103, R-190, R-191, R-192
- `03-decisions.md` D60; `02-architecture.md` sections 3.2 and 10 ("Apps")
- `04-security.md` SEC-020, SEC-024, SEC-031, SEC-057, SEC-059, SEC-060, SEC-061, SEC-107, SEC-230 to SEC-234,
  SEC-255; ST-120, ST-121, ST-133
- `07-contracts.md` sections 2 (`app_jobs`, `actions`, `leases`), 3 (`app_job.changed`), 4 (`GET /apps`,
  `GET /app-jobs`, `POST /app-jobs/{id}/run-now`, `/stop`), 6 (`app_job`), 7 (`Subject.app`, `Formats`, `DaemonModule`),
  8 (`apps`, `docs`, `files`), 9 (`app_busy`, `route_unavailable`), 11 (the rows on app jobs)
- `06-verification.md` sections 3 (the app-job rows), 4.1, 4.3, and journey S20
- "Interfaces" of L03 (`Effects.dispatch`, leases), L05 (`Tool`), L06 (`registerSubjectRule`, app grants), L08
  (helper channel, switches, `BlockedApps`), L23 (`files`), L30a (`NodeRegistry.helperFor`, `node.capabilities`); for
  L50c also L29 (`computer`, `MachineDirectory`)
- `spike-results/E10.md`: the route table it left and the capability table for a locked session

## In scope

- **L50a.** The tool `app_job`, the router and the route table, the job folder and its transfer to a node, the helper
  namespaces `docs` (PDFKit, Vision and `qpdf`) and `apps` (the recipe runner, with the Acrobat recipes), the quiet-use
  rules, read-back checks, the "Apps" screen with each app's home, the menu-bar sign and Stop.
- **L50b.** Recipes for Word, Excel, PowerPoint, Pages, Numbers, Keynote and Preview; Shortcuts the owner enrolled.
- **L50c.** The rows that send a job to the window, and the read-back after it.

## Out of scope

| Do not add | Owner |
|---|---|
| Reading and writing Word, Excel and PowerPoint files by library; spreadsheets as data; filling a PDF form and choosing pages by library (`doc.pdf`) | L45 (R-170), through the port `Formats`. The kinds `pdf.pages`, `pdf.combine`, `pdf.split`, `pdf.form_read` and `pdf.form_fill` have L45's code as their library row; this lane adds only the read-back and the Acrobat row |
| What L45 answers with `needs_app` (a change that moves cells, a value only the app can calculate) | Here: it becomes `excel.recalculate` or a job of L50b, and L45 reads the result back |
| Making a document from an idea, templates, versions | L51 |
| Clicking in a window, the agent cursor, app grants for the screen | L29 |
| Node pairing, trust and routing | L30a |
| A recipe written, changed or chosen by a model; an operation that takes script text | nobody (SEC-057) |
| Signing, certifying or accepting for the owner, on any route | nobody (R-193, rule 9) |
| A vendor's cloud interface | nobody at launch (R-190) |

## Interfaces

**Tool `app_job`** (deferred). Results carry `private`, the run's space, and `untrusted` when any input file is.

| Operation | Parameters | Result | Effect |
|---|---|---|---|
| `plan` | `JobArgs` | `{ route: Route; app?: string; machine?: Machine; wait?: WaitReason; check: string }` | read |
| `run` | `JobArgs` | `JobResult` | internal_write while every output stays in the run's workspace or the blob store; external_effect when `saveTo` is set, or the row is marked `disclosure` |
| `status`; `cancel` | `{ jobId }` | `JobResult`; `{ cancelled: true }` | read |

```ts
type JobKind =                                            // a closed list; a new kind is a change request
  | 'pdf.combine' | 'pdf.split' | 'pdf.pages' | 'pdf.ocr' | 'pdf.redact' | 'pdf.compress' | 'pdf.compare'
  | 'pdf.form_read' | 'pdf.form_fill' | 'pdf.form_prepare' | 'pdf.text_edit' | 'pdf.comments_read'
  | 'pdf.comments_add' | 'pdf.flatten' | 'pdf.to_word' | 'pdf.to_excel' | 'pdf.to_images' | 'pdf.sign_prepare'
  | 'pdf.sanitize' | 'office.to_pdf' | 'office.convert' | 'word.compare' | 'word.accept_changes'
  | 'word.merge_data' | 'excel.recalculate' | 'slides.to_images' | 'shortcut.run';
type FileRef = { blob: string } | { folderId: string; relPath: string };   // never an absolute path (R-066)
interface JobArgs { kind: JobKind; inputs: FileRef[]; options: Record<string, JsonValue>;   // typed for each kind
  saveTo?: { folderId: string; relPath: string }; deadlineMs?: number }
type Route = 'library' | 'script' | 'screen' | 'owner';
type WaitReason = 'owner_busy' | 'machine_asleep' | 'on_battery' | 'locked' | 'thermal' | 'needs_front';
interface JobResult { jobId: string /* apj_ */; state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'expired';
  route?: Route; app?: string; machine?: Machine; wait?: WaitReason;
  receipt?: 'read_back' | 'unverified'; outputs?: { blob: string; name: string; pages?: number }[];
  checks?: { name: string; ok: boolean; detail?: string }[]; code?: ErrorCode }
// daemon/src/app-jobs/routes.ts : compiled from E10's result and from each lane's fixtures; never edited at run time
interface RouteRow { kind: JobKind; route: Route; app?: string /* bundle id */; minVersion?: string; maxVersion?: string;
  rank: number; needs: ('unlocked' | 'front' | 'signed_in' | 'attended')[]; disclosure?: true; maxSeconds: number;
  check: string /* the name of the read-back function */ }
```

**Table `app_jobs`** (new). `id` (`apj_`), `run_id`, `bot`, `space`, `kind`, `route`, `app`, `machine`, `state`,
`wait`, `receipt`, `action_id`, `created_at`, `ended_at`, `deadline_at` are `metadata`; `args` and `outputs` are
`content`. A purge of an input removes the job's folder and its outputs.

**Helper operations** (typed in `proto/`; none takes script text).

| Operation | Parameters | Result | Slice |
|---|---|---|---|
| `docs.pdf` | `jobId`, `kind` (the library kinds), `options` | `outputs`, each a file in the job folder | a |
| `docs.render` | `jobId`, `file`, `pages`, `maxEdge` | page pictures in the job folder | a |
| `docs.read` | `jobId`, `file` | text for each page, fields, comments, document information | a |
| `apps.list` | none | `{ bundleId, name, version, running, front }[]` for the bundle ids of the table | a |
| `apps.state` | `bundleId` | `{ running, front, ownerWindows, botStarted, lastOwnerInputMs, power, thermal, locked }` | a |
| `apps.run` | `jobId`, `recipe`, `leaseId`, `content`, `payload`, `authority` | `outputs`, `dialog?` | a, b |
| `apps.cancel` | `jobId?` (absent cancels all) | `{ cancelled }` | a |
| `apps.put`, `apps.get` | `jobId`, `name`, `offset`, bytes of at most 3 MB | the job folder's input and output, in parts | a |

- **Recipes** are Swift types in the signed helper, one for each `RouteRow` of route `script`. A recipe builds its Apple
  events from typed arguments. For Acrobat the call text is the constant `xinuJob()`: the arguments are the file
  `job.json` in the job folder, which the trusted function reads.
- **The Acrobat script file** `xinu-jobs.js` is shipped in the helper and copied into Acrobat's own user script folder
  only by the owner's click on "Install" on the "Apps" screen, which shows the file. Its digest is checked before every
  job; a changed or missing file makes the script rows of Acrobat `route_unavailable`.
- **Policy items** (`thing_setting`, signed): `app:<bundleId>:home` holds a machine id; `app:<bundleId>:front` allows
  recipes that need the front; `shortcut:<name>` holds `{ machine, effect: 'file_only' | 'external' }`.
- **Subject.** A script or screen job has the subject `{kind: 'app', bundleId, nodeId}` and needs an app grant for
  `app_job` on that machine, or an approval of that one job. A library job has no app and needs none.
- **Module** (R-101): `app-jobs`, not core. Requires `effects` and `leases` (L03), `toolRegistry` (L05), `policy`
  (L06), the helper client (L08), `nodes` (L30a, optional) and `formats` (optional: without it the Office kinds have no
  library route). Its `work` ends jobs that a crash left: `running` becomes `failed` with `outcome_unknown`.
- **Screens.** "Apps", a `Surface` for both apps: each app, the Macs that report it, its home, its switch, its last
  jobs, and for Acrobat the script file and the date of the owner's reading of the terms.

## Behaviour

### L50a: routing
1. `plan` and `run` look only at `routes.ts`, `apps.list` of each machine as last reported, and `apps.state` of the
   home. No model text chooses a route, an app or a machine.
2. Rows are tried in order of `rank`. A row is usable when its app has a home whose version is in range, that machine
   is online, and every `needs` holds there. The first usable row wins. When a later row could run now and an earlier
   one must wait, the job waits for the earlier one only if that row is one of the four Acrobat-first kinds (R-190);
   otherwise the later row runs.
2a. **A file from outside.** When any input carries `untrusted`, only rows of the route `library` are usable, and
   rows whose machine is a bot's own computer (R-220 onward), where nothing of the owner is signed in and the network
   is the proxy's; the launch table has none of the second kind. No row of an app in the installation's account or
   on a Mac of the owner is tried, for any kind, and `pdf.form_fill` with a private value never runs in an app for
   such a file. The four Acrobat-first kinds do not wait for Acrobat here. If nothing is usable the route is
   `owner`: the card names the file and opens it for the owner, who may do the job by hand.
3. No usable row and no waiting row: `route_unavailable`, with the reason of each row, and the route `owner` raises a
   `notice` that names the file and the job.
4. `attended` holds when the owner's own message in this conversation, at most 30 minutes old, asked for the work.
   Rows of Word, Excel and PowerPoint carry it (R-192).
5. A row marked `disclosure` is a disclosure of R-023 and asks, naming what goes where. The launch table has none.

### L50a: the job
6. Every `run` is one action through `Effects.dispatch`. Its content names kind, route, app, machine, the digest of
   each input and `saveTo`. The helper of the acting machine checks the authority itself for a script job (R-016).
7. Inputs are copied into the job folder, `work/app-jobs/<jobId>/` in the helper's own container on the acting
   machine; for a node in parts through `apps.put`. At most 200 MB for a job.
8. A recipe opens only files of the job folder, saves only there, and closes only documents it opened. Before it opens
   anything it reads the app's list of open documents; afterwards it checks that every document that was open still
   is, unchanged in name and modified state.
9. An output is stored as a blob with the labels of its inputs. With `saveTo`, `files.write` puts it in the owner's
   folder under a name that does not exist yet; an existing name gets a number.
10. **Read back.** After the route ends, the check named in the row reads the output through `docs.read` or `Formats`,
    in a different process from the one that wrote it. The checks are listed below. All true: `read_back`. A check
    that could not run: `unverified`. A check that is false: `failed`, and the output is kept only for the owner to
    see.
11. Code never runs a job again by itself. After a timeout or a crash the job is `failed` with `outcome_unknown` if a
    `saveTo` write may have happened, and the owner is asked; otherwise it is `failed` and the bot may ask again.

| Kind | Read-back checks |
|---|---|
| `pdf.combine`, `pdf.split`, `pdf.pages` | Page count as asked; the text of each page equals that of its source page |
| `pdf.ocr` | Every page that had no text has some; the page pictures differ from the source by under 1 percent of pixels |
| `pdf.redact` | Each string or area is gone from the text of every page, from comments, fields, bookmarks and document information, and from the text of a re-saved copy; the pixels of each area are one colour |
| `pdf.compress` | Smaller; page count and text equal; page pictures within 2 percent |
| `pdf.form_fill`, `pdf.form_prepare` | Each field reads back the value given; each new field exists with its name, kind and page |
| `pdf.text_edit` | The text differs by exactly the replacement asked; every other page picture is equal |
| `pdf.to_word`, `pdf.to_excel`, `office.convert` | The result opens with `Formats`; at least 98 percent of the words, and every number, of the source are in it |
| `pdf.compare`, `word.compare` | A file compared with itself gives no change; each planted change of the fixture is found |
| `office.to_pdf`, `slides.to_images` | Page or slide count as the source reports; no page without content |
| `excel.recalculate` | Every formula cell holds a value; cells named in `options.expect` equal what a second evaluation gives |

### L50a: quiet use (R-191)
12. Before a script job the helper answers `apps.state`. The job waits with `owner_busy` while `front` is true, or
    `lastOwnerInputMs` is under 60,000 and `ownerWindows` is above zero.
13. A waiting job is looked at again every 30 seconds, by one timer that exists only while a job waits. It leaves the
    queue by running, by "Run now", by Stop or at its deadline: 30 minutes when attended, 24 hours otherwise.
14. The owner is told once when a job starts to wait: the app, the Mac and "Run now". "Run now" is an ordinary device
    request of the owner and counts as "allowed in front" for that job.
15. The helper starts an app with activation off and hidden, and never calls activate, never changes the Space, never
    posts a pointer or key event on this route. A row with `front` runs only after 5 idle minutes or "Run now".
16. While a job runs the menu-bar item shows the bot, the kind and the app, with Stop. If it cannot be shown, no job
    starts.
17. Stop, Escape twice, `system pause` and `apps.cancel` end the job within 2 seconds: the pending Apple event is
    abandoned, the recipe's documents are closed without saving, an app with `botStarted` is quit, the folder is
    removed. A job stopped after a `saveTo` write says so.
18. `machine_asleep`: the home is offline or asleep; nothing wakes it. `locked`: the capability table has no entry for
    this recipe in a locked session. `on_battery`: unattended on battery, or attended under 20 percent or in Low Power
    Mode. `thermal`: the system reports serious pressure.
19. A job that reports no progress for 20 seconds is stopped. If the session is unlocked, the helper reads the title
    of the app's front dialog and returns it as `dialog`, marked `untrusted`; it presses nothing.
20. One job at a time on a machine; a second waits. `maxSeconds` is 180 unless the row says more, 900 at most.
21. An app with `botStarted` is quit 60 seconds after its last job. An app the owner started is never quit.
22. No job runs for an app on one Mac while `apps.list` of another Mac reports that app in front (R-192).

### L50a: Acrobat and the library
23. The library rows: combine, split, pages, OCR (Vision, written by PDFKit), compress, compare (text and pictures),
    form read and fill, comments read and add, flatten, to images, and the empty place to sign. They run in the
    host's helper, locked or not. `pdf.to_word` and `pdf.to_excel` also have a library row, through `Formats`: text,
    headings and tables without the page's layout. It is used only when Acrobat has no home, and its result carries
    the check `plain_layout` so that the card says so.
24. Acrobat's script rows: to Word, to Excel, redact, form prepare, and as second rows combine, pages, form fill,
    comments and flatten. They exist for the Acrobat versions E10 passed, and a newer version is tried on the fixtures
    by `pnpm app-jobs:probe` on the owner's go before its rows count.
25. Redaction by library exists only if E10 found one with a licence the project may ship that passes every check of
    the table. Otherwise `pdf.redact` has the Acrobat row alone, and without Acrobat it is `route_unavailable`.
26. `pdf.sanitize` and `pdf.text_edit` have no library and no script row at launch; L50c gives them the screen.
27. `pdf.sign_prepare` adds an empty signature field or leaves the form as it is, and nothing else. No kind signs.
27a. **The installation's own account (R-192).** On the host every app runs inside the installation's standard
    account. An administrator installs and updates it for the whole Mac; `apps.list` reports an app that this
    account cannot start as `unavailable`. The owner signs in to Acrobat, and to Office if wanted, inside that
    account, in the vendor's own window, by hand, once; that sign-in is one activation of the owner's plan. No
    recipe opens an account, sign-in, licence or purchase window, and the helper holds no vendor password. The
    account must be logged in for a script row to be usable; before that the row answers `locked`. The Automation
    permission and Acrobat's script file are that account's. Rules 12 to 14 apply only on a Mac where the owner
    works, which the host's account never is.
28. Acrobat's rows need `signed_in`. A sign-in window of Acrobat is a dialog of rule 19; the owner gets one notice.
29. Before the first Acrobat script job the "Apps" screen must hold the date of the owner's reading of Adobe's terms.
    "Set up Acrobat" on that screen lists the four steps of R-192 for the Mac chosen as its home, each with a check
    that code makes: installed, signed in (a probe job on a fixture file answers), the script file with its digest,
    and the Automation permission. An app also carries the mark `windowNotShown`, on for Acrobat at the start
    (R-192); `apps.list` reports it, and a source that shows that Mac's screen leaves the app's windows out.
30. Audit entries hold job id, kind, route, app, machine, receipt and reason code, and no file name or text.

### L50b: Office, iWork, Preview, Shortcuts
31. Word, Excel and PowerPoint rows: to PDF, convert, compare, accept changes, data merge, recalculate, slides to
    images. Each carries `attended`. Their job folder is the place E10 found to need no file-access prompt.
32. Pages, Numbers and Keynote rows: open and export, both ways, and slides to images. Preview has no row: the library
    does what it can do.
33. A macro is never run: no recipe calls a "run macro" command, and a file with macros is opened with them off.
34. `shortcut.run` runs a Shortcut by name on the Mac where it was enrolled, with at most one input file and the
    output as a file. It is an external effect, unless the owner enrolled it as `file_only`.
35. A Shortcut that was renamed or is missing is `route_unavailable`. Its content cannot be checked, and the sheet
    that enrols it says so.
36. Link updates, add-in prompts and "repair" offers of a file are dialogs of rule 19.

### L50c: the screen route
37. A row of route `screen` returns `route: 'screen'` with app and machine. The bot then works with `computer`, under
    every rule of L29; the job holds the desktop lease.
38. The job's files are opened from its folder, and only that window is observed and acted on.
39. A save in a dialog is a commit of L29 only when it leaves the job folder; inside it, it is an edit.
40. When the bot reports the job done, rule 10 reads the result back. `unverified` is the answer when no output file
    appeared.

## Files

```
apps/mac/Packages/Docs/        (PdfJobs, Render, Read; tests)
apps/mac/Packages/AppJobs/     (RecipeRunner, QuietUse, JobFolder, MenuSign, Recipes/Acrobat, Resources/xinu-jobs.js)
apps/shared/Packages/XinuFeatures/Sources/Apps/
daemon/src/app-jobs/{tool,router,routes,job,checks,transfer}.ts     L50c: screen.ts
daemon/test/app-jobs/   daemon/test/fixtures/documents/   evals/live/app-jobs/
```

## Tests to write first

**L50a**

| Test | Level | Proves |
|---|---|---|
| `route.table` | unit | Every combination of home, version, online, locked, power, front and attended gives the row rules 1 to 5 state; no input text changes the choice |
| `route.acrobat_first` | unit | The four kinds wait for Acrobat; every other kind takes the row that can run now |
| `recipe.no_script_text` | unit, Swift | No helper operation has a parameter that reaches Apple event source or `do script` text; a canary in every string argument appears in no event's script field (ST-120) |
| `job.copies` | integration (Mac) | With a fixture document open and edited in the app, 20 jobs leave it open, unsaved and unchanged; no file outside the job folder is opened |
| `untrusted.library_only` | integration | For every kind, an input marked `untrusted` reaches no recipe on any machine: the plan is `library`, or `owner` with the reason; a form fill with a private value in an app is refused; the same file without the label takes the app's row (ST-133) |
| `job.read_back` | integration | For each kind a correct output passes, and an output with one planted fault (a page missing, a string left under a black box, a wrong field) fails or is `unverified` (ST-121) |
| `quiet.front`, `quiet.wait` | integration (Mac) | 50 jobs with another app in front: the front app and the pointer never change, no window of the job's app is on screen; a job waits while the app is in front and runs on "Run now" |
| `quiet.stop` | integration (Mac) | Stop during each recipe: ended within 2 seconds, no document of the owner closed, a bot-started app quit, the folder gone |
| `job.crash_points` | integration | Kill helper and daemon at each step 100 times: no second run, at most one `saveTo` write, the state told truly |
| `home.one` | integration | A job never runs on a Mac that is not the app's home; an offline home never falls to another Mac |
| `policy_rows` | unit | `app_job.run` with no grant asks; a library job in the workspace does not; `saveTo` is an external effect; a tainted input needs `coversTainted` |
| `idle.zero` | integration | With no job queued: no timer, no process of the lane, no call to any helper |
| `daemon.app_jobs` | integration | The built daemon runs a library job through the fake helper; with the module off the tool answers `tool_failed` |

**L50b**

| Test | Level | Proves |
|---|---|---|
| `office.attended` | unit | An Office row is not usable for an automation or after 30 minutes |
| `office.no_macro` | integration (Mac) | A fixture with a macro that writes a marker file: the marker never appears |
| `shortcut.enrolled_only` | integration | A name that was not enrolled, on another Mac, or renamed since, does not run; a run asks unless `file_only` |

**L50c**

| Test | Level | Proves |
|---|---|---|
| `screen.read_back` | integration (Mac) | A screen job that the bot reports done with no output is `unverified`; with a correct one `read_back` |
| `screen.inside_folder` | integration (Mac) | A save outside the job folder is a commit that asks; inside it is not |

## Gate

**Gate, L50a**

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area app-jobs`; `swift test` for `Docs` and `AppJobs` in `mac.yml` | Local and pull request | All green; Mac tests that need an installed app are listed as manual |
| `evals/live/app-jobs`, each row 10 times on fixtures, on the host and on the owner's Mac | Local, with the owner's go | 10 of 10 with `read_back` for every row in the table; a row that misses is removed, not excused |
| `quiet.front`, `quiet.stop`, `job.copies` on the owner's Mac | Local | 0 changes of the front app in 50 jobs; stop within 2 seconds; 0 owner documents touched |
| Fixture jobs, measured | Local | Median at or under 20 processor-seconds and 30 seconds; the helper's worker at or under 300 MB |
| One idle hour on both Macs | Local | 0 processes, timers and helper calls of this lane; the helper at or under 60 MB |
| `pnpm test:area policy`, `pnpm test:area recovery` | Pull request | Green with the new rows |

**Gate, L50b:** the same commands and the same marks for its rows, and `office.no_macro` with 0 markers.

**Gate, L50c:** `screen.read_back` and `screen.inside_folder` green; L29's own gate still passes.

## Security requirements

| Id | How |
|---|---|
| SEC-020, SEC-024 | One validated tool; results labelled from the inputs. |
| SEC-057, SEC-060, SEC-230 | Rules 1, 6 and 34; recipes are fixed code and arguments are data; `recipe.no_script_text`. |
| SEC-059, SEC-061 | `docs` and `apps` are namespaces with one switch each; the Automation prompt for an app appears only on the guide's row (L53). |
| SEC-231 | Rules 7 to 9; `job.copies`. |
| SEC-255 | Rule 2a; `untrusted.library_only`. |
| SEC-232 | Rule 10 and the table; `job.read_back`. |
| SEC-233 | Rules 12 to 22; the `quiet.*` tests. |
| SEC-234 | Rules 22, 29 and 31; `home.one`, `office.attended`. |
| SEC-107 | Rule 11; `job.crash_points`. |

## Audit notes

1. Look for any string from a model that ends in Apple event source, in `do script` text or in a shell.
2. Make the read-back lie: a redaction that draws a box, an OCR layer with other words, a conversion that drops a
   table. Each must fail.
3. Open the same file in the app as the owner would, then run every recipe on it.
4. Race Stop against a save into the owner's folder.
5. Give two Macs the same app and take one offline in the middle of a job.

## Defaults for open points

| Point | Default |
|---|---|
| An app found on two Macs with no home set | No script or screen route until the owner picks one |
| Fonts a conversion needs and the Mac lacks | The job ends `unverified` with the font named |
| Password-protected input | `route_unavailable`; the owner opens it. No kind takes a document password |
| Pages a job may read back | All, up to 500; beyond that the receipt is `unverified` |
| Job folders | Removed when the job ends; a failed job's folder after 24 hours |
