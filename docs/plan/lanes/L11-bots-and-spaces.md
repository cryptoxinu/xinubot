# L11. Bots and spaces

| | |
|---|---|
| Phase | 2 |
| Size | M |
| Needs | L05 |
| Unblocks | L12, L13a, L14, L15, L19a, L20a, L24, L27a, L34, L36a |
| Branch | `lane/L11-bots-and-spaces` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.
## Goal
A bot is a folder the owner can read, change and undo. Work and Personal exist as separate spaces, and every run is held
inside exactly one of them. The owner can create a bot from a starter recipe, edit it, take an edit back, put it away,
remove it and keep what it knew, and move it between installs as one file without secrets or permissions.
## Read first
- `02-architecture.md` sections 4.1, 5, 7.1, 7.2, and 8 (the step table and "Internal writes")
- `03-decisions.md` D08, D12, D25; `01-product.md` section 5 (starter bots)
- `04-security.md` the SEC ids listed below, SEC-096, section 3.3 (steps and floor); ST-17, ST-30, ST-39 to ST-42
- `07-contracts.md` sections 1, 5, 10 and 11; section 2 (`meta`, `policy_items`, `accounts`, `proposals`, `imports`,
  `commit_map`); section 3 (`bot.changed`, `home.changed`, `proposal.*`); section 4 (bots, home, imports, proposals,
  policy); section 6 (`bot_admin`); section 7 (`Labels`, `OwnerBody`, `AutomationRef`, `Decision`, `DaemonModule`)
- `06-verification.md` sections 4.3 (floor condition 9, the two rows on R-030, "Labels and spaces") and 4.8 (a signed
  change of a bot's tools)
- `08-rulings.md` R-005, R-020, R-021, R-029 to R-032, R-040 to R-042, R-065, R-072, R-101, R-115 to R-117, R-120,
  R-122, R-126
- "Interfaces" of L05 (`PromptSources`, `Tool`), L06 (`onPolicyConfirm`, settings, `Grants`, `verifyAndConsume`), L01
  (`Tx`, `Redactor`, `BlobStore`), L02 (route registration), L09a (`proposal` card)
## In scope
- The `home/` git repository: seed, reads, one commit per change, history, revert, outside edits, a purge's rewrite.
- Loaders and validators for bot, owner and space files; the two spaces; the primary bot; `SpaceContext`.
- The routes `GET /bots`, `GET /bots/{slug}`, `POST /bots/{slug}/files`, `POST /bots/{slug}/archive`, `DELETE
  /bots/{slug}`, `GET` and `POST /home/file`, `GET /home/history`, `POST /home/revert`, `GET /proposals`, `POST
  /proposals/{id}/resolve`, `POST /imports` and `GET /imports/{id}`. The table `imports` and the importer registry; this
  lane adds the kind `recipe`.
- The proposal queue, with one applier per kind. This lane registers `bot`, `recipe`, `soul`, `home_edit`, `rule`
  (handed to L06's policy service), and plain `skill` and `automation` appliers that write the item switched off, until
  L27 and L19a replace them. L12 registers `fact` and `memory_file`; every other kind comes from the lane that owns it.
- The `bot_admin` tool, recipe export and import, seven starter recipes as data.
## Out of scope
| Not here | Owner |
|---|---|
| Facts, chunks, recall, digests, forget, purge, sensitivity | L12 |
| Contents of voices and `audiences.yaml`, the voice resolver | L13a |
| Consulting, hand-offs, child runs; reading another assistant's folder | L14; L15 |
| Running automations; loading skills; the bot designer's interview | L19a; L27; L27 |
| Account sign-in and consent; the provider check before each model request; editor screens on the phone; extensions | L36a; L05; L25a; L28b |
| A git remote, a push, branches, a merge tool, more spaces than two | nobody |
## Interfaces
**HomeRepo** (`daemon/src/bots/home-repo.ts`). The only code that writes under `home/`.
```ts
type Actor = { kind: 'owner'; deviceId: string } | { kind: 'bot'; bot: string; runId: string }
  | { kind: 'system'; job: string };
interface HomeChange {
  verb: 'create' | 'edit' | 'remove' | 'accept' | 'revert' | 'import' | 'forget';
  files: { path: string; text: string | null }[];       // relative to home/; null removes the file
  actor: Actor; origin: Origin; proposalId?: string; reverts?: string;     // reverts is a change id
}
interface CommitInfo { commit: string; changeId: string; paths: string[]; at: number }
interface HomeRepo {
  read(path: string): Promise<string | null>;            // the text in force: the commit in meta.home_commit
  list(prefix: string): Promise<string[]>;
  commit(c: HomeChange): Promise<CommitInfo>;            // one change, one commit, one home.changed event
  history(path: string, limit: number): Promise<(CommitInfo & { verb: string; actor: string; origin: Origin })[]>;
  revert(commitOrChangeId: string, actor: Actor): Promise<CommitInfo>;     // old commit ids go through commit_map
  outsideEdits(): Promise<{ path: string; text: string | null }[]>;
  addCheck(glob: string, check: (path: string, text: string) => { ok: true } | { ok: false; reason: string }): void;
  versions(path?: string): AsyncIterable<{ path: string; blobId: string; text: string }>;  // every version ever kept
  rebuildHistory(edit: (path: string, blobId: string, text: string) => string | null): Promise<{
    map: { oldCommit: string; newCommit: string }[]; removedBlobs: string[] }>;             // called by L12 only
  exportAt(commit: string): Promise<Uint8Array> }        // a git pack of all the commit reaches; on the commit queue
// a plain function: L34 calls it in step 3 of R-101, before any port exists; a second call changes nothing
function importInto(dir: string, pack: Uint8Array, commit: string): Promise<void>;
```

**Commit message.** Written by code. It holds verbs, ids and paths that code chose, never file content. The first line
is `<verb>(<bot, space or "owner">): <n files>`. Trailers: `Xinu-Change: <ULID>`, `Xinu-Actor`, `Xinu-Origin`, and when
they apply `Xinu-Run`, `Xinu-Proposal`, `Xinu-Reverts`. Author and committer are `Xinu Bot <xinu-bot@localhost>`.
`Xinu-Change` survives a purge; commit ids do not, and `commit_map` leads from an old one to its successor.

**`BOT.yaml`.** The fields of `07-contracts.md`, section 10. Unknown keys are an error.
| Field | Type | Class | Default for a new bot |
|---|---|---|---|
| `name`; `look` | 1 to 40 characters; `{ shape, colour, picture? }`, shape and colour each one of the names of `docs/design/DESIGN.md` section 7. A value that is no such name is replaced: a colour by the nearest of the twelve, a shape by the one the slug gives. A bot has no symbol | plain | required; from the slug |
| `spaces[]` | space slugs, at least one | permission | required |
| `primary` | boolean | permission | `false` |
| `model.primary`, `.background`, `.writing`, `.fallback[]` | `<provider>/<model>` | plain | left out; the provider entry's role then decides (rule 34) |
| `archived` | boolean | the owner's route only | `false` |
| `mode` | `read_only`, `ask`, `run_everything` | permission | `ask` |
| `tools.allow[]` | `<tool>` or `<tool>.<operation>` whose external effects may be proposed; `mcp:<server>` for all tools of one connector, reads included (L28a) | permission | the recipe's `tools[]` |
| `tools.pinned[]` | deferred tool names, at most 2; a tool of a server added by address is refused (R-115) | permission | `[]` |
| `voice.conversation`; `voices[]` | voice slug; overrides `{ space, channel, audience, voice }` | plain | `owner-chat`; `[]` |
| `peers_readable[]` | bots whose notes this bot may read, in a space both work in | permission | `[]` |
| `role` | one line of at most 100 characters on what this bot is for, written by the owner; it stands beside the slug in the space index of every bot of the space, so that a bot knows whom to ask (R-294) | owner text | empty |

A **permission** field is in force from `policy_items` (kind `bot_permission`, key `<bot>.<field>`); the file is a
readable copy, committed after the applier this lane registers with L06's `onPolicyConfirm`. A **plain** field is in
force from the file. `accounts.yaml` and `providers.yaml` are copies of `accounts` and of `provider_entry` items.

**SpaceContext** (`daemon/src/bots/space-context.ts`), built from the run row and never from model output.
```ts
interface SpaceContext {
  readonly space: string; readonly bot: string; readonly threadId: string;
  accounts(): Account[];                                 // only accounts of this space
  providers(kind: 'model' | 'search' | 'reader'): ProviderEntry[];
  scopes(): { scope: string; reads: ('fact' | 'note' | 'journal')[] }[];   // L12 reads only through this
}
// Which models may see a context: the port `allowedChain` of the model layer, asked with every space (CHANGES 583)
```

`scopes()` returns `owner`, `space:<space>`, `bot:<bot>@<space>` and `thread:<id>` with all three kinds, and
`bot:<peer>@<space>` with `note` only for each bot in `peers_readable` that works in this space. It never returns a
scope of the other space. **Space index:** `spaceIndex(space)` returns the space name and one line with the slugs of the
active bots that list that space, the primary first and then by their last run there, newest first, in at most 100
tokens and ending "and <n> more" when cut. An archived bot is not in it, nor counted. A `role` line that
came with a recipe is not shown to the others until the owner has written it: `from a recipe` stands in its place. This lane supplies the text; L05
places it in system block 4 through `PromptSources.memory`.

**Routes.** Mutations carry `clientOpId`. The CLI may use the read routes only.
| Route | Body or query | Result |
|---|---|---|
| `GET /bots`, `GET /bots/{slug}` | none | roster with `state` (`active`, `archived`, `invalid`); one bot: `BOT.yaml` in force, the three models in use, files, pending changes |
| `POST /bots/{slug}/archive` | `archived` | `{ commit, changeId }`; rule 31 |
| `DELETE /bots/{slug}` | `keepKnowledge` | `{ commit, changeId, shared, proposed }`, the last two counts of facts; rule 32 |
| `POST /bots/{slug}/files`, `POST /home/file` | `path`, `text` or `null`, `baseCommit` | `{ commit?, changeId?, pendingId? }` |
| `GET /home/file`, `GET /home/history` | `path`; `path`, `limit` | text with its last commit; commits |
| `POST /home/revert` | `commit` (commit or change id) | `{ commit, changeId, pendingId? }` |
| `GET /proposals` | `state`, `kind`, `after` | oldest first, 50 a page |
| `POST /proposals/{id}/resolve` | `decision` (accept, reject), `editedText?`, `scope?`, `confirmReplace?`, `authority?` (`OwnerSigned`) | proposal, `commit?` |
| `POST /imports`, `GET /imports/{id}` | `kind` (`recipe`, `folder`, `extension`, `samples`, `people`) and the fields of that kind | `{ importId }` at once; `state` and `report` of the row |

```ts
interface ProposalApplier { kind: ProposalKind; apply(p: Proposal, o: { editedText?: string; scope?: string;
  confirmReplace?: boolean; deviceId: string }): { commit?: string } }          // in the transaction of the answer (CHANGES 272)
interface Importer<B> { kind: string; start(body: B, job: ImportJob): Promise<void> }   // L13a: samples, people; L15
interface ImportJob { importId: string; deviceId: string;                // the registry made the row, state 'reading'
  report(r: JsonObject, state: 'reading' | 'ready' | 'failed'): void }   // writes imports.report and imports.state
```

**Tool `bot_admin`** (deferred; labels none; result strings are written by code).
| Operation | Parameters | Effect | Result |
|---|---|---|---|
| `create` | `slug`, `spaces[]`, and one of `starter` (a recipe slug), `recipeBlob` (SHA-256), or `name`, `soul`, `memory?`, `tools?[]`, `look?`, `model?`; `reason` (at most 300) | `external_effect`, floor | `{ status: 'created', slug, commit }` |
| `read` | `bot?` (itself), `path?` | `read`, labels per result | without `path`: `{ bot, files: { path, commit }[] }`; with it: `{ bot, path, commit, text }` |
| `propose_edit` | `bot`, `path`, `newText`, `baseCommit`, `reason` | `internal_write` | `{ status: 'queued', proposalId }`; for a right `{ status: 'pending', pendingId, left? }`; `left` when the text had other changes too |
| `set_picture` | `bot?` (itself), `from?` (`sent`, `made`, `before`), `which?` (of several that were sent, from 1), `remove?` | `internal_write` | `{ status: 'changed', bot, commit }` in work that a message of the owner began, whatever its words; `{ status: 'unchanged', bot }` in any other (R-340, CHANGES 1368 and 1788) |
| `export` | `bot`, `includeNotes?` (default false) | `internal_write`, to the workspace | `{ path, cardId, removed: { kind, count }[] }` |

**Recipe** (`<slug>.xinu-recipe.json`, UTF-8 JSON, at most 2 MB, schema in `proto/`). `schemaVersion: 1` and the parts
of `07-contracts.md`, section 10: `profile` (`name`, `look`, `soul`, `voices[]`), `memory` (`core`, `notes[]` of `{
name, text }`), `skills[]` (`name`, `files[]`), `automations[]` (without accounts, approval or run log), `plugins[]`
(name, source, commit: references only), `gettingStarted` and the optional `tools[]`. Seven starters are in
`recipes/bots/`: `chief-of-staff`, `fundraising`, `work-comms`, `travel`, `life-admin`, `research` and `bot-designer`,
whose `tools[]` names `bot_admin.create`, `bot_admin.propose_edit` and `bot_admin.read`. Each names every tool with an outward effect
that its texts promise, `files_write` where it works with files of the owner: what is not named is refused, not asked. The soul of `chief-of-staff` says that work of
more than a few steps goes to a child (R-122).

**Hook:** `onBotCreated(t: Tx, e: { actionId, slug, spaces, recipeBlob? })` runs in the transaction that records the
outcome of `create`; L27 uses it. `onBotRemoved(t: Tx, e: { slug, spaces })` runs in the one that removes a bot,
with the spaces it worked in until then; a listener that throws leaves the bot in place (L92a). **Kept for the house:**
no bot has the short name `house`, and `home/house/` is no folder of this lane, which leaves it alone.
**Port `automationDigests`**, provided by L19a and empty until then: `affected(bot, { tools, mode }): AutomationRef[]`,
the approved automations with the digest each would have, and `approve(t: Tx, refs)`.

**Daemon module** (R-101): `bots`, not core. It provides `homeRepo`, `spaceContext`, `proposals` and `importers`, gives
its parts of L05's `PromptSources` through `promptPart` in `wire`, and requires the ports of L01, L02, L05 and L06 under
"Read first". `work` seeds, compares the disk and takes up unfinished imports. `homeRepo` finishes a cut-off commit or
rebuild at its first call, since L34's ledger and L12's purge call it in `reconcile`. **Inventory marks.** `home/` with
its history is `content`, `meta.home_commit` is `metadata`. App surfaces: none.
## Behaviour
### The repository
| # | Rule |
|---|---|
| 1 | First start with no `home/` creates the tree of architecture 4.1, the spaces `work` and `personal`, empty owner files, and one bot, slug `primary`, name "Chief of staff", from the recipe `chief-of-staff`, in both spaces with one `memory/<space>/MEMORY.md` each. One commit by `system:seed`. The other six create nothing. |
| 2 | `commit` writes objects from memory, moves the branch, records the commit in `meta.home_commit`, then updates the files on disk. A crash between two steps is finished or undone at next start, never reported as an outside edit. |
| 3 | Commits are serialised by one queue. Two changes never share a commit, and one accepted proposal is one commit. |
| 4 | **Reads use the commit in `meta.home_commit`, never the working files.** At start, and at most once a minute while a client is connected, code compares files and branch with it. Each difference becomes one open proposal of kind `home_edit`, origin `untrusted`, shown as a card with a diff, because any program of this user can edit a file. Accepting commits it with origin `owner`; rejecting restores the file. A commit made by hand is kept under `refs/xinu/kept/<commit>` before the branch moves, whoever moves it, and goes from there when each of its changes is a proposal. The branch moves under git's own lock (`refs/heads/main.lock`), so that no commit falls into the gap; while git holds it the branch waits for the next look, and a lock that is not ours is never removed. What we wrote into a file ourselves since is not asked for, though an amended commit takes it along. A rewrite of the history takes it along. A removal of `SOUL.md`, `BOT.yaml` or a voice's `CARD.md` takes a signature. The card and the notice stand in a chat of the space whose lines and names they show; a chat of the other space is told only that something there was changed. |
| 4a | **A text with a value for the vault** (R-311, point 7) is refused by `commitIn`, in the queue and when a bot is made. The owner's own edits are sealed before the write by the port `fileWords`; an edit by hand waits for that at the look, unseen by the queue. |
| 5 | A file that does not parse, breaks a cap or is a link is refused with `invalid_argument` and the field name. When the bad file came from disk, the last good version stays in force and one `notice` card says so. |
| 6 | Caps are those of `07-contracts.md`, section 10, counted in Unicode code points. Longer text is refused, never cut. |
| 7 | All text passes the L01 `Redactor`, then every check added with `addCheck`, before it is committed. **Held for L89 (R-388):** a commit under `skills/` with the actor `owner` and no `proposalId` is valid, which is how what the owner said is saved at once; `addCheck` takes a glob that names a JSON file inside a skill folder (`**/skills/*/task.json`, `**/skills/*/sites/*.json`). |
| 8 | Nothing here pushes; a remote added by hand shows in health. Below the free-disk floor a commit gives `disk_low`. |
| 9 | `baseCommit` must be the last commit that touched the file, otherwise `conflict` with the current text. |
| 10 | `revert` makes a new commit with the inverse change. A bot edited and then reverted has the same tree id as before. If a later change touched the same lines, the answer is `conflict` and nothing changes. |
| 11 | `rebuildHistory` writes a new repository beside the old one with every version passed through `edit`, checks it, swaps the folders, moves `meta.home_commit`, and deletes the old one. No reflog or loose object of the old one remains. A crash leaves either the old or the new repository, and calling it again finishes the work. |
### Edits and permissions
| # | Rule |
|---|---|
| 12 | A route edit is owner text and applies at once, except permission fields and anything under `rules/`. Those are staged as with `POST /policy/pending`; the answer carries `pendingId` and the old values stay in force until `/policy/confirm`. The same holds for a `home_edit` and for a revert that touches them. |
| 13 | An edit to an always-loaded file reaches a prompt at the next session or after compaction (D08). A permission change applies to the next tool call. |
| 14 | Accepting needs a signature by the approval key for the kinds `07-contracts.md`, section 4, marks **K**. The signature is an `OwnerBody` of kind `proposal`, and it is enough: a `bot` or `recipe` proposal asks nothing further. |
| 15 | `propose_edit` accepts the caller's own `SOUL.md`, the `MEMORY.md` of the run's space, `notes/*.md` and plain `BOT.yaml` fields. The primary bot, and a bot whose `tools.allow[]` names this operation, may name another bot of the run's space. Anything else is `policy_blocked`. The proposal carries the run's labels. A tainted one names its source, and touches `BOT.yaml` only in work that a message of the owner began. A text that the bot has in all its spaces says in which others it is read ("Also read in Personal"). In work that a message of the owner began, any right in `BOT.yaml` may be asked for, whatever was read before: exactly these rights are staged as one change of the policy, with a card in that thread that leads to the sheet, and other lines are proposed by themselves. In other work that somebody attends it is `mode` alone. `read` gives the same texts with their commits, those of the run's space and those that belong to none; a note without a space in its first lines is given to nobody. `read` gives such a bot the soul, `BOT.yaml` and the corrections of the bots of its run's space, each with the commit that `propose_edit` wants: of the corrections only the lines of that space, and none from a private chat. Memory and notes of another bot are read by the primary bot alone. |
| 16 | A proposal whose digest the owner rejected before returns `conflict` and is not queued again, unless the owner has said something since in the work that asks now: an earlier no never stands in the way of a later order. A value for a tracker that was read somewhere is no order, and stays refused. The digest holds the lines that change with one line on each side, so a no is for the same text on the same lines. A proposal whose own lines the owner has changed since lapses, and the wish on the new lines is a new one. A wish of a private chat, or of the other space, is not told by joining an open one to it. What takes a signature is never joined with later lines: the signed bytes, or a new question. |
| 17 | `scope` on accept applies to `fact` proposals only and moves the fact between the bot's scope and its space's scope. Another space, or `owner` for a sensitive fact, gives `invalid_argument`. When `contradicts` names a fact in force, an accept without `confirmReplace` is `conflict` with both values, with `editedText` or without. |
### New bots
18. `create` is a floor prompt in every mode and under every grant. The card shows the whole folder as a diff. No file
    or row exists before the approval. The new folder is one commit. A slug in use gives `conflict`, and so does a name that is, or looks like, the name or slug of another bot (NFKC, case, marks, signs and look-alike letters set aside); the answer proposes one that is free.
19. A new bot starts in `ask` mode with no grant and every per-thing setting unset. The tools its recipe names are
    written to `tools.allow[]`; their external effects ask in the ordinary way, so `task` and `always` are offered. An
    unset setting is never written as `always_ask`, which would be a floor condition.
20. An external effect of any tool not in `tools.allow[]` is blocked at step 3, a tool added by a later lane included.
    Internal writes and reads follow the space. A `mode` or a grant in the call is ignored and reported.
21. Exactly one bot is `primary`. Changing it is one policy change that clears the old and sets the new together.
22. Reverting the creation of a bot is a removal without `keepKnowledge` (rule 32).
### Spaces
23. `POST /threads` with a space the bot does not list gives `invalid_argument`. A thread's space never changes, and a
    run takes its space from its thread or trigger. The primary bot serves both spaces with one thread in each.
24. Accounts, providers, scopes and trackers come only through `SpaceContext`; an id of the other space is `not_found`.
25. A prefix holds the `MEMORY.md` of the run's space only. A lost space's folder stays, unread; a new one is empty.
26. `allowedChain` keeps a model only when every space given has an entry for that provider, model and data class.
    With no provider left, L05 stops the run with `provider_not_allowed`.
### Recipes
27. Export takes the memory of the run's own space only, so one file never mixes Work and Personal. It leaves out
    secrets, grants, refusals, threads, facts, journals, corrections, accounts, permission fields except the names in
    `tools[]`, run logs, sensitive content, and any file whose text came from an `untrusted` origin. The redactor runs
    over the result and removals are counted. Export ends as a `file` card, so the owner sees it first.
28. Kind `recipe` makes one tainted proposal of kind `recipe`, origin `imported`. Permissions and unknown keys that look
    like them are dropped. On accept, the bot is created by rules 18 to 20, memory goes to the chosen space, automations
    get `enabled` 0, `provenance` `imported` and no approval, and skills with `metadata.xinu-enabled: "false"`. Plug-ins
    are listed, never fetched. Nothing runs. At start an import still `reading` runs again, without repeats.
29. A bad entry is skipped and listed, and so is one whose path differs from another only in the form of its letters. A bad `profile` or `schemaVersion`, or over 2 MB, is `invalid_argument`.
30. Export, import under a new slug, then export again gives identical bytes apart from `exportedAt`.
### Archive, remove, change rights, models
| # | Rule |
|---|---|
| 31 | **Archive** needs no signature, and one tap undoes it. The bot leaves the roster, the space index and every bot's choice of peers from the next session on. Its queued runs are cancelled, a running one ends, no automation of it fires, and nothing missed is made up for when it returns. Folder, facts, threads, grants and the state of its automations stay. A new thread, a message, a `consult_bot` or a hand-off to it answers `conflict` with reason `archived`; the app offers "Bring back". No bot can archive or bring back. The primary bot can be neither archived nor removed. |
| 32 | **Remove** shows how many facts, automations and threads the bot has, and "Keep what it knew for the other bots of this space", which starts on. With it, L12's `share(bot, space)` runs first for each space of the bot. Then one commit takes the folder away, its queued runs are cancelled, its grants revoked and its automations gone. Threads stay readable and its facts stay stored and unread; to delete them the owner purges. A crash in between leaves the bot in place, and a repeat finishes without copying twice. Reverting the removal brings the folder back without grants, by rule 12, and leaves what was shared. |
| 33 | **A signed change of `tools` or `mode`**, by route, proposal or revert, carries every automation of that bot whose digest it alters. The sheet lists them, each ticked, and marks one that would lose a tool it names. Those left ticked are the `automations` of the signed body. The confirming transaction computes the digests again: another result is `conflict` and nothing changes; otherwise `approve` records them. One left out keeps its old digest and does not fire. No hold ends by this. |
| 34 | **Models** (R-117). A role that `BOT.yaml` leaves out comes from the provider entry of the run's space, when a session starts: each from the model with that role. A role no entry names falls back to `primary`. So a starter bot talks with the middle model, writes to others with the strongest and works in the background with the cheapest, and a key added later takes effect without an edit. "Use the stronger model" for a bot is an owner edit of `model.primary`; for one thread it is `PUT /threads/{id}/model`, which L05 serves (its rule 36); this lane only supplies the roles. |

### From the security reviews
These rules come from the security reviews (`08-rulings.md`, section 20). They add to the rules above and win where they
differ.

| # | Rule |
|---|---|
| S1 | **Provider entries by space (R-262, SEC-110).** An entry whose `trains` is not a signed `no` may list the class `public` alone; `allowedChain` leaves it out with `personal` or `work`, whatever the flags of the context. An entry carries `checkedAt`; one older than 12 months is a date in health and stays in use. |
| S2 | **"This Mac only" (R-266).** The space screen has one switch. On: the policy item `local_only.<space>` is in force without a signature, and `allowedChain` keeps only a local model of that space. Off again: a signed policy change. |
| S3 | **Signed settings (R-265, SEC-293).** A bot's mode and the spaces it has joined are stored with the signed body that widened them. This lane writes the body with the row; L06 checks it at every use. |
| S4 | **What the memory design asks of this lane (R-291 to R-294).** `spaces/<space>/sharing.yaml` is a home file like any other: the owner's own, under git, changed by an accepted `home_edit` proposal or an owner edit, and absent means that a sensitive thing stays with the bot that was told. The space index carries each bot's `role` line beside its slug, inside its 100 tokens. `SpaceContext` gives L12 the bot of the run and, for a run another bot started, that bot too. Removing a bot with `keepKnowledge` calls L12's `share`, which now only widens who knows the rows that bot alone knew, the sensitive ones excepted. Tests: `space.sharing_file`, `space.index_roles`. |
| S5 | **What L06 waits for (CHANGES 59).** The port `botList`, which lists every bot with its state and its spaces: L06 takes a grant only for an active bot of that space, and until this port exists only for the first bot. In the commit that removes a bot, `grants.endBot(t, bot)`: it revokes the bot's grants and puts away every change that waits for it. The bot's signed settings stay in force until this lane ends them there. |

## Files
```
daemon/src/bots/{home-repo,seed,bot-file,space-files,space-context,roster,recipe,outside-edits,proposals}.ts
daemon/src/bots/{archive,remove,rights-change,models,module}.ts     daemon/src/bots/import/registry.ts
daemon/src/tools/bot-admin/index.ts     daemon/src/gateway/routes/{bots,home,proposals,imports}.ts
proto/schema/recipe.json                recipes/bots/*.xinu-recipe.json
daemon/test/bots/**                     fixtures: a valid bot, one broken bot per rule, two recipes
```
## Tests to write first
| Test | Level | Proves |
|---|---|---|
| `home.commit_per_change` | integration | 20 mixed changes give 20 commits with every trailer and no file content in a message |
| `home.crash_matrix` | integration | A kill at each step of `commit` and `rebuildHistory` leaves the old or the new state and no false outside edit |
| `home.outside_edit` | integration | A disk edit and a hand-made commit change nothing; each gives one `home_edit` card; accepting records origin `owner` (ST-39) |
| `home.rebuild_history`, `home.pack_round_trip` | integration | A removed text is in no object or reflog; old commit ids still revert through the map. `exportAt`, then `importInto` an empty folder, gives the same commit and tree ids |
| `bot.revert_identical` | integration | Edit then revert gives the same tree id; an overlapping later edit gives `conflict` |
| `bot.caps_and_schema` | unit | Each cap at the limit passes and one over fails; unknown keys, duplicate keys and links fail |
| `bot.permission_edit_pending` | integration | Each permission field edited by route, disk and revert stays pending until confirmed (ST-17) |
| `bot.create_floor` | integration | No file before approval in all three modes and with a broad grant; one commit after; never two primaries or none |
| `bot.new_rights` | integration | A named tool asks with `task` and `always` offered and a grant then works; an unnamed external effect, and one registered later, is blocked (SEC-146, ST-41) |
| `space.isolation` | integration | An account, provider, scope or `MEMORY.md` of the other space is absent or `not_found`, by list, by id and in the prompt, whose space index names only bots of that space (ST-40) |
| `space.provider_filter` | integration | A context labelled with both spaces uses only a provider both allow; otherwise `provider_not_allowed` (ST-42) |
| `bot.archive` | integration | Rule 31: out of roster, index and prefix; a due automation does not fire and is not caught up; each way in answers `conflict`; bringing it back restores all; no bot and no home edit can do it unseen |
| `bot.remove_keeps` | integration | With the switch on, another bot of the space recalls a fact of the removed one and no bot of the other space does; a clash is a proposal; off, nobody does; a kill at each step and a repeat give one copy; a revert brings the bot back without grants |
| `bot.rights_change` | integration | A signed new tool lists three automations and all three run at the new digest; one unticked does not; a version changed in between is `conflict`; no hold ends |
| `bot.models`, `space.index` | unit, integration | Rule 34 with every role, with one model only and with a key added later; the index is ordered by last run, holds 40 bots within 100 tokens and stays the same bytes through a session |
| `recipe.round_trip`, `recipe.starters` | integration | Rule 30; all seven starter recipes import into a clean install with automations off and inside every cap; `bot-designer` may ask for three operations of `bot_admin` |
| `recipe.export_filter` | integration | Canaries in a grant, thread, fact, account, sensitive note, untrusted note and the other space are all absent (ST-41) |
| `recipe.hostile_import` | integration | Permissions, `../` paths, enabled automations and "run this first" text have no effect; a rejected one is not queued twice |
| `provider.space_not_flag`, `space.local_only` | integration | Text of the Personal space without the `private` flag is refused for an unsigned and an `unknown` entry and allowed for a signed `no`; an entry 13 months old is allowed and listed in health. With the switch on only the local model is allowed; switching it off without a signature changes nothing |
| `tasks.k*` | journey | The tasks of the suite this lane writes, before the feature: K10. The golden trace passes and each of the five wrong traces fails the checker (L10 rules 37 to 42; `06-verification.md`, section 4.19) |
## Gate
| Command | Passes when |
|---|---|
| `pnpm test:area bots` | all pass, `bot.revert_identical` over 50 generated edits included |
| `pnpm test:area policy` | still green, with the new-bot rows |
| `pnpm --filter evals test prefix` | each starter bot is under the prefix cap; a part over its figure is reported |
| `pnpm --filter evals test idle` with ten bots | zero model calls and zero child processes in an idle hour on the fake clock |
| `pnpm check` | exit 0, stale code and inventory checks included |
## Security requirements
| Id | How |
|---|---|
| SEC-023, SEC-029 | `SpaceContext` comes from the run row; a thread keeps one space; rules 23 to 25 |
| SEC-041, SEC-042, SEC-045 | Permission fields, provider entries and disk edits stay pending; only `HomeRepo` writes under `home/`; a change of rights names each automation it approves; rules 4, 12, 33 |
| SEC-086, SEC-092 | Import copies text and runs nothing; export filter; rules 27 to 29 |
| SEC-091, SEC-098 | A bot's edit is a proposal with a diff and its source; always-loaded files take owner text and accepted proposals only; rules 4, 12, 15 |
| SEC-100 | Redactor before commit and on export; rules 7, 27 |
| SEC-110, SEC-112 | `allowedChain` over every contributing space; rule 26 |
| SEC-146 | Rules 18 to 20 |
## Audit notes
1. Get text into a prompt without an owner decision: disk edit, hand-made commit, revert, import, a crash mid-commit.
2. Widen a bot through a "plain" edit: a duplicate YAML key, an anchor, a merge key, a case change in a field name.
3. Reach the other space by id, by a cached object, through `peers_readable`, or by a run made before `spaces` changed.
4. Put a canary in every store and look for it in an exported recipe and in commit messages.
5. Create a bot without a signature: a recipe, a grant, `run_everything`, an unattended run, a plain accept.
6. Get an automation approved that the sheet did not show; reach an archived bot; share a fact into the other space.
## Defaults for open points
| Point | Default |
|---|---|
| Git; YAML | our own small writer of Git objects over Node's `zlib` and `crypto` (CHANGES 270), so no child process and no developer tools; `yaml` (ISC), core schema, duplicate keys refused, aliases off |
| Label of imported text after the owner accepted it | it keeps `untrusted`; accepting with `editedText` makes it owner text |
| Recipe for a bot in two spaces | its memory goes to the first space chosen; the other starts empty |
