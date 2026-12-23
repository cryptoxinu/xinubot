# L41. Systems a bot builds, their pages and small apps

| | |
|---|---|
| Phase | L41a: 3. L41b: 5 |
| Size | L41a: L. L41b: M |
| Needs | L41a: L07, L11, L16, L19a, L24, L42c. L41b: L41a, L25a, L35b |
| Unblocks | L41a: L43b. L41b: nothing |
| Branch | `lane/L41a-systems`, `lane/L41b-pages` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner asks for stock research, for a watch on what the household spends or for a running log, and the bot builds a
working system: code with tests, its own data, steps that run on a schedule, a report, alerts, and a page or a small
app in the iPhone and Mac apps. The system is code. It runs with no model call unless one step is marked as a
judgement, it sleeps between its runs, and it stays inside what the owner signed. The owner can see its health, stop
it, roll it back and remove it.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L41a, systems | 3 | L07, L11, L16, L19a, L24, L42c | 1 to 44 | "Files", first list | First test table | "Gate, L41a" |
| L41b, pages and small apps | 5 | L41a, L25a, L35b | 45 to 54 | second list | Second test table | "Gate, L41b" |

Until L41b is merged a system shows itself through cards: text, a table, a file.

## Read first

- `08-rulings.md` R-180 to R-184 (this lane), R-153 to R-157 and R-163 (what is free, the mandate, full access),
  R-165 to R-168 (jobs), R-067 (untrusted code), R-169 (money, for the paper book only)
- `03-decisions.md` D24, D31, D45, D47; `04-security.md` SEC-197 to SEC-199, SEC-075, SEC-077, SEC-083, SEC-084,
  SEC-192, SEC-193; ST-90 to ST-92; accepted risk 25
- `07-contracts.md` section 13.4 (the names this lane adds), section 12 (the data folder), section 6 (`shell`,
  `files_write`, `tracker`, `schedule`), section 5 (`table`, `file`, `notice`)
- `06-verification.md` section 4.8a and the row S14 of section 5; `01-product.md` scenario S14
- "Interfaces" of L07 (`SandboxRunner`, `Workspace`, `Folders`, the sensitive list), L11 (`home/`, commits), L16
  (`EgressProxy`, `fetchPage`, `AddressRecord`), L19a (`registerJob`, `Automations`, `Holds`, `registerBriefSection`,
  rule 59), L24 (`writeRecord`, query), L42 (`Mandates.bind`, `onStop`, the free test, `EffectFacts`), L03 (the host
  sample, storage quotas), L12 (`PurgePlace`), L34 (what a backup holds); for L41b: L09a and L25a (card parts,
  screens), L35a (the parity test)

## In scope

- **L41a.** The system folder and its manifest. Versions with tests. Python and its packages, pinned and sandboxed.
  Steps as jobs of the scheduler. Input files in, one result out. Sites, keyed requests and declared addresses.
  Judgement steps. Tracker rows in and out. The paper book. Health, repair, rollback, pause, remove. Space, purge,
  backup, restore. The tool `system` and the routes. Three worked examples as fixtures.
- **L41b.** Pages drawn by the apps from data, and forms that run a step: the small app.

## Out of scope

| Do not add | Owner |
|---|---|
| A process that stays up: a server, a daemon, a socket a system listens on | nobody (R-168) |
| A page as HTML, a web view, script from a bot, any load from outside | nobody (R-159, R-182) |
| Real orders, a broker's paper environment, a purchase | L43. This lane hands over `orders` and counts paper days |
| Code from a file of untrusted origin, a cloned repository, a package that must be built from source | L31, the container; until then `unsupported` |
| A system that sends to other people | The outbound path of L13b, through a judgement step with tools, under a term |
| Publishing a page or an app for anyone else | nobody (R-159) |
| A stronger coding loop than the native one | L32, on demand. A system whose build fails twice on the native loop is the real task that opens it (R-126) |

## Interfaces

**In `home/`** (content, versioned by git): `bots/<bot>/systems/<slug>/` holds `system.json`, `src/`, `tests/`,
`pyproject.toml` and `packages.json` (what was resolved: name, version, file name, SHA-256, upload time).

**In the data folder** (`07-contracts.md`, section 12, gains these rows): `systems/<bot>/<slug>/` with `store/` (what
the steps can build again), `keep/` (what they cannot: the paper book's records, entries the owner typed; at most 50
MB; in the backup), `out/` (the last result, its files and pages), `env/<lock digest>/` (the installed packages) and
`runs/<occurrence>/` (scratch, emptied at the end). `toolchains/` holds the pinned resolver and Python. Only a step of
that system writes its folder; no tool does.

```ts
interface System {                                       // system.json; unknown fields are refused
  name: string; slug: string; space: string; purpose: string;            // purpose at most 200 characters
  runtime: { language: 'python' | 'js' | 'sh'; packages?: string };      // packages: the digest of packages.json
  steps: Step[];                                         // 1 to 12
  reads: { trackers: string[]; folders: string[]; addresses: string[] }; // of its space; folder ids; whole addresses
  writes: { trackers: string[] };
  reach?: { sites: string[]; keyed: KeyUse[] };          // only under a sheet; at most 10 sites, exact names
  diskMb: number;                                        // 500 by default, 5,000 at most
  book?: { currency: string; startCash: number; costBps: number; perOrder: number; perDay: number; exposure: number;
    instruments: string[] };                             // the paper book, rule 30
  pages: string[];                                       // L41b: names of the pages it writes, at most 8
  provenance: 'bot' | 'user' | 'template' | 'imported' }
interface Step { name: string; run: string[][];          // 1 to 6 commands, each an argument list, run in order
  trigger: Trigger | { kind: 'form'; page: string };     // Trigger of L19; form: L41b
  timeoutSeconds?: number; memoryMb?: number; waitMinutes?: number;       // 300, 1,024, 30; at most 1,800, 4,096, 240
  delivery: 'none' | 'inbox' | 'push' | 'brief'; priority?: 'low' | 'normal' | 'high';
  judge?: { prompt: string; tools: string[]; budget: { perRunMicro: number; perDayMicro: number } } }
interface KeyUse { name: string; secret: string; site: string;           // the secret's name; never its value
  place: { header: string; prefix?: string } | { query: string } }
interface StepInput { v: 1; system: string; step: string; version: number; occurrenceId: string; dueAt: number;
  now: number; missed: number; state: JsonValue | null; form?: JsonObject;        // form: typed by the owner
  trackers: Record<string, string>; fetched: Record<string, string> }             // paths of input files
interface StepResult { v: 1; result: 'nothing' | 'report'; text?: string;         // plain text, at most 8,000
  table?: { title?: string; columns: string[]; rows: (string | number)[][] };     // at most 12 by 200
  files?: string[];                                      // at most 3 under out/, 20 MB together
  rows?: { tracker: string; key: string; values: JsonObject }[];                  // at most 500
  pages?: string[];                                      // names written under out/pages/
  orders?: OrderIntent[]; fills?: { order: string; price: number; at: number }[];
  marks?: { instrument: string; price: number; at: number }[];
  asOf?: string; state?: JsonValue; wake?: { context: string } }                  // wake: only with `judge`
interface OrderIntent { id: string; instrument: string; side: 'buy' | 'sell'; quantity: number; limit: number;
  at: number }                                           // id is unique in the system for ever
interface Systems {                                      // port `systems`
  paperDays(bot: string, slug: string, version: number): number;                  // L43b
  health(bot: string, slug: string): Health;  onRemoved(fn: (t: Tx, bot: string, slug: string) => void): void }
type Health = { state: 'ok' | 'late' | 'failing' | 'held' | 'paused' | 'stopped' | 'full'; since: number;
  steps: { name: string; lastOk?: number; lastResult: string; asOf?: string }[] };
```

**Tool `system`** (deferred). `bot` is always the calling bot.

| Operation | Parameters | Effect |
|---|---|---|
| `list`, `status`, `logs` | `slug?`; `slug`; `slug`, `step`, `lines?` (at most 200) | read; `logs` is untrusted |
| `checkout` | `slug`, `version?` | internal_write: the code is placed in the run's workspace under `files/systems/<slug>/` |
| `lock` | `folder` | external_effect with the condition `package`: resolves and fetches the packages a draft names, wheels only |
| `try` | `folder`, `step`, `state?`, `form?` | read: runs one step of a draft once, offline, on recorded input |
| `propose` | `folder` | internal_write when the system is free; otherwise external_effect with the condition `automation` |
| `run_step`, `pause`, `rollback`, `remove` | `slug`, `step`; `slug`; `slug`; `slug` | internal_write |

**Routes.** `GET /systems`; `GET /systems/{bot}/{slug}` (manifest, versions, health, last runs, the book in short);
`POST /systems/{bot}/{slug}/state` with `pause`, `resume`, `stop`, `rollback`, `remove` or `restore`, device only;
`POST /systems/{bot}/{slug}/steps/{step}/run`. L41b: `GET /systems/{bot}/{slug}/pages/{page}` and
`POST /systems/{bot}/{slug}/pages/{page}/submit` `{step, form}`. Event `system.changed`.

**Tables.** `systems` (`bot`, `slug`, `space`, `version`, `digest`, `previous_version?`, `state`, `mandate_id?`,
`labels`, `disk_bytes`, `health`, `removed_at?`; `labels` and `health` are metadata). `system_orders` (`bot`, `slug`,
`intent`, `version`, `instrument`, `side`, `quantity`, `limit`, `state` (open, filled, refused), `fill_price?`,
`cost?`, `ordered_at`, `filled_at?`, `refusal?`) and `system_marks` (`bot`, `slug`, `instrument`, `price`, `at`), both
content. Each step is also a row of `automations`, named `sys-<slug>-<step>`, with the job `system`.

**Module** (R-101): `systems`, not core. It registers the job `system` with L19a, provides the port `systems`, and
requires the ports of L07, L11, L16, L19a, L24 and L42. While it is off no step runs and the routes answer
`module_off`.

**Page** (L41b), a file `out/pages/<name>.json`, at most 256 KB:

```ts
interface Page { v: 1; title: string; asOf?: string; blocks: Block[] }             // at most 40 blocks
type Block = { kind: 'text'; text: string } | { kind: 'stat'; label: string; value: string; change?: string }
  | { kind: 'table'; columns: string[]; rows: (string | number)[][] }               // at most 12 by 200
  | { kind: 'chart'; type: 'line' | 'bar'; x: string[]; series: { name: string; values: number[] }[] }  // 5 by 2,000
  | { kind: 'list'; items: { title: string; detail?: string }[] }
  | { kind: 'form'; step: string; submit: string; fields: Field[] }                 // at most 8 fields
  | { kind: 'button'; step: string; label: string; confirm?: true };
type Field = { name: string; label: string; type: 'text' | 'number' | 'date' | 'choice' | 'toggle';
  choices?: string[]; required?: boolean };                                          // text at most 500 characters
```

## Behaviour

### L41a: from a wish to a version

| Rule | |
|---|---|
| 1 | **Built with the tools that exist.** The bot writes the system in its run's workspace with `files_write` and tries it with `shell.run`, which has no network. `system.checkout` places an existing version there. A build that needs many steps runs as a child task (L14), so the thread stays free. |
| 2 | **`try`** runs one step of the draft once, as a read: no network, the pages this run already read with `web_fetch` as `fetched`, the given state and form, a scratch store. It returns the result, the exit code and the time, labelled untrusted. It starts nothing and saves nothing. |
| 3 | **`propose`** makes version n+1 from the folder. Code checks the manifest, copies the files, runs `tests/` in the sandbox offline (120 seconds at most), and refuses the version when a test fails, when the folder holds a file of origin `untrusted` that a command would run (R-067), or when a file is over 1 MB or the folder over 20 MB. The digest is SHA-256 over the canonical manifest, the tree of `src/` and `tests/`, and `packages.json`. |
| 4 | **Why a version may run** is decided by L19a's rule 2, once for the whole system: every step is installed with the same `Authority`. **Free:** no model, no tool, no tracker or folder read, no `reach`, no book, delivery to the owner only; `reads.addresses` are whole addresses the thread was given unchanged, which the daemon fetches. **Full access:** as free, and it may read and write trackers of its space and read folders the bot may read, since it cannot call out. **A mandate:** everything else. A system with `reach`, that is one whose code calls a site itself or needs a key, always needs a sheet that names its sites, its secrets, what it reads and its disk; so does one with a `judge` step that has tools. |
| 5 | **Under a mandate a new version is covered** when its sites, secrets, reads, packages digest and disk are inside the sheet. Otherwise the bot asks for exactly what is more. `Mandates.bind` links every step to the mandate. Stop of the mandate holds every step (L42 rule 33). |
| 6 | **The old version runs until the new one may.** A version in force is one commit in `home/`: the files, and the `automation.json` of each step, written by code. Nobody edits those; an edit on disk stops the step as L19a's rule 4 says. `rollback` puts `previous_version` back in force when it is still inside what is signed; it needs no question. |
| 7 | **A system made in an `untrusted` context** raises one `notice` with undo, which is `rollback` or, for a first version, `remove`. A version that a repair run made counts as made in such a context. |

### L41a: Python and packages

| Rule | |
|---|---|
| 8 | **Python is supplied, not found.** macOS ships no Python a job may rely on. The daemon keeps one resolver (`uv`) and one build of Python under `toolchains/`, each fetched once from an address and checked against a SHA-256 that are both in `daemon/src/systems/toolchain.json`, a reviewed file in the repository. A wrong digest is refused. They are fetched on the first use of a Python system, so a host without one holds neither. |
| 9 | **`lock`.** In the sandbox, with network to the package index only, the resolver works out the versions for `pyproject.toml`: wheels only, and only files uploaded at least 7 days ago. The daemon then takes the SHA-256 of every wheel it fetched and writes `packages.json`. Its digest is what a sheet names and what full access accepts (L42 rule 7). A package that has no wheel for this Mac is refused by name: building from source would run code nobody reviewed. |
| 10 | **Install** unpacks exactly the files of `packages.json`, each checked against its digest again, into `env/<digest>/`, offline. Nothing is installed when a step runs. The same digest gives the same folder, so two systems share it. |
| 11 | **A step sees** its Python, its `env/`, its code, its input, and its own data folder, and nothing else of the host: L07's profile, with the sensitive list. `sh` and `js` steps use the system's shell and the daemon's Node. |

### L41a: steps

| Rule | |
|---|---|
| 12 | **A step is a job of the scheduler** (the runner `system`): occurrences, folding, missed runs, holds, delivery, quiet hours and the daily cap are L19a's. `missed` is always `run_once`: after downtime a step runs once, and `StepInput.missed` says how many firings it stands for, so code can fetch the days it lacks in one run. |
| 13 | **Nothing stays up.** A step starts, runs its commands in order, stops at the first that fails, and ends. A system has no process, no socket and no memory between runs. |
| 14 | **The host comes first** (R-168). A step starts only under L03's load mark and at normal memory pressure; it waits at most `waitMinutes` and then starts anyway. It runs at background priority with 2 worker threads. One step runs at a time on the whole host; the others wait in order of due time. Catch-up after a start begins 2 minutes later, one step at a time. |
| 15 | **Limits.** Wall time 300 seconds by default and 1,800 at most. Memory 1,024 MB by default and 4,096 at most: the daemon samples the footprint of the step's process tree every 2 seconds and kills it when over. 64 processes. Output 64 KB of result, 1 MB of log. A limit reached ends the occurrence as `failed` and names the limit. |
| 16 | **In.** Before the start, code writes `in/input.json` and, for each tracker in `reads`, its current rows as a file (at most 5,000 rows, else the step fails with the count); folders in `reads` are mounted read-only; the addresses in `reads.addresses` are fetched through L16's pipeline and placed as files. |
| 17 | **Out.** The step writes `out/result.json`, one `StepResult`. Anything else, a second object, or a size over the limit is `failed`. State is saved only with a result, as L19a's rule 17. |
| 18 | **What code does with a result.** `text`, `table` and `files` become cards marked "from the system <name>", delivered as the step says; `nothing` delivers nothing. `rows` are written through L24 with origin `system:<bot>/<slug>` into trackers in `writes`, as unverified values a protected field never takes. `pages` are checked and published (rule 46). `orders`, `fills` and `marks` go to the book (rule 30). |
| 19 | **Labels.** A result is `untrusted` when the system fetches anything, and `private` with the sources it reads when it reads a tracker or a folder. Its cards and rows carry those labels. |
| 20 | **A judgement step.** `judge` turns the step into a check: when the result has `wake`, one run of the bot starts with `judge.prompt` and `wake.context`, the tools named and the budget given, as L19a's rules 16 and 19 to 23 say. With no `wake` no model runs. The step counts as `check` for L19a's rule 53, so it may fire every 5 minutes; its cost line stands on the sheet. A system has no judgement step unless the owner's request needs wording or a choice that code cannot make. |

### L41a: sites and keys

| Rule | |
|---|---|
| 21 | **Without a sheet, no network.** A step of a free system, or of one under full access, gets no socket. What it reads from the web is in `reads.addresses`, fetched by the daemon. |
| 22 | **With a sheet**, a step reaches the sites in `reach.sites` through a `child` credential of L16's proxy, and no other. At most 4 connections at a time and 2,000 requests a run. The sites count as named by the owner. |
| 23 | **A key is never in the sandbox.** A secret is entered by the owner in the secure form and kept by the helper. A step asks for a keyed request by the name of a `KeyUse`: it sends plain HTTP to the proxy for `http://keyed.invalid/<name>/<path>`, and the proxy makes the HTTPS request to the `site` of that use with the secret in its place. The answer is passed through the redactor, so a service that echoes the key returns it masked. Neither the code nor a model sees the value. |
| 24 | **A contact line is a key too.** Where a service asks automated clients to name a contact in a header, that text is a secret of this kind, entered by the owner, and never in the repository or in code. |

### L41a: data, space, purge, backup

| Rule | |
|---|---|
| 25 | **Two kinds of data.** `store/` holds what the steps can build again from their sources. `keep/` holds what they cannot, at most 50 MB. A step that fills `keep/` beyond that fails. |
| 26 | **Space.** `diskMb` bounds `store/`, `out/` and `keep/` together; `env/` is counted for the host, 1 GB a digest. All systems together may hold 10 GB by default. At a bound the system is `full`, its steps fail with that word, and one notice says so. L03's disk floor stops every step. |
| 27 | **Purge.** The lane registers a `PurgePlace`. A purge that names a tracker, a folder, an account or a person removes `store/` and `out/` of every system that reads it, and the steps build them again from what is left. A purge of the system itself removes its data folder, its rows and its orders. |
| 28 | **Backup.** `home/` holds the code. The backup adds `keep/` and the three tables. `store/`, `out/` and `env/` are left out and built again. After a restore each step has the hold `restore` (L19a rule 14); the first run rebuilds, and `env/` is installed again from `packages.json`, each file checked against its digest. A file that no longer matches holds the system. |
| 29 | **Remove** takes the steps away at once and moves the data folder to `systems/.removed/` for 30 days, with Undo. Then it is deleted. |

### L41a: the paper book

| Rule | |
|---|---|
| 30 | **A book is a simulation** kept by the daemon for a system whose manifest has `book`. An `OrderIntent` is taken only when its `id` is new for that system, its instrument is in `instruments`, and it fits `perOrder`, `perDay` and `exposure`, counted as L43 counts them. A refused one is recorded with the number that refused it. |
| 31 | **No fill from the past.** A fill is taken only for an open order, from a later run, with `fill.at` after the order's `at`. Code adds `costBps` to each side. Marks value the open positions. Positions and cash are worked out from these rows. |
| 32 | **Paper days.** `paperDays` counts the distinct days, in the owner's days, on which that exact version ended a run with a mark. A new version starts at 0. |
| 33 | **Checks a book needs.** A version with a book goes in force only when its tests ran three checks of the shipped kit and all passed: signals worked out on data cut off after a day are equal to those worked out on all the data, for every day up to it (no look-ahead); the backtest counts a cost on every trade; and the universe of each past day is the one recorded for that day, or the report is stamped "survivors only". Code reads the record of the checks, not the bot's word. |
| 34 | **Words.** Every card and page of a system with a book carries one fixed line, added by code: "Past and paper results. Not a forecast." A result whose text holds a word of the forecast list is `failed` with `forecast_wording`. |

### L41a: health and repair

| Rule | |
|---|---|
| 35 | **Health is worked out by code** from occurrences, with no process: `late` when a step's last success is older than twice its period or a firing was skipped as too late; `failing` at three failures in a row; `held`, `paused`, `stopped`, `full`. `asOf` is the date the step itself gave for its data. |
| 36 | **Told once.** A state other than `ok` is one line in the next morning card (`registerBriefSection`), and `failing` also one `notice`. A system that is `ok` says nothing about itself. |
| 37 | **Repair.** At the third failure in a row, when the system is bound to a mandate whose balance allows it, one run of the bot starts with the last three logs, as untrusted text, and the code. It may propose a new version, which must pass its tests and stay inside the sheet. One repair for each run of failures, two a week for a system, 0.50 dollars each at most. The result is one card: what changed, in files and lines counted by code, or "could not repair". A free system is not repaired by itself: the notice offers "Ask the bot to fix it". |
| 38 | **First runs are shown.** The first run of each step of a new version delivers its result to the inbox, whatever `delivery` says. |

### L41a: the worked examples

Each is a fixture under `evals/systems/` with recorded data, and a test.

| Rule | |
|---|---|
| 39 | **Stock research, on paper.** One sheet: the sites of a market-data service and of the regulator's filings, two secrets (the data key, the contact line), the packages, 2 GB of disk, a balance for repairs. Steps, all code: `ingest` after the close (daily bars of the universe, adjusted; `missed` fills the gap); `filings` weekly (company facts, each taken by the date it was filed, never the period it reports); `research` weekly (features, a screen, a walk-forward backtest with costs, the three checks of rule 33); `rebalance` monthly (order intents at a limit; fills next run from the next bar); `report` each market morning, as a section of the morning card; `watch` every 15 minutes in market hours, which reports only when a stop or a target is crossed. 0 model requests a day. Real orders are L43b. |
| 40 | **Household spending.** Reads a folder of statement files the owner exports, with no network. Steps: `import` when a file appears; `month` on the first of each month: totals by category, charges that are new or rose by more than 10 percent. Under full access it is not asked about, since it cannot call out. Without full access it asks once, for reading the folder. |
| 41 | **A running log.** No network and nothing read. A form takes distance and time; `log` stores the entry in `keep/`; `week` on Sunday writes pace and a plan as a page. It is free on day one. Until L41b the form is a message to the bot and the page is a table card. |
| 42 | **A price watch** is no system: one address the owner gave, a script and a card are a free automation of L19a. The guide of L19a says so. |
| 43 | **Sources for the examples are examples.** The fixtures name no provider. The lane's notes cite, as read on 2026-12-23, the terms that shaped the rules: a free market-data plan that gives one exchange's feed, 200 historical calls a minute and consolidated data only when 15 minutes old (https://docs.alpaca.markets/us/docs/about-market-data-api); filings data that needs no key, allows 10 requests a second and asks for a declared contact (https://www.sec.gov/search-filings/edgar-application-programming-interfaces). |
| 44 | **Cost of the three, a month,** at the price list: 0 dollars of model money while they run. Building them is a run of the owner's, counted like any turn. A data plan the owner buys is outside the balance, and the sheet says so in words. |

### L41b: pages and small apps

| Rule | |
|---|---|
| 45 | **A page is data.** The apps draw the blocks of a `Page` with their own views. There is no HTML, no web view, no script, no picture from an address and no link that opens by itself: a page loads nothing from outside and navigates nowhere. Every string is shown as plain text. |
| 46 | **Checked on the way in.** Code validates each page against the schema and the limits and refuses the whole result on a fault. A page of a system with a book gets the line of rule 34 from the app. |
| 47 | **One typed bridge.** A page's data comes only from `GET .../pages/{page}`. A form or a button posts `{step, form}` to `.../submit`, with the values typed by the field kinds; that starts one occurrence of the step, with the key `p:<client op id>`. |
| 48 | **What the owner types is the owner's.** Form values are labelled as the owner's own words. They are stored only by the step, in `keep/`. |
| 49 | **A button cannot do more than its step.** A step started from a page runs under the same authority as any firing. `confirm` asks "Run <label>?" in the app first. |
| 50 | **Where pages live.** The screen "Systems" lists each system with its health in one line, its pages, Pause, Roll back and Remove. A page can be pinned to the app's first screen. Both apps, from the shared packages. |
| 51 | **Fresh or dated.** A page shows `asOf` and the time of the run that wrote it. While its system is not `ok` the page says so above its first block. |
| 52 | **Offline.** The last page is kept in the app's sealed store and shown without the daemon; a form waits in the outbox. |
| 53 | **Labels.** A page carries the labels of its system. A page of a system that reads a private source is content and is purged with it. |
| 54 | **Charts** are drawn by the platform's own chart views. A series that does not fit the limits is refused, not thinned. |

## Files

```
L41a  daemon/src/systems/{manifest,versions,propose,digest,authority,runner,limits,input,result,labels}.ts
      daemon/src/systems/{toolchain,lock,env,keyed,book,health,repair,space,purge,backup,remove}.ts
      daemon/src/systems/toolchain.json   daemon/assets/kit/ (the Python kit: input, result, keyed, book, checks)
      daemon/src/tools/system/   daemon/src/gateway/routes/systems.ts   daemon/src/store/migrations/
      daemon/src/web/ (the keyed request in L16's proxy, rule 23)   proto/schema/ (the names of 13.4)
      evals/systems/{stocks,household,running}/   daemon/test/systems/
L41b  daemon/src/systems/pages.ts   apps/shared/Packages/ (blocks, the screen "Systems", forms; iPhone and Mac)
      daemon/test/systems/pages/
```

## Tests to write first

**L41a**

| Test | Level | Proves |
|---|---|---|
| `system.propose`, `system.versions` | integration | A failing test, an untrusted file, an oversized folder: no version. The old version runs until the new one may. Rollback inside the sheet; an edit on disk stops the step |
| `system.authority` | integration | Free, full access and mandate, one case each, and each change that moves a system up: a site, a key, a tracker, a folder, a book, a judge with tools. Stop of the mandate holds every step |
| `step.no_network` | integration, macOS | ST-90: a free system and one under full access open no socket; `reads.addresses` arrive as files; a canary in the code, in a file name and in the state reaches no fake |
| `step.sites` | integration, macOS | Under a sheet: the named sites answer, any other is refused by the proxy; 5 connections and 2,001 requests are refused |
| `key.never_seen` | integration, macOS | ST-91: the secret is in no file, environment, argument, log or result of the step; a service that echoes it returns it masked; a `KeyUse` for another site is refused |
| `env.pins` | integration, macOS | ST-92: a wheel whose bytes differ from `packages.json`, a package 6 days old, one with no wheel and one of unknown age are refused; install is offline; the same digest twice gives one folder |
| `step.limits` | integration, macOS | Time, memory, processes, output and log: each ends `failed` with its name; the process tree is gone |
| `step.busy_host` | integration | Over the load mark and at memory pressure: the step waits and starts at `waitMinutes`. Two due steps run one after the other. Five firings missed in a day down: one run with `missed` 5, beginning 2 minutes after the start |
| `step.sleeps` | integration, macOS | 5 systems, none due, for an hour: 0 child processes, 0 model requests, and the daemon's memory stays inside its idle budget |
| `result.shapes`, `result.labels` | unit | Each field at and over its limit; two objects; no file. Labels for a system that fetches, reads a tracker, reads a folder |
| `judge.default_none`, `judge.wake` | integration | No `judge`: 0 model requests in 30 days of the three examples. With one: a model runs only on `wake`, inside its budget |
| `book.orders`, `book.days` | integration | A repeated id, an instrument off the list, each of the three numbers; a fill before its order; cost added. Days counted for the exact version, distinct, in the owner's days |
| `book.checks`, `book.words` | integration | A system that peeks one day ahead, one with no cost, one with today's universe on past days: no version. A text with "expected return": `failed` |
| `health.states`, `repair.bounds` | integration | Each state from occurrences alone; one line in the morning card; nothing when `ok`. One repair a streak, two a week, 0.50 dollars; a repair that would add a site asks |
| `space.bounds`, `purge.rebuild`, `backup.keep`, `remove.undo` | integration | `full` at each bound. A purge of a folder empties the stores of the systems that read it, and they rebuild. A restore brings `keep/` and the book back, holds the steps, and installs `env/` again by digest. Undo within 30 days |
| `examples.stocks`, `examples.household`, `examples.running` | journey | The three fixtures, 30 days each on the fake clock: every step runs, the reports match the recorded ones, 0 model requests, 0 sockets for the last two |
| `journey.S14` | journey | From a request to research stocks to the first morning report on paper: 1 ask (the sheet), then 30 days with 0 asks, 0 model requests and one report each market morning |
| `daemon.systems` | integration, macOS | The built daemon installs the running log through the public routes and runs one step |

**L41b**

| Test | Level | Proves |
|---|---|---|
| `page.schema`, `page.no_outside` | unit, integration | Each block at and over its limit. A page with a link, an address in every string field and an HTML fragment: shown as text, 0 requests from the app |
| `page.form`, `page.offline` | integration | A form starts one occurrence with typed values, once across a retry; the values are the owner's words. The last page shows with the daemon off; the form waits |
| `page.parity` | integration | L35a's parity test: every block and the screen "Systems" on both platforms |
| `page.health`, `page.book_line` | integration | A page of a failing system says so; a page of a system with a book has the fixed line |

## Gate

**Gate, L41a**

| Command | Passes when |
|---|---|
| `pnpm test:area systems` | All green on the fake clock |
| `step.no_network`, `key.never_seen`, `env.pins` | 0 sockets without a sheet; 0 places the secret can be read; 0 files installed that differ from their digest |
| `step.sleeps` | 0 child processes and 0 model requests in an idle hour with 5 systems |
| `step.busy_host` | A step waits at most its `waitMinutes`; never 2 steps at once; 5 missed firings give 1 run |
| `step.limits` | A step over 1,024 MB is gone within 4 seconds; one over its time within 2 |
| `examples.*` | 0 model requests in 30 days for each example |
| `pnpm evals --journey S14` | 1 ask, then 0 |
| `idle.still_day` with the three examples installed | 0 model requests and 0 dollars |
| `pnpm test:area scheduler`, `pnpm test:area policy`, `pnpm check` | Green |

**Gate, L41b:** `pnpm test:area systems` and the parity test green; `page.no_outside`: 0 requests; a form to its
page again in at most 3 seconds on the fixture.

## Security requirements

| Id | How |
|---|---|
| SEC-197 | Rules 4, 21 to 23: no network without a sheet; sites and keyed uses only as the sheet names; the key outside the sandbox |
| SEC-198 | Rules 8 to 10: pinned toolchain, wheels only, each file checked by digest, nothing installed at run time |
| SEC-199 | Rules 45 to 49: a page is data, loads nothing, and a form can start only its step |
| SEC-077, SEC-083, SEC-084 | Rules 3, 11, 15: every step in L07's sandbox with limits; untrusted code refused |
| SEC-192, SEC-193 | Rule 4 is L42's free test; rule 5 binds every step to one mandate |
| SEC-024 | Rule 19 |

## Audit notes

1. Write private text into a free system every way code can hold it, and look for one request.
2. Find the key: in the environment, in `/proc`-like listings, in a log, in an error of the proxy, in a redirect.
3. Change one byte of a wheel after `lock`. Add a package between `lock` and install.
4. Make a step fork, sleep and ignore signals at each limit.
5. Make the book fill an order with yesterday's price, and make the checks pass by editing the record.
6. Put an address, a script and a deep link into every string of a page.
7. Count processes and model requests on a still day with ten systems.

## Defaults for open points

| Point | Default |
|---|---|
| The resolver and its flags | `uv`, licensed under Apache-2.0 or MIT. Its documentation (read 2026-12-23) says `--no-build` does not build source distributions but still builds first-party and editable packages, so the project itself is never installed (`--no-install-project`) and nothing is editable; `--exclude-newer` takes a duration such as `7 days` and compares each file's upload time; `--offline` uses only what is on disk; the default link mode on macOS is a clone (https://docs.astral.sh/uv/reference/cli/, https://docs.astral.sh/uv/concepts/resolution/). The pages read do not say that hashes in its lock file are checked at install, so rule 9 has the daemon take and check every digest itself. If a flag behaves otherwise in `env.pins`, the test wins and the builder reports it |
| The build of Python | One `install_only` archive of the standalone builds the resolver's documentation names (https://docs.astral.sh/uv/concepts/python-versions/), the newest stable minor, pinned by digest in `toolchain.json`; downloads by the resolver itself are turned off |
| Memory limit | The daemon's own sampling decides. `taskpolicy -m`, which the manual page of macOS describes as a memory limit in MiB, is added only if `step.limits` shows that it ends the process |
| The sandbox | L07's, whatever E6 settled. The manual page of `sandbox-exec` calls it deprecated; this lane adds no second mechanism |
| The forecast list | "expected return", "will return", "guaranteed", "sure to", "target return", "forecast", for each language the lint covers |
| Languages of a step | Python first; `sh` and `js` as L19a has them |
| A system's own thread | Its cards go to one thread named after it, in the bot that owns it |
