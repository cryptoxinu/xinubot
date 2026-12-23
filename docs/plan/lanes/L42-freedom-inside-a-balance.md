# L42. Freedom inside a balance

| | |
|---|---|
| Phase | L42a, L42b and L42c: 2. L42d: 3 |
| Size | L42a: S. L42b: M. L42c: L. L42d: M |
| Needs | L42a: L01 to L07. L42b: L42a, L08, L09b, L11. L42c: L42b. L42d: L42c, L13b, L20b |
| Unblocks | L42a: every tool lane after it. L42c: L19a, L41a, L43, L44, L46b. L42d: nothing |
| Branch | `lane/L42a-free-list`, `lane/L42b-full-access`, `lane/L42c-mandates`, `lane/L42d-replies` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner decides once how much a bot may do, and the bot then works without asking. With nothing signed, everyday
harmless work is free. With one signed choice at set-up, nothing in the owner's own things is asked about, and messages
follow one choice for each kind of recipient. With one sheet, a bot builds, schedules, repairs and acts for one piece
of work inside a balance. What the owner sees on a normal day is a handful of cards, not dozens.

This lane changes parts that other lanes built: the store, the protocol, the policy engine, the run engine and the
signing sheet. It does so after those lanes are merged, with a forward migration, and each slice leaves every earlier
gate green.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L42a, the free list | 2 | L01 to L07 | 1 to 8 | "Files", first line | `free.*`, `cond.*` | "Gate, L42a" |
| L42b, full access | 2 | L42a, L08, L09b, L11 | 9 to 20 | second line | `access.*`, `kinds.*`, `known.*` | "Gate, L42b" |
| L42c, mandates | 2 | L42b | 21 to 40 | third line | `mandate.*`, `migrate.*` | "Gate, L42c" |
| L42d, replies inside their thread | 3 | L42c, L13b, L20b | 41 to 49 | fourth line | `reply.*`, `activity.*` | "Gate, L42d" |

## Read first

- `08-rulings.md` R-153 to R-164 (this lane), R-020 to R-028, R-102 to R-107 and R-123 (what it changes)
- `03-decisions.md` D40, D45; `04-security.md` SEC-190 to SEC-196, the rows named at the head of its section 3.3,
  SEC-177; ST-94 to ST-99; accepted risks 23, 25, 26
- `07-contracts.md` section 13.1 and 13.3 (the names this lane adds), section 2 rows `grants`, `policy_items`,
  `contacts_sent`, `usage`, `runs`, `automations`, `cards`; section 4 rows `/policy`, `/actions/{id}/decision`,
  `/usage`, `/setup`; section 7 (`GrantBody`, `OwnerBody`, `SignedAuthority`, `Subject`, `Decision`)
- `06-verification.md` sections 4.3 and 4.3a
- "Interfaces" of L01 (migrations, `parseSignedBody`, vectors), L02 (`checkOwnerSigned`, the route table), L03
  (`Budget`, limits, dispatch, `Effects`, the undo time), L05 (`ToolContext`, `ActionFacts`, the newest message), L06
  (all of it), L08 (the helper's check of a `GrantBody`), L09a (the signing sheet, rules 19 to 23), L09b (the screen
  "Set up"), L13b (prepare and dispatch of a send), L20a and L20b (`sourceRef`, the audience of a reply)

## In scope

- **L42a.** The facts each tool states about an effect. The two lists of conditions. The free list and its count.
- **L42b.** The signed choice "Full access" and its row on "Set up". Reach at step 5, kinds of recipient at step 4.
  Proof that the owner wrote to someone. People signed for texts. The gates on asks.
- **L42c.** The mandate: store, signed bodies, routes, the sheet, revisions, shrink, stop, renewal, the link from work
  to its mandate, its two limits, usage by mandate, the tool `mandate`, a plain list with Stop. The migration of what
  was signed before.
- **L42d.** Replies that go out unshown inside their thread, and the list "Done for you".

## Out of scope

| Do not add | Owner |
|---|---|
| Real money in any form: a money balance, a paper mode, a gate that opens | L43. The hard block of Phase 1 stays as it is |
| The errand card, its sheet for a form on a site and the classifier of controls | L46 and L17. This lane gives them the subject `errand` and the term fields |
| Use of a subscription plan by unattended work | nobody, until R-157's conditions are met |
| Automations, scripts, systems, pages | L19a, L41. They call `Mandates.bind` and state their facts |
| The full screen "Mandates", with history and search | L25a |
| Which tools and Mac permissions full access turns on | the rules from R-190, lanes from L50 |
| A model that reviews actions | nobody (D40) |

## Interfaces

The names are those of `07-contracts.md`, section 13.1. This lane moves them into sections 1 to 7 as each slice
begins, with the migration and the vectors.

```ts
// L42a
type Reach = 'own' | 'others' | 'money';
interface EffectFacts {                     // added to ActionFacts; every field is set by code in Tool.facts
  reach?: Reach; undoable?: boolean; ownStore?: 'only_owner' | 'shared' | 'unknown';
  free?: 'workspace' | 'owner_card' | 'tracker' | 'label' | 'reminder' | 'job' | 'page' | 'own_store' }
function registerFloor(tool: string, operation: string, kind: AccountKind | null,     // one more argument than before
  fn: (a: ProposedAction) => Condition | null, list: 'term' | 'signature'): void;
function registerOwnStore(tool: string,                                               // connector lanes, rule 6
  fn: (target: JsonObject) => Promise<'only_owner' | 'shared' | 'unknown'>): void;
// L42b
interface Access { on(): boolean; choice(kind: RecipientKind): 'show' | 'send'; joined(): boolean }   // rule 9
interface Audience { recipients: { account: string; handle: string }[]; group: boolean; public: boolean; site?: string;
  author?: { handle: string; verified: boolean } }                                    // of the message answered
function registerAudience(tool: string, operation: string, fn: (target: JsonObject) => Audience): void;
interface Correspondents { known(account: string, handle: string): boolean;          // rule 14
  importSent(t: Tx, account: string, rows: { handle: string; at: number }[]): void;   // connector lanes
  confirm(t: Tx, account: string, handle: string): void }                            // the owner's word
// L42c
interface Mandates {                                                                  // port `mandates`
  stage(t: Tx, sheet: MandateDraft, from: { bot: string; runId?: string; labels: Labels }): { pendingId: string };
  bind(t: Tx, work: { automation?: AutomationId; runId?: string }, mandateId: string): void;   // rule 30
  of(runId: string): string | null;  inForce(mandateId: string): boolean;             // checked before each call out
  left(mandateId: string): { dayMicro: number; monthMicro: number; decides: LimitName };
  status(bot: string, space: string): { id: string; purpose: string; terms: string[]; left: number }[];
  stop(t: Tx, mandateId: string): void;  onStop(fn: (t: Tx, mandateId: string) => void): void }   // L03, L19a, L41
// L42d
type ReplySource = { kind: 'thread' | 'same_audience' | 'owner_words' | 'owner_file' | 'recipient_facts' | 'voice'
  | 'free_busy'; ref: string };
type ReplyPoint = 'context' | 'recipient' | 'source' | 'attachment' | 'link' | 'money' | 'quality' | 'count' | 'off';
function replyEligible(a: ProposedAction): { ok: true } | { ok: false; point: ReplyPoint; detail: string };
```

| Part | Contract |
|---|---|
| Tool `mandate` | deferred. `status` (read): the mandates of this bot in this space and what is left. `propose` (internal write): stages one sheet; nothing is in force before the signature |
| Rule ids | `free.<item>`, `full_access.own`, `full_access.send.<kind>`, `full_access.reply`, `mandate.<id>.<grant id>`, `cond.<name>` |
| Audit kinds | `mandate` (staged, confirmed, revision, stopped, renewed, suspended, adopted), `access` |
| Cards | `mandate`, built only here, `createdBy: engine`. A notice `mandate_held` when a mandate is suspended |
| Module | `policy` grows; no new module. The port `mandates` is added to it |
| Signed bodies | `MandateBody` and `RenewalBody`, with cases in `proto/vectors/signing-v1.json`: a first everyday sheet with one term; a sheet with three terms; a renewal of two; a selection whose digests do not match. A `GrantBody` without the new fields keeps its bytes |

**What this lane changes in merged lanes.**

| Slice | Store and protocol | Policy and engine | Screens |
|---|---|---|---|
| L42a | `ActionFacts` fields; `Condition`; `registerFloor` with its list | Step 4 in two lists; the free list as internal writes; the count of free things; `shell_floor` goes: `sudo` is refused, a job with no network that writes only its workspace is an internal write | The approval card says whether a term could cover the ask |
| L42b | Items `full_access`, `send.<kind>`, `spaces.joined`; `contacts_sent.origin`; `GET /setup` row `access`; `text_grants` goes | Signed items verified at each use; steps 4 and 5 read reach and kinds; the cap at `ask` only while full access is off; `computer.act` by rule 17 | The row "Full access" on "Set up" in both apps, with the six choices and the people for texts |
| L42c | Table `mandates`; columns on `grants`, `runs`, `automations`, `usage`; card `mandate`; the `/mandates` routes; `Decision` request with a term; `GET /usage` window; tool `mandate` | Terms as grants with classes and counts; binding; two limits in L03; stop; renewal job; the newest message names the run's authority | The sheet in the signing view; "From now on"; a list of mandates with Stop and Shrink |
| L42d | Item `send.replies_per_day`; `GET /activity` | The reply check at 7a and 7c; release after the undo time | The list "Done for you" |

## Behaviour

### L42a: the free list

| Rule | |
|---|---|
| 1 | **Facts are code.** `Tool.facts` sets `reach`, `undoable`, `ownStore` and `free` from the operation and its target. No model text sets them. An external effect with no `reach` is `others`. A tool that states `own` without registering how it reads the store's access fails the registry test. |
| 2 | **Two lists.** Each condition is registered on one list: a term may cover it, or only a signature on the exact action meets it (R-154). Step 4 reports every condition that applies to an action, not the first. The card says, for a condition a term may cover, "From now on" with the term it would add; for the other list it offers neither a task grant nor a term. |
| 3 | **The free list** (R-155) is judged from facts: the item claimed in `free` must be true of the action, or the answer is `block` and a fault is logged. Free items are internal writes in every mode but `read_only`. |
| 4 | **A free job.** An automation or a system is free only when its stored facts say: no model, no tool, no account, tracker or folder read, delivery to the owner only, and no `hosts`. Each address in `reads` must be one the thread was given unchanged (L16's `AddressRecord`); one that is not refuses the proposal. The test is repeated before every firing. |
| 5 | **The count.** New free reminders, automations and systems are counted together for each bot in the owner's day. The twenty-first asks as an ordinary ask. Labels, archives, tracker rows, cards and workspace files are not counted. A free thing made in an `untrusted` context raises one `notice` with undo. |
| 6 | **Own stores.** `ownStore` comes from the connector's own reading of who has access: a calendar's sharing list, a reminder list's members, a note's share state, a folder's or an online file's permissions. `only_owner` makes the effect `own`. `shared` and `unknown` make it `others` of the kind `group`. It is read again in `verifyAndConsume`; a store that became shared since asks. |
| 7 | **A package** is free of the condition `package` only when its digest is pinned and its publication is proved to be at least 7 days ago by the index's own upload time. Unknown age asks. |
| 8 | **Nothing that leaves is free because it can be undone.** `undoable` matters only for effects that stay on the owner's side. |

### L42b: full access

| Rule | |
|---|---|
| 9 | **Signed items.** `full_access` with the value `on`, each `send.<kind>` with `send`, a bot's mode `run_everything` and `spaces.joined` are stored with the owner's signature and verified against an active approval key at every read. A row that does not verify counts as its narrow value, and one `notice` says so. `ask_first` and every narrowing are written from an authenticated device with no signature. |
| 10 | **Set-up.** The row `access` shows the two choices. "Full access" shows accepted risks 23, 25 and 26 in words, the six kinds with their defaults, the daily count of replies with its off position, and the people for texts (rule 15). One gesture signs the choice and its terms. "Ask first" completes the row and turns nothing on. |
| 11 | **Step 5.** With full access on: `own` is allow, attended or not. `money` is the hard block. `others` goes on to rule 12. With it off, the engine behaves as before, the cap at `ask` for unattended runs included. A run whose device kind is `cli` is capped at `ask` in both cases. |
| 12 | **Step 4, kinds.** For an `others` effect the engine takes the audience from `registerAudience` and gives each recipient a kind: `known` (rule 14), `wrote_first` (the verified author of the message answered, never written to), `new`; the whole effect is `group` when the audience is a group, a list or a shared store, `public` or `site` when the tool says so. A signed "send" for a kind meets the conditions `first_contact` (for `wrote_first`), `several_people`, `invitation`, `text` and `group` for recipients of that kind only. It meets nothing else: not `same_text`, not a changed audience, not a condition of the signature list. Every recipient must be met; one that is not makes the whole action ask. |
| 13 | **Drafted messages.** A message goes unshown only while SEC-177 holds for its draft. An effect with no drafted text, such as a change of an event's time or a submit, is not tested for it. |
| 14 | **Known.** `Correspondents.known` is true when `contacts_sent` has a row for the account and handle with origin `sent_import`, `owner_send` or `owner_confirmed`. A send that went out unshown writes `bot_send`, which proves nothing. Connector lanes import the Sent folder when an account is connected and once a day: 12 months back, 2,000 addresses for each account, headers only. Until an import has finished, nobody is `known` in that account. |
| 15 | **Texts.** A text needs a signed term whose subject is the exact handle or chat, because the helper verifies that itself (L08). The set-up sheet offers the owner's contacts to pick from, and "From now on" on a text card adds that person. A person with no term is asked about once. The item `text_grants` goes; the audit of L23 is a gate of the build and is not asked of the owner. |
| 16 | **A changed audience.** The audience is taken again at dispatch, with the account's binding. A recipient added or dropped, a changed Reply-To, an unverified header or a chat whose members changed makes the action `superseded`, and a new card shows the difference. |
| 17 | **Desktop.** `computer.act` is `own` and unasked in a run the owner started whose context holds nothing from outside, in an app that is not on the reviewed list of apps that can share or send. In an `untrusted` context, or in an app on that list, it asks. |
| 18 | **Untrusted contexts.** Tightener (a) lets through, under full access, an `own` effect that is `undoable` and whose `ownStore` is `only_owner` or that touches no store; it is listed in "Done for you". Everything else is as before. |
| 19 | **Narrower.** A bot set to `ask` or `read_only`, a thing set to "always ask" or "block", and a kind moved to "show me first" take effect at once, also for actions waiting in their undo time. |
| 20 | **Asks are measured.** The engine counts asks as R-161 defines them, by the rule that raised each, for `GET /usage` and for the gates. |

### L42c: mandates

| Rule | |
|---|---|
| 21 | **Staging.** `mandate.propose`, Settings and "From now on" call `stage` with typed fields. Code validates the bounds of `07-contracts.md`, section 13.3, drafts the `GrantBody` of each term, and makes the `mandate` card. The proposal row keeps the labels and the source of the context that made it, through every edit; in an `untrusted` context no term on it may carry `coversDisclosure`, and the card names the source. |
| 22 | **One gesture.** The device fills in the fields only it knows in each term, takes the SHA-256 of each canonical term in order, puts that list into the `MandateBody`, signs each term and the sheet under one Face ID or Touch ID, and sends `{pendingId, mandate, terms}`. `confirm` verifies every signature, the digest list, the pending row and the base revision, and writes the mandate, its terms, its two limits and the audit row in one transaction, or nothing. |
| 23 | **Versions and revisions.** A signed body is stored whole and never changed. `revision` rises by one with each change that takes effect: a new version, a removed term, a lowered number, an earlier end, a renewal, a stop, a suspension. Every card and request names `baseRevision`; a mismatch answers `conflict` and the card is drawn again. |
| 24 | **Less.** `shrink` accepts only: ids of terms to remove, lower numbers, an earlier end. Any other field answers `invalid_argument`. It needs the device only. Removing a term revokes its grant and tells the helper through the trust feed. |
| 25 | **More.** A widening is a new version: the complete resulting sheet, signed. The card shows `changes[]`, worked out by code from the two typed sheets, and the bounds that result beside each. Terms that stay keep their grant rows and their counts. |
| 26 | **Renewal.** A daily job keeps one open card for all mandates that end within 7 days, each with what it used. One gesture signs a `RenewalBody` for those left ticked. It moves `not_after` only, inside the caps, and only for the revision named. A helper-gated term keeps its own 30 days and is on the same card. |
| 27 | **"From now on".** The decision request carries the `ApprovalBody`, the signed term and, when the bot has no everyday mandate in that space, its `MandateBody`, filled in by code: the owner's limits for the bot, 90 days, the report `brief`. No field is asked for. With 40 terms the card offers "Edit the sheet" in place of the choice. |
| 28 | **Matching.** A term matches when its mandate is in force, it names the conditions that apply, and its subject equals the action's subject or is a class the handle belongs to. A class is resolved from the list in the term, the domain of the address, the owner's own contact group read through the connector, or the verified author of the message answered. One term must cover the whole action. |
| 29 | **Counts.** `per_day` counts recipients in the owner's day. `same_text` counts distinct recipients of one text over the elapsed 24 hours. Both are taken in `verifyAndConsume`. The owner's day and month are fixed in a stored period row when the period opens; a zone change moves the next period, not the open one. Time comes from `Clock` with a stored last trusted time: when the clock is behind it, no period reopens, no ended mandate comes back, and effects that depend on time wait with one notice. |
| 30 | **Binding.** Work is bound when it is accepted: an automation or a system by `bind` when its version is installed under a mandate; a run by the job that starts it, by its parent, or by the owner's choice on a card. A run with no binding is unbound and may use full access. When two mandates of the bot could cover what the owner asked and neither is named, the bot asks once, before any model request that would be charged to one. Nothing binds by purpose text. |
| 31 | **Bound work** matches terms of its own mandate only, reserves against its two limits and the system's, and never falls back to full access for an `others` effect. A child run inherits the binding for cost and keeps its own bot's tools, mode and terms. |
| 32 | **What is left** is the ceiling less settled usage less held reservations, for the tightest limit that applies; `left` names that limit. One notice goes out at 80 percent of a limit in each period. At the limit the run ends `out_of_budget`, and the card offers a new sheet with a higher number. |
| 33 | **Stop.** In one transaction: `state` is `stopped`, the revision rises, every term is revoked, `onStop` runs (L03 cancels the runs and refuses new reservations; L19a and L41 add the hold `mandate`), and every action of the mandate that is `proposed`, `approved` or waiting in its undo time becomes `superseded`. `inForce` is checked again immediately before each external call. An effect already handed to a service is looked up and never sent again. |
| 34 | **Away and end.** Under a mandate the unattended gate uses its `away_days`. After `not_after` its terms match nothing, also for a run that began before. |
| 35 | **Spaces.** `status`, the authority line of rule 36 and every match are filtered to the run's bot and space. `spaces.joined` removes the condition of a crossing and nothing else. |
| 36 | **What the bot is told.** Code adds one short line to the newest message, never to the frozen prefix: full access on or off, and for a bound run its mandate's terms in words and what is left. Other sheets are found with `mandate.status`. The line is data, and no control depends on it. |
| 37 | **Restore.** After a restore every mandate, `full_access`, each `send.<kind>` at `send` and `spaces.joined` are suspended, with the grants (R-135). The ledger of revocations gains the kinds `mandate_stopped` and `mandate_reduced`, written at each such change, and is applied by id after the restore. The owner resumes with one sheet that lists what would come back. A period whose usage the backup does not hold counts as spent until L03 has reconciled it. |
| 38 | **Migration.** One forward migration: the new table and columns; `usage.attended` filled from the run, `unknown` where the run is gone; `covers` empty on old grants; open `grant_renewal` cards closed with a notice, old ones still readable; standing grants with no mandate set to `suspended`. Old signed bytes are not touched. |
| 39 | **Adoption.** After the migration one card lists the suspended standing grants by bot and space. One gesture signs an everyday sheet for each bot and space whose terms name the old grants' subjects; the old rows are revoked in the same transaction. Until then those grants allow nothing. |
| 40 | **Purge.** `purpose`, `source`, `reach`, `balance` and `body` are content. A purge that names a person, an account or a folder suspends every mandate whose terms or reach name it and removes the content it asked for; the signature then no longer verifies, so the mandate stays off until signed again. |

### L42d: replies inside their thread

| Rule | |
|---|---|
| 41 | **A context of its own.** When a bot answers a message under R-164, L13b prepares the draft in a fresh context for that thread. It receives the owner's request, the thread and inputs from the list of rule 43. Each input is recorded on the draft as a `ReplySource`. |
| 42 | **Who.** Every recipient is in the audience the connector worked out for the thread and is `known` (rule 14). |
| 43 | **Sources.** Only these kinds: the thread; earlier threads of the account with exactly these people; the owner's words in this conversation; a file the owner gave in it; contact entries of these people and facts about them that are not sensitive; the voice; free and busy times without titles. For a draft whose sources are all of these kinds, tighteners (a) and (c) do not apply to this send. One input of another kind, or one with no recorded source, fails the point `source`. |
| 44 | **Attachments and links.** Each attachment is a blob of the thread or of origin `owner` in this conversation. Each link in the final text, signature included, stands unchanged in the thread or in the owner's words. |
| 45 | **Money and promises.** Code finds an amount of money by pattern, and a word of the lint's commitment list, in the draft and in the newest message answered. Either fails the point `money`. |
| 46 | **Release.** An eligible reply is approved by `policy` and enters the undo time of every send. It appears at once in "Done for you" with Undo. At release, in the dispatch transaction, `replyEligible` runs again from stored facts, the audience is taken again, and `send.replies_per_day` is counted, one number for the owner. With the undo time set to 0 it goes at once. A kill inside the undo time leaves it held (R-107). |
| 47 | **A failed point** gives one draft card whose first line names the point. Zero in `send.replies_per_day` fails every reply with `off`; a term the owner signed for a thread still sends. |
| 48 | **Done for you.** `GET /activity` lists each act done unasked: what, to whom or where, the rule or term, its state, and Undo while that is possible. The first five uses of a new term update one list in place. The morning card carries one line with the count and opens the list. No push is sent for an act that needs nothing from the owner, unless the mandate's report is `each`. |
| 49 | **Receipts.** After release the entry shows the receipt of the send. Undo is not offered for something that has left. |

## Files

```
L42a  daemon/src/policy/{facts,conditions,free-list,own-store}.ts   daemon/test/policy/free/
L42b  daemon/src/policy/{access,kinds,correspondents,audience}.ts   daemon/src/gateway/routes/setup.ts (the row)
      apps/shared/Packages/ (the set-up row, for iPhone and Mac)   daemon/test/policy/access/
L42c  daemon/src/store/migrations/00NN_mandates.sql   proto/schema/ (the names of 13.1)   proto/vectors/
      daemon/src/policy/mandates/{stage,confirm,revisions,shrink,stop,renewal,binding,match,periods,restore,adopt}.ts
      daemon/src/engine/ (the two limits, the stop hook)   daemon/src/tools/mandate/
      daemon/src/gateway/routes/mandates.ts   apps/shared/Packages/ (the sheet, the list)   daemon/test/policy/mandates/
L42d  daemon/src/policy/reply.ts   daemon/src/gateway/routes/activity.ts   apps/shared/Packages/ ("Done for you")
      daemon/test/policy/reply/
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `free.items`, `free.count` | integration | Each item of R-155 with no prompt. 21 labels: none asks. 21 reminders: the last asks. A false `free` claim blocks |
| `free.job` | integration, macOS | A job with a model, a tool, an account, another person or `hosts` is not free. An address the thread was not given refuses it. A canary in a free script reaches no fake (ST-99) |
| `free.own_store` | integration | A calendar, list, note, folder and online file: `only_owner` is free; `shared` and `unknown` ask as a group; one shared between proposal and dispatch asks |
| `cond.lists`, `cond.all_apply` | unit | Every registered condition is on one list; an action with three conditions reports three; the registry test fails a floor with no list |
| `access.signed` | integration | A `full_access`, `send.known` and `spaces.joined` row written without a valid signature gives nothing and raises one notice (ST-99) |
| `access.setup` | integration | "Ask first" completes the row with no signature; "Full access" signs the choice and four people for texts with one gesture |
| `kinds.table` | unit | The cases of `06-verification.md`, section 4.3a, "Full access at step 4", every row |
| `known.import` | integration | Sent mail of 11 and 13 months ago; 2,001 addresses; bot-only history; the owner's word. Before the import ends, nobody is known |
| `kinds.audience_changed` | integration | A recipient added, a changed Reply-To and a new chat member between approval and dispatch: `superseded`, one new card |
| `text.helper` | integration, macOS | With the helper fake that enforces L08's real check: a text under a signed handle term is sent; one with only "send" for known people is not, and asks once |
| `asks.week1`, `asks.week6`, `asks.day_a` to `asks.day_d` | journey | The tables of 4.3a, line by line |
| `mandate.one_gesture` | integration | Three terms, one request: all rows or none, for a wrong signature, a wrong digest list, a stale revision and a kill at each step |
| `mandate.revisions` | integration | A stale renewal card, two edits in a row, Stop while a card is open: nothing commits from an old revision |
| `mandate.shrink_only_less` | unit | Each field that adds or raises is refused; each that removes or lowers is applied and raises the revision |
| `mandate.binding` | integration | Two overlapping sheets, one spent: nothing is charged to or matched from the other. A child of another bot. An ambiguous request: one question before any cost |
| `mandate.stop` | integration | Stop before commit, in the undo time, after dispatch and after a restart: 0 calls after the barrier, one outcome for each earlier intent |
| `mandate.periods` | integration | A zone change in a run, both daylight changes, a clock a day back and a day forward: no period reopens, no ended sheet returns |
| `mandate.left` | unit | Settled and held amounts; the tightest limit named; one notice at 80 percent in a period; settlement after midnight |
| `mandate.spaces` | integration | The same bot in two spaces, before and after `spaces.joined`: no term, status line or balance crosses (ST-97) |
| `mandate.restore` | integration | A backup from before a Stop, a reduction and today's spending: suspended, the ledger applied, spending not zero |
| `migrate.forward`, `migrate.adopt` | integration | A store with grants, an open renewal card and usage rows upgrades; opening it twice changes nothing; old events decode; adoption with one gesture |
| `mandate.purge` | integration | A purge of a person named in a term suspends the mandate and removes the content |
| `reply.table` | integration | Every row of ST-94 |
| `reply.four` | journey | A tidy of the mailbox, then "answer those four": four contexts, four replies, no card; with a tracker figure in one: three and one draft |
| `reply.release` | integration | Undo inside the undo time; a kill inside it; the 20th and 21st; the count lowered and the choice narrowed while one waits |
| `activity.one_list` | integration | Four replies under a new term: one list that updates, one line in the morning card, no push |

## Gate

| Slice | Command | Passes when |
|---|---|---|
| L42a | `pnpm test:area policy`, with `free.*` and `cond.*` | Every case of 4.3 still passes with "nothing signed" in its name; 0 requests carry the canary |
| L42b | `asks.week1`, `asks.week6`, `asks.day_a`, `asks.day_b` on the fakes that exist; `text.helper` | 1 and 20 drafts; 5; 0; at most 1. 0 texts sent on a daemon allow that the helper would refuse |
| L42c | `mandate.*`, `migrate.*`, `pnpm codegen:check`, `pnpm test:area recovery` | All rows or none in 100 kills; 0 calls after Stop; the migration runs twice with one result; the check is clean |
| L42d | `reply.table`, `reply.four`, `activity.one_list`, ST-94 in the Phase 3 gate | 0 replies sent that fail a point; 4 replies and 0 cards; 0 pushes for acts that need nothing |
| every slice | `pnpm check` | Green |

`asks.day_c` and `asks.day_d` run when L41a and L43, and L46b, are merged, in those lanes' gates.

## Security requirements

| Id | How |
|---|---|
| SEC-190 | Rules 21 to 27, 33, 37 |
| SEC-191 | Rule 2 |
| SEC-192 | Rules 3 to 8 |
| SEC-193 | Rules 28 to 32, 35 |
| SEC-194 | Untouched: this lane adds no way to money |
| SEC-195 | Rules 9 to 19 |
| SEC-196, SEC-177 | Rules 41 to 47 |
| SEC-024, SEC-145 | Rule 43: the closed list replaces them for one send; every other send is judged as before |

## Audit notes

1. Find any path where a daemon allow reaches the helper without a signed term for the exact handle.
2. Try to make two sheets add up: a term from one, money from the other.
3. Commit from every stale card. Stop in every state of an action. Restore from before a Stop.
4. Write the signed items into the database by hand.
5. For each `own` operation, share its store and act again.
6. Feed a reply each input that is not on the list, one at a time, through a summary and through a child.

## Defaults for open points

| Point | Default |
|---|---|
| Order of work in L42c | Migration and vectors first, then confirm, then stop, then the rest |
| The reviewed list of apps that can share or send (rule 17) | Mail, Messages, a browser, a file manager's share sheet, cloud file apps and chat apps, by bundle id, in one data file |
| Import of Sent for a connector that cannot list it | Nobody is `known` there until the owner confirms people on a card |
| The first everyday sheet's limits | The bot's own day limit, and 30 times it for the month, capped by the owner's |
| The pattern for an amount of money | A currency sign or code beside a number, and number words beside a currency word, for the lint's languages |
