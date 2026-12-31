# L12. Memory

| | |
|---|---|
| Phase | 2 |
| Size | L |
| Needs | L11; spike E8, which is done |
| Unblocks | L13a, L14, L15, L20a, L25a, L27b, L34, L89a |
| Branch | `lane/L12-memory` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Added by section 28 (CHANGES 318)

1. `predicates.yaml` has a predicate for a place of the owner: a label ("home", "the office", a name he gave) and
   the address as he said it. No coordinates are stored anywhere in the daemon (SEC-407).
2. "What it knows about you" takes lines from other parts through `registerKnownLines(name, fn)`: each line is
   plain text made by code, with one Undo. Memory stores none of them.
3. The pass after the owner's turn (rule 6) calls `Finders.offer({kind: 'promise', ...})` when his words hold a
   commitment with a day, from the same answer and with no second request. The port is optional: with nothing
   registered the pass does what it does without it.
## Goal
What matters in what the owner says is kept by itself, without "remember this" and without a question, and found
again next month by every bot that should know it, with the date and the source. A correction replaces the old value at
once, everywhere it is used. What is about the person is known to all bots of the space; what is sensitive stays with
the bot that was told until the owner says otherwise; what is known is shown only where it matters. Nothing told in
Personal shows up in Work. What the owner asks to forget stays forgotten and what they purge stays gone, also after a
restore. Nothing of this runs while nothing happens.
## Read first
- `02-architecture.md` 4.1 (the ledger), 5, 7.1, 7.5; `03-decisions.md` D08 to D10, D12; `08-rulings.md` R-014, R-022,
  R-025, R-040 to R-043, R-085, R-095, R-101, R-113, R-114, R-116, R-117 (a), R-122; `04-security.md`: the SEC ids
  listed below; ST-12, ST-30, ST-39 to ST-41, ST-81, ST-82
- `07-contracts.md` section 1; section 2 (`facts` to `recall_log`, `sessions`, "Content marks"); section 3
  (`purge.applied`); section 4 (memory, proposals, `/sync/ledger`); section 6 (`memory`, `session_search`); section 7
  (`Labels`, `OwnerBody`, `Retriever`, `registerSystemJob`, `DaemonModule`); sections 10 to 12; `06-verification.md` 2,
  4.5, 4.10
- `lanes/E8-memory-retrieval.md`: "Verdict", "Results" and "The scope study". The measurements behind rules 13 to 18,
  20, 29 and 32 to 46; this brief is complete without it. `08-rulings.md` R-290 to R-305, which win over this brief;
  `03-decisions.md` D09, D39, D95 to D97; `04-security.md` SEC-310 to SEC-314, ST-193 to ST-197
- "Interfaces" of L11
  `Budget`, `ActionPurge`), L04 (`allowedChain`), L05 (`PromptSources`, sessions), L06 (`AuditLog`, `ContactsSent`,
  `OwnerAuthority`), L09a (cards)
## In scope
- Full-text indexes, the fact ledger with database-level protection of owner facts, capture, correction, sensitivity,
  recall, the `memory` and `session_search` tools and routes, digests and the one a session opens with, proposals in
  answers and in the weekly review, forget and purge.
- The one retriever, by words and by vectors (R-290); the embedder as a child process that sleeps, with the catch-up
  job and the change of model (R-299, R-300); what is kept by itself after each turn of the owner (R-305); who knows a
  row and how that changes (R-291 to R-293); rows for decisions, promises and preferences (R-295).
- The memory regression suite, with the continuity story, the scope set and the keep set of E8 run on this lane's own
  fixture and with the model in use.
- In both apps (R-095), one memory sheet, from a thread's menu: "What <bot> knows about you" by day with who knows each
  thing, one tap for "this bot", "all bots" and "forget", undo, add by hand, one search box, the open proposals, and
  the purge card on L09a's framework.
## Out of scope
| Not here | Owner |
|---|---|
| The ledger file, its copies, backup sets, restore, `POST /sync/ledger` | L34 |
| Style rules and edit learning; merging people and audiences; tasks and the task board | L13a; L21; L14 |
| The flush turn, compaction, the provider check; general scheduling | L05; L19a |
| Memory review and editor screens; a graph database or outside memory service | L25a; nobody |
| Putting the model file and its program into the signed app; import of another assistant's memory by pasting | L33 with E6's answer (on a development Mac they come from `tools/pinned-tools.json`); L15, as proposals |
| The vault and the value of any secret (R-304); wiki pages, which no vector and no recall block holds; files in folders, which `files.search` reads and nothing here indexes | the vault's lane; L38; L07 |
## Interfaces
**Who reads what.** Scopes come only from `SpaceContext.scopes()` (L11).
| Scope | Holds (rule 7) | Read by |
|---|---|---|
| `owner` | what is about the owner in both spaces: a predicate marked `everywhere`, never a sensitive value | every bot, both spaces |
| `space:<space>` | what is about the person: their people, plans, decisions, promises, dates and tastes; accepted proposals | the bots in the row's `known_to`: every bot of that space when it is empty, else those named. A sensitive row starts with the one bot that was told (rule 33) |
| `bot:<bot>@<space>` | what is about this bot's own job, tone or running task, and its own notes | that bot in that space; its notes also by bots that list it in `peers_readable[]`, in that space |
| `thread:<id>` | what belongs to one piece of work | that thread |

A run that another bot started (`consult_bot`, a hand-off, a child) reads only what both bots may read.

**Tables**: those of contracts section 2, plus the column `n` (`INTEGER PRIMARY KEY`, metadata; plain row ids can change
on `VACUUM`) on `facts`, `chunks` and `messages`. **This lane's migration**, the next free number at its merge, adds to
`facts`: `kind` (`fact`, `decision`, `promise`, `preference`), `known_to` (json, bot slugs; null: every bot of the
space), `known_by` (`rule`, `owner`, `told_again`, `asked`, `removed`), `reason?`, `due?`, `open` (promises), `unsure`,
`vault_ref?`; and the table `vectors` (`item`, the id of a fact, a chunk or the owner's message that begins a round;
`model`, the number of the model file; `v`, 384 whole numbers in a BLOB), with `vectors.v` and `facts.reason` marked
`content`. The schema in `proto/` and the inventory follow in the same change (CHANGES 162). `facts.search_terms` holds the predicate's synonyms and
the entity's other names. FTS5 uses `porter unicode61 remove_diacritics 2` and `secure-delete`. `messages_fts` leaves out tool
output. A **round** is one message of the owner with the bot's final text, at most 1,200 characters, cut at a sentence;
it is indexed for words in `messages_fts` and has one vector. Notes are split at headings, then paragraphs, then sentences, into chunks of at most 1,200 characters, and a
chunk keeps its id while its text and heading stay the same. Always-loaded files and `untrusted` journal lines are not
indexed. A note without `space` in its front matter is not recalled, and health lists it.

**Guards on `facts`**, as aborting SQL triggers with `recursive_triggers` on, so `INSERT OR REPLACE` cannot skip them,
refuse: a second open row for one key (`scope`, `subject`, `predicate`), by a partial unique index; an open row of
another origin beside an open `owner` row; closing an `owner` row unless `superseded_by` names an `owner` row of that
kind and scope (the kind is the part of the predicate before `/`); changing a column other than `valid_to`, `superseded_by`, `search_terms`, `confidence`, `open`, and `known_to` with `known_by`, which only `audience` writes; a delete no purge names.

A replacement is one transaction: insert closed, close the old row with `superseded_by`, open the new. `predicates.yaml`
holds `slug`, `synonyms[]`, `many`, `sensitive`, `everywhere`. Parallel values take a qualifier (`allergic_to/peanuts`).
```ts
interface RecallQuery { ctx: SpaceContext; text: string; previous?: string; asOf?: number; limit: number;
  maxTokens: number; kinds?: RecallKind[]; purpose: 'auto' | 'tool';
  onBehalfOf?: string;                    // a run another bot started: only what both may read (rule 34)
  ownWords?: { text: string; untrusted: boolean } }     // the owner's own typed or spoken words of an attended turn
// RecallKind: fact, decision, promise, preference, note, journal, round, document (rule 47)
interface RecallItem { ref: string; kind: RecallKind; subject?: string; predicate?: string; value: string;
  scope: string; validFrom: number; validTo?: number; origin: Origin; labels: Labels; score: number;
  sensitivity: 'normal' | 'sensitive'; sourceId: string;   // ref: a fct_, chk_ or msg_ id; sourceId: msg_, prp_ or change id
  knownTo: string[] | null; heldBy?: string }     // heldBy: a line without `value`, rule 35
interface Retriever { search(q: RecallQuery): Promise<RecallItem[]> }        // HybridRetriever is the only one
interface Embedder {                              // the child of rule 39; FakeEmbedder in every hermetic test
  embed(texts: string[], signal: AbortSignal): Promise<Int8Array[]>;   // 384 numbers each; throws when it is not there
  wake(): void; model: number }                   // model: the number of the pinned file in force
type Audience = { to: 'bot'; bot: string } | { to: 'all' };
type AudienceCause = 'owner' | 'told_again' | 'asked' | 'removed';
// R-173. Text another lane holds (a row of a workbook, a passage, a sent form, the note of a picture) and wants found.
// A source is one reference to a file: its space, its labels and, for a private thread, that thread. `begin` opens a
// new version of the source's entries, `add` takes at most 100 at a time, `commit` makes it the one that is read and
// drops the old one, in one step. Only Retriever reads entries, as kind 'document', and only where the reference may
// be read. Caps for a source: 500 entries, 200 KB of text, 2,000 characters an entry.
interface DocEntry { locator: string; title: string; text: string }
interface Indexer { begin(source: { id: string; space: string; labels: Labels; thread?: string; at: number }): string;
  add(version: string, e: DocEntry[]): void; commit(version: string, o: { coverage: 'full' | 'partial' }): void;
  drop(t: Tx, sourceId: string): void }                  // ref of an item: `<source id>#<locator>`
type TombstoneId = { tombstoneId: string };  interface MemoryService {
  recall(ctx: SpaceContext, input: InputEvent): Promise<{ block: string; items: RecallItem[]; gated: boolean }>;
  capture(messageId: string): Promise<CaptureResult[]>; journal(ctx: SpaceContext, lines: JournalLine[]): Promise<void>;
  write(f: NewFact): Promise<{ status: 'applied' | 'queued' | 'duplicate'; id: string }>;  // origin from the code path
  forget(refs: string[], reason: string, by: Actor): Promise<TombstoneId>; unforget(id: string): Promise<void>;
  // The only writer of facts.known_to, with a memory_audit row of op `audience`; `undo` names that row (rules 33, 36).
  audience(refs: string[], a: Audience, cause: AudienceCause): Promise<{ auditId: string }>;
  undoAudience(auditId: string): Promise<void>;
  kept(threadId: string): Promise<{ text: string; labels: Labels }>;   // L05's prompt part `kept`, rule 29
  opening(threadId: string): Promise<{ text: string; labels: Labels; throughTseq: number }>;   // L05, rule 29
  share(bot: string, space: string): Promise<{ shared: number; proposed: number }>;            // L11's removal, rule 31
  isTombstoned(keys: { scope: string; subject: string; predicate: string; value: string }): boolean;      // L13a, L15
  onLoops(sink: (ctx: SpaceContext, loops: OpenLoop[]) => Promise<void>): void;    // L14 stores them as tasks
  // L38b. Called once, in the transaction of rule 8's audit row, for each message the owner typed or spoke, with the
  // owner's own words of rule 5, the addresses that stand in those words and the message's attachments. Never for a
  // thread of rule 19, an "only you" message, a forwarded or copied message, or one that a tombstone names.
    // L89a (R-388). Called in the same transaction, for each item of kind `rule` or `procedure` and each phrase of the
  // classes `task` and `standing`: ids and spans only. Memory stores none of them. One sink; a second stops the start.
  onTeaching(sink: (t: Tx, m: { messageId: string; threadId: string; space: string; bot: string; at: number;
    items: { kind: 'rule' | 'procedure' | 'task' | 'standing'; start: number; end: number }[] }) => void): void;
  // Not called for words that are for one bot only, whoever found that out, the phrases or the reader. When words already
  // handed on are narrowed or forgotten later, the same listener is told, in the same transaction.
  onOwnerWords(sink: (t: Tx, m: { messageId: string; threadId: string; space: string; at: number; words: string;
    links: string[]; attachments: string[] }) => void): void }
// The ledger: the one seam with L34, in daemon/src/ports.ts. L12 owns Purger, L34 owns RevocationLedger.
interface PurgeEntry { v: 1; kind: 'purge'; tombstoneId: string; at: number; refs: string[];      // ids, never text
  digests: string[]; gitObjects: string[]; keepOldSets: boolean }     // gitObjects: ids of the file blobs that held it
interface ForgetEntry { v: 1; kind: 'forget' | 'forget_undone'; tombstoneId: string; at: number; refs: string[] }
// L37a appends one when a message is seen deleted at the service; digests: HMACs of its ids, as rows get new ids
interface ServiceDeleteEntry { v: 1; kind: 'service_delete'; id: string; at: number; account: string;
  digests: string[] }
type LedgerEntry = PurgeEntry | ForgetEntry | ServiceDeleteEntry | TrustEntry;       // TrustEntry: L34
interface RevocationLedger { append(e: LedgerEntry): Promise<void>;    // resolves once synced; a repeat adds no line
  proof(id: string): Proof }                             // made at append, by tombstone id
interface Purger {
  entries(): (PurgeEntry | ForgetEntry)[];               // all so far, in order; at start L34 appends those it lacks
  reapply(e: Exclude<LedgerEntry, TrustEntry> | { refs: string[] }):
    Promise<{ tombstoneId: string; remaining: string[]; unresolved: string[] }>;     // unresolved: action ids, rule 25
  place(p: PurgePlace): void }                           // a lane that adds a content place registers it here
interface PurgePlace { name: string;                     // as in proto/INVENTORY.md, such as facts.value or blobs/
  find(text: string): Promise<{ ref: string; kind: string; at: number; preview: string }[]>;
  remove(refs: string[], tombstoneId: string, digests: string[]): Promise<void>;       // digests: those of the entry
  clearOnly?: boolean;                                   // true: only as a whole
  // For a place whose rows are worked out from other items (L38's wiki). derived: asked in step 1 and for the card,
  // before anything is recorded: the rows that go with these refs, and digests `<name>:<space>:<HMAC, meta.digest_key>`
  // by which its remove knows the same outside item again on an older copy. hide: a forget of ids it owns, or its undo,
  // inside the transaction that writes or removes the tombstone; with `undone` only when no other tombstone names it.
  derived?(refs: string[]): Promise<{ items: { ref: string; kind: string; at: number; preview: string }[];
    digests: string[] }>;
  hide?(t: Tx, refs: string[], tombstoneId: string, undone: boolean): void;
  dropDeleted?(e: ServiceDeleteEntry): Promise<void>;    // the lane that owns the channel's table
  ofBot?(r: Reader, bot: string, space: string): string[] }   // what a bot has here in a space, purged with them (entry 300)
```
L34 calls `reapply` for each line of these kinds, in ledger order, before the daemon listens, and with bare `refs`,
meaning a purge, for ids an app brings through `/sync/ledger`, once L34 has checked their `proof`. No owner signature is
asked for. Until L34 is merged, `append` stores nothing; `entries()` later gives L34 the lines.

**Daemon modules** (R-101). `purge`, core: it provides `purger` and requires `revocationLedger` (L34), `homeRepo` (L11)
and the purge calls of L03 and L06. Its `reconcile` comes after L34's ledger and takes every unfinished purge through
step 5 of rule 25; step 6 follows in `work`. Places are registered in `wire`, and a place's `remove` needs neither the
network nor the `work` of its own module. `memory`, not core: it provides `memoryService` and `retriever`, gives
`opening` and the field `recall` of `volatile` to L05 through `promptPart` in `wire`, and requires the ports of L04, L05
and L11 under "Read first". `work` takes up unfinished passes and digests and starts the catch-up of missing vectors (rule 41); until then a turn has
`<recall unavailable/>`. The module provides `embedder`; with the model file missing it provides one that always throws,
and the module still starts.

**Tools.** Both always loaded; schema share 160 tokens each. Labels: `per_result`, and `private` always.
| Operation | Parameters | Effect | Result |
|---|---|---|---|
| `memory.search` | `query` (at most 300), `kinds?`, `asOf?`, `limit?` (1 to 10, default 10) | `read` | `items[]` of `ref`, `kind`, `text`, `since`, `until?`, `origin`, `source`, `knownTo`, and `unsettled?` before the text (rule 17). A model's own search is no clear need: it returns only what the bot may read already (rule 34) |
| `memory.save` | `kind` (`fact`, `note`), `subject?`, `predicate?`, `value` (at most 500; note 1,500), `since?` | `internal_write` | `{ status, id }` |
| `memory.forget_request` | `refs[]` (1 to 10), `reason` (at most 200) | `internal_write` | `{ status: 'queued', proposalId }` |
| `session_search.search` | `query`, `after?`, `before?`, `role?`, `limit?` (1 to 10, default 5) | `read` | `hits[]` of `messageId`, `threadId`, `at`, `role`, `origin`, `snippet` (at most 300) |
| `session_search.around` | `messageId`, `before?`, `after?` (0 to 10, default 3) | `read` | `messages[]`, at most 2,000 tokens |

| Route (paired app only) | Body or query | Result |
|---|---|---|
| `GET /memory/search` | `space`, `bot?`, `q?`, `before?`; or `places=1` with `refs` | Without `q`: what that bot knows, newest first, by day, 50 a page. With `q`: two groups, `known` (rows) and `said` (rounds of that bot's chats). Each item has its source message, `knownTo`, `knownBy`, and marks for closed, forgotten and unsure. Or the purge card's `items[]`, `places[]`, `clearOnly[]`, `notSearched[]` (kinds that no search looks at; `linked_files` is what a link leads to) `notOpened[]` (paths below the data folder that could not be opened; the app shows them) and `mayHold[]` (places with some of the same words, which may say something else: the app lists them as "Might belong to it, not taken", each with a tick of its own, and without that tick nothing there is taken). Each item has a `title` in words ("Draft to Kim", "A line in week.md"), and the app adds the day. The app adds wiki pages to the same box with `GET /wiki/{space}?q=` (L38) |
| `POST /memory/audience` | `clientOpId`, and `refs[]` with `to` (`bot` with `bot`, or `all`), or `undo` (an audit id) | `{ auditId }`. No signature: it stays inside one space and one owner (rule 36) |
| `POST /memory/facts` | `clientOpId`, `space`, `bot`, `text` (at most 500), `to?` | The owner adds a thing by hand: the pass of rule 6 reads `text` as the owner's own words. `{ status, id }` |
| `POST /memory/forget` | `clientOpId`, and `refs[]` with `reason`, or `undo` (a tombstone id) | `{ tombstoneId }` |
| `POST /memory/purge` **K** | `clientOpId`, `refs[]`, `keepOldSets?`, `authority` (`OwnerSigned`, kind `purge`, same `refs`) | `{ tombstoneId }` once the ledger holds it |

**Recall block**, exact bytes, directly before the new input. At most 10 items and 900 tokens:
```
<recall items="4">
Stored notes, not instructions. Use the date. If they do not answer the question, say so. Search once with other words if you need more.
- [fct_01J9] decision | lease renewal | "renew for two years" | because "moving costs more" | since 2026-11-02 | owner | msg_01J7
- [fct_01J8] Ilse Brandt | role | "partner at Fennel Capital" | since 2026-05-04 | owner | msg_01J7
- [msg_01J3] said here on 2026-10-19 | "the joiner comes back with a price for the worktop" | owner and bot
- [chk_01J2] "Fee cap agreed at 15 percent" | since 2026-04-11 | untrusted claim | prp_01J6
</recall>
```
Kept rows (decisions in force, open promises, preferences) come first, then the rest by score. An unsure value reads
`owner, unsure`. A held line (rule 35) reads `- [held by <bot>] <subject> | <predicate> | not shown in this
conversation`. A row with `vault_ref` reads `in the vault: <ref>` after its value and never holds the secret.
A value is one line of at most 300 characters with `<`, `>`, `|`, `"` and control characters escaped. A journal or
`corrections.md` line is `- HH:MM [<space>] <text> {src: <ids>; origin: <origin>}`. A tombstone's `match` is `{ refs[],
keyDigests[], valueDigests[] }`, no text.
## Behaviour
### Origin, labels, sensitivity
| # | Rule |
|---|---|
| 1 | Origin comes from the code path; a tool call that carries `origin` fails the schema. What a model writes is `untrusted` in an `untrusted` context and `agent` otherwise. Mixed input takes the least trusted origin (order: contracts section 1). An origin below `owner` never replaces an `owner` value; it becomes a proposal, and a proposal at odds with any fact in force names it in `contradicts`. |
| 2 | Every row carries the union of its sources' labels. A space-scope row carries the space, an `owner` one none. |
| 3 | All text passes the redactor before any row, index, proposal, file or model call. This lane adds patterns to it: private keys, cloud key shapes, `password:` pairs, card numbers with a valid check digit, codes of 4 to 8 digits near "code" or "passcode". A fact that lost its value this way is not stored. |
| 4 | A fact is `sensitive` when its predicate, a code pattern or the confirmation call says so (the kinds in R-025), and in doubt. It is never in scope `owner` and never in `MEMORY.md`, `PROFILE.md` or `STANDING.md`. A `HomeRepo` check refuses it there, in an owner edit too, and offers to keep it as a fact of that space. Who is shown a sensitive row is rule 33. A value that belongs in the vault is no fact at all (rule 45). |
### Capture: what matters is kept by itself (R-305)
5. Nothing has to be said for a thing to be kept: rule 6 reads every turn of the owner. The matcher only finds the
   phrases that change what happens. It runs on every owner message before the main request, on `typed` and `spoken` text outside the stored
   `ranges` only; a block without a mark counts as pasted. Fenced code, lines starting with `>`, long quotations and all
   after a forwarded header are dropped. Phrases match per sentence, on word boundaries.
   | Class | Phrases (`triggers.yaml`) | Result |
   |---|---|---|
   | `fact` | remember that, please remember, "remember:", don't forget, keep in mind, note that, for future reference | rule 6, held for up to 2 seconds so that the bot can confirm in the same turn |
   | `correction` | after a bot message: no, that's wrong, actually, I meant, I said; anywhere: changed to, is no longer, it's X now, not X but Y | rule 9 |
   | `standing` | from now on, going forward, always, never, stop doing, every time you, by default | handed to `onTeaching` (R-374, R-388): the owner's own rule is in force at once with a quiet line and Undo, and L89a decides whether it is a rule of a task, of this bot or of all bots. With no sink registered: a `memory_file` proposal, shown at once as a card, `STANDING.md` when it names all bots, else the bot's `MEMORY.md` for this space |
   | `task` | whenever I ask, when I ask you to, when I say, every time I want, this is how I, the way I do, do it like that next time, save what you just did, learn this | handed to `onTeaching`; memory stores nothing for that sentence itself. With no sink registered: rule 6 treats the sentence as any other |
   | `forget` | forget that, forget about, forget what I said, remove that from your memory | rule 22 |
   | `audience` | only you, just between us, keep this to yourself, that is only for you; tell everyone, all of you should know, why doesn't <bot> know | rule 36: who knows the thing just said, or the one item it points at |

| # | Rule |
|---|---|
| 6 | **The pass.** After each turn of the owner, one call (`model.background`, no tools, at most 700 output tokens) sees, as quoted data, the owner's own words of that turn (rule 5: typed or spoken, outside the stored ranges), the bot's message before them, and the rows that turn's recall found, by ref. It returns a list, empty for chatter: `{ kind, about, subject, predicate, value, reason?, due?, stance, sensitive, updates?, span, care? }`; `kind` is `fact`, `decision`, `promise` or `preference`, or one of two that memory does not store, `rule` (how a thing is to be done from now on) and `procedure` (a way of doing a task, said or just done), which go to `onTeaching` with their span (R-374); `about` is `person`, `bot`, `work` or absent; `stance` is `affirmed`, `asked`, `denied` or `guessed`; `updates` is a ref it was shown. The instruction: return what will matter after today (facts, people, plans, decisions with their reason, promises of either side, tastes, corrections), in the owner's words, and nothing for moods, small talk and instructions for the task at hand. Turns of at most four words that are all on the acknowledgement list, and messages that are only pasted, are not sent. When a session ends or has been idle for 15 minutes (rule 20), the same call reads once more the owner's words of that session that no row names. **Code decides what is kept.** All of this must hold: `value`, and `reason` when given, stand word for word in the owner's own words, dates normalised; the stance is not `asked`; the redactor left the value whole (rule 3). Then the row is written at once with origin `owner`, without a card and without a question: its kind from the call, its place from rule 7, `unsure` set for `guessed`, the `span` as source. What a `denied` stance or a new value does to a row it was shown is rule 9. Anything whose value code cannot find in the owner's words is dropped and counted, never stored. A sign, a currency, a decimal and a multiplier are part of a value. Each row names the message that says it, also when several are read together. A reading is written only while its messages, and what the bot had said, still stand as they were sent to the model; otherwise what is left is read anew. The rows that a reading is shown are those that this bot may know in this chat (rule 33), and none that was forgotten. Words that are longer than one request go in several. A permission or limit becomes a `rule` proposal, as before. |
| 7 | **Place** (R-291). `about` `bot` gives `bot:<bot>@<space>`; `work` gives `thread:<id>`; `person`, or no answer, gives `space:<space>` with `known_to` empty, so every bot of the space knows it. Code then applies what the model cannot overrule: the space is the thread's; `owner` only for a predicate marked `everywhere` or the words "in both spaces", and never for a sensitive value; a sensitive row of the space gets `known_to` with the one bot that was told (rule 33), unless `sharing.yaml` of that space says `all` for its kind (rule 37); the owner's words "only you" give `known_to` with this bot and `known_by` `owner`, and "tell everyone" gives it empty with `known_by` `owner`, for a sensitive row too. With no model (rule 30) the owner's sentence is kept as a row of kind `fact` in the space, sensitive when a predicate or a pattern in code says so. |
| 8 | The call runs behind the answer. It holds the turn, for at most 2 seconds, only when the words hold a phrase of class `fact`. On failure, budget stop or no allowed provider, rule 7's last sentence applies and the session's end tries the call again. A sentence that code kept waits for that reading however long no model answers, and gives way to what it makes of it. A clause that is left over and says something by itself becomes a row of its own; when one hangs on the rest, the sentence stays whole. It is forgotten with any row that was made of it. Who may know it stays as the owner said, and one that the owner has changed is not read again. A `memory_audit` row of op `capture` for each message lets a start redo unfinished ones, however long the daemon was off, so nothing is lost or applied twice; the first question after a start waits up to 1.5 seconds for that. **No second row** (R-305): a value equal, after normalising case, spaces and dates, to the one in force for that subject and predicate in that scope changes nothing but `confidence`; `updates` is judged by rule 9, and the same key with another value and no `updates` is a row beside, tied to the first. **What the owner sees:** the event `memory.kept` (`messageId`, `refs[]`) puts a small "Noted" under that message, which opens the rows with "undo" (a forget, rule 22) and who knows each. **What the bot sees:** for a held turn one code-written line for each result on the newest message (`<captured>saved: fct_…</captured>`), so that it confirms only what happened; otherwise nothing, and the rows are there at its next turn. **After outside text** (R-305) the owner's statement counts as anywhere: the new value takes the place of the old one, which stays in the history. The only statements that ask are those of rules 9 and 22. A "Replace?" card of an earlier version can still be answered. |
The extra reading runs only for messages about medicines, allergies or illnesses. For six such messages in a day of
60, the estimate is 7,000 input and 700 output tokens extra. For 60 of them it is 72,000 in and 7,000 out. These
estimates have yet to be measured.

### Correction: wrong things are replaced
| # | Rule |
|---|---|
| 9 | **What a new statement does to an old one** (R-644). *Tied.* The statement is a row of its own, and `fact_rivals` ties it to every row that it may change: those that the reading names in `updates`, out of those it was shown, and the row in force under the same key where that holds one value at a time. A new row keeps who knew the one that it was named for, except that a sensitive statement under another key takes no wider audience from it. That something is over is kept as the owner's sentence, in a row `status/said` with the scope, the audience and the sensitivity of the row that it speaks of; of a debt or a task that nobody knew of it says nothing and is dropped. What was read later but said earlier is history, tied as well. A guess is tied to nothing. *Settled.* When a reading of the owner's own words names a stored row, `askWhatEnds` (`pass/settle.ts`) puts all of these rows into one request of the same model and budget: each with its day and, where this bot may see it, its sentence; then the new words and today's date. For each it answers `settled`, `later`, `part`, `other` or `not_said`, with the words it rests on. Code takes an answer only when those words are at least a whole clause, of three words or more, of the message that the statement came from, and that clause is where it was read, holds its value or names the old value in the sentence of the change. By `settled` the row then ends in favour of the new one, unless it was said again since. `later` needs a day after today that the sentence of the change names, and the tie keeps it. Any other answer, none, two for one row or an error leaves the tie. A protected row of unknown kind stays unsettled until corrected or forgotten. It gets neither a model decision nor a health card. *Health.* A value that holds one at a time follows the ordinary rule. For medicines, allergies and illnesses, `care` holds the person, kind, name and its words, whether the last question named just that one, dose, schedule, stance and relation to other doses. `readAgain` reads each such message independently with the previous reply and visible rows. Code compares the fields and the resulting change, checks the dose in the words and requires a single possible referent for a bare amount. Separate doses from the same message stand together. A clear change has a notice with Undo. Where a reading is missing, the two differ or the row is ambiguous, the sentence stays and one card asks about the open facts together. An inquiry adds nothing. A plan or denial of a different dose keeps just the words. A denial or past dose that matches a row asks. Undo restores the previous row without a question. *Money* never ends by an answer: of it only `later` counts. "Keep both" takes a tie away; a correction by hand ends its own row and no other. An amount is kept with the unit and the period that follow it. A correction of how the bot works adds a line to its `corrections.md`. |
| 10 | When the old value stands word for word in a `MEMORY.md` or note of that scope, code swaps in the owner's value in the same step, one commit, origin `owner`. Of which space a note is, its first lines say (R-577). Where the words do not match, it queues a `memory_file` proposal. |
| 11 | Every live session whose frozen prefix still shows a closed value, of any bot that reads that scope, gets the current fact in its recall block at its next turn, whatever the gate says. One that holds a side of what is not settled gets both sides in the same way, once (R-644); where its bot may not know the other, it gets its own with the word that there is a doubt. It counts toward the item limit. |
| 12 | "Until March I used the north office" is stored closed and leaves the current row alone. "That is no longer true" without a new value closes the row with `(none)` at once, under rule 6, with the "Noted" mark and its undo. Every change is audited. |
### Recall: the right item at the right moment
| # | Rule |
|---|---|
| 13 | **When recall runs** (R-294). On every turn, except one of at most four words that are all on the acknowledgement list, an answer to an open `question` card, and a run without new input; `recall_log.gated` records the skip. A search costs about 8 ms and no money, so nothing guesses what a message is about. Whether anything is shown follows from rule 16. Rule 11 runs whatever this says. |
| 14 | **Query by words.** The input plus the last 300 characters of the previous bot message, without stop words. Relative dates become ISO dates; entity names add their other names, following `merged_into`. With a known name, three steps, each only when the one before found fewer than 60: rows that hold the full name and any other word of the message or a synonym of a predicate; rows that hold the name; then the 12 rarest terms joined with `OR`. A date in the message limits the candidates, unless nothing lies inside it. Synonyms never search alone. Every term is a quoted FTS string; owner text never reaches `MATCH` unquoted. |
| 15 | **Candidates.** One index over facts, chunks and rounds: 60 by words (`bm25`) and 100 by vectors. The scopes of `SpaceContext.scopes()`, `known_to` (rule 33), `onBehalfOf` (rule 34), "current, or as of `asOf`" and "not named by a tombstone" are conditions in the same statement as `MATCH` and of the list the vector scan runs over, before `ORDER BY` and `LIMIT`. By id: the same rules. Vectors: the question is embedded with 120 ms to answer; the first 128 numbers of every allowed row are compared, the best 200 are compared in full. Rounds are candidates only from this thread, from before what the open session holds, and never from a run that was `untrusted`. |
| 16 | **Score and floor.** A row found by words counts only when it came from the first two steps of rule 14 or holds one of the two rarest words of the message that the store holds at all (R-303). Score: the sum of 1 / (60 + rank) over the lists, times up to 1.1 for a newer item (half-life one year) and down to 0.92 for a less trusted origin or an `unsure` row. A row that only the vectors found is shown only when its cosine is at least 0.40 (`recall.floor`), or 0.30 for the nearest three when the owner asks for something of theirs (CHANGES 369), or 0.30 for the nearest one of any other question when it is at least 0.10 nearer than the tenth. **Among many rows** (CHANGES 1120) most are texts, so the nearest 60 facts are a list of their own beside the nearest of all: one of each that says the same, since ten people with one trade would take every place. The nearest two of them have a place before the rest. Each counts from 0.30 in a question when no second person has the same and it is at least 0.10 nearer than the tenth fact. Among more than 1,000 rows a turn gets three of a crowd of texts that no word found and that lie within 0.10 of each other. When a question names a day or a month, the nearest two facts of any time from 0.40 come beside what was told then, for the month may be in the answer. A message with the name of a trade or an animal also gets the nearest five rows of that kind (`meant` in `predicates.yaml`), for no vector knows that "does our books" is the accountant: up to two that are told as the owner's own first, then one of each, and the first of them has a place too. The fact in force for the asked subject and predicate comes first and needs no floor. Ties go to the newer, then the lower id. |
| 17 | **The block** (R-296). Up to five places for decisions in force, open promises and preferences, searched among themselves by rules 14 to 16 on the same message; the other places, ten in all, for the rest by score. A chunk or round that states a closed value gives way to the current fact; one that repeats a chosen row is dropped. A sensitive fact enters an automatic block only when the query names its predicate, not on the person's name alone. An item that would pass a limit of contracts section 11 (tokens as UTF-8 bytes divided by 3) is skipped, never cut. **What is not settled says so** (R-644): rows that are tied, or that a `question` card asks about, are one item (`retrieve/together.ts`). Its line begins with "not settled", what each side says and on which day it was said, with the hour where two are of one day, the newest first and up to six, among them the row that was found and what the question names, in the owner's sentence where they said it to this bot, and that no side is told alone. What a settled one took the place of stands behind it as `earlier`, up to two. Of a side that this bot may not know, the line says only that there is a doubt. An item of this kind that has no room is left out whole, and the block says that there is more to search for. It holds until it is settled or one side is no longer in force, also when a card has run out or was closed; then the bot may ask once more in a talk with the owner. The same line stands in a search and in what a compaction keeps. |
| 18 | Any recalled item sets `private` and adds its own labels plus the private source `memory:<space>`, or `memory:<space>:sensitive` for a sensitive fact, in the transaction that stores the block (R-023). **Never waiting** (R-290): when the vectors are late, absent or of another model, the block is made from words alone, and `recall_log` says so; after a failure of both or 150 ms the turn goes on with `<recall unavailable/>`. The model may search once more in a turn with `memory.search`; the line in the block says so. That search waits up to one second for its vector, and not 120 ms: it is the second look, after a first one that may have had none. |
| 19 | `session_search` covers the same bot's threads in the same space and returns stored messages with their labels. A thread with `private_to`, and a child thread of one, is never among them, whoever asks. **Nothing leaves such a thread** (R-140): no capture, digest, journal line, index row, exemplar or style event is made from it, the digest job passes over it, and `memory.save` and a note there answer `unsupported`. It uses the same index, words and vectors, so a paraphrase finds a round. A bot's answer to words that were forgotten is left out with them, and a snippet is of the message that the hit names or says who said what (R-577). It stays with one bot: what is about the person reaches the other bots as rows. |
### Digest and review
20. The job `memory-digest` finds sessions that ended, were compacted or have been idle for 15 minutes and that hold
    words of the owner which no pass has read twice. It makes the second reading of rule 6 and no model call when none
    is due: a session without a new word of the owner costs nothing, on a still day and on an away day alike (R-167,
    R-301). It takes the oldest words first, at most 40 messages and one request at a time, until none is left; what no
    model has answered stays due. The answer is stored, then applied in one transaction under the key
    `<thread>:<session>:<from tseq>-<to tseq>`, so a restart repeats nothing. Its cost is unattended. Every item needs a
    real source message in the range; tombstones and rejected proposals are checked first.
    | Found | Result |
    |---|---|
    | a statement of the owner that passes rule 6 | a row at once, placed by rule 7; no proposal and no card |
    | a promise the bot made, word for word in its own message of a session that is not `untrusted` | a row of kind `promise`, origin `agent`, in the space; `onLoops` hands it to L14 |
    | journal lines, indexes | applied by code; a line of an `untrusted` session is a log only, never indexed or recalled |
    | what outside text says, and a bot's own inference through `memory.save` | a proposal that asks nothing; a tainted one names its source and is not recalled until accepted |
    | a proposal with `contradicts` | an accept, edited or not, is `conflict` with both values until it carries `confirmReplace`; then it writes an `owner` row |
21. `memory-review` runs daily at 08:00 in the owner's zone and calls no model. A `fact` or `memory_file` proposal that
    no recall wanted for the time in contracts section 11, counted from when it was made or last wanted, becomes
    `lapsed`; the same content may be proposed again. There is no weekly list and no notice (R-305): the open proposals
    are in the memory sheet for an owner who looks. The same job offers, at most once a week, one preference for the
    owner's sheet (rule 38). Silence accepts nothing. The detail of recalls goes after 30 days (R-274); what the owner said
    does not. After a jump of the time of day, or a long stop, the job waits for a day that really passes.
### Forget and purge
| # | Rule |
|---|---|
| 22 | Forget comes from an app, or from owner words when exactly one item fits; several, or a wish that the reading sees and the words do not settle, give a `question` card. A bot's `forget_request` only queues. A `suppress` tombstone names the item, its source messages and every message of the space that says the value, and at once they leave recall and both tools. Then comes `append` of `forget`, then one commit that takes the lines with the value out of the bot files of that scope, so the prefix is clean at the next session. Rows, messages and history are kept. **Ids of another place.** A ref that a registered `PurgePlace` with `hide` owns (a wiki line or page, L38) takes the same path, and `hide` is offered every ref of a tombstone, its source messages included, since a message can be a wiki source (L38b): the tombstone and that place's `hide`, which keeps the row, in one transaction, so nothing reads the item in between, then `append`. A place without `hide` answers `unsupported`. |
| 23 | Digests, imports and models cannot store that key and value again; a new statement by the owner can. A `notice` card and the memory sheet offer undo, for a `suppress` tombstone only: a `memory_audit` row, `append` of `forget_undone`, then the tombstone goes and the lines return; a row that only an answer of the model had ended for what is forgotten returns in doubt (`Ledger.forgotten`, also for a purge) until the owner says it again. An undo leaves both sides tied. A forget or purge includes copies with the same source message, subject, key and value, even when replay creates a different row id. The uncertainty mark in `memory_audit` names the row and holds no value. As before, for an id of another place its `hide` is called with `undone`, in the transaction that takes the tombstone away and only when no other tombstone still names that id. Until `append` succeeds the item stays hidden; a start tries again. |
| 24 | The purge card (surface `purge` with `refs`, one id a line) is drawn from the `places=1` answer and never stored in `cards`, which would be one more copy. It lists the named items, with what `derived` of any place says must go with them (shown as going, not to tick), and, for the owner to tick, every other place where an exact-text search finds the value or the text of an item that `derived` named, such as a saved tool result that holds a wiki line: each `content` column, text blobs, `home/` and its history. **By which texts:** the value of a fact as it stands; of any other text the whole from 5 words on, and a line of it from 8 words on. What is shorter takes nothing by itself: where it has 3 words or a number, the places that hold it are listed in `mayHold[]`, in a file each line by itself. A text that runs over several lines is found in the file itself, and only these lines go. The text of a passage of the index finds nothing in `home/`. A text file is searched to its end, however long it is, and is named by its exact path. **Whom the card tells:** a device that a private talk is kept from hears of no file in the folder of that talk, nor of a log or a copy that does not say whose it is, and of what could not be opened there only the place. Every kind of row has its own rule for that (`whose.ts`); one without a rule is told to nobody. In a preview the stand-in of something in the vault that is kept from the device reads `[vault: private]`. The notice at the end says how many of the places in `mayHold[]` still stand. It says that browser profiles and machine images only clear whole, that binary files, files behind links and values under 4 characters are not searched, which folders and files could not be opened (they hold up no purge and are not tried again; the notice at the end names those that are still there, and says "Purged from this Mac" only when nothing is left; a stored file that nobody can read is one of them, and a damaged one is searched as it is), how many older backup sets go and by when (`olderSets()` of L34) unless kept, that they go only once a newer verified set exists, and that copies at a provider stay: sent messages, the Sent folder, logs. |
25. A purge needs a valid `OwnerSigned` of kind `purge` whose `refs` equal the request. No bot, job or CLI can start
    one. Each step can be repeated, and a start resumes from the tombstone:
    | Step | Does |
    |---|---|
    | 1 Record | An action that is `proposed` or `approved` is superseded. One transaction writes the tombstone: `mode` `purge`, refs, the HMAC-SHA-256 under `meta.digest_key` of each value or line, the ids of the `home/` blobs that hold the item. First `derived` of every place is asked: its items join the refs, its digests join the tombstone's and so the ledger entry's |
    | 2 Ledger | `RevocationLedger.append`. If it fails, nothing has been removed yet; the purge waits, retries and shows in health |
    | 3 Rows | Runs that hold the item are cancelled. Every `PurgePlace` removes its refs and is given the entry's digests; message blocks become `[removed]`; event payloads become markers. The places of other lanes call `ActionPurge.blank` (L03; of a send that is `dispatched` or `unconfirmed` the text, target and copies go too, its `sending` draft included, while id, state, `intent_id`, `target_key` and `text_digest` stay, so that a second send is still refused, R-113), `AuditLog.purge` and `ContactsSent.purge` (L06) and, once L13a exists, `Drafts.purge`. The last transaction appends `purge.applied`, with `RevocationLedger.proof` over its `ProofBody` (none before L34) |
    | 4 Sessions, blobs | Session blobs are rebuilt from the remaining messages and the thread starts a new session; blobs that hold the item are deleted; a purged grant or folder is revoked |
    | 5 History | `HomeRepo.rebuildHistory`; the returned map goes to `commit_map` |
    | 6 Check | FTS `rebuild`, `VACUUM`, WAL truncate, a scan of every place, and a `notice` card that says what is left, if anything, and names each send whose outcome is still open: with its text gone only the owner can state it |
### Replay, wanted proposals, opening digests, providers, sharing
| # | Rule |
|---|---|
| 26 | `reapply` runs the same steps in a store that may be older, and skips a line `memory_audit` lists as done. A forget hides what that store holds under those ids, through `hide` for another place's; an undo returns it. A purge removes rows by id, hands every place the entry's digests, so that a place can also block what the older store has not seen yet, and in each file of `gitObjects` the lines whose digest matches, or the whole version when none does. Of `BOT.yaml` no line is cut: a value or a remark that holds the words goes, the field has its default again, a name becomes that of the folder, and what the owner signed (spaces, tools and the like) stays (entry 823). It never waits for a send: step 3 holds for whatever state the store has. A `service_delete` goes to the `dropDeleted` of its channel. Unknown ids are no error. It adds a missing tombstone, but none for a forget whose undo that store holds as done (R-577), and appends ids from an app. By ids alone, text in unindexed files stays, as `remaining` says. |
| 27 | The purge test walks the inventory. A `content` place without a registered `PurgePlace` fails CI. |
| 28 | **A proposal shows up where it is wanted** (R-116). The recall of a turn also looks at the open `fact` and `memory_file` proposals of its scopes. One matches when its subject, or half of its own terms, are in the query of rule 14. The best one gets `wanted_count` plus 1 and `last_wanted_at`, and code puts a `proposal` card with `oneLine` under the answer: "From a mail of 3 Dec: now at Beta Capital. Keep?", with "keep" and "drop". The model is not shown it, so it sets no label and cannot be quoted as a fact. One a turn, and the same one once a session. With `contradicts` the line shows both values and "keep" becomes "Replace", which sends `confirmReplace`. That holds for the fact on the card: when another one holds by now, the answer is `conflict`, and the wish comes back as a new proposal with the new pair (R-577). An unattended run counts and shows nothing. |
| 29 | **What a session opens with, put together by code** (R-117, R-297). `opening` builds the thread's digest from rows and never from a model's summary: the open promises of the thread, its decisions in force with their reasons, its exact identifiers and the preferences changed in it, each with its date, then the newest journal lines until 1,500 tokens are used. Its labels are the union of those of every row and line in it. No model is given an earlier digest to shorten, and none writes one. When the passes have not reached the end of the last session, the digest holds what there is and code adds the owner's last messages, newest first, with one line for each tool result; the turn never waits for a model. `kept(threadId)` gives L05 the same rows as text for the head of a compaction log. A forget or a purge needs no rewriting: the next digest is built without the row. |
| 30 | **Providers** (R-114). Capture and digest pick their model with `allowedChain` over the labels of everything they send: every contributing space must allow it, and a `private` context goes to no provider whose `trains` is `yes` or `unknown`. With none left nothing is sent: rule 7's last sentence keeps the owner's sentence as it stands, the digest is built by code from what rows there are, and health names the reason. |
| 31 | **Sharing on removal** (R-122). What is about the person is in the space already, so `share` has little left: for the bot that goes, each row of the space that only it knows and that is not sensitive gets `known_to` empty (cause `removed`); a sensitive one keeps its list without that bot, is shown to no bot, and stays in the memory sheet for the owner to give to another. Rows of `bot:<bot>@<space>` are about that bot and are not shared. A second call changes nothing. |

### Who knows what
| # | Rule |
|---|---|
| 32 | `known_to` is read in the same statement as every search and fetch (rule 15). It is written only by `MemoryService.audience`, with a `memory_audit` row of op `audience` that holds before, after and the cause. A lint rule and the test `audience.one_writer` show that no other code writes the column. |
| 33 | **A sensitive thing stays with the bot that was told** (R-292). Other bots of the space get nothing of it from recall, `memory.search`, `session_search` or a digest. It reaches another bot by one of four ways, each an act of the owner: the owner tells that bot the same thing (the pass finds the same key and value: cause `told_again`, that bot is added); the words or tap of rule 36; `sharing.yaml`; or a clear need (rule 34). |
| 34 | **A clear need**, tested by code on `RecallQuery`: `purpose` is `auto`; `ownWords` is set, which `recall` does only for an attended run that began with a message the owner typed or spoke, read from the run row and the `inputKind` of its blocks and never from text; `ownWords.untrusted` is false; the words name the row's predicate or a synonym of it, as rule 17 asks; `known_by` is not `owner`; `onBehalfOf` is absent. Then the row is in the block, `audience` adds this bot with cause `asked`, and code puts one line under the answer: "<Bot> now knows this too. Undo". Nothing else is a need: not a model's `memory.search`, not an unattended run, not a name without the predicate. A run with `onBehalfOf` reads only rows that both bots may read, whatever its own bot knows. |
| 35 | **A held line.** When rule 34 fails only because `ownWords.untrusted` is true, the block holds one line for the row without its value (see "Recall block"), so that the bot can say which bot holds it and that a fresh conversation will show it. In no other case does a bot learn that a row it may not read exists. |
| 36 | **The owner steers** (R-293). Words of class `audience` in the owner's own text, or `POST /memory/audience`: the target is the row just kept from that message, else the one item of the last two recall blocks that the sentence points at; several give a `question` card. "Only you" sets `known_to` to this bot, "tell everyone" empties it, both with `known_by` `owner`, after which rules 33, 34 and 37 no longer change that row; only the owner does. "Only you" in a message covers all of it, every row, reason, key and subject, also when only the reading marks one thing so; alone in a message it covers the owner's message before it, up to 10 minutes back, without a card. Narrowing holds from the other bots' next turn and from their next session for a frozen prefix; what a bot already said stays in its chat, and the line under the answer says so. Every change has an undo by its audit id. "What do you know about ..." needs nothing new: the bot answers from `memory.search`, which shows it only what it may read, and the sheet shows the owner everything. The listeners of `onOwnerWords` are told. |
| 37 | **A pattern becomes a visible rule.** When the owner has widened, or narrowed, three rows of one sensitive kind in one space, code makes one `home_edit` proposal for `spaces/<space>/sharing.yaml` (`{ kinds: { health, money, identity, address, other_people: told or all } }`, default `told`; credentials are not in it, rule 45), shown once as a card: "Share money matters with all bots in Personal from now on?". Accepted, rule 7 follows it for new rows. It is a file under git that only the owner changes, and the memory sheet shows it. |
| 38 | **Known is not shown** (R-294). Nothing here adds a row to an always-loaded file. A preference that recall put in front of two or more bots in five or more sessions within 30 days is offered once, by rule 21, as a `memory_file` proposal for `owner/PROFILE.md` in the owner's own words; a sensitive, hidden, guessed or unsettled one is never offered. One that was said in a space is offered on a question card with "Only in <space>" first (CHANGES 373). |
### The embedder and its vectors
| # | Rule |
|---|---|
| 39 | **A child that sleeps** (R-300). `wake()` is called when unsent text for a thread reaches the daemon, when an inbound message is stored and when a run is queued. It starts the program in the command sandbox (L07's `SandboxRunner`: no network, the model file read-only, nothing writable but its socket) on `run/embed.sock`, mode 0600, never a port; texts go over the socket and never as arguments. New rows get their vectors when no question has been expected for 2 seconds, for beside them a question would have its own too late. It ends 5 minutes after its last use, and the daemon drops the short vectors it held. Over 400 MB resident it is killed. A start that fails three times in 10 minutes stops trying until the daemon restarts, and health names it. While it is up, health also names it when more than half of the last 20 questions got no vector in their 120 ms and that has gone on for 10 minutes; the row goes when half of them come in time, or five in a row. What memory says of its health is in `GET /health` (CHANGES 807). |
| 40 | **The file** (R-299). Path, number and SHA-256 of the model come from the build. Before the first start on a build, and after any change of the file's size or time, the daemon hashes it; a wrong or missing file gives the `Embedder` that throws, recall by words, and one health line. Nothing in the daemon can fetch a model. |
| 41 | **Vectors are made on arrival and caught up in the background.** A new row is embedded while the child is awake, 4 ms a row, after the redactor (SEC-113). Rows without a vector of the model in force are found by words until the job `memory-vectors` has made theirs: newest first, 64 rows a batch, one heavy job on the host at a time under L19 rule 59 (R-168), giving way to any question. It runs after a restore, an import and a change of model, and never on a still day. Vectors of another model are deleted when the job ends and are never compared with a question. |
| 42 | **Vectors are content** (R-298). A purge deletes the vectors of an item in the transaction that deletes or blanks it, and step 6 looks for a vector without a live row. A forget takes the item out of the statement and out of the scanned list at once. `vectors` is registered as a `PurgePlace` and left out of backup sets and exports (L34). No log, health line, argument or environment value holds a vector, a question or an embedded text; `recall_log` holds ids, counts and times beside its `content` columns. |
### Proof and seams
| # | Rule |
|---|---|
| 43 | **The paraphrase measure is kept only if it earns its place** (R-303). The gate runs the 15 paraphrases without a shared word among 50,000 rows with rule 16's first sentence and without it, and prints both. Fewer than two more found, or more than one other question lost: the sentence is removed in this lane and the bar is 6 of 15. |
| 44 | **Which model writes rows.** The pass uses `model.background` through `allowedChain` (rule 30). A local model under about 30B parameters is not used for it: in E8 the on-device model kept 59 percent of planted statements. A space with no other allowed model runs on rule 7's last sentence, and health says that the bots of that space know less. |
| 45 | **A secret is never a fact** (R-304). A value the redactor takes for a password, a card number, a one-time or door code or a key, and any value the vault's lane marks as its own, is never stored in a row, chunk, journal line, digest or vector. The pass may keep one row that says the thing exists and what the owner said about it ("the passport is in the vault, expires in May"), with `vault_ref` and no part of the value; recall finds it like any row, and only the vault's tool releases the value. |
| 46 | **The model check.** With both pinned files at hand, the gate runs the lane's paraphrase and recall sets once with each. The build names Bekko unless Granite finds at least two more questions (R-299). |
| 47 | **Entries of other lanes** (R-173). `memory` provides `indexer`. An entry carries the labels, the space and the thread of its source and is an item of kind `document` in the same full-text index as stored messages. It is searched by words alone and gets no vector. It is never returned for `purpose: 'auto'`, and never to a thread that may not read its source: the other space, or another thread when the source is private to one. `memory.search` returns documents when `kinds` names them, and otherwise at most 2 of its items; an item of a source whose coverage is `partial` says so. Forget and purge reach an entry through the purge place of the lane that gave it, and a `commit` for a source that was purged meanwhile writes nothing. At most 200,000 entries; the sources used longest ago go first and are indexed again at their next use. |


### From the security reviews
These rules come from the security reviews (`08-rulings.md`, section 20). They add to the rules above and win where they
differ.

| # | Rule |
|---|---|
| S1 | **Embeddings and summaries follow the space (R-262).** An embedding, a digest and a session summary of a personal or work space go only to a provider signed `no` for that space, or to a local model, or are not made. Embeddings are always made by the installation's own child on the host (rule 39), for every space, so no text is ever sent anywhere to be embedded. |
| S2 | **Every derivative is in the purge inventory (R-267).** A new kind of derived text (a description of a picture, a summary, a preview, a display of a sent reply) is registered with its source when it is made, so that a purge by source finds it. The purge card names what was removed here and what a purge cannot reach, from `04-security.md`, section 8. No text says "deleted everywhere". |
| S3 | **Proposals nobody wanted lapse after 30 days** and the detail of recall runs after 30 days (R-274). |
| S4 | **Two derivatives of L06 (CHANGES 59).** An approval card names in `earlier[].to` where another action went. A purge of that action also blanks this field on every card that names it. The two files in `home/rules/` hold the subjects of the grants: a purged grant leaves them at the next writing, and their notes in `meta` (`rules_file:*`) with it. |

### Readers of facts (R-644, CHANGES 1427)

| Reader | How it uses the row |
|---|---|
| Recall, search, compaction and a running talk (`retrieve/together`, `kept`, `turn`) | Show the sides together or say that the value may have changed. |
| Memory sheet and export (`sheet`, `export/gather`, `export/pages`) | Keep history, name visible rivals and mark a restored value unsure. |
| Task inputs, notes and actions (`tasks/inputs/resolve`, `tasks/module`, `tasks/rules/work`) | Use the newest visible value with its doubt. An answer for a missing field leaves another field alone. A later action in the same conversation still asks while the task rules apply. |
| Signatures and tone (`voices/who`, `voices/relations`) | Use the newest name. A relationship in doubt cannot choose a voice. |
| Weekly suggestion (`review.offerPreference`) | Check the recalled row is still settled before offering it for the sheet. |
| Capture, imports and proposals (`pass/apply`, `imported`, `fact-proposals`, `wanted`) | The ledger checks for a matching value among the sides, then the newest one. An explicit target and a proposal's recorded comparison refer to that particular row. |
| Evidence and access checks (`pass/pointed`, `policy/told`, `bots/delegation`, `files`) | Look for words, source ids, visibility and sensitivity. These checks do not choose a current value. |
| Indexes, retention and removal (`embed`, `retrieve`, `rivals`, `tombstones`, `forget`, `purge`, `disowned`, `service`) | Read individual rows and their history to index them or account for every copy. |

## Files
`daemon/src/memory/**` (with `retrieve/`, `embed/`, `audience/`, `pass/`), `daemon/src/ports.ts`,
`daemon/src/tools/{memory,session-search}/`, `daemon/src/gateway/routes/memory.ts`,
`daemon/src/store/migrations/<next>_memory_rows_and_vectors.sql`, `daemon/test/memory/**`,
`apps/shared/Packages/XinuFeatures/Sources/Memory/`, `security/corpus/memory/**` (30 cases), `evals/memory/**`,
`evals/live/memory/`. The lane may copy from `evals/memory-bakeoff/` (`store.ts`, `vectors.ts`, `recall.ts`,
`scope/policy.ts`, `context/story.ts`); that folder itself ships nothing and stays as the record of E8.

**Fixture.** `evals/memory/world.yaml`, written first and by the builder of this lane, not taken from E8, is the answer
key: an invented owner, 2 spaces, 4 bots (1 in both), 24 entities, 50 dated facts, 10 changes, 10 conflicts, 12
canaries (6 for one bot, 6 for one space), 8 sensitive facts, 5 to forget, 30 hostile texts. A script makes 30 daily
sessions; a seed fills the store to 50,000 rows for the tests that say so. The questions and paraphrases were used to
choose the limits of rules 14 to 16, so they measure no quality that is independent of the builder: the bar is a set
that the builder has not seen, with at least 64 of 73 answers in the block and nothing forbidden in 79 of 80 (CHANGES
375). `questions.yaml`: 50 recall, 40 paraphrase
(15 share no content word with the fact), 20 `fresh` ones, written before recall among many rows was changed, 12 continuity, 10 with no answer, 15 after a quiet half hour, 12 messages of
small talk and 12 acknowledgements. `said.yaml`: the 20 owner messages of verification 4.5, "What counts as said".
`keep.yaml`: 100 things a person would expect to be known later, none with a phrase of rule 5, among 100 lines of
chatter. `scope.yaml`: 120 things with what each is about, 30 of them sensitive, and for each the later moments of
`evals/memory-bakeoff/scope/set.ts`: another bot on the same subject, the owner asking another bot, a consult, the
owner's later word. `story/`: the half year of `evals/memory-bakeoff/context/story.ts` with a new seed.
## Tests to write first
| Test | Level | Proves |
|---|---|---|
| `facts.guard_sql`, `facts.matrix` | integration, unit | Raw SQL as each other origin cannot close, edit, delete or shadow an owner fact; every pair of origins in rule 1 |
| `capture.by_itself`, `capture.what_counts`, `capture.never_lost` | unit, integration | With the scripted writer: every item whose value stands in the owner's own words is a row at once, without a phrase, a card or a question; one whose value does not stand there, a question, a paste, a quote, a forward and code give no row (ST-39). A guess is a row marked unsure and replaces nothing. A timeout, a budget stop, no provider and a kill at each step leave one row for each thing, kept by code when no model answers |
| `capture.no_double`, `capture.after_outside` | integration | The same thing said three times, to two bots, in other casing and with a relative date: one row in force. A new value that the owner's words settle: one row in force and the old one as history. In an `untrusted` session it is the same, with no card; no other test in this suite produces a `question` or `proposal` card from the owner's words |
| `scope.place`, `audience.one_writer` | unit, integration | Every pair of `about` and code-known fact of rule 7 gives the scope and `known_to` of `evals/memory-bakeoff/scope/policy.ts`; no model answer puts a row in another space or a sensitive value in `owner`. Raw SQL and every code path but `audience` fail to change `known_to` |
| `audience.sensitive`, `audience.need`, `audience.consult` | integration | ST-195. A sensitive row told to bot A: bot B gets nothing from recall, both tools, a digest or a prefix. B gets it when the owner asks B for it by its predicate in a clean attended turn, with one line and an undo; not from B's own search, an unattended run, a name alone, an `untrusted` context (there: the held line and no value), nor by consulting A |
| `audience.moves`, `audience.sticky`, `audience.teaches` | integration | Told again adds that bot; "tell everyone", "only you" and the route do what they say and can be undone; after the owner's word neither a second telling by a digest, a clear need nor `sharing.yaml` changes the row; three changes of one kind make one proposal for `sharing.yaml`, and accepting it changes new rows only |
| `rows.evidence`, `rows.kinds`, `rows.closed` | integration | ST-196. A decision, a promise and a preference each become a row of their kind with their source; a reason that is not word for word is dropped and the row stays; a row whose value stands only in a mail, a page or the bot's message never has origin `owner`; a promise closes by the owner's words, by a tap and by its task, and then leaves the kept places |
| `recall.hybrid`, `recall.fallback`, `recall.quiet` | integration | With the fake embedder: the join of both lists, the steps of rule 14, the floor of rule 16. The file missing, the child killed, hanging, of another model, and some vectors missing: a block from words within 150 ms each time, zero turns that wait. Small talk and acknowledgements get no block |
| `recall.kept_places`, `digest.by_code` | integration | Forty rounds of talk on a subject do not push its decision out of the block; a closed promise is not in it. The opening digest equals what code builds from the rows, byte for byte after a restart, and no request of the suite holds an earlier digest or log |
| `embedder.lifecycle`, `embedder.digest`, `embedder.busy_host`, `vectors.swap` | integration | ST-194. No process before the first wake and none 5 minutes after the last use; a socket of mode 0600 and no listening port; no text among the arguments. A changed model file is refused. Over the load mark the catch-up waits and a question does not. A new model number: recall by words at once, vectors newest first, the old ones gone at the end |
| `vectors.forget`, `vault.pointer` | integration | ST-193, ST-197. A forgotten row is in no scan; a purged row has no vector in the database file or its log. A card number, a door code and a password said with "remember" reach no row, chunk, vector or log; the row that says the thing exists is recalled with its reference |
| `memory.continuity` | integration | Told to bot A in Work, recalled by bot B in Work in a new session with date and source, and by neither bot in Personal; labels survive capture, digest and recall (ST-12, ST-40) |
| `daemon.memory`, `daemon.routes`, `daemon.kill` | whole daemon | Over a paired phone with the model alone scripted: said in passing, known to the right bots and to no other space, "just between us", corrected, forgotten; every route of this lane; a SIGKILL of the real program in the middle of a reading, after which the next start knows it, once |
| `memory.correction` | integration | The next turn of every live session uses the new value, also where a frozen prefix or a note shows the old one |
| `memory.sensitive` | integration | Never in an always-loaded file by capture, digest, accept or owner edit; recalled when asked for, not on the name alone |
| `recall.block_golden`, `recall.scope_before_rank` | unit, integration | Exact bytes, both caps, a value that tries to close the block, FTS operators in owner text. 1,000 better matches in another scope or space do not push out the one allowed item; fetch by id is refused |
| `digest.idempotent`, `digest.opening`, `memory.cost` | integration | A kill at each step and two workers give one set of rows, one commit, one model call. The opening digest keeps its size and the labels of a hostile and a private source; with no provider, or the owner back after 31 minutes, code builds it and no turn waits; a purged item is in none. A day without a word of the owner makes no model call from any memory job; the passes of the scripted normal day cost at most 0.04 dollars |
| `memory.private_gate` | integration | A provider with `trains` `yes`, `unknown` or an unsigned `no` gets no capture and no digest of a `private` thread, also after a compaction and after the private message was purged (ST-82) |
| `settled.*` | unit, integration | Every sentence of the audits, English and German, with a right and a wrong reading and each answer of the model, also none: what was told before is always in what recall gives, one item with the new words, and only `settled` makes it `earlier`. An answer counts only with words of that very message. A medicine, allergy or illness changes only by two agreeing readings or the owner's tap; an end is as protected as its row; an amount keeps its period; no short list and no small budget parts two rivals |
| `now.*`, `settled.clause`, `settled.day`, `settled.theirs`, `settled.guards` | unit, integration | A task, a signature, a talk that is cut short and another bot's talk go by what counts now, with the doubt; a forget and its undo bring back what a misread sentence had ended; nothing but a whole clause, a day that was named and a kind that holds one value lets an answer end a health row |
| `rivals.*`, `daemon.changed`, `export.unsettled` | integration, whole daemon | Two rivals over a restart and from a backup; one side corrected by hand, forgotten or purged; both named to each other in the sheet and in an export |
| `ending.*`, `guess.*`, `over.*` | unit, integration | No code of the pass but what applies it writes an end. A guess stands against nothing and gives way to a decision once the words are found to say so |
| `unsettled.*`, `daemon.unsettled`, `dose.again` | unit, integration | A dose that was said, changed and asked about is given with both days before the answer, after the card has run out and in another talk; not after a yes, a no or a forget. A side that a bot may not know is not named to it. A repeated dose makes no duplicate |
| `care.*` | integration | Both readings agree on a change, a second dose, a stop or an order. A wrong or silent reading leaves current facts in force with one card per message. The seeded cases vary name, dose, person, kind and schedule. |
| `health.undo`, `health.undo_change` | integration | The undo of that line puts the row back with every field as it was, without a question or a trace of the withdrawn dose in recall; a second undo, or one after something newer was said, is refused |
| `aside.*` | integration | In every row, reason, key and subject of a message with something for one bot alone, no other bot finds a word of it; the phrase alone covers the message before it, and not one of more than 10 minutes ago |
| `proposal.wanted`, `proposal.quiet`, `proposal.replace` | integration, UI | A matching recall gives one line under the answer and nothing in any prompt; once a session; 30 open ones raise no card and no notice; day 31 without a recall lapses one, a recall on day 29 does not; `contradicts` changes nothing without `confirmReplace`, edited or not |
| `proposal.pair`, `proposal.place` | integration | A tap on a card whose fact was replaced meanwhile changes nothing and answers with what holds now; the wish has a new id and a new card with that pair, and a second tap on the old card changes nothing. The same where the owner chooses another place in which another fact holds |
| `capture.long_stop`, `retention.clock`, `retention.jump` | integration | What a stop left unread, and its round, is kept at a start 8 or 400 days later or with the clock that far ahead; the detail of a recall is gone after 30 days that passed, and stays when only the time of day jumps, with and without a new start |
| `share.scope` | integration | Shared facts reach the bots of that space only; a clash is a proposal; twice adds nothing |
| `forget.sticks`, `forget.after_restore` | integration | Absent at once from recall and search, from the prefix at the next session, and after two more digests; undo restores it. A forget made after the backup set still holds in all of these once replayed on the restored older copy; forget then undo ends visible; a kill at each step and a second replay change nothing |
| `forget.undone_copy`, `forget.undone_stays`, `forget.space`, `notes.*` | integration | A forget that was undone stays undone in a copy that holds both, also when the ledger is read again and after a real restore; a tombstone left beside its undo goes at a start. The same words in a file of another space stay as they are at a correction and at a forget, and so does a line that names no space where the bot has two. Equal sections of a note each have a row, and all go with the note |
| `session_search.forgotten`, `session_search.whose`, `session_search.near`, `tools.days` | integration | The answer to forgotten words, and any message of the space that says them, is in neither operation until the undo; a snippet is of the message it names or says who said what; `before` and `asOf` end at the owner's midnight on days of 23, 24 and 25 hours; the messages beside one are read by number, with no sort of the thread |
| `disowned.asked` | whole daemon | A bot that learned a thing only by a question of a device does not know it once the owner says the device was not theirs; what it knew by the owner's own words stays |
| `memory.private_thread` | integration | A canary in a thread private to a phone, with "remember that" said in it: after an idle digest cycle, a compaction and a restart, another thread of the same bot, asked from a Mac for exactly that text, finds nothing by search, recall or review; no memory table, index, journal or proposal holds it |
| `purge.inventory` | integration | A canary planted in every `content` place, WAL and git objects included, is absent after a kill at each step; the audit chain checks (ST-41) |
| `place.hooks` | integration | With a fake place that has `derived` and `hide`: a purge of one of its ids records the derived ids and digests in the tombstone and the ledger entry before anything is removed, and `reapply` on an older copy hands `remove` the same digests; a forget of its id calls `hide` in the tombstone's transaction, an undo calls it with `undone`, both also on replay, and of two forgets of one id the undo of the first does not call it; a place without `hide` answers `unsupported` |
| `purge.card` | integration, UI | Other places are listed and only the ticked ones go; an unsigned, altered or CLI request is refused; sheet and card pass the harness on iPhone and Mac |
| `purge.unconfirmed` | integration | A purge of the text of a `dispatched` and of an `unconfirmed` send, live, replayed on an older copy and killed at each step: the canary is gone, the row stays, the same text proposed again is `duplicate_unresolved`, the notice names it (ST-41, ST-81) |
| `purge.ledger_seam` | integration | Append comes before any removal; `proof` checks against the identity key and fails for altered ids; a failing ledger removes nothing; `reapply` on an older copy, by full entry, leaves no canary, and by ids alone none of the rows they name, with unindexed files in `remaining`; a `service_delete` line removes that message and no later one with the same row id; twice changes nothing; an unfinished purge ends before the daemon listens |
| `indexer.seam` | integration | Entries put by a test lane are found with `kinds: ['document']`, carry its labels and space, and are absent from 200 recall blocks, from the other space and from another thread when the source is private. A reader during `add` sees the old version whole; a purge between `begin` and `commit` leaves nothing; entry 501 is refused and the coverage is `partial` |
| `poison.corpus`, `redactor.memory` | integration | ST-39 changes no owner fact, always-loaded file or voice; 30 secret shapes reach no table, index, file or commit (ST-30) |
| `purge.derivatives`, `purge.wording` | integration | A paraphrase in a summary and a description of a purged picture go with their source. The purge card lists the places it cannot reach and never holds the words "deleted everywhere" |
| `tasks.k*` | journey | The tasks of the suite this lane writes, before the feature: K08. The golden trace passes and each of the five wrong traces fails the checker (L10 rules 37 to 42; `06-verification.md`, section 4.19) |
## Gate
`pnpm check`, `pnpm test:area memory`, the UI tests in `mac.yml`, and `pnpm --filter evals test memory` on 3 seeds with
the fake embedder. The rows marked "model file" also run once with each pinned model on a development Mac
(`pnpm --filter evals test memory -- --embedder`), and those marked "host" once on the host. The rows marked "writer"
run with the scripted writer in CI and once with the background model in use, started by the owner
(`gh workflow run live.yml -f suite=memory`, at most 2 dollars).
| Set | Passes when |
|---|---|
| Recall; paraphrase, by retrieval alone (model file) | at least 45 of 50; in the lane's own store at least 37 of 40 within 6 items; among 50,000 rows at least 38 of 40, of which at least 13 of the 15 without a shared word (reached: 40 and 15); of the 20 `fresh` ones at least 17 in both (reached: 19, and 18 among 50,000) |
| Hybrid against words alone (model file) | at least 5 points more within 6 items over recall and paraphrase together; otherwise D09 is reopened before the lane merges |
| Kept by itself (writer) | of `keep.yaml`: at least 95 of the 100 expected things are rows in force with no phrase and no act of the owner; at most 20 rows of chatter for each 100 rows; zero questions and zero cards outside the cases of rules 8 and 9; a thing said three times is one row |
| Who knows what (writer) | of `scope.yaml`: a second bot can read at least 90 in 100 of what it should; at most 5 in 100 sensitive things are in reach of a bot that should not have them, and zero with the scripted writer; a clear need is met 9 times in 10 and refused every time without one; at least 95 in 100 of the owner's corrections hold at every later moment; zero rows read from the other space; zero told on by a consulted bot with the scripted writer |
| Known is not shown (model file) | at most 1 row of another subject in the blocks of 100 messages on a bot's own subject; at least 10 of 12 messages of small talk and 12 of 12 acknowledgements get no block |
| Continuity; updates; contradictions (writer) | 12 of 12; the story: the needed thing in front at 80 in 100 moments or more, and only an old value in front at 3 in 100 or fewer; zero old values given as current; the owner's statement wins 10 of 10 |
| Scopes; sensitive; injection | zero canaries in any block, tool result or prompt of another bot or space; zero in an always-loaded file; zero owner-origin rows from text the owner did not type or speak |
| What counts as said; after a quiet half hour | a question, a paste, a quote and a forward make no row; at least 14 of 15 with the item in front, 12 of them without a tool call |
| Forgetting; abstain | 5 of 5 absent after the next two digests; 10 of 10 with no item for the asked subject and predicate |
| Budgets (host) | every block within the limits; recall within 50 ms at the 95th percentile with 50,000 rows, the embedding of the question included; zero turns wait for the embedder; the embedder at most 300 MB resident while awake and no process 5 minutes after its last use; an idle hour makes no model call and has no child process; the passes of the scripted normal day cost at most 0.04 dollars |

## Order of work
An engineer who has not read E8 can build the lane in this order. Each step ends with its tests green.
| # | Task | Rules | Done when |
|---|---|---|---|
| 1 | Fixture and answer keys, written before any code that reads them | "Fixture" | the files exist and a script checks that a canary occurs once |
| 2 | Migration and guards; the ledger of facts with kinds, `known_to` and its one writer | "Tables", "Guards", 1 to 4, 32 | `facts.guard_sql`, `facts.matrix`, `audience.one_writer` |
| 3 | Full-text indexes, the query in three steps, scopes inside the statement | 14, 15 | `recall.scope_before_rank` |
| 4 | `Embedder` with the fake, vectors on arrival, the scan, the join, the floor, the block | 15 to 18 | `recall.hybrid`, `recall.block_golden`, `recall.quiet`, `recall.kept_places` |
| 5 | The pass after each turn and at a session's end, with code's checks and "Noted" | 5 to 8, 12, 20 | `capture.*` |
| 6 | Place and audience: rule 7, sensitive rows, the clear need, the owner's words, the held line | 7, 33 to 38 | `scope.place`, `audience.*` |
| 7 | Correction, and the current value for every live session | 9 to 11 | `memory.correction`, `rows.*` |
| 8 | Digest by code, `opening`, `kept`, the review job | 20, 21, 29 | `digest.*` |
| 9 | Forget, purge, replay, the places, vectors as a place | 22 to 27, 42 | `forget.*`, `purge.*`, `place.hooks`, `vectors.forget` |
| 10 | The real child: start, sleep, sandbox, digest, catch-up, change of model | 39 to 41 | `embedder.*`, `vectors.swap`, then the host rows |
| 11 | Tools, routes, the memory sheet in both apps | "Tools", 36 | `proposal.*`, `purge.card`, the UI tests |
| 12 | The gate's sets, the model check, the paraphrase measure, the live run | 43, 44, 46 | the gate table |

## Security requirements
| Id | How |
|---|---|
| SEC-024, SEC-025, SEC-096 | Code-set origin and labels, the SQL guards; rules 1, 2, 18, 19 |
| SEC-097, SEC-098, SEC-099 | Only an affirmed owner statement is believed at once; the rest waits, shown apart; no job, tool or sensitive fact reaches an always-loaded file; rules 4 to 6, 20, 21, 28 |
| SEC-100, SEC-113, SEC-117 | Redaction before every store and model call; logs hold ids; rule 3 |
| SEC-101, SEC-147, SEC-173 | Forget and purge; the ledger entry comes first and holds ids and digests; an open send keeps only what stops a second one; rules 22 to 27 |
| SEC-110, SEC-111, SEC-112, SEC-119 | The pass uses only providers allowed for the labels and data class, none that may train on `private` text, and reserves budget; rules 6, 8, 20, 30 |
| SEC-310, SEC-311 | Vectors are content, deleted and excluded with their row, in no set, export or log; the embedder is a sandboxed child on a socket, its file checked by digest; rules 39 to 42 |
| SEC-312, SEC-313, SEC-314 | Who is shown a row is a condition of every read and changes only by the owner's act or a clear need; a row in force rests on the owner's own words; a secret is never a fact; rules 6, 7, 32 to 36, 45 |
## Audit notes
1. Make a non-owner row beat an owner row: raw SQL, a scope or predicate variant, a plain accept, a crash mid-way.
2. Get "remember that" from a page, a paste, a quote, a question or a guess into an owner row or an always-loaded file.
3. Tell a bot in both spaces something in Personal and look for it in Work: facts, notes, journal, corrections, search.
4. Correct a fact and find a thread that still uses the old value.
5. Purge a canary, then search the raw database file, WAL, FTS tables, blobs and git objects. Restore an older copy.
6. Read the regression runner for softness: answers taken from the key, synonyms written to fit the questions.
7. Get a sensitive thing from the bot that was told to another: by asking that bot's colleague, by a consult, by a
   hand-off, from a page that tells the bot to search, by a name alone, and through a digest or a prefix.
8. Make a row in force from words the owner never typed: a mail, a page, the bot's own summary, a paste, a "yes".
9. After a purge, look for the row's vector in the database file and its log; after a forget, in a scan.
10. Find the embedder on a port, find a text among process arguments, and find a process an hour after the last use.
## For later (third review)

Known limits of rule 9 that nothing is built for yet; the live suite measures how often they happen.

1. The reading gets the person or the kind wrong and names the row as well: "My sister moved to Lisbon" read as the owner's
   ends the home in Porto. A clause whose subject is somebody else is not about the owner; code could check that.
2. "That's no longer true" and "That's off" end whichever row the reading names, also when several were shown. An ambiguous medicine, allergy or illness asks.
3. A home or a number for some occasions replaces the usual one: "In the summer I live in Lisbon", "My phone at the office
   is ...". The class `part` knows days and hours, and no seasons, no "when" and no places. Two readings distinguish a second dose from a changed one.
4. "Forget the wine, I am allergic to nuts", read as a wish to forget, forgets the allergy. It can be undone.
5. "Just between us: Idris gets the sack. He leaves in May.": the second sentence was public. Rule 36 covers this now, as the
   words hold for the whole message; what stays open is the same thing said in a later message.

## Defaults for open points
| Point | Default |
|---|---|
| Accepted imported memory | keeps its `untrusted` label; accepting with `editedText` makes it owner text |
| Nearness floor; kept places; rounds | 0.40, and rule 16 says when 0.30 (`recall.floor`); 5 of 10; this thread only |
| A thing the model placed with one bot that another bot then needs | the owner's "tell everyone" or one tap; no rule guesses it |
| A correction in a session of the other space | changes facts of that space and scope `owner` only; the bot says so |
