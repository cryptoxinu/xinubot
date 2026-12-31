# L19. Scheduler and automations

| | |
|---|---|
| Phase | L19a: 2 (moved from 3 by R-458; its needs did not change). L19b: 3 |
| Size | L19a: M. L19b: M |
| Needs | L19a: L03, L06, L07, L09b, L11, L16, L42c. L19b: L14, L19a |
| Unblocks | L19a: L19b, L25a, L27b, L41a, L89c. L19b: L20b, L21, L22, L23, L24, L25b |
| Branch | `lane/L19a-scheduler`, `lane/L19b-triggers` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Added by section 28 (CHANGES 318)

L19a takes six things before it is built. Each is a seam or a field; the behaviour behind them is lane L91a's.

1. **Delivery asks one module.** Rules 25 to 27 live in `daemon/src/attention/` behind
   `Attention.offer(item): Decision`, which this lane installs as L09b's `PushGate`. Nothing else in the scheduler
   decides whether something pushes. The list of what is exempt is data of that module. Every decision writes one
   row to `attention_log` with ids, a kind, a channel and a reason code, and no text.
2. **`delivery.notify` is a ceiling.** `push` means "may notify"; the module may answer less. The cost line and
   the sheet say "may notify you".
3. **A reminder is stored in a form that can grow.** The record holds `when` as a tagged union with the members
   `at` and `every`; `every` accepts the calendar standard's recurrence text beside the five words and a cron
   expression; `unless`, `nag`, `doneWhen` and `last` are optional fields of the schema that answer `unsupported`
   with the kind `not_built` until L91a.
4. **Firings have ids a device can hold.** `GET /reminders/upcoming?limit=&days=` lists the next firings of all
   bots with `firingId` (`rem:<bot>/<slug>:<trigger key>`), `rev`, the time as an instant and as local parts with
   the zone rule, the text and the card's actions. The `reminder` card and its push carry the same `firingId` as
   their notice id. `POST /reminders/held` takes `{deviceId, held: [{firingId, rev}]}`. Before the push of a
   firing the sender asks `HeldFirings.speaks(deviceId, firingId, rev)` and sends that device no alert when the
   answer is yes. In this lane the table is empty and the answer is no.
5. **A hook before a reminder fires:** `ReminderChecks.before(firing): 'fire' | 'skip' | { moveTo }`, called in the
   transaction of the occurrence; the default is `fire`.
6. **The morning card's parts can be put together at any time:** `Brief.compose(now)` returns the sections of rule
   44 for each space without sending anything; the 07:30 card calls it.

**From L40 (CHANGES 457).** A run without the owner keeps in `runs.stand_ins` who worked in the place of the model that
was chosen, and why; this lane shows it with the run, in the words of `daemon/src/model-control/labels.ts`.

Rule 51's "up to 30 days late" holds for a firing no device held, and rule 52 is read with R-449: one speaker for
each reminder.

## Goal

Bots can act without being asked: at a time, when a message, file, page or tracker changes, or when another program
calls in. A reminder simply works: it is made from the owner's words, costs no model call when it fires, and needs no
approval. Work that code can do is done by code, and code says so and says what a job costs a month. A check that finds
nothing costs no model call and sends nothing, and a day on which nothing changed costs nothing at all. No firing is
lost and none runs twice. Each automation runs only in a version that is free, covered by what the owner signed, or
signed itself (R-154, R-155), inside a budget the owner saw, and stands still while any cause holds it. The morning is
one card.

## Slices

Each slice is built, gated, audited and merged alone.

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L19a, scheduler | 2 | L03, L06, L07, L09b, L11, L16, L42c | 1 to 32, 44 to 61 | "Files", first list | First test table | "Gate, L19a" |
| L19b, triggers | 3 | L14, L19a | 33 to 43, 62, 63 | "Files", second list | Second test table | "Gate, L19b" |

Until L19b is merged the schema accepts every trigger, and enabling any but `cron` and `once` answers `unsupported`.

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-013, R-015, R-016, R-020 (step 6), R-026, R-070, R-071, R-080, R-084, R-101, R-107, R-117 (g),
  R-120, R-122; R-153 to R-157 and R-163 (what is free, what a term covers, full access); R-165 to R-168
- `07-contracts.md` section 2 rows `automations`, `occurrences`, `deliveries`, `system_jobs`, `cursors`, `devices`,
  `proposals`, `runs`, `folders`; section 3 (`automation.changed`, `record.changed`, `inbox.changed`); section 4 rows
  `/automations`, `/snapshot`, `/sync`, `/hooks/{hook}`, `/cards/{id}/seen`, `/proposals`; section 5 (`notice`,
  `digest`); section 6 row `schedule`; section 7 (`OwnerBody`, `AutomationRef`, `ActionContent`, `Labels`,
  `DaemonModule`); sections 9 and 11; section 10 (`automation.json`, "Trigger union")
- `02-architecture.md` sections 5, 8 ("Kill switch", spending limits), 11; `03-decisions.md` D04, D24
- `04-security.md` the ids under "Security requirements"; ST-17, ST-47, ST-53, ST-85
- `06-verification.md` sections 3 (the rows on quiet days), 4.8, 4.13 (priority and share rows, the two quiet days);
  `01-product.md` scenario S7
- "Interfaces". L19a: L03 (queue, limits, `registerSystemJob`), L06 (`setUnattendedGate`), L07 (`SandboxRunner`), L09b
  (`PushGate`), L11 (`home/`), L16 (`EgressProxy`, fetch). L19b: L14, L07 (folders)

## What is there already

Read on `build/next` after the vault was merged (L80a). Where the plan and the code differ, the code is the fact. This
section is for L19b; L19a is not merged.

| Fact | Where | What follows |
|---|---|---|
| Nothing of the scheduler is built. The engine has the two seams it will use: `registerSystemJob(name, schedule, fn)` and `setAutomationGate(fn, accounts?)`; the tables `automations`, `occurrences`, `deliveries` and `cursors` are in the schema | `daemon/src/engine/registry.ts`, `proto/schema/store.json` | L19b opens when L19a and L14 are merged and takes `fire`, `registerGate` and the holds from L19a's code |
| What a site asks of programs is read by a built port: `robots(origin, path)` answers `allowed`, `disallowed`, `none` or `unreachable`, kept for a day | `daemon/src/web/robots.ts`, port `robots` | Rule 63. A page that is watched every few minutes is the case R-379 speaks of, and the brief did not ask |
| The places that ship with us, for a `registered` source | `daemon/src/sources/origins.json`, port `reviewedSources` | Rule 39 reads them through the port and holds no list of its own |
| The helper stores and reads a named secret | `system.secret_put`, `system.secret_get` in `proto/schema/helper.json` | Rule 62: the key of a hook is made by code and stored there. No form takes it |
| No connector and no tracker is built | `PROGRESS.md` | `message`, `calendar` and `tracker` are tested with fixture sources (`source.fixtures`); enabling one before its lane is merged answers `unsupported`, as rule 36 says |

## What only the owner can give

| What | When | Without it |
|---|---|---|
| One signature when an automation with a trigger is enabled (L19a's rule 3) | When he asked for it in a sentence and the card is in front of him | It stays disabled |
| For a hook: he pastes the key the card shows into the program that calls | Once, right after enabling | That program's calls answer 401 |
| Nothing else. No key to invent, no folder to pick from a list, no page to describe: the sentence names it | | |

## In scope

- **L19a.** Reminders; the order code, check, model, with the line that says how a job runs and what it costs a month;
  the offer to turn a mechanical job into code; the guide a bot reads before it makes a job; the two gates on quiet
  days. `automation.json`, its versions and approval; occurrences; `cron` and `once`; gates, script jobs and jobs
  shipped in `xinud`; budgets
  and priority; delivery, quiet hours, daily cap; holds; the morning card; `nextExpectedAt`; silence limit; catch-up;
  the `schedule` tool; the `/automations` routes; the automation items of `GET /inbox`; L03's system job registry, taken
  over with its table. In L03's host sample and L08's report, the memory pressure state (rule 59). The names of
  `07-contracts.md`, section 13.2, with their migration.
- **L19b.** The trigger framework and the triggers `message`, `calendar`, `tracker`, `file`, `webhook`, `event_source`,
  `bot` and `group`. Those whose source arrives with a later lane are tested with fixtures.

## Out of scope

| Do not add | Owner |
|---|---|
| A heartbeat, or a model call that asks "is there anything to do?"; a public webhook address or relay | nobody (D24, GAP-27) |
| Mail, Slack, text, Telegram and calendar sources; the 07:25 gather of mail; sections of the morning card for meetings and deadlines; tracker rows and the reminders that follow a row (a rental car, a trip) | L20b, L22, L23, L37, L21; L20b; L21, L24; L24 |
| Items in the owner's Apple Reminders lists | L23. A reminder lives in one place: here, or in Apple's list when the owner asks for that (rule 52) |
| Jobs of a system a bot builds; Python | L41. This lane runs them through `registerJob` |
| The route `GET /inbox` and its other items; the push sender | L02; L09b |
| Inbox screen; automation screens, in `apps/shared/Packages/` for iPhone and Mac; Pause, Stop and the dispatch barrier; restoring a backup | L25a; L25b; L03, L08; L34 |
| Scripts of imported automations | L31; until then enabling one answers `unsupported` |

## Interfaces

**`bots/<bot>/automations/<slug>/automation.json`.** Unknown fields are refused. The folder and `slug` must match.

```ts
interface Automation {
  name: string; slug: string;
    prompt?: string;  script?: Script;                    // exactly one of prompt, script, job, task; prompt at most 8,000
  job?: { runner: string; params: JsonObject };         // code shipped in xinud, registered with registerJob
  task?: { name: string; inputs: Record<string, string> };   // R-384: a taught task of this bot; run by L89c's runner
  why?: string;                                         // a prompt with no gate: why a model each time, 20 to 200
  trigger: Trigger;  gate?: Script | { builtin: string; params: JsonObject };        // gate only with prompt
  delivery: { space: string; notify: 'push' | 'inbox' | 'log' | 'brief' };           // brief: a section of the morning card
  brief?: true;                                         // this is the morning card, of the primary bot; at most one enabled
  tools: string[];                                      // a subset of the bot's tools (rule 2); the run has no others
  budget: { perRunMicro: number; perDayMicro: number };
  model: 'background' | 'primary';  missed: 'run_once' | 'skip';  priority: 'low' | 'normal' | 'high';
  stopAfterResults?: number;  expiresAt?: number;
  provenance: 'user' | 'bot' | 'template' | 'imported' | 'system';       // system: a step of an L41 system
}
interface Script { language: 'sh' | 'js'; source: string; timeoutSeconds?: number;    // source at most 16 KB
  reads?: string[] }    // whole addresses, at most 5, each given to the thread unchanged: the daemon fetches them
type Trigger =
  | { kind: 'cron'; expr: string; tz: string; window?: number }          // 5 fields; IANA zone or 'owner'; window in minutes
  | { kind: 'once'; at: number }  | { kind: 'webhook'; hook: string }
  | { kind: 'file'; path: { folderId: string; relPath: string } }
  | { kind: 'tracker'; space: string; collection: string; when: { op: 'created' | 'updated' | 'removed'; field?: string; equals?: string } }
  | { kind: 'bot'; bot: string; event: 'run_succeeded' | 'run_failed' | 'task_done' }
  | { kind: 'event_source'; source: Source; extract: Extract; state: 'changed' | 'new_items' | 'crossed'; filter?: Filter; cooldown: number }
  | { kind: 'message'; account: string; filter: Filter }
  | { kind: 'calendar'; account: string; before?: true; after?: true; offset: number }              // minutes
  | { kind: 'group'; any: Trigger[] };                                   // 2 to 5 members, no nested group
type Source = { type: 'web'; url: string; everyMinutes: number } | { type: 'registered'; name: string; params: JsonObject }
  | { type: 'file'; path: { folderId: string; relPath: string }; everyMinutes: number };
type Extract = { type: 'text' } | { type: 'css'; selector: string } | { type: 'json_pointer'; pointer: string };
type Filter = { field: string; op: 'contains' | 'equals' | 'above' | 'below'; value: string | number }[];

// L19a
interface Firing { key: string; event?: JsonObject; labels: Labels }     // key becomes trigger_key
function fire(t: Tx, a: AutomationRef, f: Firing): 'created' | 'folded' | 'repeat';   // in the caller's transaction
interface GateInput { v: 1; bot: string; automation: string; occurrenceId: string; dueAt: number; now: number;
  state: JsonValue | null; events: JsonObject[];
  recorded?: { url: string; blob: string }[] }                           // test only: blobs of this run's `web_fetch`
interface GateOutput { wake: boolean; context?: string; state?: JsonValue             // 8,000 characters; 64 KB
  isAll?: true;                          // of a check of ours: the run gets `context` and nothing of the events (R-635)
  forRun?: JsonValue }                   // of a check of ours: kept for its run alone and gone with it, 1 MB
function registerGate(name: string, fn: (i: GateInput, params: JsonObject) => Promise<GateOutput>): void;
type JobOutput = { result: 'nothing' | 'report'; text?: string; card?: CardDraft; state?: JsonValue;
  wake?: { context: string } };          // a job with a judgement asks the scheduler for one model run, rule 16
function registerJob(name: string,                                       // no model call inside; L41 registers `system`
  fn: (i: GateInput & { missed: number }, params: JsonObject, signal: AbortSignal) => Promise<JobOutput>): void;
type Authority = { by: 'free' } | { by: 'full_access' } | { by: 'mandate'; mandateId: string; grantId: string }
  | { by: 'signed'; ref: AutomationRef };                                // why a version may run, rule 2
type CostLine = { form: 'code' | 'check' | 'model'; runsPerMonth: number; modelRunsPerMonthMax: number;
  monthMicroMax: number; words: string };                                // rule 54
interface Automations {                                                  // port `automations`; the tool, the routes, L41
  propose(t: Tx, a: Automation, ctx: { bot: string; runId?: string; labels: Labels }): { version: number; free: boolean };
  install(t: Tx, id: AutomationId, version: number, why: Authority): void;                // writes the file, enables
  costLine(a: Automation): CostLine }
interface Reminder { slug: string; text: string; nextAt: number | null; every?: string; tz: string; late?: boolean }
type HoldCause = 'owner' | 'budget' | 'restore' | 'unread' | 'failures' | 'mandate' | `account:${string}`;
interface Holds {                                                        // L34 sets `restore`, L36a `account:<id>`
  add(t: Tx, on: AutomationId | 'all' | { account: string }, cause: HoldCause): void;      // account: every one naming it
  end(t: Tx, on: AutomationId | 'all' | { account: string }, cause: HoldCause): void }     // only the cause one set
interface AutomationDigests {                                            // L11's port `automationDigests`, rule 46
  affected(bot: string, next: { tools: string[]; mode: string }): AutomationRef[];
  approve(t: Tx, refs: AutomationRef[]): void }
function registerBriefSection(name: string, fn: (space: string, now: number, since: number) => Promise<Section>): void;
// since: when the last morning card went out (R-636). JobParts.anyHour: what the job tells passes quiet hours, six times a day.
interface NextDelivery { at(): number | null }                           // L02's port, for `/snapshot` and `/sync`
// L19b
interface TriggerSource { name: string; everyMinutes: number;            // connector lanes register one, or call fire
  nextAt?(a: AutomationRef, state: JsonValue | null): number | null;     // a known time, earlier than the next poll
  recheck?(f: Firing): JsonObject | null;                                // before start and delivery; null: `gated_out`
  poll(a: AutomationRef, state: JsonValue | null): Promise<{ firings: Firing[]; state: JsonValue }> }
function registerTriggerSource(s: TriggerSource): void;  function sourceChanged(name: string): void;    // poll now
```

| Part | Contract |
|---|---|
| Digest | The digest of a version is SHA-256 of the canonical JSON of the file, the tool list resolved for the bot, the bot's mode and the `binding` of each account the file names. The owner signs it as an `AutomationRef`, and `approved_digest` holds it. `AutomationId` is `{bot, slug}`; `DigestItem` is an item of the `digest` card. |
| Trigger keys | , unique for each automation: `t:<due UTC ms>` (`cron`, `once`), `l:<local date and time>` (`cron` with fixed hours and `tz: owner`), `n:<client op id>` (run now), `f:<path digest>:<size>:<modified ms>`, `w:<delivery id>`, `r:<record_history id>`, `b:<run or task id>:<event>`, `e:<digest of the new value>:<count of earlier changes>`. Connector sources choose a stable item key. |
| Watcher state | is the `cursors` row with `account_id` `aut:<bot>/<slug>` and `stream` `state`. |
| Script output | is one JSON object: `GateOutput` for a gate, `{result: 'nothing' \| 'report', text?, state?}` for a `script` job, same sizes. **Run log**: `logs/automations/<bot>/<slug>.jsonl`, the newest 1,000 finished occurrences with times, result, reason, run id and cost, and no text. The `occurrences` table is the truth. |
| Modules | `scheduler` (L19a) and `triggers` (L19b), neither core. `scheduler` calls L03's `setAutomationGate` in `wire` (the approved version, no hold, the bot not archived), provides `fire`, `registerGate`, `Holds`, `automationDigests`, `registerBriefSection` and L02's `NextDelivery` as the port `nextDelivery`, and requires the ports of L03, L06, L07, L09b, L11 and L16; `triggers` provides `registerTriggerSource` and requires `fire`. While `scheduler` is off nothing fires; at its next start rule 13 decides what is still run. |

**Tool `schedule`** (deferred). `bot` is always the calling bot.

| Operation | Parameters | Effect |
|---|---|---|
| `list`; `test_gate` | `slug?`; `slug`, or `script` with `state?` and `events?` | read |
| `guide` | none | read: the text of rule 55 |
| `remind` | `text` (1 to 500), `at?` (a local date and time) or `every?` (`day`, `weekday`, `week`, `month`, or a cron expression), `tz?` (an IANA zone; `owner` by default), `until?` | internal_write |
| `disable`, `run_now` | `slug` | internal_write |
| `create`; `update`; `enable` | `automation`; `slug`, `automation`; `slug`, `version` | internal_write when the automation is free (R-155); otherwise external_effect with the condition `automation` (R-154) |

`test_gate` runs a script once, offline, in every mode, on recorded input (rule 7) and returns output, exit code and
time, labelled untrusted. It saves no state, starts no run and sends nothing.

**Routes**: `GET /automations`, `PUT /automations/{bot}/{slug}`, `POST .../state` (`pause`, `disable`), `POST .../run`,
and `POST /automations/enable` (**K**). Reminders: `POST /reminders` `{bot, text, at?, every?, tz?, until?}`, made by the
owner in the app with no model call, and `POST /reminders/{bot}/{slug}/state` with `done`, `snooze` (`until`), `edit`
(the same fields), `remove` or `undo`. Both need only the device.

**Card `reminder`** (created by `engine`): `{text, dueAt, late?, every?, source?}`. Owner actions: done, snooze (10
minutes, 1 hour, tomorrow at 09:00, or a time), edit. `source` names what was being read when a bot made it in an
`untrusted` context. The push of a reminder carries the actions "Done", "In an hour" and "Tomorrow", which post to the
state route without opening the app (L09b's notification category `reminder`).

**Webhook** (L19b). `POST /v1/hooks/{hook}`, body at most 256 KB. Headers: `X-Xinu-Timestamp` (UTC seconds),
`X-Xinu-Delivery` (1 to 128 of `A-Z a-z 0-9 _ -`), `X-Xinu-Signature`: `v1=` and the hex HMAC-SHA256 over
`timestamp.delivery.body`. The key is the secret `hook.<hook>`, made by code (rule 62); nobody types one. The reply is 202 `{occurrenceId}`.

## Behaviour

### L19a: versions and approval

| Rule | |
|---|---|
| 1 | The file in `home/` is always the approved version. A new one, from `PUT`, the tool or `Automations.propose`, goes through rule 2: it is installed at once, or it waits as a `proposals` row of kind `automation`. The approved version keeps running while a new one waits. |
| 2 | **Why a version may run** (R-153 to R-155, R-163). Code decides once, when the version is installed, and stores the answer with it as its `Authority`; a version bound to a mandate stays bound and is never judged as free or by full access afterwards (L42 rule 27). **A mandate:** everything it does is inside the mandate it was accepted under. **Free:** it calls no model, has no tool, reads and writes nothing of the owner's, tells only the owner; each address in `reads` and in its trigger was given to its thread unchanged (L16's `AddressRecord`) and is kept with the version. **Full access:** it changes only the owner's own things. **Otherwise** it waits as a proposal for one signature: the card shows the cost line of rule 54, the full prompt or script, gate, the addresses it reads, trigger with the next three times in local time, budget, priority, tools, space, accounts, expiry and provenance, and offers "From now on". A card that cannot show everything offers only `deny`. Before every firing code checks that the stored answer still holds: the same files, the mandate in force, the free test still true. A version that no longer passes stops as rule 4 says. No signature on a version gives a script the network: a script never has it, and code that must work out an address is a system (L41). **A watch the owner asked for** starts at once, with its cost line and Undo, when it was asked for in the owner's own words, reads only whole addresses given in the thread, has no tool, tells only the owner, calls its model only behind a check that found something, and can cost at most 5 dollars a month inside the signed limits. Any other job with a model takes one signature (R-582). **The tools of a version** are refused unless the bot's list (`tools.allow`, L11 rule 20) names them; without it they pass only when the registry knows the tool, it is of no server, and every operation that the name stands for reads or writes in here alone, and never for a bot that is `read_only` or a run below another. |
| 3 | **One sheet, one signature.** `POST /automations/enable` carries one `automation` body with an `AutomationRef` for each automation: a new version, several of a recipe, or ones to start again. The sheet lists each with the contents of rule 2. One digest that no longer matches refuses the whole body, and nothing is enabled. On success with `purpose: 'enable'` the files are committed first; then one transaction sets `approved_version`, `approved_digest` and `enabled` and ends the holds `owner`, `budget`, `failures` and `restore`. A crash between the two enables none. With `purpose: 'restore'` (R-132) each digest must be the one already approved, no file is written, and the transaction ends the hold `restore` and nothing else: every other hold, the counters and `enabled` stay, so what the owner had paused or switched off before stays so. |
| 4 | **Before every firing**, `run_now` and catch-up included, code computes the digest again and starts only when it equals `approved_digest`, `enabled` is set, `holds` is empty and the bot is not archived. On another digest the occurrence is `skipped` and one `notice` shows what changed: an edit on disk (which L11 also raises as a `home_edit` proposal), tools, mode, or a new `binding`. Nothing fires until that digest is signed or the approved one is back. |
| 5 | Disabling and pausing are always allowed and need no signature; `pause` adds the hold `owner`. From an `untrusted` context `schedule.disable` raises a `notice` with undo, also for an alarm or a timer (R-709), and undo restores only the same approved digest and ends no hold. `run_now` creates an occurrence under rule 4 and is refused, with the cause named, where a firing would be. A bot's `update` needs no yes only where the version in force needed none and is the bot's own; what the owner made or signed asks. Its `enable` needs none only for what the bot itself switched off. Both raise the notice with undo in an `untrusted` context, and neither touches a name that begins with `r-`, which is a reminder (CHANGES 791). |
| 6 | Code sets `provenance`. Imported and template automations arrive disabled. Sites on a sheet the owner signed count as named by the owner, for that automation's runs. |
| 7 | **A script is tested offline**, whatever the bot's mode and approved or not: no network credential and no socket. A script reads pages with one shipped command, `get <url>`. In a firing it answers from the bodies the daemon fetched for `reads` just before the start, through L16's fetch with every guard, and says "not declared" for any other address. In a test it answers only from `recorded`, the pages this run has already read with `web_fetch`, and says "not recorded" for any other address. State and events of a test are the ones passed in. |

### L19a: time and occurrences

| Rule | |
|---|---|
| 8 | The scheduler sleeps until the nearest `next_due_at`, at most 60 seconds. It makes no model call and starts no process unless something is due. All time comes from `Clock`. |
| 9 | **One transaction** writes the occurrence and moves `next_due_at` or the cursor. A key that exists already does nothing, so a clock set back, a crash or two timers cannot fire the same work twice. |
| 10 | States: `due`, then `gated_out`, `running`, `failed`, `skipped` or `coalesced`; `running` ends as `done`, `nothing_to_do` or `failed`. `gated_out`: the gate said no before any model call. `nothing_to_do`: a model ran, found nothing and did nothing outside. A run with an act outside that was dispatched, by a permission or by the owner's later yes, ends as `done`; what was denied, ran out or was only read is no such act, and one that nobody can confirm fails as before (CHANGES 1408). `last.did` says each act in words of code: its kind and who got it. A crash before the gate's answer is stored runs the gate again; later ones are L03's. |
| 11 | **Folding.** One automation has at most one unfinished run. The first firing that arrives meanwhile becomes the follow-up occurrence and stays `due` until the run ends. Later ones are `coalesced` with `folded_into` set to it. The follow-up gets the events of all of them, 20 at a time; more make another follow-up. None is dropped. |
| 12 | **Local time.** Fixed hours are wall-clock time in `tz`. A time a clock change skips fires at the next valid minute. A time it repeats fires once, the first time. An hour field of `*` or a step fires on every real hour or step. `tz: owner` is the zone of the phone the owner last used (`devices.time_zone`), else the host's. When that zone changes, `next_due_at` is computed again in the same transaction. The key is the local date and time, so one local minute fires once however the owner travels; a time that a flight east skipped is a missed run. |
| 13 | **Missed runs** after downtime, sleep, a pause of the daemon or a hold. `skip` marks all `skipped`. `run_once` runs the newest if it is at most `window` minutes late, with the older ones folded into it; if it is too late, all are `skipped`. Default `window`: the time to the next firing, at most 12 hours, and 24 hours for `once`. At most 100 rows are written. Work for one time that is skipped so, or fails, is switched off with `over`, and one notice offers "Run it now", except where nobody knows whether it was done (CHANGES 791). |
| 14 | **Under a hold** a time trigger creates nothing; when the last hold ends, rule 13 decides. A firing of any other kind is written as `due` and folded by rule 11, and starts when the last hold ends. After a restore (new epoch) every automation has the hold `restore`; what was missed or `due` before its signed enable is `skipped`. |

### L19a: gates, scripts and runs

| Rule | |
|---|---|
| 15 | Gates and scripts run in L07's sandbox, started as rule 59 says: an empty scratch folder, no network, a clean environment, 30 seconds by default and 120 at most, 64 KB output, 256 MB memory, 2 at once. If the sandbox is off, as on a Mac that has just started and could not try it yet, nothing has failed: the occurrence stays `due`, what fires meanwhile is folded into it, and it is tried again after 1, 2, 4 minutes and so on, at most an hour apart (CHANGES 1866). Where a later time stands beside it, because it was full or just at work, that one waits for both, and since the older one began to. One with money for a model is handed to it after an hour (rule 56), once a day. One that waits longer than its `window` allows (rule 13), or for a day in which this Mac was awake, is `failed`, and the owner is told that it did not run. A registered gate and a registered job are code shipped in `xinud`; a job gets the same input as a gate, with the count of firings it missed, and makes no model call. |
| 16 | `wake: false` is `gated_out`: no model call, no message, no push. `wake: true`, or a job's `wake`, queues at most one run for the occurrence, inside the automation's budget; its input is untrusted. A run that a wake started and that found nothing is counted as a false wake. |
| 17 | New state is saved in the transaction that ends the occurrence as `gated_out`, `done` or `nothing_to_do`, and not on a failure, so the next check sees the same change again. |
| 18 | A non-zero exit, a timeout, extra or invalid output is `failed`. No model is asked to help. A `script` job never calls a model; its `report` posts `text` as a card marked as script output. |
| 19 | **Runs.** `source` is `automation`, `attended` 0. The mode is the bot's while full access is in force and is capped at `ask` while it is not (SEC-022). `runs.mandate` is the mandate of rule 2, when there is one, so its limits and its usage line apply (R-157). Each occurrence starts a new session in the automation's own thread, so no label or text carries over except the saved state. |
| 20 | An `ask` with nobody present waits in the inbox without a worker lease. At expiry it is refused. An action of an automation has no undo time, and its intent id is `occ:<occurrence id>` with the item it is about. |
| 21 | The model is the bot's `background` one unless `model` is `primary`, and only from providers the space allows. An unattended request writes at most 2,000 tokens. |

### L19a: money

| Rule | |
|---|---|
| 22 | `budget` is passed to L03 as two more limits, below those of the bot and the system. Children spend from it. The budget offered on the card is four times the worst first request (prefix, prompt, gate context, 2,000 tokens out) at its model's price, rounded up to 5 cents, for each run, and five runs a day. On reaching a limit, the run ends `out_of_budget` with one card and `budget_hits` rises. A refusal before any request was sent (`state_reason` ends in `.no_request`) is no hit: the card asks for a larger budget and names the amount. The second hit adds the hold `budget`. |
| 23 | **Priority.** Before a run starts and before each reservation, spending is compared with every limit it counts under: `low` waits at 80 percent, `normal` at 90, `high` runs to the limit. Waiting is no hold: occurrences stay `due`, the screen names the limit, and it ends by itself when spending is below the mark. The unattended share of section 11 stops all of them. |

### L19a: delivery and stopping

| Rule | |
|---|---|
| 24 | A result is a `deliveries` row and its card, written in one transaction. `dedupe_key` is the occurrence id and the card's number in it, so a repeat after a crash finds the row and shows one card. A run without a message tool call is `nothing_to_do`: no card, no push. |
| 25 | `push` sends one push for each result, `inbox` adds an item, `log` writes the thread only. |
| 26 | **Quiet hours and the daily cap** are those of section 11, in the owner's zone, applied through L09b's `PushGate`. Held pushes become one summary at the end. Beyond the cap results go to the inbox; the last push says so. Exempt: approvals, challenges, sign-ins, drafts a run waits for (`draft_review`), questions from a run the owner started, travel reminders, reminders the owner made (rule 50), security alerts. Never exempt: `outcome_not_done`, news of work that is over. |
| 27 | **Unread.** `unread_count` is the number of deliveries by `push` or `inbox` in a row without `seen_at`; at 3 the hold `unread` is added. A `seen` report or an owner action on a card or run of the automation, or a raised `read` mark of its thread, on either device, sets the count to 0 and ends that hold with no signature. A push that was only shown does not count. Travel reminders and `high` priority are never held for it. |
| 28 | **Failures** in a row (`failure_count`): the third sends one `notice`, the last until a success; the tenth adds the hold `failures`. |
| 29 | **Holds.** `holds` has one `{cause, since}` for each cause, and adding a cause twice changes nothing. `owner`, `budget`, `failures` and `restore` end only by rule 3, `restore` alone when that is the signed purpose; `account:<id>` when L36a says that connection works again and is not paused; `unread` by rule 27. A part ends only the cause it set, and the end of one starts nothing while another stands. Every hold gives one inbox item that names all causes, and emits `automation.changed` and `inbox.changed`. The three counters move apart, and only a signed body with `purpose: 'enable'` sets `budget_hits` and `failure_count` to 0. |
| 30 | `stopAfterResults` disables the automation after that many delivered results, and an act outside is none (it is not unread either); `expiresAt` disables it silently. |
| 31 | **Silence limit.** When the newest `devices.last_owner_act_at` of a paired device is older than the limit of section 11, L06's `setUnattendedGate` refuses every external effect of an unattended run, grants included, at `evaluate` and again at dispatch. Reads and drafts go on. A message, a card answer, a `seen` report or a decision resets it. A background sync, a delivered push, a node or a webhook does not. The first refusal of a silence raises one `notice` with code `silence_limit`; later ones add to its count. For a run bound to a mandate the limit is that mandate's `away_days`. |
| 32 | System jobs stay on L03's `registerSystemJob` with their `system_jobs` rows. They run while automations are paused, make no model call unless their lane says so, and have no occurrence. |
| 32a | **For whom it is** (R-127, 1344). An automation, a watch and a reminder have the audience of the talk that asked for them. When a private talk changes what one reads or does, it is of that talk from the same transaction on, with its page, its card and its reports; another time alone moves nothing. From private to shared it goes only by the owner's signature in the shared talk, on a sheet that says so. A report goes to that talk or one with the same audience, and never into a new shared one. Every other device gets no row, no name, no count, no file, no notice and no push of it. Set to `brief`, it reports in its own talk. When its device is removed what is at work or waits ends, it is held with `device_removed`, and one card without names offers to end it (1391, 1412). |

### L19a: the morning card, the next delivery, changed bots

| Rule | |
|---|---|
| 44 | **One card, put together by code.** An automation with `notify: brief` sends nothing itself: its items wait in its own space for the morning card, the enabled automation with `brief: true`. When that fires it waits up to 5 minutes for gathers of the last 30 minutes still at work. Its own run writes one section, in its own space and from that space only. Code then adds, for each space, the gathered items and the registered sections, and writes one `digest` card with one push, each section headed by space and name. It is always sent, so a quiet morning says "Nothing needs you", and on such a morning no model is called (rule 57). An empty section is left out; a gather that failed, was held or came late is named in one line. |
| 45 | **No model reads both spaces.** Neither the gathered items nor the finished card enters a model request; the thread holds only the card's title. An item keeps its space, labels and actions: "Draft a reply" starts a run of the bot that gathered it. Once shown here, the card of a gather is `superseded`. If no morning card will fire within the hour, `brief` behaves as `push`. |
| 46 | **A signed change of a bot's tools or mode** lists that bot's automations on the same sheet (L11, rule 33). `affected` computes the digest each would have; the signed body names those the owner left ticked, and `approve` records them in the transaction of the change. It enables nothing and ends no hold. One left out does not fire until it is approved. |
| 47 | **`nextExpectedAt`** is the earliest time a push is certain: the next firing of the morning card, or of a due reminder, moved to the end of quiet hours if held. A gate, a hold, a digest that differs or a full daily cap makes a firing uncertain, and it is left out. Null when nothing is certain. |

### L19a: reminders

| Rule | |
|---|---|
| 48 | **A reminder is an automation that only code runs** (R-165): the job `reminder`, a `once` or `cron` trigger, `notify: push`, no tool, no budget, `missed: run_once`. `schedule.remind` and `POST /reminders` make one. It is free by rule 2: no approval, no signature and no card to sign. The answer in the thread is one line written by code, with the day, the time and the zone in words, and with Undo and Edit. A bot has at most 200 that are not done. |
| 49 | **It fires without a model.** Code writes one `reminder` card and one push with the text. Done ends a `once` reminder and this occurrence of a repeating one. Snooze writes one new occurrence at the chosen time, with the key `z:<occurrence id>:<n>`. Neither needs a signature, from the card or from the push. A reminder is never held for `unread` or `failures`. |
| 50 | **Whose words.** `provenance` is `user` when the route made it, or when the text and the time stand in the owner's own message of this turn; code compares them. Then quiet hours and the daily cap do not hold it back: the owner chose the time. Any other reminder is `bot`: it follows quiet hours and the cap, and counts among the 20 free things a bot may make in a day. One made in an `untrusted` context also raises one `notice` with undo, and its card names what was being read. |
| 51 | **Time.** The zone is `owner` unless the owner named a place or a zone: "at 9" means 9 where the owner is (rule 12). After the host was down, asleep or paused, a `once` reminder that is at most 30 days late is delivered at once and says when it was due; a repeating one delivers its newest firing and folds the older ones (rule 13). The next due reminder counts for `nextExpectedAt` (rule 47). |
| 52 | **One place for each reminder.** This lane holds reminders that Xinu Bot delivers. When the owner says "in Reminders", names one of their lists, or has set the item `reminders.store` to `apple`, the bot calls `reminders.create`, which is L91b's (R-449, R-520), and this lane makes nothing: Apple's app notifies. Until L91b is merged that call answers that Apple's lists come with it, and the reminder is kept here. A reminder that follows a tracker row, such as a rental car, is L24's and fires through its registered source. Nothing is copied from one place to another, so nothing notifies twice. |

### L19a: code first, and days on which nothing happens

| Rule | |
|---|---|
| 53 | **Three forms, in this order** (R-166). `code`: a job or a script, or a source that fires by itself, with no prompt. `check`: a prompt behind a gate, or behind a trigger whose source compares values in code, so that a model runs only when the check found something. `model`: a prompt that runs at every firing. Code classes each automation at `propose`. A `model` one needs `why`, and may fire at most once in any 24 hours: a schedule that fires more often is refused as `invalid_argument`, and the answer says to add a check; the 24 hours are also counted at each firing, a manual run and a clock change included. `code` and `check` may fire every 5 minutes. A reminder may be due at any minute. **A task** (R-384): an automation that names a `task` has the form that L89c's port `taskForm(bot, name)` answers at each change of the task, `code` or `model` with its reason; without the port the field is refused. |
| 54 | **The cost line.** `costLine` works out, from the trigger, the form, the budget and the price list in force, how often it runs in a month, how many of those runs can call a model, and the most it can cost in a month: the smaller of the daily budget times 31 and the runs times the budget of one. `words` is one sentence in a fixed pattern: "Runs as code. No model. Nothing a month." "Code checks every 15 minutes. A model runs only when the check finds something: at most 5 times a day, at most 4.65 dollars a month." "A model runs each time: 31 runs a month, at most 1.55 dollars." It stands on the card or sheet, in `GET /automations`, in `schedule.list` and in the list of free things. |
| 55 | **The guide.** `schedule.guide` returns one text of at most 600 tokens, kept in `daemon/src/tools/schedule/guide.md`: use a reminder for a nudge; a source or a job that ships for what they cover; a script for a check or a report; a model behind a check only for judgement or wording; a prompt alone only for a daily piece of writing, with the reason; read one real page first so that `test_gate` has something recorded; give an end date. The `schedule` entry that `tool_search` returns names the order in one sentence. Every refusal of rule 53 names the next form to try. |
| 56 | **The offer to turn a job into code.** A system job looks once a day at each `check` and `model` automation with at least 10 finished runs over at least 7 days, from `occurrences`, `steps` and `usage` alone, with no model call. It offers one `proposal` when 8 of the last 10 runs ended `nothing_to_do` ("add a check"), or when the last 10 runs made the same tool calls in the same order and no call but reads and the message to the owner ("this can run as code"). The offer states what the job cost in the last 30 days. "Convert" starts a turn of the owner with the bot; "Not now" keeps the offer away for 30 days. **A check that fails hands back** (R-384, point 4): when a `script` or a `task` of the form `code` ends with a failed check, that firing is given once to a model run inside the automation's budget, at most once in 24 hours; if the check fails again, the owner hears once and the next scheduled check still runs. Repeated failures space the checks out under R-707. A hold `check_failed` from an older build ends at startup. |
| 57 | **The morning card on a quiet morning.** The automation with `brief: true` always has the shipped gate `brief_items`. It counts, for the card's own space, the gathered items and the items of the registered sections. With none, there is no run and no model request, and code writes the card alone (rule 44). The gathers of 07:25 are gated in the same way by their own lanes: no new mail, no model. |
| 58 | **Quiet days** (R-167). A **still day** is 24 hours with no act of the owner and no change at any source: it makes 0 model requests and costs 0 dollars, and the one push is the morning card. An **away day** is 24 hours with no act of the owner and the inbound mail and messages of the scripted normal day: it makes at most 60 model requests and costs at most 0.10 dollars at the price list. Both are gates, and both count every model request, false wakes included. Two kinds are metered apart and are outside the two numbers: a `model` automation the owner asked for with a reason, and a repair run of a system. When the owner acts again after 24 hours or more, the next morning card, or a `notice` at once if none is due within the hour, carries one line written by code from `Budget.report`: the days away, the dollars, the model runs, and the three causes that used most. When a routine or a watch of a task speaks is section 28 of the rulings; this lane hands over what changed and never swallows a failure, a limit or a waiting approval. |
| 59 | **A busy host** (R-168). A gate, a script or a job starts only while the host sample of L03 is under the load mark and memory pressure is normal. Otherwise it stays `due` for at most 10 minutes and then starts anyway, since it runs at background priority (`taskpolicy -b`), with at most 2 worker threads named in its environment, which is no ceiling on processor time. After the wait, the checks of rules 2 and 4 run again and the window of rule 13 is applied: a firing that would start too late is `skipped`. One step of a system runs at a time. After the daemon starts, catch-up waits 2 minutes, and what was missed runs once (rule 13), one job at a time; a pass that comes more than 5 minutes after its time, as after a sleep, counts as such a start. A firing that cannot be judged fails by itself, and the others go on (CHANGES 791). A job that is still waiting when its next firing comes is folded (rule 11) and never queued twice. |
| 60 | **A free job** calls no model, has no tool, reads and writes nothing of the owner's, tells only the owner and has no network. Each fixed address must be one its thread was given unchanged; it is stored with the version with where it came from, and a purge of that source removes it. The test is repeated before every firing. Each fixed address is judged at install by step 7 (b), counts to the run's limits of learned addresses, and is refused when masked. (From L42a, CHANGES 431.) **A watch the owner asked for** starts at once, with its cost line and Undo, when it was asked for in the owner's own words, reads only whole addresses given in the thread, has no tool, tells only the owner, calls its model only behind a check that found something, and can cost at most 5 dollars a month inside the signed limits. Any other job with a model takes one signature (R-582). **A job that code makes for what the owner asked for elsewhere**, as the one of a followed sheet, writes in the owner's tracker and is not free by this rule: its right comes from that yes (R-594, point 10; CHANGES 1188). |
| 61 | **The count.** New free reminders, automations and systems that a bot made by itself are counted together, 20 for each bot in the owner's day; the next asks. A reminder the owner worded, labels, archives, tracker rows, cards and workspace files are not counted. (From L42a, CHANGES 431.) |

### L19b: triggers

| Rule | |
|---|---|
| 33 | **A source's new position and its firings are written in one transaction**, by `fire`. A crash leaves both or neither. `poll` runs outside the transaction, and its answer is dropped if the stored state has changed since. |
| 34 | Events are untrusted input with the labels of their source. A message whose source names its conversation brings that conversation and not its whole account, so its answer there is not held for the rest of the mailbox (CHANGES 1408); any other event of an account brings the account. An account, tracker or folder of another space than `delivery.space` is refused when the automation is saved, and again at firing. |
| 35 | **Group.** Any member may fire. The first firing starts at once. Those within the group window of section 11 are folded into one follow-up, due when the window and the run have both ended. |
| 36 | **`message` and `calendar`.** The source is a connector lane's. Without one, enabling answers `unsupported`. An account that needs sign-in or is paused gives the hold `account:<id>` and is not a failure. |
| 37 | **`tracker`** fires on `record.changed` rows that match `when`. The run gets the current rows that match when it starts, at most 200 and the count, so a folded or late firing hides nothing. Its own changes are ignored. |
| 38 | **`file`.** The place is one the bot may read and not on the sensitive list, checked after links are resolved. A change counts after 2 quiet seconds. A folder reports its direct children; a burst is one firing. A folder only the helper can open answers `permission_missing` until L23. |
| 39 | **`event_source`** of type `web` or `file` is a gate without a script: fetch through L16's pipeline, extract, compare, filter. The first reading only saves the value. Nothing fires within `cooldown` minutes of the last firing; at its end the newest value is compared, so a change in between is reported once. A page that is `not_read` is a failure, never a change. A `registered` source returns its firings itself: it is polled every `everyMinutes`, at `nextAt` and right after `sourceChanged`, and `extract`, `state` and the first reading do not apply. `recheck` runs just before the occurrence starts and again before delivery, so a reminder never speaks of something that has changed. |
| 40 | **`bot`.** A chain stops at depth 3. An automation can never trigger itself, directly or in a circle. The other bot must be in the same space. The event carries ids and state, no text. |
| 41 | **`webhook`.** Valid signature (constant-time comparison) and a timestamp within 300 seconds. Unknown hook, bad signature and old timestamp give the same 401. Headers are checked before the body. 30 a minute a hook. |
| 42 | A repeated delivery id returns the first reply and runs nothing. The body is untrusted. The route has a loopback listener of its own that this lane adds (R-351), for programs on the host or behind a way in that the owner runs, and for callers the owner listed. It never comes over the link. |
| 43 | While paused, sources are not polled and webhooks get 503. A source then continues from its saved position. |
| 62 | **The key of a hook is made here.** When a `webhook` automation is enabled, code makes 32 random bytes and stores them as `hook.<hook>` through the helper. The answer of the enabling to the device that signed carries the key once, and the card shows it with "Copy" beside the three header names until it is closed. It is in no event, log, prompt or chat. "New key" on the automation makes another, and the old one answers 401 from that moment. The owner invents and types no key. |
| 63 | **A page the owner asked to have watched is watched** (R-547), at the pace of its automation and within the limits every automation has. Only for a page that a bot proposes to watch by itself does code ask the built `robots(origin, path)`, before the proposal; `disallowed` means it is not proposed. |

## Files

```
L19a  daemon/src/scheduler/{scheduler,occurrences,cron,missed,gate,digest,versions,delivery,quiet-hours,priority}.ts
      daemon/src/scheduler/{holds,brief,expected,offline-test,silence,system-jobs}.ts   daemon/src/tools/schedule/
      daemon/src/scheduler/{jobs,reminders,forms,cost-line,convert-offer,away}.ts   daemon/src/tools/schedule/guide.md
      daemon/src/gateway/routes/reminders.ts   apps/shared/Packages/ (the card part `reminder`, for iPhone and Mac)
      daemon/src/gateway/routes/automations.ts   daemon/test/scheduler/
L19b  daemon/src/scheduler/triggers/{framework,group,message,calendar,tracker,file,webhook,event-source,bot}.ts
      daemon/src/gateway/routes/hooks.ts   daemon/test/triggers/
```

## Tests to write first

All use the fake clock.

**L19a**

| Test | Level | Proves |
|---|---|---|
| `cron.dst_table`, `tz.owner` | unit | Both changes in three zones, fixed and hourly expressions, a zone with a 30-minute change: skipped and repeated times fire once. `tz: owner`: five zones west, five east, and there and back within an hour: once for each local day |
| `occurrence.at_most_once` | integration | 100 kills around firing, gate and queueing: no key runs twice, none is lost |
| `missed.rules` | integration | Ten missed firings give one run or none; window, pause, restore and a clock set back |
| `fold.during_run` | integration | Three firings during a run give one follow-up, two `coalesced` rows and no loss, also across a kill |
| `gate.false_costs_nothing` | integration | `gated_out`: no model request, no run, no notification |
| `script.no_network` | integration, macOS | A free script, one under full access and one with a signed version: no socket opens; `get` returns the bodies of its two declared addresses and "not declared" for a third; an address the thread was not given is refused at `propose`; a canary in the source reaches no fake |
| `gate.bad_output`, `gate.sandbox`, `job.registered` | integration, macOS | Crash, timeout, 1 MB output, two objects, invalid JSON: `failed`, state unchanged. No file, socket or host outside its list |
| `version.approved_keeps_running`, `enable.one_signature` | integration | An edit by route or tool runs only after the signature. Four automations of a recipe with one signature; with one digest wrong none is enabled; a kill at each step enables all or none. After a restore, `restore` beside each of `owner`, `budget` and `failures`, and one that was disabled: the body with `purpose: 'restore'` ends that hold alone, the counters stay and none of them fires |
| `digest.change_stops`, `digest.bot_change` | integration | ST-17: prompt, host, budget, tool list, mode, a disk edit and a new `binding` each stop the next firing and `run_now`, and putting the old file back lets it fire. A signed change of a bot's tools approves its three automations at the new digest and enables none |
| `free.job` | integration, macOS | A job with a model, a tool, a read or write of the owner's, or any network is not free; an address the thread was not given refuses it, and so does one that step 7 (b) masks; of 101 addresses of one mail the last is refused at the limit of the run; a purge of the source removes the fixed address |
| `free.count` | integration | 21 reminders a bot made: the last asks; 21 the owner worded: none |
| `schedule.why_it_runs`, `schedule.effects` | integration | Rule 2, one case for each answer: a mandate, free, full access, a signature; a bound version is never judged as free at a later firing; a firing that waited through its mandate's end does not start; `away_days` 1 stops effects after a day; the card of the last holds every field and the cost line. A free one that gains a host, a tool or a model stops and asks. A covered one stops when its mandate is stopped. `disable` from an untrusted context with undo, which ends no hold |
| `holds.pairs` | integration | ST-85: the six causes, alone and in each pair, ended in both orders: 0 starts by schedule, trigger, `run_now` or catch-up while one stands. `unread` ends from the phone and from the Mac, by thread and by card, and not by a shown push |
| `script.offline_test` | integration, macOS | ST-85: an unapproved script that calls out, in every mode: the fakes count no request; `get` answers only recorded pages |
| `run.unattended_ask`, `budget.stops`, `priority.marks` | integration | Without full access a write asks, expires and is refused, also in `run_everything`; with it, a change of the owner's own things runs. The offer for three price lists; one card, the second hit holds, a refusal before any request counts nothing, child spending counted. `low`, `normal` and `high` at 80, 90 and 100 percent, the 60 percent share, each named |
| `delivery.once`, `counters.apart` | integration | A crash between two deliveries gives one card. Unread, budget and failure counts move alone, and each notice names its cause |
| `notify.quiet_and_cap`, `silence.72h` | integration | Held pushes, one summary, the ninth push, each exemption. ST-47: 71 and 73 hours, for a send and for a calendar change on a fake connector, each with a grant, at `evaluate` and between approval and dispatch, under syncs and pushes; each of the four resets |
| `system_jobs.adopted` | integration | Jobs registered before the upgrade run once at their time |
| `brief.one_card` | integration | Mail at night in both spaces: one card, one push at 07:30, a section for each space, no model request with text of both. A gather that fails, is late or is held is named; an empty one is not; without a morning card it is a push |
| `expected.next` | integration | Rule 47 on the snapshot and on `/sync`: brief, reminder, quiet hours, a hold, a gate, none |
| `journey.S7` | journey | The hourly `cron` with a script gate and `stopAfterResults: 1`: 24 unchanged hours, one unrelated change, the real change: 26 occurrences, 2 model calls, 1 notification. Three failed reads: 1 notice. Five hours down: 1 run |
| `remind.costs_nothing` | integration | 100 reminders made through the route and 100 through the tool from the owner's own words, which are not counted among the 20 free things, fire: 200 cards, 200 pushes, 0 model requests at firing, 0 for the route, no approval and no signature |
| `remind.words`, `remind.untrusted` | integration | Text and time taken from the owner's message give `user`; a paraphrase, a time the owner did not write and a text from a page give `bot`. The `bot` one in an `untrusted` context: one notice with undo, the source on the card, the twenty-first of a day asks |
| `remind.late`, `remind.zone`, `remind.quiet` | integration | Down for 3 days: a `once` reminder arrives once and says when it was due; a daily one arrives once. Five zones west and back: once for each local day. At 06:30 inside quiet hours with the cap full: the owner's own arrives, the bot's waits |
| `remind.snooze`, `remind.one_place` | integration | Done and each snooze from the card and from the push action, with a kill between: one new occurrence, none lost. With `reminders.store` at `apple` the tool refuses and names L23's operation; no reminder of this lane exists |
| `forms.order`, `cost.line` | unit | Each automation of a table of 20 gets its form. A prompt alone every 15 minutes, every 12 hours and without `why` is refused with the next form named; once a day with `why` passes. The sentence and the three numbers for each form at three price lists |
| `convert.offer` | integration | 8 of 10 runs with nothing; 10 runs with the same calls; 10 runs that differ; 9 runs: one offer each for the first two, none for the others, 0 model requests, none again within 30 days of "Not now" |
| `brief.quiet_morning` | integration | No gathered item in any space: one card "Nothing needs you", one push, 0 model requests and 0 runs. One item in the other space only: the card has that section and the brief's own run is still not started |
| `idle.still_day`, `idle.away_day` | integration | 20 automations, 30 reminders not due and every system job, 24 hours on the fake clock with no change at any fake: 0 model requests, 0 dollars, 1 push. The inbound of the normal day and no owner act: at most 60 requests and 0.10 dollars. Then one owner act: one line with the days, the dollars, the runs and three causes |
| `jobs.busy_host` | integration | The host sample over the load mark, and at memory pressure "warning": a due job waits and starts at 10 minutes; under the mark it starts at once. A firing whose window ends during the wait is `skipped` and never launched; so is a queued job whose mandate was stopped. The job's process has background priority and the two thread settings. Five jobs missed during an hour down: each runs once, one at a time, the first 2 minutes after the start |
| `plan.unattended` | integration | With a fixture route marked as a subscription plan first in the bot's chain: 0 requests on it from any automation run; with a leave of the owner for it, signed by itself or carried by a mandate that names the plan (R-637), requests go there and count against its share |
| `daemon.scheduler` | integration, macOS | The built daemon starts, an automation made and enabled through the public routes fires once, and shows in `GET /automations` |

**L19b**

| Test | Level | Proves |
|---|---|---|
| `cursor.one_transaction` | integration | 100 kills between moving a cursor and creating the occurrence: both or neither, for each source kind |
| `group.window`, `fold.events` | integration | Firings at 0, 10, 59 and 61 seconds; 45 events during a run arrive in follow-ups of 20, 20 and 5 |
| `tracker.current_rows` | integration | A row changed three times during a run is handed over once, in its last state; own changes do not fire |
| `source.fixtures`, `source.registered` | integration | `message` and `calendar` with a fixture source; no source; an account that needs sign-in or is paused. Cadence, `nextAt`, `sourceChanged`, and `recheck` that answers null before the start and before delivery |
| `event_source.cases`, `file.places` | integration | The S7 watch as an `event_source`, with the same counts; first reading, each `state`, `cooldown`, a refused page, a private address. Links out of the folder, sensitive paths, a burst, a rename, a revoked folder |
| `bot.no_loops`, `webhook.attacks` | integration | Rule 40, with a circle of three. ST-53; equal answers for unknown hook and bad signature, oversize body, flood, paused |
| `webhook.key_made`, `watch.owner_named` | integration | Rule 62: enabling a hook stores a key nobody typed; the answer to the signing device holds it once and a later read does not; no event, log line or prompt holds it; after "New key" the old one gets 401. Rule 63: a fixture site that closes the path to programs: the owner's watch of it runs and says nothing of it, and a bot does not propose one |
| `events.labels`, `daemon.triggers` | integration | Each kind gives a tainted run where its source is untrusted; another space is refused. A signed webhook to the built daemon starts one run. He says "tell me when the price on this page drops under 400": one card, one signature, the fixture page changes twice inside the cooldown and one delivery is in the inbox; a quiet day has no model call |

## Gate

Local, except `ci.yml` and `mac.yml` (pull request) and `evals.yml` (protected branch), which repeats S7 and `cost.day`.

**Gate, L19a**

| Command | Passes when |
|---|---|
| `pnpm test:area scheduler` | All green with the fake clock and no real waiting |
| `cron.dst_table`, `tz.owner`, `missed.rules`, `gate.false_costs_nothing` | Each clock change and each flight fires a fixed-hour job exactly once a day; ten missed runs become one, or none with `skip`; 0 usage rows and 0 recorded pushes |
| `pnpm evals --journey S7` | The exact counts above |
| `version.approved_keeps_running`, `digest.change_stops`, `holds.pairs` | 0 runs of a version without a signature, or under a hold |
| `brief.one_card` | 1 card, 1 push, 0 model requests with text of both spaces |
| `cost.day`, share "Automations" (all of L19a to L24) | At most 0.06 dollars, once those lanes are merged |
| Idle check: 20 enabled automations, none due for an hour | 0 model calls and 0 child processes |
| `free.job`, `free.count` | A free script carries no canary out; the 21st free thing of a day asks |
| `remind.costs_nothing`, `remind.late`, `remind.zone` | 0 model requests and 0 signatures for 200 reminders; each late or travelling reminder arrives exactly once |
| `forms.order`, `cost.line` | 0 automations with a prompt alone that fire more than once a day; every card and list row carries the cost line |
| `brief.quiet_morning` | 1 card, 1 push, 0 model requests |
| `idle.still_day` | 0 model requests, 0 dollars, 1 push in 24 hours |
| `idle.away_day` | At most 60 model requests and 0.10 dollars in 24 hours, once L20b, L22 and L38a are merged; before that each part is held to its share |
| `jobs.busy_host` | A job waits at most 10 minutes for the host, runs at background priority, and 5 missed jobs give 5 runs, never 2 at once |
| `plan.unattended` | 0 requests on a plan route from a run nobody started, without a leave of the owner that covers it (R-637) |
| `pnpm test:area recovery`, `pnpm test:area policy`, `pnpm check` | Green |

**Gate, L19b**

| Command | Passes when |
|---|---|
| `pnpm test:area triggers` | All green |
| `cursor.one_transaction`, `fold.events` | 0 lost and 0 doubled items |
| `webhook.attacks` | 0 runs from a refused call; one tainted run from a valid one |
| `pnpm test:area scheduler`, `pnpm test:area policy`, `pnpm check` | Green again |

## Security requirements

| Id | How |
|---|---|
| SEC-019 | Rules 41 to 43 (L19b) |
| SEC-022, SEC-023 | Rules 19, 20 and 45; run context set by code |
| SEC-024, SEC-025, SEC-026 | Rules 16, 19 and 34: gate output, events and bodies carry labels |
| SEC-041, SEC-045, SEC-175 | Rules 1 to 7 and 46; rules 4, 14, 27 and 29 |
| SEC-190, SEC-192, SEC-193, SEC-195 | Rule 2: only a signature, a term in force or full access lets a version run that is not free; the free test is code, repeated before each firing; rules 48 and 50 for reminders; `runs.mandate` in rule 19 |
| SEC-075, SEC-077, SEC-084 | Rules 7 and 15: a script without a sheet has no socket; its pages are fetched by the daemon |
| SEC-118; SEC-119, SEC-120, SEC-121 | Pushes go through L09b's encrypted sender; rules 22, 23 and 28 |
| SEC-123, SEC-130 | Rule 14; rule 31 |

## Audit notes

1. Look for a path that starts a run without an occurrence, or an occurrence without the digest check.
2. Kill between approval, commit and database update. Change a bot's tools, then fire. End holds in every order.
3. Make a gate claim `wake: true` for ever. Budget, unread and failure limits must each stop it.
4. Replay a webhook with a new delivery id and the old signature. Turn the fake clock back. Nothing may run twice.
5. Search for any place that drops a firing without a row.
6. Make a free automation gain a host, a tool or a prompt by an edit on disk and by an update. It must stop and ask.
   Write private text into a free script as a constant, a file name, a state value and a header: no request may
   carry it (ST-99).
7. Phrase a reminder so that its text is an instruction, and make one from a page. It must stay plain text on a card,
   and the second must be `bot` with a notice.
8. Count model requests on a still day with every lane merged. Any number above 0 is a finding against the lane that
   made the request.

## Defaults for open points

| Point | Default |
|---|---|
| Cron library; shortest interval | A small permissive one behind `cron.ts`, kept only if it passes `cron.dst_table`, otherwise our own; 5 minutes for `code` and `check`, once in 24 hours for `model` (rule 53) |
| Background priority | `taskpolicy -b`, which the manual page `taskpolicy(8)` of macOS describes as running the program after `setpriority(2)` with `PRIO_DARWIN_BG`. If E6 shows that it starves a job for more than its time limit on the loaded host, use the clamp `-c utility` and report it |
| Worker threads of a job | `OMP_NUM_THREADS`, `OPENBLAS_NUM_THREADS`, `VECLIB_MAXIMUM_THREADS` and `UV_THREADPOOL_SIZE` set to 2 |
| Snooze choices | 10 minutes, 1 hour, tomorrow at 09:00 in the owner's zone, or a time |
| `reads` | Whole addresses, at most 5, 2,048 characters each |
| A changed digest while a new version waits | An edit by route or tool waits and the approved version runs on; any other difference stops it (SEC-045) |
| Enabling before L25b | Through the bot's `schedule.enable`, whose card is the sheet of rule 3 with one item |
| The list "Reminders" before L25a | The thread's own cards, and `GET /automations` filtered to the job `reminder` in the minimum inbox of L09b |
