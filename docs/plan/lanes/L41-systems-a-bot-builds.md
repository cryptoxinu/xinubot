# L41. Systems a bot builds, their pages and small apps

| | |
|---|---|
| Phase | L41a: 3. L41b: 3 (R-427) |
| Size | L41a: L. L41b: S |
| Needs | L41a: L07, L11, L16, L19a, L24, L42c, L87. L41b: L41a, L90b |
| Unblocks | L41a: L43b, L89c |
| Branch | `lane/L41a-systems`, `lane/L41b-pages` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner asks for stock research, for a watch on what the household spends or for a running log, and the bot builds
a working system: code with tests, its own data, steps that run on a schedule, a report, alerts, and a page or a
small app in the iPhone and Mac apps. The system is code. It runs with no model call unless one step is marked as a
judgement, it sleeps between its runs, and it stays inside what the owner signed. The owner can see its health, stop
it, roll it back and remove it.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L41a, systems | 3 | L07, L11, L16, L19a, L24, L42c, L87 | 1 to 36, 44 to 49, 51 to 60 | first list | first table | "Gate, L41a" |
| L41b, pages and small apps | 3 | L41a, L90b | 37 to 43, 50 | second list | second table | "Gate, L41b" |

Until L41b is merged a system shows itself through cards: text, a table, a file. From L90a those cards are drawn by
the kit of `08-rulings.md`, section 27, and L41b adds no drawing of its own: a system's page is a view of that kit.

## What is there already

Read on `build/next` and on the branches of the lanes in work. A builder checks each line before relying on it.

| Fact | Where | What it means here |
|---|---|---|
| The command sandbox and its runner, with no network | `daemon/src/tools/shell/` (`SandboxRunner`, `MacSandbox`), L07, merged | A step runs in it. This lane adds a profile and no second sandbox |
| The guarded way out and the record of an address the thread was given | `daemon/src/web/egress/` (`dialer.ts`, `proxy.ts`), `daemon/src/web/address-record.ts`, L16, merged | Rule 18 makes every request through it; "given to the thread unchanged" is `AddressRecord` |
| The free list: what a bot may do without asking, the test of a free job and the count of 20 free things a day for a bot | `daemon/src/policy/free-list.ts`, L42a, merged; L19's rules 60 and 61 | Rule 5 uses that test and writes no second one. A system a bot made by itself counts among the 20 |
| The format of a view and its check | `daemon/src/views/` (`check.ts`, `sums.ts`, `charts.ts`), L90a part 1, merged | A result's table, a page and the first card of rule 51 are views that this check passes |
| Mandates: the names only, tables and routes | the branch of L42c | `Mandates.bind` and `onStop` are not there yet. A free system and one under full access can be built and gated before them |
| No scheduler, no trackers | L19a and L24 are not merged | This lane cannot open before them. Until L24, `rows` and `reads.trackers` answer `not_built` |
| Work in legs | L87, not built; the engine holds `runs.leg` | A build that takes more than 50 steps needs it (rule 1) |
| No `daemon/src/systems/`, no `toolchains/` | `build/next` | All of this lane is still to build |

## The owner's two sentences, step by step

**"Be my stock picker"** (R-504).

| Moment | What he sees | Carried by |
|---|---|---|
| The sentence | No question. One line of what was assumed | Rule 51 |
| The same run | One card: "Why these", each figure with its source and time, the paper line | Rules 2, 30, 51; the kit |
| "Keep", or "every morning" | The system is in force with nothing to sign; its first runs are shown | Rules 5, 33, 52 |
| Each market morning | The kept page, fresh, "as of", the book beside the index; no model request | Rules 26 to 28, 53; L41b, L90b |
| A stop is crossed | One push | Rule 34's `watch`; R-437 |
| "Screen the whole market" | One line: what it takes. Then one sheet and one field for the key | Rules 3, 5, 19, 54; L42c |
| "What do I hold?" in the picks | His own rows, where they exist | R-507; L43a |
| "Buy it for real" | Not here: the money sheet after 14 paper days | L43b |

**"Pull this data every morning and tell me only when something matters"** (R-505).

| Moment | What he sees | Carried by |
|---|---|---|
| The sentence, with an address, a file, a mail or a service | Nothing to sign for the first three under full access; one sheet and one field for a key for the fourth | Rules 5, 55, 56 |
| The same run | Today's pull as a table, and one sentence: when he will be told | Rules 2, 33, 57 |
| A morning on which nothing matters | Nothing. The row of the system says "Ran 06:30, nothing to tell" | Rules 58, 31 |
| A morning on which something does | A section of the morning card, with "Told you because: ..." and "That did not matter" | Rules 15, 57, 59 |
| The source changes its format | One line in the morning card; at the third failure one repair or one notice | Rules 31, 32, 45 |
| "Also tell me when ..." | A new version with no question | Rules 6, 57 |
| "What was it last Tuesday?" | An answer from the rows that were kept | Rule 60; L24 |

## Read first

- `08-rulings.md` R-280 to R-284 (this lane); R-504, R-505, R-507 and R-506, point 5; R-335 to R-337 (the one path, the base kit, a request that asks,
  `expects`, feeds); R-153 to R-157 and R-163 (what is free, the mandate, full access);
  R-165 to R-168 (jobs); R-067 (untrusted code); R-270 (what a bot makes loads nothing from outside)
- `03-decisions.md` D24, D31, D45, D47; `04-security.md` SEC-197 to SEC-199, SEC-077, SEC-083, SEC-084, SEC-192,
  SEC-296; ST-90 to ST-92; accepted risk 25
- `07-contracts.md` section 13.4 (the names this lane adds), sections 5, 6 and 12
- `06-verification.md` section 4.15 and the row S14 of section 5; `01-product.md` scenario S14
- "Interfaces" of L07 (`SandboxRunner`, `Workspace`, `Folders`), L11 (`home/`, commits), L16 (`fetchPage`,
  `AddressRecord`, `GuardedDialer`), L19a (`registerJob`, `Automations`, `JobOutput`, rule 59), L24 (`writeRecord`,
  the object key), L42 (`Mandates.bind`, `onStop`, the free test, `EffectFacts`), L03 (storage quotas), L12
  (`PurgePlace`), L34 (what a backup holds); for L41b: L90a and L90b (`View`, `checkView`, `registerViewSource`,
  the package `XinuKit`), and `08-rulings.md` R-401 to R-406 and R-411 to R-416

## In scope

- **L41a.** The system folder and its manifest. Versions with tests. Python and its packages, resolved, pinned and
  sandboxed. The runner of a step, as a job of the scheduler. Input files in, one result out. Requests through the
  daemon. Tracker rows in and out. The paper book. Health, repair, rollback, pause, remove. Space, purge, backup,
  restore. The tool `system` and the routes. Three worked examples as fixtures.
- **L41b.** A system's pages as views of the kit, the source `system`, forms and buttons that run a step, the
  pictures a step draws, the screen "Systems".

## Out of scope

| Do not add | Owner |
|---|---|
| A life cycle beside the scheduler's: occurrences, waits, holds, missed runs, retries, delivery, budgets | L19a. A step is one of its jobs |
| A process that stays up, a socket in a step, a key in a step | nobody (R-168, R-282) |
| A page as HTML, a web view, script from a bot, any load from outside | nobody (R-270). The one free page is L90c's and is no page of a system (R-421) |
| Blocks, charts, layouts, states or a parity test of its own | L90. This lane draws nothing |
| Real orders, a purchase | L43. This lane hands over `orders` and records paper days |
| Code from a file of untrusted origin, a cloned repository, a package that must be built | L31; until then `unsupported` |
| A system that sends to other people | L13b's outbound path, through a judgement step with tools, under a term |
| A stronger coding loop than the native one | L32, on demand: a system whose build fails twice on the native loop is the task that opens it (R-126) |

## Interfaces

**In `home/`** (content, versioned by git): `bots/<bot>/systems/<slug>/` holds `system.json`, `src/`, `tests/`,
`pyproject.toml` and `packages.json` (every wheel: name, version, file name, SHA-256, upload time). The digest of a
version is SHA-256 over the canonical manifest, the trees of `src/` and `tests/`, and `packages.json`.

**In the data folder:** `systems/<bot>/<slug>/` with `store/` (what the steps can build again), `keep/` (what they
cannot: entries the owner typed, the step's state; at most 50 MB; in the backup), `out/` (the last result with its
files and pages) and `runs/<occurrence>/` (scratch). Only a step of that system writes there, and no tool does.
`toolchains/` holds the pinned resolver, Python and `env/<packages digest>/`, read-only for every step.

```ts
interface System {                                       // system.json; unknown fields are refused
  name: string; slug: string; space: string; purpose: string;            // purpose at most 200 characters
  runtime: { language: 'python' | 'js' | 'sh'; packages?: string };      // packages: the digest of packages.json
  steps: Step[];                                         // 1 to 12
  inputs: string[];                                      // whole addresses the daemon fetches; at most 20
  uses: Use[];                                           // requests the code works out; only under a sheet; at most 16
  feeds?: string[];                                      // names a job may deliver into (rule 47); at most 4
  reads: { trackers: string[]; folders: string[] };      // of its space
  writes: { trackers: string[] };                        // never on the free path
  diskMb: number;                                        // 500 by default, 5,000 at most
  book?: { currency: string; startCash: number; costBps: number; perOrder: number; perDay: number; loss: number;
    instruments: string[]; against?: string };           // against: the instrument the book is measured with (rule 53)
  pages: string[];                                       // L41b, at most 8
  provenance: 'bot' | 'user' | 'template' | 'imported' }
interface Use { name: string; origin: string;            // exact https origin
  operation: { method: 'GET'; pathPrefix: string }       // a read
    | { method: 'POST'; path: string; kind: 'query' };   // one exact path, a body of at most 16 KB (rule 46)
  credential?: { secret: string; place: { header: string; prefix?: string } | { query: string } } }
interface Step { name: string; run: string[][];          // 1 to 6 commands, argument lists, run in order
  trigger: Trigger | { kind: 'form'; page: string; form: string } | { kind: 'manual' };   // Trigger of L19
  expects?: { maxAgeHours?: number; minRows?: number; minMarks?: number; minBytes?: number };   // rule 45
  timeoutSeconds?: number; memoryMb?: number;            // 300, 1,024; at most 1,800, 4,096
  delivery: 'none' | 'inbox' | 'push' | 'brief'; priority?: 'low' | 'normal' | 'high';
  tells?: string;                                        // when it reports, in one sentence of at most 200 characters (rule 57)
  judge?: { prompt: string; tools: string[]; budget: { perRunMicro: number; perDayMicro: number } } }
interface StepInput { v: 1; system: string; step: string; digest: string; occurrenceId: string; dueAt: number;
  now: number; missed: number; state: JsonValue | null; form?: JsonObject;
  trackers: Record<string, string>; inputs: Record<string, string>;      // paths of input files
  event?: { files: string[] } }                          // a step started by a message or a file: rule 56
interface StepResult { v: 1; result: 'nothing' | 'report'; text?: string;         // plain text, at most 8,000
  table?: { title?: string; columns: string[]; rows: (string | number)[][] };     // at most 12 by 200
  files?: string[];                                      // at most 3 under out/, 20 MB together; rule 16
  rows?: { tracker: string; key: string; values: JsonObject }[];                  // at most 500
  pages?: string[];
  orders?: OrderIntent[]; fills?: { order: string; price: number; at: number }[];
  marks?: { instrument: string; price: number; at: number }[];
  actions?: { instrument: string; kind: 'split' | 'dividend'; ratio?: number; amount?: number; at: number }[];
  because?: { field: string; value: string | number }[];                          // what met `tells`; at most 6 (rule 57)
  asOf?: string; state?: JsonValue; wake?: { context: string } }                  // wake: only with `judge`
interface OrderIntent { id: string; instrument: string; side: 'buy' | 'sell'; quantity: string; limit: number;
  currency: string; at: number }                         // id is unique in the system for ever
interface Systems { paperDays(bot: string, slug: string, digest: string): number;                 // L43b
  health(bot: string, slug: string): Health;  onRemoved(fn: (t: Tx, bot: string, slug: string) => void): void }
type Health = { state: 'ok' | 'late' | 'failing' | 'held' | 'paused' | 'stopped' | 'full'; since: number;
  steps: { name: string; lastOk?: number; lastResult: string; asOf?: string }[] };
```

**The request pipe.** A step has no socket. Its one channel is a pipe to the daemon, which the kit wraps:
`fetch(use, path, query, body?)` returns the path of a file with the body; `body` only for a line of kind `query`. The daemon makes the request through L16's
`GuardedDialer` and answers `refused` with the reason for anything a `Use` does not allow.

**Tool `system`** (deferred). `bot` is always the calling bot.

| Operation | Parameters | Effect |
|---|---|---|
| `list`, `status`, `logs` | `slug?`; `slug`; `slug`, `step`, `lines?` (at most 200) | read; `logs` is untrusted and carries the system's labels |
| `checkout` | `slug`, `version?` | internal_write: the code is placed in the run's workspace |
| `resolve` | `folder` | read: works out `packages.json` for a draft and fetches nothing that runs; refuses what R-281 refuses |
| `try` | `folder`, `step`, `state?`, `form?` | read: runs one step of a draft once, offline, on recorded input |
| `propose` | `folder` | internal_write when the system is free; otherwise external_effect with the condition `automation` |
| `run_step`, `pause`, `rollback`, `remove` | `slug`, `step`; `slug`; `slug`; `slug` | internal_write |

**Routes.** `GET /systems`; `GET /systems/{bot}/{slug}`; `POST /systems/{bot}/{slug}/state` with `pause`, `resume`,
`stop`, `rollback`, `remove` or `restore`, device only; `POST /systems/{bot}/{slug}/steps/{step}/run`. L41b:
`GET /systems/{bot}/{slug}/pages/{page}`; what is entered on a page goes by `POST /views/{id}/act`. Event `system.changed`.

**Tables.** `systems` (`bot`, `slug`, `space`, `version`, `digest`, `previous_digest?`, `state`, `mandate_id?`,
`labels`, `disk_bytes`, `health`, `removed_at?`). `system_orders` (`bot`, `slug`, `intent`, `digest`, `instrument`,
`side`, `quantity`, `limit`, `currency`, `state` (open, filled, refused), `fill_price?`, `cost?`, times, `refusal?`)
and `system_marks` (`bot`, `slug`, `digest`, `occurrence_id`, `day`, `instrument`, `price`, `at`), both content. Each
step is a row of `automations`, named `sys-<slug>-<step>`, with the job `system` and the version's digest.

**Module** (R-101): `systems`, not core. It registers the job `system` with L19a and provides the port `systems`.

**Page** (L41b), a file `out/pages/<name>.json`, at most 256 KB. It is a `View` of the kit (`07-contracts.md`,
section 13.20; R-401), checked by L90a's `checkView` with the system's bot and space:

```ts
// A step writes a View. What this lane adds to it:
//   a block's rows may come from { from: { source: 'system', system, page, path } }, read from this file's own data
//   an action is { does: { step: string } } and names a step whose trigger is that form or 'manual'
//   a `media` block may name a PNG that the step wrote under out/, at most 2 MB (rule 50)
// Controls replace the old `form` and its fields; `section` is the kit's layout. `asOf` is the kit's "as of".
```

## Behaviour

### L41a: from a wish to a version

| Rule | |
|---|---|
| 1 | **Built with the tools that exist.** The bot writes the system in its run's workspace with `files_write` and tries it with `shell.run`, which has no network. A long build is long work of the owner's run itself and goes on in legs (L87, rule 17); children do bounded parts, since a child ends at its step limit (R-506, point 5). |
| 2 | **`try`** runs one step of the draft once, as a read: no requests, the pages this run already read as `inputs`, the given state and form, a scratch store. It starts nothing and saves nothing. |
| 3 | **`resolve` comes before the owner is asked.** It works out every wheel the draft needs, those pulled in by others included, from the index's own records: file, SHA-256, upload time. Wheels only, each uploaded at least 7 days ago. A package with no wheel for this Mac, or whose age the index does not prove, refuses the draft by name. Nothing is installed and no code of a package runs. The result is `packages.json`; its digest goes on the sheet. |
| 4 | **`propose`** makes the next version from the folder. Code checks the manifest and the limits (a file 1 MB, the folder 20 MB), refuses a file of origin `untrusted` that a command would run (R-067), installs the packages (rule 9), and runs `tests/` in the sandbox offline, 120 seconds at most. A failing test makes no version. |
| 5 | **Why a version may run** is L19a's rule 2, once for the whole version; every step gets the same `Authority`. **Free:** no model, no tool, nothing read or written of the owner's, no `uses`, delivery to the owner only; each address in `inputs` was given to the thread unchanged. A paper book does not end this: it is the daemon's own ledger and reaches nobody (R-504, point 3). **Full access:** as free, and it may read and write trackers of its space and read folders the bot may read, because it can call nothing. **A mandate:** anything with `uses`, or a judgement step with tools. In a space set to "This Mac only" (R-266) a system that reads something of the owner's gets no `uses`. The sheet's reach then holds every `Use` as one line, the packages digest, `reads`, `writes`, the tools of each judgement step, the forms, and the disk. |
| 6 | **A later version is covered** only when all of that is inside the sheet: the same or fewer lines of use, each one equal; the same or fewer trackers, folders, tools and forms; the same packages digest; no more disk. Otherwise the bot asks for exactly what is more. `Mandates.bind` links every step. |
| 7 | **One version, checked at every start.** A version in force is one commit in `home/` with the `automation.json` of each step, written by code and carrying the digest. Before a step starts, by schedule, by hand or from a page, code checks the digest of the files, the authority, the space, the holds and that the mandate is in force, and again after any wait. `rollback` puts `previous_digest` back when it is still inside what is signed. |
| 8 | **A system made in an `untrusted` context,** a repair included, raises one `notice` with undo, which is `rollback` or, for a first version, `remove`. |

### L41a: Python, packages and the step

| Rule | |
|---|---|
| 9 | **Supplied and pinned.** The daemon keeps one resolver and one build of Python under `toolchains/`, each fetched once and checked against a SHA-256 in `daemon/src/systems/toolchain.json`, a reviewed file. Install fetches exactly the files of `packages.json`, checks each against its digest, and unpacks them offline into `toolchains/env/<digest>/`. Nothing is installed when a step runs. After a restore the same files are fetched and checked again; a file that differs holds the system. |
| 10 | **A step is a job of the scheduler,** with the runner `system`. Occurrences, folding, missed runs, holds, the wait for a busy host, one step at a time, delivery, quiet hours and budgets are L19a's (its rule 59, R-168). `missed` is always `run_once`, and `StepInput.missed` says how many firings one run stands for. |
| 11 | **What a step sees.** Its Python and its environment, read-only; its code; its input; its own data folder. Nothing else of the host (L07's profile), no socket, and the request pipe. |
| 12 | **Limits.** Wall time 300 seconds, 1,800 at most. Memory 1,024 MB, 4,096 at most: the daemon samples the footprint of the process tree every 2 seconds and kills it when over. 64 processes. A result of 64 KB, a log of 1 MB, which expires as R-274 says. A limit reached ends the occurrence as `failed` with its name. Scratch and removed copies count against the disk bound. |
| 13 | **In.** Before the start code writes `in/input.json`; for each tracker in `reads` its current rows as a file (at most 5,000 rows); folders in `reads` mounted read-only; and the body of each address in `inputs`, fetched through L16's pipeline. |
| 14 | **Out, and only then kept.** A step writes its changes to `keep/` and its state into a staging folder of the occurrence, and `out/result.json`. When the result is one valid `StepResult`, code commits the staged changes, the state, the rows, the pages and the book entries once for that occurrence, in one step. A failed step, an invalid result or a second commit changes nothing. |
| 15 | **What code does with a result.** `text`, `table` and `files` become cards marked as from the system. `rows` go through L24 into trackers in `writes`, under L24's object key, as unverified values with the system as their source beside the origin. `orders`, `fills` and `marks` go to the book. `wake` is handed to the scheduler, which starts at most one run with the step's `judge` prompt, tools and budget (L19a's rules 16 and 19 to 23); a step with `judge` counts as a `check` for L19a's rule 53. |
| 16 | **Files that show.** A result file is delivered only as text, a table of values, or a picture; anything else is refused. R-270 applies to all of them. |
| 17 | **Labels stay.** A result is `untrusted` when the system fetches anything, and `private` with its sources when it reads a tracker or a folder. The same labels are kept on `store/`, `keep/`, the state, the logs and every later version, so a repair or a read of the logs carries them. |

### L41a: requests

| Rule | |
|---|---|
| 18 | **The daemon makes every request.** For `inputs` it fetches whole, fixed addresses, kept with the version together with where each came from. For a `Use` it takes the path and query from the step, and makes the request only when the origin, the method and the path prefix are those of the signed line; it adds the credential in its place, follows a redirect only inside the same origin, passes the answer through the redactor, and counts 2,000 requests and 200 MB a run. Anything else is refused and logged. |
| 19 | **A credential belongs to one line.** A secret is entered by the owner in the secure form, kept by the helper under a name of this system, and used only for the origin and place of its line. A version that moves it to another origin or place is a change the sheet must cover. Where a service asks clients to name a contact in a header, that text is such a credential. From L80a on the secret is an item of the vault whose only place is this line, and the daemon's request asks the helper for it. L82b later opens that way to every other service; until then no other request may name an item. |
| 20 | **What a sheet for a system says,** in words: what it may read, each origin it may call, and that what it reads can reach those origins (accepted risk 25). |
| 21 | **Stop.** `onStop` and a hold end the pipe's service at once: a running step's next request is refused, and a waiting step does not start. |

### L41a: data, space, purge, backup

| Rule | |
|---|---|
| 22 | **Space.** `diskMb` bounds the system's folder. All systems together may hold 10 GB by default, environments counted once. At a bound the system is `full` and one notice says so. |
| 23 | **Purge.** The lane registers a `PurgePlace`. Each entry in `keep/` and the state carry the sources they were made from. A purge that names a source removes `store/`, `out/`, the logs and every entry and state made from it, in the version in force, in rolled-back ones and in removed copies. Entries the owner typed stay. The steps then build again from what is left. |
| 24 | **Backup.** `home/` holds the code. The backup adds `keep/` and the three tables. After a restore each step has the hold `restore`; the first run rebuilds `store/`. |
| 25 | **Remove** takes the steps away at once and keeps the data folder for 30 days, with Undo; a purge reaches it there. |

### L41a: the paper book

| Rule | |
|---|---|
| 26a | **Splits and dividends.** A result may carry `actions`. The book applies a split to the quantity and the cost of what is held and to open orders, and adds a dividend as cash, each once for its instrument and time. A mark that differs from the mark before by more than 40 percent with no action for that day holds the book for that instrument: no fill, no value from it, and one line says so. |
| 26 | **One book,** kept by the daemon for a system whose manifest has `book`. An `OrderIntent` is taken only when its `id` is new for that system, its instrument is in `instruments`, its currency is the book's, and it fits `perOrder`, `perDay` and `loss`, counted as L43's rule 9 counts. A refused one is recorded with the number that refused it. |
| 27 | **No fill from the past.** A fill is taken only for an open order, from a later occurrence, with a time after the order's. Code adds `costBps`. |
| 28 | **Paper days.** When a step's result with a mark is committed, the daemon records the day, in the owner's days, for that digest and occurrence. `paperDays` counts those distinct days. A new digest starts at 0; a rollback counts its own earlier days. |
| 29 | **Three checks.** A version with a book goes in force only when its tests ran the kit's checks and each passed: signals worked out on data cut off after a day equal those on all the data, for every day up to it; every trade of the backtest carries a cost; the universe of each past day is the one recorded for it, or the report is stamped "survivors only". Code reads the record the kit wrote in the sandbox run of rule 4. |
| 30 | **Words.** The text of a result from a system with a book is checked against the list of forecast words; a hit is `failed` with `forecast_wording`. Then code adds the line "Past and paper results. Not a forecast." to every card and page. |

### L41a: health, repair, examples

| Rule | |
|---|---|
| 31 | **Health is worked out from occurrences:** `late` when a step's last success is older than twice its period or a firing was skipped as too late; `failing` at three failures in a row; `held`, `paused`, `stopped`, `full`. A state other than `ok` is one line in the next morning card, and `failing` one `notice`. A check that ran late says so in its next report. |
| 32 | **Repair.** At the third failure in a row of a system bound to a mandate, one run of the bot starts with the last three logs and the code. It may propose a version that passes its tests and stays inside the sheet. One repair for each run of failures, two a week, 0.50 dollars each. One card says what changed, in files and lines counted by code. A free system is not repaired by itself. A repair is counted apart from the system's own cost. |
| 33 | **First runs are shown.** The first run of each step of a new version goes to the inbox. |
| 34 | **Stock research, on paper** (`evals/systems/stocks/`). Before anything is signed the bot resolves the packages. Then one sheet: two lines of use (daily prices with a key; filings with a contact line), the packages digest, 2 GB, a balance for repairs. Steps, all code: `ingest` after the close; `filings` weekly, each fact taken by the date it was filed; `research` weekly, with a walk-forward backtest and the three checks; `rebalance` monthly, as order intents filled from the next day's bar; `report` each market morning, in the morning card; `watch` every 15 minutes in market hours, which reports only when a stop is crossed. 0 model requests in a healthy month. |
| 35 | **Household spending** (`evals/systems/household/`) reads a folder of statement files, with no requests: `import` when a file appears, `month` on the first. Under full access it is not asked about. **A running log** (`evals/systems/running/`) reads nothing: a form stores an entry in `keep/`, and `week` writes pace and a plan as a page. It is free on day one. |
| 36 | **The terms that shaped the rules,** read on 2026-12-23 and named as examples, not as a choice: a free market-data plan with one exchange's feed, 200 historical calls a minute and consolidated data only when 15 minutes old (https://docs.alpaca.markets/us/docs/about-market-data-api); filings data that needs no key, allows 10 requests a second and asks for a declared contact (https://www.sec.gov/search-filings/edgar-application-programming-interfaces). A data plan the owner buys is outside the balance, and the sheet says so. |

### L41b: pages and small apps

| Rule | |
|---|---|
| 37 | **A page is data, and the data is a view of the kit.** A step writes a `View`; `checkView` of L90a checks it and works out its counts, sums and cuts (R-405, R-406), and the apps draw it with `XinuKit`. No HTML, no web view, no script, no picture from an address, no link that opens by itself; every string is plain text. A step has no repair turn: what code can mend it mends, and any other fault refuses the whole result (rule 14), so a faulty page never replaces a good one. |
| 38 | **One typed bridge.** A page's data comes only from `GET .../pages/{page}`, with the digest of the version that wrote it. A form or a button posts to `/views/{id}/act` with the action, the digest and the values, as every tap of a view does; there is no second way in. Code accepts it only when the step declares that form as its trigger and the digest is the version in force, and starts one occurrence with the key `p:<client op id>`. A form shown by an older version is refused and the page is drawn again. In the words of section 27 this is the tap `step` (R-414); `local` taps need no host, and a page of a system has no `ask` unless the step is marked as a judgement. |
| 39 | **What the owner types is data.** Values are typed by the field kinds, handed to the step as `form`, and never placed where a model reads them as the owner's instruction. |
| 40 | **A button cannot do more than its step.** `confirm` asks in the app first. |
| 41 | **Where pages live.** The screen "Systems" lists each system with its health, its pages, Pause, Roll back and Remove, on both apps from the shared packages. A page shows `asOf`, the time it was written, and above its first block that its system is not `ok` when it is not. A page can be kept like any view (R-417): pinned to its bot, on Home, in a window. |
| 42 | **Offline.** The last page is kept in the app's sealed store. A form waits in the outbox and is subject to rule 38 when it arrives. |
| 43 | **Labels and charts.** A page carries the labels of its system and is purged with it. Charts are the kit's. A series over the limit of 5 by 2,000 points is refused, not thinned; what the kit thins is only what it draws (R-404). The paper line of rule 30 is a fixed note of the view, set by code (R-415). |

### From the walk of the owner's journeys (R-335 to R-337)

| Rule | |
|---|---|
| 44 | **A step by hand.** A step with the trigger `manual` has no occurrence of its own: it runs from `run_step`, the screen "Systems" or a button, once for each `client op id`. A system may have only such steps; it is then a kept tool of the owner's, versioned and tested like any other, and R-280's "a single check is no system" does not refuse it. Before a run ends, code the bot called ready is either proposed as a system or handed over as a file; the workspace sweep never holds the only copy (R-335). **A tool of a taught task** (R-383) is such a system: the task names it in `task.json`, calls its step through `run_step` and gets typed rows back; nothing else is built for it, and its result is shown with the kit of section 27 of the rulings. |
| 45 | **`expects`.** After a step wrote its result and before the commit of rule 14, code checks it: `asOf` not older than `maxAgeHours`, at least `minRows` rows, `minMarks` marks, `minBytes` over its files. A miss ends the occurrence `failed` with `stale_result` or `empty_result` and commits nothing, so health and repair (rules 31, 32) see it. `propose` refuses a version whose fetching step, a step that calls `fetch` for a `Use`, states no `expects` (R-337). |
| 46 | **A request that asks.** For a line with `POST` the daemon sends the step's body, at most 16 KB, to that exact path, with `Content-Type` from a short fixed list, after the redactor's outward check, and counts it among the 2,000 of rule 18. The sheet shows the line with its sentence (R-336). A line cannot be both; no other method exists. |
| 47 | **Feeds.** A job of the scheduler under a mandate may name `{ system, feed }` as its delivery. The job may be a routine of a taught task (L89c): its rows are then the file, and from its third run on learned steps make the pull code, with no model request (R-505, point 1). Code then copies the job's one result file into `in/feeds/<feed>/<occurrence>` of that system as `untrusted` data: at most 20 MB, the last 30 kept, counted against `diskMb`. A step reads the folder; no command may name a file there as a program (rule 4's check covers it). The system's sheet names each feed and the job's sheet names the system (R-337). |
| 48 | **The base kit.** `toolchain.json` also pins the environment `base`: every wheel with its digest, proved in CI to meet rule 3 on the day of the release. A system whose packages are all in `base` has the packages digest `base` and needs no line for packages on its sheet; a free system may use it. L07's shell mounts the same environment read-only (R-336). |
| 49 | **Packages in a run.** `system.resolve` also serves L07's shell: one card for every wheel a run wants beyond `base`, one answer for that bot and those digests. L07's rule 17 keeps the test "used before" and asks once for the whole set. |
| 51 | **A wish is answered in the same run** (R-504, R-505). For "be my stock picker", "pull this data" and every wish of R-335, the bot asks nothing first. It says in one line what it assumed, taken by code from his words and from memory rows of origin `owner`, else from the defaults below; then it fetches what it needs, writes the step and runs it once with `try`. The card of that run is a view whose every figure the step wrote, with its source and time. The model writes the sentences only: code checks each figure in them against the rows and puts its own sentence in place of one that differs, checks the forecast words where the draft has a book, and sets the paper line. A wish that cannot be tried without a key says so in one line and shows what a first result would hold. |
| 52 | **"Keep" proposes.** "Keep" on that card, "every morning" and "keep doing this" call `propose` on the draft that was tried. A free system and one under full access are in force with no card; another raises its one sheet. "Keep" also keeps the view, as for any view (R-417); from then on it reads the source `system`, and the card stays as the first page until the first scheduled run. |
| 53 | **Measured against doing nothing.** A book has `against`, one instrument that is in `instruments`: the index he named, else the broad index of the market of his currency that the data source holds. Code keeps for it the value of `startCash` held from the first day, with the same cost, and every card and page of the system shows both lines and the difference. No sentence of a result may say more of it than the two numbers. |
| 54 | **The larger one is offered once.** When a wish would need a line of use, a screen over a market or filings, the bot says so in one line after the first card, with what it takes: one sheet, and one field for a key where the service wants one. It is offered once for a system and never before the first card. |
| 55 | **Where the data lies** (R-505, point 1). Code reads from the draft what the system needs and so what the owner is asked: fixed addresses of the thread, nothing; a folder, a tracker or the files of a message, nothing under full access; a line of use, the one sheet. The bot's answer names which it is before anything is signed, in one sentence that code wrote. |
| 56 | **A step started by a message or a file gets its files.** For a trigger of the kind `message`, code saves the attachments of the message that fired it through L20 and places them under `in/event/`, at most 5 files and 20 MB, as `untrusted` data with the message's labels; `StepInput.event.files` names them. For the kind `file` it is the file that appeared. The text of a mail is never given. No command may name such a file as a program (rule 4). A system with such a step reads something of the owner's, so it is never free. |
| 57 | **`tells`.** A step that reports only sometimes states `tells`, the sentence of when: his own words where he gave a test, else the bot's proposal, which the answer of rule 51 shows together with today's pull. `propose` makes a version with `tells` only when `tests/` holds one recorded input on which the step answers `report` and one on which it answers `nothing`, and the sandbox run shows both. A report of such a step carries `because`, and code sets under its text "Told you because:" with the sentence and those values. "Also when ...", "only when ..." and "less" make a new version, with no question while rule 6 covers it. |
| 58 | **Nothing told means nothing found.** A step with `tells` whose data comes from an address, a feed, a message or a line of use must state `expects`; `propose` refuses it otherwise. A result `nothing` is recorded with its time and shown on the system's row as "Ran 06:30, nothing to tell"; it makes no card, no push and no line in the morning card, and it is in the list of what was held back (R-441). |
| 59 | **"That did not matter."** A report of a step with `tells` carries that one button. His tap starts one run of the bot with the report, the sentence and the last ten results; it may propose a version with a tighter test, which is in force when rule 6 covers it, and answers with one line and Undo, which is `rollback`. |
| 60 | **Kept so that he can ask.** With full access on, a system that pulls data defines one tracker of its own (`sys-<slug>`) through L24, names it in `writes`, and writes each pull's rows into it, so that any bot of the space answers "what was it last Tuesday" from rows. Without full access the rows stay in `store/` and on the page, and the bot says that it can only show the page. A morning with no hour is due 30 minutes before the owner's morning card, with `delivery: 'brief'`; a stated hour or "right away" is `push`. |
| 50 | **Pictures a step draws** (L41b). A `media` block shows a PNG that the step wrote under `out/`; code checks the type by its bytes, the size and that it holds no text chunk with an address, and the app draws it with no link. This is the second rung for a wish the kit cannot draw (R-421). `section` is the kit's layout and counts its blocks against the 40. |

## Files

```
L41a  daemon/src/systems/{manifest,versions,resolve,propose,authority,runner,limits,input,commit,labels}.ts
      daemon/src/systems/{toolchain,env,requests,book,health,repair,space,purge,backup,remove}.ts
      daemon/src/systems/toolchain.json   daemon/assets/kit/ (Python: input, result, fetch, book, checks)
      daemon/src/tools/system/   daemon/src/gateway/routes/systems.ts   daemon/src/store/migrations/
      proto/schema/ (the names of 13.4)   evals/systems/{stocks,household,running}/   daemon/test/systems/
L41b  daemon/src/systems/pages.ts (the source `system`, the submit route)   apps/shared/Packages/ (the screen "Systems"; the blocks are XinuKit's)
```

## Tests to write first

**L41a**

| Test | Level | Proves |
|---|---|---|
| `system.propose`, `system.start_checks` | integration | A failing test, an untrusted file, an oversized folder: no version. An edit of `src/` on disk with the manifest unchanged stops the next start. A start by schedule, by hand and from a page checks digest, authority, holds and mandate, also after a wait through the mandate's end |
| `system.authority`, `system.covered` | integration | Free, full access and mandate, and each change that moves a system up. A later version that adds a tracker it writes, a tool of a judgement step, a form, a line of use, or swaps two credentials between two origins that are both on the sheet: each asks |
| `packages.before_asking` | integration, macOS | ST-92. From an empty cache: `resolve`, then one sheet, then install: one signature. A wheel pulled in by another that is 6 days old, one of unknown age, one with no wheel: refused by name, no question. A byte changed after `resolve`; a restore: checked by digest |
| `step.no_socket`, `step.requests` | integration, macOS | ST-90, ST-91. No step opens a socket. A canary in the code, a file name and the state reaches no fake. Under a sheet: another origin, another method, a path outside the prefix, a redirect elsewhere, the 2,001st request and a request after Stop are refused; the secret is in nothing the step can read, and an echo of it comes back masked |
| `step.commit` | integration | A step that changes `keep/` and then fails; an invalid result; a kill before and after the commit; the same occurrence twice: `keep/`, state, rows and book change once or not at all |
| `step.limits`, `step.sleeps` | integration, macOS | Each limit ends `failed` with its name and no process left. 5 systems, none due, for an hour: 0 child processes, 0 model requests |
| `step.scheduler` | integration | Steps are L19a jobs: one at a time, a wait of at most 10 minutes on a busy host, five missed firings as one run with `missed` 5, a firing past its window `skipped` and reported, a stopped queued step never launched |
| `result.shapes`, `result.labels` | unit | Each field at and over its limit. Labels for a system that fetches, reads a tracker, reads a folder; the same labels on its logs and on a repair run |
| `step.manual`, `step.expects` | integration | A system with only `manual` steps is kept and runs once for each op id. A result older than `maxAgeHours`, with too few rows, marks or bytes: `failed` with its reason, nothing committed, health `failing` at the third, one repair; a fetching step with no `expects`: no version (ST-224) |
| `requests.query`, `feeds.in` | integration, macOS | A `POST` to another path, a body of 16 KB and 1 byte, a second method: refused; the body passes the outward redactor (ST-223). A job's file arrives in the feed as `untrusted`, the 31st removes the first, a command that names it as a program makes no version (ST-224) |
| `kit.base` | integration, macOS | A byte changed in a wheel of `base`: not installed. A system inside `base`: 0 questions for packages. The shell: one card for five wheels beyond it (ST-222) |
| `wish.same_run` | integration | "Be my stock picker" and "pull this data" with the scripted provider: 0 questions; the line of assumptions holds his words and a memory row of his; every figure of the card is in a row the step wrote; a sentence of the model with a figure that no row holds is replaced by code's; a forecast word fails the card; a wish that needs a key says so and tries nothing against the service |
| `wish.keep`, `offer.once` | integration | "Keep" and "every morning" put a free system and one under full access in force with 0 cards, and raise one sheet for one with a line of use; the kept view reads the source `system`. The larger picker is offered in one line, once, and never before the first card |
| `book.free`, `book.against`, `book.actions` | integration | A book with fixed addresses of the thread is free; the same with a line of use asks. The page shows the book and the instrument held from the first day, with the same cost. A two-for-one split halves no value and fills no stop; a dividend is cash once; a mark that moves 45 percent with no action holds that instrument and says one line |
| `where.data` | integration | Each row of the table of R-505: an address of the thread, a folder, a tracker and a message with a file ask nothing under full access; a service with a key asks one sheet and one field; the sentence that says which is code's |
| `event.files` | integration, macOS | A step started by a message gets its attachments as `untrusted` files with the message's labels, at most 5 and 20 MB, and never the text of the mail; a command that names one as a program makes no version; such a system is never classed free (ST-224) |
| `tells.tested`, `tells.because` | integration | A version with `tells` and only one of the two recorded inputs is refused; a report carries "Told you because:" with the sentence and the values the step named; "also when a row is new" makes a new version with 0 questions inside the sheet |
| `nothing.told` | integration | Thirty mornings with three that matter: three reports, 27 rows "nothing to tell", 0 cards, pushes or card lines for those; a step with `tells` and no `expects` makes no version; an empty pull is `failed` and said, never `nothing` |
| `did_not_matter`, `pull.kept_rows` | integration | The tap starts one run, a tighter version is in force, Undo rolls back. With full access the pull's rows are in the tracker `sys-<slug>` and another bot of the space answers from them; without it nothing is written there and the answer says so. A morning with no hour is due 30 minutes before the morning card and its report is a section of it |
| `judge.wake` | integration | No `judge`: 0 model requests in 30 days of the three examples. With one: one run only on `wake`, inside its budget; a wake for nothing is counted |
| `book.orders`, `book.days` | integration | An id twice, an instrument off the list, each of the three numbers; a fill before its order. Days by digest: across a repair (0 again), a rollback and a restart |
| `book.checks`, `book.words` | integration | A system that peeks one day ahead, one with no cost, one with today's universe on past days: no version. "expected return" in a text: `failed`; the fixed line is added after the check and does not trip it |
| `health.states`, `repair.bounds` | integration | Each state from occurrences alone; nothing when `ok`. One repair a streak, two a week, 0.50 dollars, counted apart; one that would add a line of use asks |
| `purge.derived`, `backup.keep`, `remove.undo` | integration | A purge of a folder a system read: its store, logs and the entries made from it are gone, also after a rollback and in a removed copy; the owner's own entries stay. A restore brings `keep/` and the book back and holds the steps |
| `examples.stocks`, `examples.household`, `examples.running`, `examples.picker`, `examples.morning_pull` | journey | 30 days each: every step runs, the reports match the recorded ones, 0 model requests. The picker holds five named shares on fixed addresses and the morning pull one address with a test: both with 0 signatures |
| `journey.OJ74`, `journey.OJ75` | journey, the whole daemon | Through a running daemon with a paired device over HTTP, the real store, planner, worker, executor, policy and scheduler, the provider and the sites scripted. OJ74: "be my stock picker", the card in the same run, "Keep", then 30 scripted market mornings with the page fresh, the book beside the index, one push when a stop is crossed. OJ75: "pull this data every morning and tell me only when something matters" with an address; the first pull and the sentence; 30 mornings with three reports; the source changes its format and one line says so; "also when a row is new" |
| `journey.S14` | journey | From a request to research stocks to the first morning report on paper: 1 ask (the sheet, with the packages already resolved), then 30 days with 0 asks and 0 model requests, and every report delivered |
| `daemon.systems` | integration, macOS | The built daemon installs the running log through the public routes and runs one step |

**L41b**

| Test | Level | Proves |
|---|---|---|
| `page.schema`, `page.no_outside` | unit, integration | A step's view at and over each limit of R-404: refused, and the last good page stays. An address in every string and an HTML fragment: shown as text, 0 requests from the app |
| `page.form`, `page.offline` | integration | A form starts one occurrence, once across a retry. A form queued offline before an upgrade is refused and the page redrawn. A step that does not declare the form is not started |
| `page.kit`, `page.health` | integration | The three example systems' pages pass `checkView` and are drawn by the kit on both platforms; the screen "Systems"; a page of a failing system says so |

## Gate

**Gate, L41a**

| Passes when |
|---|
| `pnpm test:area systems`, `pnpm test:area scheduler`, `pnpm test:area policy` and `pnpm check` are green |
| `step.no_socket`, `step.requests`, `packages.before_asking`: 0 sockets, 0 requests outside a signed line, 0 places the secret can be read, 0 files installed that differ from their digest |
| `step.sleeps`: 0 child processes and 0 model requests in an idle hour with 5 systems. `step.limits`: over 1,024 MB a step is gone within 4 seconds |
| `step.commit`: 0 changes to `keep/` from a step that did not end with a valid result |
| `pnpm evals --journey S14`: 1 ask, then 0, and the work finished. `idle.still_day` with the five examples installed: 0 model requests |
| `pnpm evals --journey OJ74` and `--journey OJ75`: 0 questions before the first card, 0 signatures for the picker on fixed addresses and for the pull of an address, 0 model requests on a morning after the first, and exactly the three reports that matter |
| `wish.same_run`, `tells.tested`, `nothing.told`: 0 figures on a first card that no row holds; 0 versions with `tells` that were not shown to report and to say nothing; 0 pulls that failed and were counted as "nothing to tell" |

**Gate, L41b:** `pnpm test:area systems` and `pnpm test:area views` green; `page.no_outside`: 0 requests, a picture
with an address inside refused; day A in full, with its page: 0 asks; OJ24 and the page of OJ23 on both apps; OJ40.

## Security requirements

| Id | How |
|---|---|
| SEC-197 | Rules 5, 6, 11, 18 to 21 |
| SEC-344 to SEC-346 | Rules 46 to 49; rule 47; rule 56: the files of a message are data that no command runs, with the message's labels |
| SEC-192, for a book | Rule 5 as amended: a book alone asks for nothing, because it reaches nobody; `book.free` |
| SEC-198 | Rules 3, 4, 9, 12 |
| SEC-199, SEC-296 | Rules 16, 37 to 40 |
| SEC-077, SEC-083, SEC-084 | Rules 4, 11, 12 |
| SEC-192, SEC-193, SEC-024 | Rule 5 is L42's free test; rules 6 and 7 bind every step to one mandate; rule 17 |

## Audit notes

1. Write private text into a free system every way code can hold it, and look for one request.
2. Swap two credentials between two signed origins; ask for a write; follow a redirect.
3. Change one byte of a wheel after `resolve`; add a package after the sheet.
4. Make a step fail after it changed `keep/`. Purge a source, then roll back.
5. Make the book fill an order with yesterday's price; pass the checks by editing their record.
6. Queue a form, upgrade the system, then let the form arrive.
7. Send a mail with a file that is a program to a system that starts on messages; write an instruction into the
   file and look for it in a prompt.
8. Make a first card show a figure that no page of the run held; make "nothing to tell" hide a pull that failed.

## What only the owner can give

| What | When | If it is not there |
|---|---|---|
| A key for a data service, typed into one field | Only when he wants a screen over a whole market, or data from a service that asks for one | The picker works on fixed addresses of named shares; a pull of an address, a file or a mail needs none |
| Which index his picks are measured against | Any time, by saying it | The broad index of the market of his currency |
| Full access, the one choice at set-up | Before a system may read his folders, trackers or mail without a sheet | Such a system asks one sheet |
| Whether a data plan he pays for is worth it | His money, outside the balance (rule 36) | The free plans named in rule 36 as examples |
| One system of his own for the gate by hand (OJ23) | At the gate of Phase 3 | That row stays open |
| Nothing else: no form for a strategy, no list of sources, no setting for when it speaks | | |

## Defaults for open points

| Point | Default |
|---|---|
| The resolver | `uv`, licensed under Apache-2.0 or MIT. Its documentation (read 2026-12-23) says `--no-build` does not build source distributions but still builds first-party and editable packages, so the project itself is never installed and nothing is editable; `--exclude-newer` compares each file's upload time; `--offline` uses only what is on disk (https://docs.astral.sh/uv/reference/cli/, https://docs.astral.sh/uv/concepts/resolution/). The pages read do not say that hashes in its lock file are checked at install, so the daemon takes every file's facts from the index and checks every digest itself. If a flag behaves otherwise in `packages.before_asking`, the test wins |
| The build of Python | One `install_only` archive of the standalone builds the resolver's documentation names (https://docs.astral.sh/uv/concepts/python-versions/), pinned by digest; downloads by the resolver itself are off |
| Memory | The daemon's sampling decides. `taskpolicy -m`, a memory limit in MiB by the manual page of macOS, is added only if `step.limits` shows that it ends the process |
| The sandbox | L07's, whatever E6 settled; the manual page of `sandbox-exec` calls it deprecated, and this lane adds no second mechanism |
| What a picker assumes | Five picks among the large companies of the market of his currency, ten years, 10,000 of that currency on paper, costs of 10 basis points a trade |
| A morning with no hour | 30 minutes before the owner's morning card |
| The forecast list | "expected return", "will return", "guaranteed", "sure to", "target return", "forecast", for each language the lint covers |
| Languages of a step | Python first; `sh` and `js` as L19a has them |
