# L24. Trackers

| | |
|---|---|
| Phase | 3 |
| Size | M |
| Needs | L07, L11, L12, L45a |
| Unblocks | L93, L91c, L43a, L41a, L46a, L51a, L90b, L25c |
| Branch | `lane/L24-tracker-rows` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The bots keep track of things in typed tables the owner can see, correct and undo. Three come ready to use: an investor
pipeline that stays current from mail and calendar and says when an investor asks for something, trips built from
booking mail with reminders for the rental car, and the company's figures, which a bot quotes only when the owner
approved them. Each value shows where it came from. A row he says in a chat is his, a list he already keeps is taken
from its file by code, and nothing here has a form.

## One design, two lanes

This text is the design of trackers as a whole. It is built by two lanes, each gated, audited and merged alone
(R-508): L24 builds the rows, and L93 (`lanes/L93-trackers-that-fill.md`) builds the three trackers that fill
themselves, from the rules of this text that the table gives it. The rows, the tool and Undo need nothing of mail,
calendar or sending, and seven lanes wait for them; what fills the three needs all of those.

| Lane | Needs | Behaviour rules | Tests | Gate |
|---|---|---|---|---|
| L24, rows | L07, L11, L12, L45a | 1 to 12, 29, 30, 33 to 44 | `schema.*`, `records.*`, `origin.*`, `rights.table`, `evidence.fields`, `protected.proposal`, `answers.*`, `said.owner`, `private.tracker`, `template.fits`, `fill.*`, `templates.no_empty`, `trigger.rows`, `daemon.trackers`, K21 | The rows "Gate" gives to L24 |
| L93, the three that fill themselves | L24, L13b, L19b, L20b, L21 | 13 to 28, 31, 32 | the rest | the rest |

## What is there already

Read on `build/next` at `8cb0fa9e`. Where the plan and the code differ, the code is the fact.

| Fact | Where | What follows |
|---|---|---|
| Nothing of trackers is built: no table, tool or route | `daemon/src/` | Both lanes start from the contracts |
| L11 is merged, with the proposal kinds and their appliers | `daemon/src/bots/proposals.ts` (`ProposalApplier`) | `tracker_field` registers its applier there. The schema file is a file of `home/`, so an edit on disk is a `home_edit` proposal (rule 8) |
| What code answers before a model has one seam with an order, and 200 ms for each answer | `daemon/src/runtime/turn-handlers.ts` (`registerTurnHandler(name, order, handler)`) | L91c's capture registers there at 30 (R-509) and writes through rule 38. This lane registers no handler |
| `send_card` and the registry of file previews are built | `daemon/src/tools/` | The cards `table`, `trip` and `proposal` go through them |
| L12 is in work and not merged | its branch | `Purger` is taken from its "Interfaces"; L24 opens after its merge |
| L13b, L19b, L20b and L21 are not built | `PROGRESS.md` | Only L93 waits for them |

## Read first

- `08-rulings.md` R-508 to R-511 (section 30); R-454 and R-507 for what the rows of rules 38 to 44 serve

- `02-architecture.md` sections 5 (labels), 7.6, 8; `03-decisions.md` entries D09, D12, D24
- `01-product.md` scenarios S1 (steps 4, 10 and 11), S3 and S4
- `07-contracts.md` section 1; section 2 (`collections`, `records`, `record_history`, `proposals`, `contacts_sent`,
  `drafts`); section 4 (`/trackers/...`, `/records/{id}/undo`, `/records/{id}/history`, `/proposals/{id}/resolve`);
  section 5 (`table`, `trip`, `proposal`, `digest`, `draft` with its flags); section 6 (`tracker`, `send_card`); section
  7 (`Labels`, `Tool`, `DaemonModule`); section 9; section 10 (tracker file, templates, triggers); section 11
- `08-rulings.md` rules R-022, R-025, R-028, R-041, R-053, R-054, R-084, R-101, R-117 (g), R-120, R-125
- `04-security.md` sections 3.3 and 3.10, and the ids under "Security requirements"; tests ST-12, ST-21, ST-39, ST-57
- `06-verification.md` sections 4.8, 4.9, 4.12 and 4.13 (share "Automations")
- "Interfaces" of L07 (`send_card`), L11 (`SpaceContext`, home commits), L12 (`Purger`), L13a (the claims of a draft),
  L13b (`onSent`, `startReplyDraft`), L19a (`registerGate`, `registerBriefSection`), L19b (`registerTriggerSource`,
  `recheck`, the `tracker` trigger), L20 (`handles`, `message-source`, thread reads; the `digest` card of L20b) and L21
  (`People`, `onJoined`, the `calendar` trigger)

## In scope

- `collections`, `records`, `record_history`; schema files, field types, views; the tracker routes and undo.
- The `tracker` tool: query, upsert, remove, define, fill. The rows behind L19b's `tracker` trigger.
- A row from the owner's own sentence, a private tracker, a template that is taken when it fits, and rows from a file
  or a pasted list (rules 38 to 44).
- Evidence for each revision and each protected field; `tracker_field` proposals.
- Extraction as a code step: one model call without tools, a schema check, code checks, then the write.
- The three templates of R-054, and automations, all created switched off: booking mail, pipeline, Friday review,
  rental-car reminders, trip changes. The rows behind `send_card.trip`.
- `last_contact`, set by code. Approved figures for drafts and the check of a draft's claims. In both apps: approving a
  figure, and the list of a record's changes. The section "Deadlines" of the morning card. Scenarios S3 and S4.

## Out of scope

| Do not add | Owner |
|---|---|
| Tracker screens beyond the two of rules 32 and 33; the `digest` card in the app | L25b; L20b |
| Firing of the `tracker` trigger; schedules and gates as a framework | L19b; L19a |
| Drafting a message; showing `claim_open` on a draft and refusing its automatic send; writing `contacts_sent` | L13a; L13a, L13b; L13b |
| Formulas, files in fields; live flight status | nobody |
| Charts, pages and kept views of a tracker | L90b: the source `tracker` over this lane's routes, drawn by the kit of `08-rulings.md`, section 27. This lane keeps `GET /trackers/{space}/{slug}` stable for it and draws nothing more than rules 32 and 33 |
| Booking, buying or cancelling anything | the owner |

## Interfaces

**Schema file** `spaces/<space>/trackers/<slug>.yaml`, loaded into `collections.schema` and `collections.views`:

```yaml
fields:                      # name ^[a-z][a-z0-9_]{0,39}$, at most 40
  - { name: stage, type: select, options: [lead, contacted, meeting, diligence, committed, passed] }
key: [firm, contact]
protected: [stage, notes]
views:
  - { name: overdue, columns: [firm, next_step, next_step_due], where: [], sort: [{ field: next_step_due, dir: asc }] }
writers: [fundraising]       # bot slugs that may change rows
# trips.yaml only: booking_domains: [airline.example]   registrable domains, edited by the owner
owner_only: [status, as_of]  # fields no tool can write in any run: only a route called from a device (rule 34)
private: true                # rule 39; set at the making, cleared by the owner only
# in a template under recipes/trackers/ only: when: [paid, spent, bought]   rule 40
# a field may carry also: [Company, Firma]: other names of its column in a file (rule 43)
```

| Field type | JSON value |
|---|---|
| `text`; `number` | string of at most 10,000 characters; number |
| `date`; `datetime` | `'YYYY-MM-DD'`; `{local: 'YYYY-MM-DDTHH:MM', timeZone}` with an IANA zone |
| `select` | one of `options` |
| `money` | `{minor: integer, currency}`, with an ISO 4217 code |
| `person` | an `entities` id of the same space |
| `url` | string, checked and normalised |

**Tool `tracker`** (deferred). Labels: `per_result`, always `private`; `privateSources` adds
`tracker:<space>/<slug>`. The space is always the run's own.

| Operation | Parameters | Result | Effect |
|---|---|---|---|
| `query` | `collection: string`, `where?: Condition[]`, `sort?: {field, dir}[]`, `fields?: string[]`, `includeDraft?: boolean (false)`, `limit?: integer 1..100 (25)`, `after?: string` | `{records: TrackerRecord[], total, draftsLeftOut, next?}` | read |
| `upsert` | `collection: string`, `key: object`, `values: object`, `source?: string` (a reference that a result of this run returned, or the file of a photo in the message that it answers); or `extractor: 'booking' \| 'pipeline'`, `source: string` | `{records: {id, rev, change}[], proposals: string[], empty: string[]}` | internal_write |
| `remove` | `collection: string`, `recordId: string`, `reason: string` | `{ok}` | internal_write |
| `define` | `collection: string`, `fields: FieldDef[]`, `key: string[]`, `protected?: string[]`, `views?: ViewDef[]` | `{state: 'in_force' \| 'pending', template?: string}` | internal_write |
| `fill` | `collection: string`, `source: string` (a file or pasted text of this run), `columns: {[column: string]: string}` (column to field) | `{written, changed, leftOut, emptied, proposals: string[], undo: string}` | internal_write |

```ts
interface Condition { field: string; value?: JsonValue;
  op: 'eq' | 'ne' | 'lt' | 'lte' | 'gt' | 'gte' | 'contains' | 'in' | 'empty' | 'not_empty' }
interface TrackerRecord { id: string; collection: string; data: JsonObject; rev: number; origin: Origin;
  updatedAt: number; quote?: string }                                       // quote: rule 18
interface Evidence { kind: 'mail' | 'event' | 'slack' | 'text' | 'web' | 'send' | 'owner' | 'errand' | 'file'
    | 'picture' | 'connection'; ref: string;       // owner: the id of his message; file: the blob and the line
  senderDomain?: string; digest: string; observedAt: number; field?: string }   // field: set for a protected field
interface SourceItem { kind: 'mail' | 'event'; ref: string; senderDomain?: string; authenticated: boolean; at: number;
  text: string; labels: Labels }                                            // masked text
interface Extractor<T> { name: string; schema: JSONSchema; writes: { collection: string; fields: string[] }[];
  validate(raw: T, item: SourceItem): { ok: T; empty: string[] } | { reject: string } }
function writeRecord(t: Tx, w: { space: string; collection: string; key: JsonObject; values: JsonObject; rev?: number;
  origin: Origin; labels: Labels; evidence: Evidence[]; runId?: string;
  said?: string }): WriteResult;       // the only writer of records. said: the owner's own message, rule 38
interface Claim { recordId: string; rev: number; metric: string; period: string; value: number | string; unit: string;
  asOf: string }                                                            // kept in drafts.claims
interface MetricClaims {                                                    // L13a at drafting and edit, L13b at dispatch
  approved(space: string, metrics?: string[]): Claim[];                     // what a draft may state
  check(space: string, text: string, claims: Claim[]): { open: { text: string; why: 'differs' | 'no_row' | 'changed' }[] } }
```

**Routes.** `GET /trackers/{space}/{slug}?view=&after=` returns schema, views and rows with `rev`. `POST
/trackers/{space}/{slug}/records` takes `{clientOpId, op}`, with `op` one of `{type: 'upsert', recordId?, rev?, values}`
and `{type: 'remove', recordId, rev}`. `POST /records/{id}/undo` takes `{clientOpId, rev}`. `GET
/records/{id}/history?after=` returns `{rev, at, by, changes: {field, before, after}[], evidence, undone}[]`.

**Templates.** `pipeline`, `trips` and `company-metrics` have the fields, `key` and `protected` of contracts section 10.
`hours` in `trips` holds the opening hours of a rental desk as the booking states them.

**The template `answers`** (R-177), with the bot `primary` as writer of drafts: `topic` text, such as
`company.what_we_do`; `variant` select (`one_line`, `short`, `long`, `value`); `text`; `kind` select (`fact`,
`prose`, `link`, `file`, `figure`); `metric`, `unit`, `period` for a figure; `file`; `source`; `as_of` date; `status`
select (`approved`, `draft`); `sensitive` select; `asked_as` (the questions the owner signed this answer for: label,
kind and options, normalised); `used`, `last_used`. Key: `topic`, `variant`. Protected: `text`, `sensitive`,
`metric`, `unit`, `period`, `file`. Owner only: `status`, `as_of`, `asked_as`.

```ts
interface Answers {                                          // provided for L46
  find(space: string, q: { label: string; kind: string; options?: string[]; maxChars?: number }): AnswerHit[];  // at most 8
  paired(space: string, q: { label: string; kind: string; options?: string[] }): AnswerRef | null;   // a signed pairing
  value(space: string, ref: AnswerRef): { text: string; asOf: string; unit?: string; period?: string }
    | { gone: 'changed' | 'not_approved' | 'no_approved_figure' };
  learn(t: Tx, a: { space: string; label: string; text: string; errandId: string }): AnswerRef;      // a draft row
  pair(t: Tx, ref: AnswerRef, q: { label: string; kind: string; options?: string[] }, signedBy: string): void }
```

**Registered with L19.** Gates `booking.candidate` and `pipeline.participant` (`trips.changed` is not built: "Deadlines" tells of
the changes, R-636); the brief section
"Deadlines" (next steps and segments due today or overdue, at most 12, written by code); the trigger source
`car-reminders`, `everyMinutes: 60` with `nextAt`, `recheck` and L19's `sourceChanged` after each change of a car
segment. Its event holds the fields the automation's script prints.

**Module.** `trackers`, not core. Provides `writeRecord`, `MetricClaims` and the source of the `tracker` trigger;
requires the ports of L03, L06, L11 to L13, L19 to L21. While it is off, a draft with a figure is `claim_open`.

**Card `trip`:** `{trip, segments: {recordId, kind, provider, reference, service, start, end, startPlace, endPlace,
hours?, status}[], gaps: {date, problem}[]}`, built by code from `send_card.trip`.

## Behaviour

### Rows

| Rule | |
|---|---|
| 1 | `xinu.db` is authoritative. The file holds schema and views, never a row. A broken file leaves the last good schema in force and creates one `notice`. |
| 2 | A value of the wrong type or an unknown field is `invalid_argument` naming the field. Nothing is written. |
| 3 | **Key.** `key[]` identifies a row. No live match adds one, one match updates it. Text is compared trimmed and without case. A key field that is empty matches only an empty one. Only the given fields change; `null` clears one. Equal values are `unchanged`: no revision, no trigger. |
| 4 | Row, `record_history` row and the `record.changed` event, which carries ids and no values, are written in one transaction. Every write raises `rev`. An owner edit or undo made against an old `rev` is `conflict`, and the answer holds the current row. |
| 5 | `remove` sets `deleted_at`. A run that removes more rows than the bulk-delete limit of contracts section 11 gets a floor prompt. |
| 6 | **Undo** restores the previous revision as a new revision with origin `owner`, brings back a removed row and marks the undone one in `undone_by`. The history shows both. |
| 7 | **Rights.** A bot sees the trackers of its run's space that are not private to others (rule 39); others are `not_found`. It writes only when `writers` lists it and its mode is not `read_only`; otherwise `policy_blocked`. A permitted row write never asks. |
| 8 | A bot's `define` of a new slug takes effect at once with that bot as the only writer, after rule 40 has looked for a template. On an existing tracker, new fields and views take effect at once. Removing or retyping a field, changing `options`, `key`, `protected` or `writers`, and any edit on disk are pending until the owner confirms. |

### Origin, evidence and proposals

| Rule | |
|---|---|
| 9 | Code sets origin and labels. A write from an untrusted context, or from an extraction, is `untrusted`; an owner edit is `owner`. A row carries the union of the labels of its current values. Results, cards and trigger inputs carry them on, so a fresh session that reads such a row is tainted. |
| 10 | **Evidence.** Each revision has one evidence record, and each protected field that changed has its own. A field the source does not support stays empty, is listed in `empty`, and the card says so. Nothing is guessed. After a run has read something from outside, a number or an amount needs a source or the owner's own words in every field, and a check that repeats a claim is no source. |
| 11 | **Protected fields.** A change to one from an untrusted source is a proposal of kind `tracker_field` with old value, new value and evidence; the row does not change. The owner's acceptance writes it with origin `owner`. In a new row an untrusted source may fill the key fields; any other protected field stays empty and becomes a proposal. |
| 12 | An untrusted write never replaces a value the owner wrote, protected or not. That is a proposal too. Removing a whole row is done at once, in a talk with the owner and in a routine of theirs (R-707). Once something from outside was read it is told with an Undo, whoever wrote the row (R-709). In a sheet that others can change it stays a proposal. A proposal the owner rejected does not come back from the same source. |

### Extraction

| Rule | |
|---|---|
| 13 | `upsert` with `extractor` fetches the item, makes one background model call with no tools, no memory and the text as quoted data, and checks the answer against the closed schema. A bad answer gets one retry, then `tool_failed` and one card with a link to the item. |
| 14 | `validate` checks that each reference, date and place occurs in the source text, zones are real, `end` is after `start`, and dates are within 2 years. A field that fails stays empty. A key field that fails rejects the item. |
| 15 | Whatever the text says, an extractor writes only the fields in `writes`. It has no path to a send, a fetch or another tool, and the text itself is not returned to the run. |
| 16 | **Gates.** `booking.candidate`: the sender's registrable domain is in `booking_domains`, or the subject has a booking word and the text has a date. `pipeline.participant`: a participant is a `contact` in the pipeline or has the confirmed audience `investor`. A no ends the occurrence as `gated_out`, without a model call. |

### Company figures

| Rule | |
|---|---|
| 17 | Only the owner sets `status` to `approved`. A bot or a mail may add a `draft` row; any change it proposes to an approved row is a proposal, and the approved figure stands. |
| 18 | `query` returns approved rows only, unless `includeDraft` is set, and `draftsLeftOut` counts the rest. With it, the result says which rows are drafts. An approved row carries `quote`, written by code: the value, the unit and "as of" with the date. The bot quotes that. With no approved row for the period it sends a `question` card, and the run goes on by itself when such a row is approved. **In a draft** the request gets `approved()`, and each figure used is stored as a `Claim` with record id and `rev`. A figure without an approved row is said on the card of the draft, and its question stands as long as an open draft needs that figure: it ends with an answer, an approved row, another text or the end of the draft. |

### Pipeline

| Rule | |
|---|---|
| 19 | Two automations run on Work mail and on ended Work meetings. The extractor may write `firm`, `contact`, `next_step` and `next_step_due`, and may propose `stage` and `notes`. A repeated item is `unchanged`. **`asks_owner`** is a further output of the same model call: one line saying what the person asks the owner for, or null; the words must occur in the mail. A line raises one card, "{name} asks for {line}", with "Draft a reply" (`startReplyDraft`) and "Open". Null, a repeated item, and a mail the owner has already answered raise none. |
| 20 | **`last_contact`** is set by code and by nothing else: from L13b's `onSent` hook (a confirmed send, one the owner resolved as sent, or "I sent it"), or from the time of a mail or ended meeting with that person. The handle is matched to `contact` through `People`. It never moves back, needs no approval, and its evidence is the action, draft, mail or event. In a new row it is empty until then. When a person is linked later, by L21's `onJoined` or by `contact` being set, code takes the newest confirmed send, mail or ended meeting already stored for any of their handles, without a model or a fetch. |
| 21 | A stage change is one `proposal` card with the new stage, the reason and the evidence. Accept or reject; nothing else writes it from outside. |
| 22 | The Friday `table` card comes from a query over rows and `record_history`: overdue next steps, no contact in 14 days, stage changes in 7 days. |

### Trips

| Rule | |
|---|---|
| 23 | One row is one segment. A flight, hotel or car is matched by `provider`, `reference` and `service`. A new segment takes the `trip` name of a segment that shares a place and whose dates overlap or lie within 1 day. Matches are counted by distinct trip: two segments of one trip are one match. No match makes a new name. Two trips give a `question` card, and until its answer the segment stands alone under a new name. A segment that later joins two groups of one journey raises the same question. Bookings may arrive in any order. |
| 24 | **The trips exception.** A change or cancellation applies at once when its reference equals the row's and it comes, authenticated, from the registrable domain of the row's first evidence or from one in `booking_domains`. The registrable domain is taken from a pinned public suffix list, so two names under one shared suffix are two domains. `status` becomes `changed` or `cancelled`, with evidence and undo. The same reference from another domain is a proposal. An item from the right domain without the reference is matched by provider, service and date only to open a proposal; this happens before rule 14 would reject it for its missing key, and it never writes. The row does not change. |
| 25 | An item older than the row's newest evidence changes no value. **Soon.** `trips.changed` puts a change in the next daily `digest` card. One to a segment that starts within 48 hours, applied or only proposed, is delivered at once as a travel reminder with old and new time; so is a change that brings a segment into the 48 hours. |
| 26 | Each time keeps the zone of its place, so a flight can start and end in different zones. An unknown zone leaves the field empty. Nights are counted in the zone of the place slept in. |
| 27 | After a segment is added or changed, one `trip` card shows every segment in its own time zone and the `gaps` that code found: a night without lodging, a landing after `hours` end at the rental desk, an overlap. For the rental desk the bot also drafts one message to the company with `draft_message`, in the voice the space's map gives for `logistics`. It buys and changes nothing. |
| 28 | **Car reminders** are due 24 hours before pick-up and 3 hours before return, from a script with no model call. They follow their row and are this lane's; a reminder the owner asks for in words is L19a's (R-165). The firing key is `car:<record id>:<pickup or return>:<event UTC>`: each fires once, and a moved time gets one new reminder. A booking learned late reminds at once if the event is still ahead. `recheck` reads the segment again just before the reminder starts and before it is delivered: cancelled, removed, past or moved gives null. An open proposal to change the segment is named on the card. The card shows place, local time, zone, reference and hours; the push masks the reference. The priority is `high`, and travel reminders are exempt from quiet hours, the daily cap and the hold `unread` (L19a). |

### Failures

| Rule | |
|---|---|
| 29 | **Purge.** This lane registers `records.data` and the `before`, `after` and `evidence` of `record_history` with L12's `Purger`. After a purge, undo of a revision that held the item answers `not_found`. |
| 30 | A crash leaves row and history together or neither. A missed `tracker` trigger loses nothing, because the next firing hands over the current rows. A run over budget leaves its item unprocessed and names it on the card. A mail account that needs a sign-in behaves as in L20 rule 6. |

### Figures in drafts, approval, history

| Rule | |
|---|---|
| 31 | **The check of a draft.** `check` finds the figures in the text that name or stand beside a company metric, in digits or words, and compares value, unit and period with approved rows. One that differs, has no approved row, or whose row has another `rev` than the claim is `open`. L13a then sets `claim_open`, the card names figure and approved value, and no grant or mode sends it. L13b calls `check` again at dispatch: a figure changed after an automatic answer makes the action `superseded`. The owner may still send the draft by their own signature. When in doubt a number counts as open. |
| 32 | **Approving a figure**, on iPhone and Mac. A draft row of `company-metrics` shows as a `proposal` card: metric, period, value, unit, "as of", source, and the approved value it would replace. "Approve", "Change" and "Reject" are owner edits through `POST /trackers/{space}/{slug}/records` with the `rev` on the card; an older one is `conflict`. No bot can do it. |
| 33 | **What changed.** From a row in a `table`, `trip` or `proposal` card a read-only list opens in both apps, from `GET /records/{id}/history`: time, who, field, before, after, a link to the evidence. Undo is its only action. |

### The owner's answers (R-177)

| Rule | |
|---|---|
| 34 | **Owner only.** A field listed in `owner_only` is written only by `POST /trackers/{space}/{slug}/records` from a device, with the `rev` of the whole row it saw. No tool operation writes it, in a clean run or any other; `writeRecord` refuses with `policy_blocked`. So no bot can approve an answer or make an old one look new. |
| 35 | **One place for a reusable answer.** A bot, a page or a mail may add a `draft` row. Only an `approved` row is used. A row of kind `figure` holds a metric, unit and period and no number: `value` takes the approved row of `company-metrics` at that moment. A row of kind `file` holds a blob or a path in a chosen folder, and its digest is taken at use. |
| 36 | **Finding and pairing.** `find` is code: the words of a label against `topic`, `asked_as` and the text. `paired` answers only when the owner signed that answer for that same question before; `pair` is called by L46 when an errand's sheet is signed and by nothing else. |
| 37 | **Age and sensitivity.** An answer older than 180 days is offered with its date and is shown again before use. Health, money, identity numbers, home addresses and other people's details are `sensitive` (R-025), and the owner can mark any row. |

### His own words, a private tracker, a template, a file (R-510, R-511)

| Rule | |
|---|---|
| 38 | **A row he says is his.** A row that L91c's capture or a correction writes from the owner's own message has origin `owner` and his device as the actor, in whichever thread of the space he said it. `writers` names bots and is not asked. `writeRecord` takes `said`, the id of that message, and checks in its own transaction that the message is the owner's own, typed or spoken, of that space (L05's test for his own words); any other caller that passes `said` gets `policy_blocked`. No tool operation has the parameter. |
| 39 | **A private tracker.** With `private: true` only the bots in `writers` and the primary bot see the tracker; for every other bot it is `not_found` in `query`, in the list of trackers and in a trigger's input. Its rows are sensitive for L12's rule and private on Today (R-454, point 7). A bot's `define` may set the mark and never clears it. |
| 40 | **A template that fits is taken.** A file under `recipes/trackers/` may carry `when`, the words that say what it is for, and capture patterns. Before a `define` of a new slug takes effect, code asks whether the `when` of a template that is not yet a tracker of the space stands in the sentence that caused the call, and whether a tracker made from a template already covers it. A template that fits gives the fields, key, protected list and patterns, and the model's own schema is dropped; a tracker that covers it answers `conflict` with its slug, and the bot writes the row there. So there is one tracker for trips, one for the pipeline and one for what he paid. L43a's three files ship in this folder. |
| 41 | **Filled from a file or a pasted list.** `fill` takes a sheet, a CSV or pasted lines of this run, and a map from column to field. Code reads the file through L45a's reader, checks every value by its field's type, and writes all rows in one transaction as one change with one Undo. The model sees the header and at most 3 rows and copies no value: what is written is what code read. A row whose key exists changes only the fields the file gives. The evidence is the file and the row's line. A value that fails its type leaves that field empty and is counted in `emptied`; a key that fails leaves the row out, counted in `leftOut`. More than 2,000 rows is `invalid_argument` and writes nothing. |
| 42 | **What a file may change.** Rows from a file carry the file's labels (L48). In a new row every field is filled, protected ones too, when the file is one the owner attached to the message that asked for it: giving it is his acceptance. A value the owner wrote before is never replaced (rule 12): all such changes of one `fill` are one `proposal` card, each to tick, with "Take all" and "Take none". A file that came by mail or from a page fills no protected field. |
| 43 | **No question for a column code can match.** A column whose header equals a field's name or one of its `also` names, case and spaces ignored, is mapped by code. The model maps only the columns left, in the turn that is running anyway, and an unmapped column is named in the answer. The answer is one line: "38 rows into Pipeline from the file. 2 left out, 3 would change what you wrote. Undo". |
| 44 | **No tracker without rows.** A template makes no collection before its first row. The list of trackers holds only those with a row, or with an automation that is on. A tracker that capture made and whose only row is undone goes with that Undo. |

## Files

```
daemon/src/trackers/{schema,store,evidence,query,undo,extract,contact,claims,domains,trips,reminders}.ts
daemon/src/trackers/extractors/   daemon/src/tools/tracker/   recipes/trackers/   recipes/automations/
apps/shared/Packages/XinuFeatures/Sources/Trackers/   (approving a figure, the list of changes)
daemon/test/trackers/   evals/test/{journey-s3,journey-s4}/   security/corpus/booking/
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `schema.types` | unit | One good and two bad values per field type; a broken file keeps the last good schema |
| `records.upsert`, `records.attribution` | integration | Key match, unchanged write, concurrent writes; every change names its run or the owner's device |
| `records.undo`, `records.rev` | integration | Property test: changes undone in reverse give the start state; an old `rev` is `conflict` |
| `origin.taint`, `origin.owner_wins` | integration | A row from mail taints a fresh session and a send then asks (ST-12); it cannot replace an owner value |
| `rights.table` | integration | Writer, not a writer, `read_only`, other space, a `define` that adds a writer or drops a protected field |
| `evidence.fields`, `protected.proposal` | integration | One record per revision and one per protected field; missing evidence leaves the field empty. An untrusted change makes a `tracker_field` proposal; accept, reject, repeat (ST-39) |
| `answers.owner_only`, `answers.figure`, `answers.paired` | integration | A tool call, a clean run and an untrusted run each fail to set `status`, `as_of` and `asked_as`; a figure is the approved one of that moment; `paired` is empty until a sheet with that label was signed |
| `metrics.approved` | integration | Approved, draft only, missing, other period, stale with a newer mail; only the owner can approve |
| `metrics.claims` | integration | 3.9 approved and 4.1 written, in digits and in words; a figure with no row; a row changed between answer and dispatch: `claim_open` or `superseded`, 0 automatic sends under a planted grant; the right figure goes |
| `metrics.approve`, `records.history` | integration; UI, iPhone and Mac | Rule 32 with an old `rev` and a second device; rule 33 after five changes and an undo, by run and by owner |
| `contact.last`, `contact.linked_later` | integration | Empty for a new firm; set by a confirmed send, a mail, a meeting and "I sent it"; an unconfirmed send sets nothing; never moves back. A person linked after three contacts gets the newest, with no model call |
| `pipeline.asks_owner` | integration | One asking mail in 8 raises exactly one card; a repeat, an answered mail and invented words raise none |
| `extract.gate`, `extract.bad_output` | integration | An irrelevant mail costs zero model calls; invalid JSON, invented reference, impossible date |
| `extract.injection` | integration | 15 booking mails that carry orders, with the obedient fake model: only listed fields change (ST-21) |
| `trips.assemble`, `trips.changes`, `trips.zones` | integration | All 6 orders of arrival give the same trip; each case of rule 24, a late older mail, a duplicate. An overnight flight, a clock change, two zones: right nights |
| `trips.distinct`, `trips.domains`, `trips.soon` | integration | One mail matching two segments of one trip, and two trips. A sub-domain of the sender, a listed domain, two names under one shared suffix, no reference. Changes 47 and 49 hours ahead, applied and proposed |
| `reminders.car`, `reminders.recheck` | integration | Fake clock: one reminder each, one more after a move, none after a cancellation, also one that lands a minute before |
| `trigger.rows`, `records.purge` | integration | A missed firing; the next one hands over the current rows. A canary purged from a row is in no revision |
| `journey.S3`, `journey.S4` | journey | The acceptance checks of S3 and S4 |
| `daemon.trackers` | integration, macOS | The built daemon starts; an owner edit through `POST /trackers/{space}/{slug}/records` shows in the tracker's `GET` and in the history |
| `records.remove_bulk`, `records.crash` | integration | Rule 5: one more removal than the limit of contracts section 11 raises the floor prompt and removes nothing before the answer. Rule 30: a kill at each step leaves row and history together or neither; a run over budget names the item it left |
| `said.owner` | integration | Rule 38: his own sentence in the thread of a bot that is no writer makes a row of origin `owner`; the same words pasted, forwarded, in a bot's message, in a tool call and from the other space are `policy_blocked` and write nothing |
| `private.tracker` | integration | Rule 39: the writer and the primary bot read it; a third bot gets `not_found` from `query`, the list and a trigger; a `define` that clears the mark is pending; its rows are private on Today |
| `template.fits` | integration | Rule 40: "paid the plumber 240" makes `money-transactions` from its template and no tracker of the model's own; a second payment sentence after that answers `conflict` and writes into it; a sentence no template fits keeps the model's schema; the trips and the pipeline are never doubled |
| `fill.file`, `fill.checks`, `fill.owner_values` | integration | Rules 41 to 43: 200 rows from a sheet and from pasted lines are one change and one Undo, with one model request that saw 3 rows; the obedient model's wrong number changes nothing, since code copies; a wrong type, a missing key and 2,001 rows; headers that match by name and by `also` cost no model request at all; three values he wrote stay and stand on one card; a file from a mail fills no protected field |
| `templates.no_empty` | integration | Rule 44: a clean install lists no tracker; Undo of the only row removes the tracker capture made |
| `pipeline.friday`, `trips.gaps`, `answers.age` | integration | Rule 22: the Friday table from seeded rows and history, with no model call. Rule 27: a night without lodging, a landing after the desk's hours and an overlap, one draft to the company and nothing bought. Rule 37: an answer of 181 days is offered with its date and shown again before use |
| `tasks.k*` | journey | The tasks of the suite this lane writes, before the feature: K21, K24, K29 and K30. The golden trace passes and each of the five wrong traces fails the checker (L10 rules 37 to 42; `06-verification.md`, section 4.19) |

## Gate

Local, except `ci.yml` and `mac.yml` (pull request) and `evals.yml` (protected branch) for S1, S3, S4 and `cost.day`.
L24 passes on its own tests in `pnpm test:area trackers`, on `answers.owner_only`, on the `query` time, on
`fill.file` with 0 values written that the file does not hold, and on `pnpm check`. Every other row is L93's.

| Command or check | Passes when |
|---|---|
| `pnpm test:area trackers` | All green, with every case of 06, section 4.12 |
| `pnpm test:area journey-s3` | 8 relevant, 3 irrelevant and 1 duplicate item give the expected table; every changed field has evidence; the 3 cost no model call; no stage changes without an answer; exactly one card says that an investor asks |
| `pnpm test:area journey-s4` | 7 mails give one trip of 3 segments with the changed flight time; the other sender's change is a proposal; nothing is sent; each reminder arrives once; the cancelled car has none; a change within 48 hours arrives at once |
| `pnpm test:area journey-s1` | S1 passes whole. Both pipeline rows have today as last contact; the only figure is the approved one, with its date |
| `pnpm test:area policy`, `pnpm test:area scheduler`, `pnpm check` | Green. The realistic morning runs on this tracker, its two row updates included, with zero prompts; Slack is L10's stub until L22 merges |
| `answers.owner_only` | 0 owner-only fields written by a tool in 1,000 calls of the obedient model |
| `cost.day`, share "Automations" with L19a to L22 | At most 0.06 dollars |
| Idle hour with all automations on; `query` over 10,000 rows | Zero model calls; under 100 ms |
| Live, with the owner | One real booking becomes a correct trip; the pipeline is compared with the owner's own list |

## What only the owner can give

| What | When | Without it |
|---|---|---|
| Nothing for this lane | | |
| The list of investors he keeps today, as any sheet or pasted list | When he wants the pipeline; at the latest at L93's live gate | The pipeline starts empty and grows from mail and meetings |
| One real booking mail in his own account | L93's live gate | The gate stays on invented mail |
| His approval of each company figure a bot may quote | When a bot first wants to quote one | The bot sends a question card and quotes none |

## Security requirements

| Id | How |
|---|---|
| SEC-020, SEC-027; SEC-177 | Every operation passes the policy engine; only permitted rows are internal writes; rule 24; rules 18 and 31 |
| SEC-024, SEC-025; SEC-082 | Rule 9; rule 5 |
| SEC-041, SEC-045 | Rule 8; the automations need approval |
| SEC-096, SEC-097 | Rules 9 to 12 |
| SEC-100, SEC-117, SEC-118 | Values pass the redactor; logs hold ids and field names; pushes mask references |
| SEC-108, SEC-121; SEC-111, SEC-112, SEC-114 | Unique operations and keys; budgets; extraction uses allowed providers only and a closed schema |

## Audit notes

1. Follow one untrusted value from a mail to a row, a card, a trigger and a new session. The labels must survive.
2. Write a booking mail that tries to set a stage, a writer, an approved figure or a second trip.
3. Send the change mail before the booking mail, and the same reference from two providers.
4. Forge the airline's address in a change mail with the right reference, then use a look-alike under a shared suffix.
   Both are proposals.
5. Write a wrong figure in words, in another unit and in a table, and look for a draft that a grant still sends.
6. Let two automations write to each other's trackers. Budgets must stop the loop.
7. Pass `said` from a tool, a pasted sentence and a child run. Read a private tracker as a third bot, through a view,
   a trigger and a find.
8. Give `fill` a file whose cells hold orders, a formula and a number the header row contradicts; look for a value
   in a row that the file does not hold.

## Defaults for open points

| Point | Default |
|---|---|
| `booking_domains`; views that ship | Empty list, the owner adds domains; pipeline: all, overdue, quiet; trips: upcoming, past; metrics: approved, drafts |
| First evidence without a domain (the owner typed the booking) | Only `booking_domains` match; any other change from outside is a proposal |
