# L01. Protocol and store

| | |
|---|---|
| Phase | 1 |
| Size | M |
| Needs | L00 |
| Unblocks | L02, L03, L04, and through them every other lane |
| Branch | `lane/L01-protocol-and-store` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
One schema in `proto/` defines everything that crosses a process boundary, and TypeScript and Swift types are generated
from it. One SQLite database holds all durable state behind one module, with an append-only event log that every client
and every recovery reads. Secrets are removed before anything is stored, and every place that holds content is marked,
so that a later purge can find it.

## Read first
Only these. Do not load the rest of the plan.

- `07-contracts.md` sections 1 to 5, 8, 9 and 12 in full; section 6, the tool table; section 7, the types from `Labels`
  to `ClientEntry` and the block `modules.ts`
- `08-rulings.md` rules R-010, R-011, R-014, R-016, R-022, R-042 (marks), R-043, R-085, R-095, R-096, R-101, R-102,
  R-103, R-110 (c), R-111, R-112, R-113, R-117 (d) and (e)
- `02-architecture.md` sections 2, 4.1, 4.2; `03-decisions.md` entries D02, D03, D35
- `04-security.md` SEC-007, SEC-015, SEC-030, SEC-096, SEC-100, SEC-108, SEC-113, SEC-115 to SEC-117, SEC-162,
  SEC-171, SEC-176, and tests ST-30 and ST-86
- `06-verification.md` sections 1, 2; 4.1, first case and "Start and stop"; 4.2, the rows on vectors and the inventory
- `L00-scaffold-and-ci.md`, "Interfaces": root scripts, build kind

## In scope
- The schema files, a schema linter, generators for TypeScript and Swift, and the generated `proto/INVENTORY.md`.
- Canonical JSON, digests and signature checks in TypeScript and Swift, and the vectors in
  `proto/vectors/signing-v1.json`.
- Migrations for every table in contracts section 2, those that later lanes fill included (`telegram_messages` with its
  full-text mirror: L37a), the migration runner, and the driver boundary.
- Event append and cursor reads, `epoch`, ids, accepting a mutation, the blob store, the data folder of contracts
  section 12 with its permission check, the single-writer lock.
- The redaction library with its patterns and tests, and the log writer that uses it.
- The clock with its fake, and the ports other lanes implement or call: `AuditSink`, `EngineControl`, `mount`.
- `main.ts` and `modules.ts`: the eight steps of R-101, the module list, `Host`, and the orderly stop.

## Out of scope
| Do not add | Owner |
|---|---|
| HTTP, WebSocket, pairing, request signatures, the conflict rules of owner state; run transitions, reservations, dispatch, storage quotas | L02; L03 |
| Policy, issuing or judging a `SignedAuthority`, writing the hash chain of `audit_log` | L06 |
| Redaction of model requests; of tool results | L04; L05. Both call this library |
| The frozen prefix and the rows of `sessions` | L05 |
| Fact supersession, recall, forget, purge | L12 |
| Backup, restore, the ledger file; the shared packages other than `XinuProtocol` | L34. L01 supplies only `bumpEpoch` and `snapshotInto`; L09a |

## Interfaces
**Schema approach.** JSON Schema 2020-12 files in a small allowed subset, plus our own generator for both languages.
Tool parameters are JSON Schema already, so one language and one validator (Ajv, MIT) serve the wire and the tools.
Allowed subset: `object` with `required` and `additionalProperties: false`, `array`, `string` with `enum`, `pattern`,
`maxLength`, `integer` with bounds, `boolean`, `$ref`, and `oneOf` whose members each have a `const` field that tells
them apart (`type`, `kind` or `channel`). `number` is refused. A free-form JSON value is written `{"x-json": true}`.
Every string and array on a request has a maximum. `schema-lint` enforces this.

| File in `proto/schema/` | Holds |
|---|---|
| `common.json` | ids, `DeviceKind` (phone, mac, cli, node), `Origin`, `Effect`, `Labels`, `Channel`, `inputKind`, `ErrorBody` and the codes of contracts section 9 |
| `signing.json` | `Subject`, `SendTarget`, `ActionContent`, `SignedAuthority`, `ApprovalBody`, `GrantBody`, `OwnerSigned`, `OwnerBody`, `PairingOffer`, `ProofBody`, `Proof`, `ClientEntry` |
| `entities.json` | thread, message, run, action, approval, draft, task, lease, proposal, device, owner state as clients see them |
| `events.json`, `cards.json` | one union member per row of contracts sections 3 and 5. `message.delta` and `state.changed` are marked live-only, and `append` refuses both |
| `routes.json` | per route of section 4: method, path, request, response, `auth` (device, none, node), `approvalKey` (none, or the body kinds it takes), `mutation`, `transient` (the routes marked **T**) |
| `helper.json` | request and result per operation of section 8, both directions |
| `tools.json` | per tool of section 6: load, operations, effect, labels, lane. Parameter schemas stay with the tool's lane |
| `store.json` | every table and column of section 2 and every path of section 12, each marked `content` or `metadata` |

Generated, committed, never edited by hand: `proto/gen/ts/{index,validators}.ts`,
`apps/shared/Packages/XinuProtocol/Sources/XinuProtocol/*.swift` and `proto/INVENTORY.md`. Swift types are `Codable`,
`Sendable`, `Equatable` structs and enums. Every generated union and string enum has an `unknown` case in both
languages, so an old client survives a new type. Signed bodies are the exception: an unknown field, kind or value there
is refused. The package `XinuProtocol`, which L00 left empty, offers the products `XinuProtocol` (generated) and
`XinuSigning` (below) to both chat apps and to Xinu Host, for iOS and macOS.

**Signing library** (`proto/src/signing.ts`; Swift `XinuSigning` with the same names). It checks form and signature. Who
may sign, epoch, expiry and use belong to L02, L06 and L08.
```ts
function canonicalJson(v: Json): string;               // RFC 8785; throws on a fraction, NaN, half a surrogate pair
function sha256Hex(data: string | Uint8Array): string;   // lower-case hex
function actionDigest(c: ActionContent): string;         // sha256Hex(canonicalJson(c)); the value of actions.digest
function verifySignature(body: string, signature: string, publicKey: string): boolean;   // ECDSA P-256 with SHA-256
function offerProofText(o: PairingOffer): string;        // canonical JSON of every field but `proof`
function hostTag(secret: Uint8Array, daemonKeyHash: string, offerId: string): string;    // as in contracts section 7
// Refuses text that is not its own canonical form, an unknown field, and a kind that is not in `expected`.
function parseSignedBody<K extends SignedKind>(body: string, expected: K[]): Extract<SignedBody, { kind: K }>;
```
Public keys travel as base64url of the 65-byte uncompressed point, signatures as base64url of the 64-byte `r || s` form.

**Vectors.** `proto/vectors/signing-v1.json` is a list of `{ name, type, input, canonical, sha256, publicKey?,
signature?, valid, why? }`. Cases: `ActionContent` for each `SendTarget` channel, a shell command and a file write;
`ApprovalBody` for each decision, and one with `despite`; `GrantBody` standing and task, and one with `codeSource`; each
kind of `OwnerBody`, `automation` with two items and `device` with and without `approvePub`; a `PairingOffer` with its
proof, its two times and `hostTag`; a `ProofBody` of each kind; non-Latin text, emoji, right-to-left marks, empty lists,
the largest safe integer; and invalid ones: reordered keys, an extra field, a wrong kind, a changed byte, an offer whose
`expiresAt` was changed after the proof, another key. Private test keys are made while generating and are not stored.
Cases are only ever added. A lane that adds a signed body adds its case here.

**Message block** (the contents of `messages.blocks`):
```ts
type MessageBlock =
  | { type: 'text'; text: string;                        // markdown, at most 100,000 characters
      inputKind?: 'typed' | 'spoken' | 'pasted' | 'quoted';
      ranges?: { start: number; end: number; kind: 'pasted' | 'quoted' }[] }  // UTF-16 offsets
  | { type: 'attachment'; blob: string; name: string; mediaType: string; size: number; inputKind?: 'attached' }
  | { type: 'card'; cardId: string };
```
`inputKind` is required on every block of an owner message. **Event frame.** `{ seq, threadId?, tseq?, type, payload, at
}`. A `message.delta` and a `state.changed` are frames without `seq`. **Tables.** Exactly the names and columns of
contracts section 2, as `STRICT` tables. Enumerations listed there become `CHECK` constraints. Json columns have `CHECK
(json_valid(...))`. Flags are integers 0 or 1. The unique and primary keys named there are database constraints, and so
are these: at most one `active` row of `approval_keys` for each device, and no `DELETE` on that table; a price of zero
only with source `owner`. An id column holds its prefix from contracts section 1.

**Store API** (`daemon/src/store/index.ts`):
```ts
interface SqlDriver {                                   // the only file that imports the SQLite binding implements this
  exec(sql: string): void;  close(): void;
  prepare(sql: string): { run(p: SqlParams): { changes: number }; get(p: SqlParams): Row | undefined;
    all(p: SqlParams): Row[] };
  transaction<T>(fn: () => T): T;                       // BEGIN IMMEDIATE; nested calls throw; fn must be synchronous
}
interface ClientOp { deviceId: string; clientOpId: string; route: string; bodyDigest: string }
interface OpAnswer { status: number; response: Json }
type TransientOp = { status: string; accountId?: string; generation?: number };
interface Store {
  tx<T>(fn: (t: Tx) => T): T;
  runOp(op: ClientOp, fn: (t: Tx) => OpAnswer): OpAnswer & { repeated: boolean };          // R-010
  claimOp(op: Omit<ClientOp, 'bodyDigest'>): { claimed: boolean; op: TransientOp };        // a route marked T, rule 25
  setOp(op: Omit<ClientOp, 'bodyDigest'>, patch: Partial<TransientOp>): void;
  readTx<T>(fn: (r: Pick<SqlDriver, 'prepare'>) => T): T;                                  // one consistent view
  readEvents(q: { after: number; limit: number; threadId?: string }): EventRow[];
  head(): { epoch: number; seq: number };
  snapshotInto(path: string): Promise<void>;  // SQLite's online backup on this connection, 256 pages a step
  bumpEpoch(reason: 'restore', atLeast: number): number;    // also sets meta 'paused' = '1' in the same transaction
  onCommit(fn: (events: EventRow[]) => void): () => void;   // after commit, in seq order
  ownerState(q: { after: number } | { key: string }): OwnerStateRow[];     // in state_seq order
  unsentWith(sha256: string): { threadId: string; mediaType: string }[];  // whose unsent text has this file attached
  onState(fn: (rows: OwnerStateRow[]) => void): () => void; // after commit; the source of `state.changed`
}
interface Tx {
  prepare: SqlDriver['prepare'];                        // for the lane that owns a table; text goes through clean()
  clean(text: string, thread: string | null): string;   // the redactor, place 'store'; null: words of no conversation
  cleanJson(value: Json, thread: string | null): Json;  // the same for JSON: what holds a record together stays
  append(e: { type: EventType; threadId?: string; payload: Json }): EventRow;
  acceptOwnerMessage(m: { deviceId: string; clientOpId: string; threadId: string; blocks: MessageBlock[];
    composerRev?: number; stops?: string }): { messageId: string; runId: string; seq: number };   // rules 5 and 23
  putMessage(m: NewMessage): void;                      // origin has no default
  putCard(c: NewCard): void;   updateCard(id: string, patch: CardPatch): void;             // labels have no default
  putState(s: { key: string; value: Json | null; deviceId: string }): OwnerStateRow;       // null: cleared
}
interface OwnerStateRow { key: string; rev: number; stateSeq: number; deviceId: string; at: number; value: Json | null }
interface BlobStore {
  put(data: AsyncIterable<Uint8Array>, o: { mediaType: string; origin: Origin; labels: Labels; maxBytes: number }):
    Promise<{ sha256: string; size: number }>;
  // For bytes that may be kept only if this transaction wins (R-140): on disk under their name after the commit alone.
  putIn(t: Tx, data: Uint8Array, o: { mediaType: string; origin: Origin; labels: Labels }): { sha256: string; size: number };
  open(sha256: string): AsyncIterable<Uint8Array>;
  addRef(t: Tx, sha256: string): void;   dropRef(t: Tx, sha256: string): void;
  sweep(olderThanMs: number): Promise<number>;          // deletes files whose refs are 0
}
```
**Shared ports** (`daemon/src/ports.ts`):
```ts
interface Clock { now(): number; elapsed(): number;   // `elapsed` only goes forward, whatever the clock is set to
  setTimer(ms: number, fn: () => void): { cancel(): void } }
type RedactPlace = 'store' | 'provider' | 'log';
type RedactKind = 'private_key' | 'api_key' | 'token' | 'password' | 'card_number' | 'one_time_code';
interface Redactor {                                    // edits: where text changed, so ranges can be moved with it
  redact(text: string, place: RedactPlace, whose: Whose): { text: string; hits: { kind: RedactKind; count: number }[];
    edits: { start: number; end: number; length: number }[] };
  redactJson(v: Json, place: RedactPlace, whose: Whose): { value: Json; hits: { kind: RedactKind; count: number }[] };
  // Whose: `{ thread }`, the conversation that the words are of; null for text of none (L80b). No default.
}
interface AuditSink { append(t: Tx, e: { kind: string; body: JsonObject }): void }  // inserts in t; throws if it cannot
interface EngineControl {                               // implemented by L03
  notify(threadId: string): void;                       // work may be waiting in this thread
  steer(runId: string, messageId: string): void;
  cancel(runId: string, by: string): void;   stopsRun(threadId: string, blocks: MessageBlock[]): string | null;
  pause(by: string): Promise<void>;   resume(by: string): Promise<void>;
}
interface CallContext { deviceId: string; kind: DeviceKind; epoch: number; signed?: OwnerBody }
interface RouteHandler<Q, R> {                     // prepare: slow work before the transaction. after: after its commit;
  prepare?(q: Q, c: CallContext): Promise<unknown>;   // the answer waits for it, a repeated one too (rule 4)
  after?(r: R, c: CallContext): Promise<void> | void;
  handle(t: Tx, q: Q, c: CallContext, prepared: unknown): { status: number; response: R } }  // a mutation: in runOp
function mount(route: RouteId, h: RouteHandler<unknown, unknown>): void;   // fills a registry that L02's gateway serves
```
`PatternRedactor`, `FakeClock`, the log writer and `DevAuditSink` (keeps entries in memory) ship here. A release build
refuses to start with `DevAuditSink`.

**Module** (R-101): `store`, core, the first entry of `modules.ts`, so it stops last. It provides the ports `redactor`
and `blobs` and requires none; `reconcile` removes leftover temporary files. `Host` and `DaemonModule`: contracts 7.

## Behaviour
| # | Rule |
|---|---|
| 1 | **Sequence.** `append` runs only inside a transaction. `seq` is the highest stored `seq` plus one, starting at 1. `tseq` is the same per thread. A rolled-back transaction uses no number. |
| 2 | `events` is append-only: triggers refuse `DELETE`, and refuse `UPDATE` of every column except `payload`. On `audit_log` they refuse `DELETE`, and `UPDATE` of every column except `body` and `salt`. Only the purge of L12 uses those openings. A trigger also refuses a change of `threads.space`. |
| 3 | `onCommit` fires after the commit, never on rollback, in `seq` order. A listener that throws is logged and does not affect the others or the commit. |
| 4 | **Mutations.** `runOp` writes the `client_ops` row, whatever `fn` writes, its events and its answer in one transaction. The same (`device_id`, `client_op_id`) again returns the stored answer with `repeated: true` and writes nothing. When the route has an `after`, no caller gets the answer before it has ended: it runs after the commit and again for each repeat, joins a run of its own that is under way, and does nothing when its work is already done, a restart included. If it does not end in 10 seconds the answer is `timeout` and the stored result stands. The same key with another body or route throws `conflict`. If `fn` throws, nothing is stored. |
| 5 | **Acceptance.** `acceptOwnerMessage` writes the message (`role`, `source` and `origin` all `owner`), the queued run, `message.created`, and `run.state` when a run was created. It throws `not_found` for an unknown thread, `conflict` for an archived one and `invalid_argument` for a block without `inputKind` or a range outside its text. |
| 6 | A thread has at most one run in state `queued`, and at most one in `running` or `needs_owner`. If either exists, a new message joins it and no second run is created. `messages.run_id` stays null until a run takes the message in (L03). The returned `runId` is the run that will read the message. With `stops`, the message is marked as read by that run and no run is queued. |
| 7 | **Settings.** WAL, `synchronous=FULL`, `foreign_keys=ON`, `busy_timeout=5000`, `trusted_schema=OFF`, extension loading off. The store reads each one back at start and refuses to run if one did not take. |
| 8 | **One writer.** Step 3 takes an exclusive lock on `run/writer.lock` before a restore places a file, and holds it until the process ends. A second process fails with `conflict` within 1 second and changes nothing. Step 4 opens `xinu.db` in exclusive mode as well. Both locks vanish with the process, so a crash never leaves one behind. |
| 9 | **Migrations** are numbered, forward-only SQL files. The database is opened and migrated once in a start, in step 4, also after a restore. Each runs in one transaction with its version update. The digest of an applied migration is stored; a changed file stops the start. A database newer than the code stops the start. |
| 10 | **Data folder.** The daemon's folders in contracts section 12 are created 0700 and files 0600, owned by the current user, with no extra access-control entries. An existing wrong one stops the start and names the path; it is not repaired. |
| 11 | **Epoch.** `meta.epoch` is a safe integer starting at 1; after a restore it is about 1.8 billion, so no code or type assumes a small one. Only `bumpEpoch` changes it, to the higher of the next number and `atLeast`, and only L34's part of `reconcile` calls that. `meta.former_identity_keys` holds the public halves of earlier daemon keys. The first start also writes `meta.digest_key`, 32 random bytes that are never logged or sent. |
| 12 | **Blobs.** `put` streams to a temporary file in the same volume, hashes, flushes, then renames. Over `maxBytes` it stops, removes the file and throws `invalid_argument`. An existing digest is not rewritten and its labels are not joined: the labels of a file are those of the row that refers to it, so who makes a `file` card, or gives one another file, hands them over (entry 36). What a conversation knows of a file is asked of `knownFile` (entry 825), never of that row. After a crash, leftover temporary files are removed at start. `open` re-hashes and throws `tool_failed` on a mismatch. |
| 13 | A blob row and its reference are written in the transaction that uses it. `sweep` removes only files with no reference and older than the given age, so an upload in progress survives. **`putIn`** writes and flushes a temporary file inside the transaction, after which the caller stores the reference; right after the commit the file gets its name, and on a rollback it is deleted at once. At start a temporary file of `putIn` whose digest has a row gets its name, and every other one is deleted, before anything can read or purge. |
| 14 | **Redaction before storage.** `putMessage`, `acceptOwnerMessage`, `putCard`, `updateCard`, `putState`, `append` and the answers of `runOp` pass text through the redactor before anything is written, the full-text mirror included. When it changes a text block, `ranges` move with the text in the same step. A redactor that throws aborts the write. |
| 15 | **What it finds.** Private keys; provider and connector keys; bearer tokens; passwords in assignments and in addresses; card numbers that pass the checksum; one-time codes near words such as "code". A hit becomes `[removed: <kind>]`. The same input always gives the same output, and redacting twice changes nothing more. |
| 16 | Every full-text table is written in the same transaction as its source row, an edit and a deletion included: `messages_fts` by the store functions, any other by the lane that fills its source table. No code path writes one without the other. |
| 17 | `origin` and `labels` are required arguments with no default. `putMessage` refuses `origin: 'owner'`; only `acceptOwnerMessage` sets it. `putCard` and `updateCard` append their card event. `updateCard` needs `resolvedBy` when a device resolved the card, sets `resolved_at`, and puts both in `card.updated`. `badge` counts as contracts section 3 says, a thread hidden in the roster included. A change of the inbox counts or of `badge` appends `inbox.changed`, a read mark's change included. |
| 18 | A full disk or an I/O error rolls back, surfaces as `disk_low` or `tool_failed`, and the store stays usable for reads. |
| 19 | Errors and logs hold ids, table names, sizes and digests, never row contents or bound parameters. The log writer is the only way to log, takes named fields, and passes each one through the redactor. |
| 20 | A corrupt database (`PRAGMA quick_check` fails at start after an unclean stop) stops the start with a clear message. Nothing is rebuilt or deleted. |
| 21 | **Codegen.** `pnpm codegen` is deterministic. `pnpm codegen:check` regenerates into a temporary folder and compares. It also fails when `proto/INVENTORY.md` differs from the lists in `07-contracts.md` (tables, events, routes, cards, tools, helper operations), when a mark differs from contracts sections 2 and 12, or when a column or path has none. |
| 22 | All time comes from `Clock`. A lint rule bans `Date.now`, `new Date()` and the timer globals outside `daemon/src/clock.ts`. |
| 23 | **Owner state** (R-096). `putState` adds 1 to the key's `rev` and to the table's counter, redacts text and moves `ranges`, and writes no row in `events` and no full-text row. A cleared or deleted value keeps its row with `null` and the higher `rev`, so a client that asks later learns of it. With `composerRev`, `acceptOwnerMessage` clears `unsent:<threadId>` in its own transaction, and only when the stored `rev` is that one; a newer text stays as it is, and the message is accepted either way. An attachment holds a reference on its blob until the row changes. `at` is `updated_at`, the time of acceptance. Outside `store/` only `ownerState` reads the table, and a lint rule keeps it out of `prompt/`, `memory/` and `runtime/`. |
| 24 | **Steps 1 to 5** (R-101). `main.ts` runs the eight steps in order, logs each with its time, and a failure in steps 1 to 7 stops the start with the step, the module and one sentence; nothing listens. `modules.ts` is a plain array in start order; a lane adds one line. `wire` is synchronous, and `store` and the network throw in it. A module registers fixed resolvers there; definitions kept in the database are read later as data. What a module registers with a port of another goes through `Host.extend` (R-137), so the order of the array and two modules that need each other do not matter; these calls run when all are wired. Then the registries close: a later `mount`, tool, hook, job or floor registration throws, each port in `requires` has exactly one owner, and a stub of contracts section 7 counts as an owner only in a development build. The steps `helper`, `restore` and `serve` are empty places that L08, L34 and L02 fill. |
| 25 | **Transient routes** (SEC-171). For a route marked **T** `claimOp` commits the row before any outside work begins. It holds the state in `status`, the account id and the generation; `body_digest` and `response` stay empty. The same key again gives `claimed: false` and the present state, and the caller starts nothing. `runOp` refuses such a route and `claimOp` any other. |
| 26 | **Steps 6 to 8.** `reconcile` runs for core modules alone, in array order, from local data and without the network. One on any other module stops the start by name. After `serve`, `work` first runs the look-ups of unfinished sends (L03), then each other module, spread over the first minute; until its turn a module shows as "starting"; a tool call or a route that needs one before its turn starts it at once and waits for that try. `Host.settled` tells others when a first try has ended, by module name; the host notes the module of every registration, so `moduleOf` finds it for a connector or a job also when that module provides no port (R-143). One that throws or takes more than 10 seconds is off: health says `degraded` with its name and one sentence, and its tools answer `tool_failed`. It is tried again after 1, 5 and 30 minutes, and every 30 from then on, each time with a higher `gen`; `signal` of the old try is aborted and its `live()` is false, so a late answer writes nothing. |
| 27 | **Paused and stopping.** A start with `meta.paused` runs steps 1 to 7, and of step 8 only the modules that `modules.ts` marks `whenPaused`: backup, renewal of sign-ins and housekeeping. The rest begin on resume. A stop runs in reverse array order within 10 seconds: no new request, no new dispatch (the signal of each `work` fires at the very start, for all modules at once), each `stop`, a wait for effects in flight, then the store. `modules.ts` states with `stopMs` the least that a module needs, which for the engine is the two seconds of a send and one more to write its receipt. That is set aside from the start, and each turn gets an even part of what is left beside it, so no number of modules takes it away. Nothing may depend on a stop having happened. |

## Files
```
proto/schema/*.json   proto/src/{lint,gen-ts,gen-swift,gen-inventory,signing}.ts   proto/gen/ts/   proto/test/
proto/INVENTORY.md   proto/vectors/signing-v1.json   proto/fixtures/
apps/shared/Packages/XinuProtocol/{Package.swift,Sources/{XinuProtocol,XinuSigning}/,Tests/}
daemon/src/{main,modules,host,ports,clock,ids,errors,log}.ts   daemon/src/redact/{pattern-redactor,patterns}.ts
daemon/src/store/{index,driver,driver-node-sqlite,migrate,events,ops,messages,cards,inbox,owner-state}.ts
daemon/src/store/{blobs,datadir,fts}.ts
daemon/src/store/migrations/0001_*.sql ...
daemon/test/{store,redact}/                           daemon/test/support/{temp-store,fake-clock,dev-audit}.ts
```

## Tests to write first
| Test | Level | Proves |
|---|---|---|
| `events.gap_free_property`, `events.commit_order`, `events.append_only`, `audit_log.append_only` | integration | Any mix of appends, rollbacks, threads and thrown errors yields `seq` 1..n and `tseq` 1..m per thread; listeners see committed events only, once, in order. Each delete and each forbidden update is refused by the database itself |
| `ops.repeat`, `ops.transient`, `accept.joins_active_run`, `accept.stop_word` | integration | 50 repeats, some at once, give one message, one run and the same answer; a changed body or route gives `conflict`; messages sent while a run is queued, running or waiting create no second run and stay unread until taken; a stop word queues none. A claimed transient operation keeps no digest or answer, a canary is in no table, index or log, and a repeat after a kill gives the present state |
| `store.kill_during_commit`, `store.second_writer` | integration | A second process is refused, also while the first is still in step 3; after a kill the next start succeeds. A child process killed at each write of an accepted message, and at 100 random points, leaves all of it or none |
| `store.snapshot_into`, `store.pragmas`, `store.thread_space_fixed`, `datadir.modes` | integration | The pinned Node has the online backup call; a copy made during writes opens and is consistent; an epoch of 1.8 billion survives store, wire and Swift. Each wrong mode or link is refused and named; rule 7 is read back; a thread's space cannot change |
| `migrate.contract`, `migrate.constraints`, `migrate.tampered_or_newer` | integration | The migrated database equals `store.json`, column by column. The database itself refuses a second active approval key of a device, a deleted key row, a second row with one `identity_key` and a catalogue price of zero; a changed migration or a newer database stops the start with nothing changed |
| `owner_state.store`, `inbox.badge` | integration | `rev` and the counter rise with each put; a cleared value is listed as `null` with a higher `rev`; a message with an older `composerRev` leaves the newer text; a canary is redacted and in no event, index, prompt or log; `onState` fires after the commit only; `badge` follows a card, a new message and a read mark |
| `blobs.lifecycle` | integration | Deduplication with no union of labels, size limit, crash leftovers, corrupt file, sweep |
| `redact.before_write`, `redact.table` | integration | ST-30, store part: 30 canaries are absent from every table, the full-text index, files and logs after a write through each function. Each pattern; order numbers, hashes, phone numbers and prices are left alone; ranges still cover the same words |
| `blob.put_in` | integration | A rolled-back transaction, and a kill before the commit, leave no byte of the content anywhere under the data folder after the next start; a kill between commit and rename leaves a blob that opens |
| `start.order`, `start.closed`, `start.missing_port`, `start.core_fails` | integration | ST-86: fake modules record the eight steps, with one open and one migration also after a restore. A failure in each step before `serve` leaves nothing listening and names the module. A late tool, route, hook, job and floor each throw; two modules that `extend` each other both arrive, in either order, and `settled` answers `ready`, or `off` after a failed first try; a missing port and a second owner stop the start by name |
| `start.isolated`, `start.late_answer`, `start.paused`, `stop.deadline` | integration | ST-86: a module that throws and one that hangs are off with their reason while the daemon serves within 3 seconds; they are tried after 1, 5 and 30 minutes on the fake clock; the answer of an old try writes nothing. A paused start begins only backup, renewal and housekeeping. A module that never stops is left behind after 10 seconds and the next start is clean |
| `signing.vectors` | unit, both languages | Every case gives the listed canonical text, digest and verdict in TypeScript and Swift |
| `codegen.stale`, `inventory.stale`, `codegen.round_trip` | integration; unit, both languages | A one-word schema edit, a missing mark and a name removed from the contracts file each make `codegen:check` fail. Every fixture decodes and encodes to the same JSON; unknown types decode to `unknown` |

## Gate
| Command or check | Where | Passes when |
|---|---|---|
| `pnpm test:area store`, `pnpm test:area redact`, `pnpm --filter @xinu/proto test`, `pnpm codegen:check` | Local | all pass; the property test runs at least 1,000 cases with a printed seed |
| `swift test --package-path apps/shared/Packages/XinuProtocol` | Local | all pass, `signing.vectors` included |
| `ci.yml`, and the job `shared` of `mac.yml` for iOS and macOS | Pull request | all green, `signing.vectors` included |
| `pnpm --filter @xinu/daemon test -- store.startup` | Local | ready within 500 ms with an empty database and with one of 100,000 events |
| `rg -l "node:sqlite" daemon/src` | Local | exactly one file |

## Security requirements
| Id | How |
|---|---|
| SEC-100, SEC-113; SEC-030; SEC-096 | Rules 14 and 15; L04 and L05 apply the same library to requests and tool results. `ActionContent`, `actionDigest` and the shared vectors. Origin is set by code and required (rule 17). The rules on conflict come in L12 |
| SEC-115, SEC-116; SEC-007; SEC-015; SEC-108; SEC-117 | `AuditSink.append` inserts in the caller's transaction and throws; the table refuses deletes. L06 writes the chain. One owner: no table or type has a guest or second-owner field; rule 10; database unique keys and rule 4; rule 19 |
| SEC-162; SEC-171; SEC-176 | Rule 23: its own table, never an event, redacted, unread by any model. L02 has the conflict rules, L12 the purge. Rule 25; the owners of the routes keep the promise beyond the table. Rules 24, 26 and 27, with ST-86 |

## Audit notes
1. Find a write path that skips the redactor, sets `origin: 'owner'`, or leaves the full-text mirror out of step.
2. Kill the process between the blob rename and the commit, and between the commit and the listeners.
3. Compare the migrated schema and the marks with the contracts file yourself. Do not trust the two tests that do so.
4. Pass an `async` function to `transaction`, and very large or deeply nested input to the validators. Both must refuse.
5. Write a module whose first try writes after the second began, and one that registers a tool from a timer.
6. Build a signed body with a duplicate key, an escaped character or a trailing space. `parseSignedBody` must refuse it.

## Defaults for open points
| Point | Default |
|---|---|
| SQLite binding; single-writer lock | `node:sqlite`. It is a release candidate, so the Node version is pinned and the driver file is the only importer; An exclusive transaction held open on `run/writer.lock`, an empty SQLite file opened through the same driver, with a wait of 1 second; then `PRAGMA locking_mode=EXCLUSIVE` on `xinu.db` |
| Validators; full-text tokenizer | Compiled at build time by Ajv's standalone mode; `porter unicode61 remove_diacritics 2` with `secure-delete` on, for every mirror, as L12 needs |
| A queued run's `mode`, `model`, `lane`, `budget_micro`; Id generator; blob size limit; sweep age | `ask`, empty, `native`, 0. The engine sets the real values when it takes the lease (L03). ULID, monotonic within one millisecond, written here; 50 MB; 24 hours |
