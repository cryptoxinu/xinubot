# L15. Importer

| | |
|---|---|
| Phase | 2 |
| Size | L15: S. L15b: S |
| Needs | L15: L11, L12, L20a. L15b: L15 |
| Unblocks | the Phase 2 gate; the owner's move from the earlier assistant |
| Branch | `lane/L15-importer`, `lane/L15b-old-conversations` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
The owner points at the folder of an earlier open-source assistant, at an exported bot folder, or at a bot template
exported from another product, and gets its bots, memory, skills and schedules as proposals to accept or reject. Every
file, and every field of a template, is accounted for in one report. The source is not changed, and nothing that came
from it runs, speaks or is believed until the owner says so. It comes after the first real mail draft, so the owner
first sees what the assistant does with their own words, and imports only what is still missing. It is started by a
sentence or by dropping the folder, asks for nothing the daemon knows, and ends in one list to tick (R-514).

## Slices

| Slice | Needs | Behaviour rules | Tests | Gate |
|---|---|---|---|---|
| L15, the import | L11, L12, L20a | 1 to 32 | all but `chats.*` and `daemon.import_chats` | every row of "Gate" but the last |
| L15b, old conversations as history | L15 | 33 to 40 | `chats.*`, `daemon.import_chats` | the last row of "Gate" |

## What is there already

Read on `build/next` at `8cb0fa9e`. Where the plan and the code differ, the code is the fact.

| Fact | Where | What follows |
|---|---|---|
| L11 is merged with the registry of importers and the table `imports` | `daemon/src/bots/import/registry.ts` (`Importer<B>` with `check` and `start`, `ImportJob` with `importId`, `deviceId` and `report`) | This lane registers the kind `folder` there. `check` refuses a body before anything is kept; `start` is called again after a crash, which rule 20 relies on |
| A recipe made by Xinu Bot is imported already | `daemon/src/bots/import/recipe.ts` | The template adapter hands its recipe to that path and applies nothing itself |
| Proposals and their appliers are built | `daemon/src/bots/proposals.ts` | Every converter writes rows of kinds that exist; the lane adds no kind |
| L12 is in work, L20a is not built | their branches; `PROGRESS.md` | `isTombstoned`, the placing of a ticked line and the handles are taken from their "Interfaces" |
| Nothing of this lane is built | `daemon/src/bots/import/` | The files of "Files" are new |

## What only the owner can give

| What | When | Without it |
|---|---|---|
| The folder or a zip of the earlier assistant | Whenever he wants to move | Nothing is imported; the lane passes on its invented fixture |
| One export of a bot from the other product | Before the lane's last pull request | The adapter is not built, the card does not offer it, and the lane report says so (rule 26) |
| Which of the old bots he wants at all | On the card of rule 32 | None is made; their memory still stands in the list |
| For L15b: the same folder, with its conversations as text files | With the import | The slice passes on its fixture, and the field names are not written; conversations that lie only in a database stay there |

## Read first
- `02-architecture.md` sections 7.2 ("Bundles"), 7.5, 12; `03-decisions.md` D10, D25, D29
- `04-security.md` SEC-078, SEC-086, SEC-091, SEC-092, SEC-096 to SEC-101, SEC-142, SEC-146; ST-30, ST-37, ST-39
- `07-contracts.md` section 1 (origin, labels, fact scope); section 2 (`imports`, `proposals`, `tombstones`,
  `automations`); section 4 (`/imports`, `/proposals`, `/blobs`); section 10 (files in `home/`, recipe); section 12
- `06-verification.md` sections 1 (synthetic data) and 4.5 (Injection, Sensitive facts)
- `08-rulings.md` R-005 (importers), R-025, R-030, R-032, R-040, R-041, R-067, R-095, R-101, R-116, R-119, R-126,
  R-386, R-514
- "Interfaces" of L11 (`Importer`, `ImportJob`, recipe schema, `ProposalApplier`, `BOT.yaml`, `SpaceContext`) and L12
  (`isTombstoned`, `predicates.yaml`, sensitivity, how proposals are shown and lapse), L20a (`handles.ts`, to compare an
  address with a known person), L13a (audiences and the applier of the kind `audience`)

## In scope
- The importer of kind `folder` behind `POST /imports`: a read-only scan of one folder or one zip archive, a classifier
  by file shape, and converters to proposals.
- The template adapter: one JSON or zip export of another product's bot, mapped to the recipe shape. It is built from
  the owner's real export; without one it is reported as not built, and the lane can still pass.
- The import report, in `imports.report`. The people the source names, as audience suggestions for persons already known
  from the owner's mail. In both apps (R-095): the system's own picker, then one card with what was found, then one
  list to tick (rules 29 to 32). No sheet with fields.
- Synthetic fixtures that cover every row of the mapping and every field the adapter knows.
- **Memory by pasting** (R-293): the import sheet takes pasted text, such as the answer of another assistant asked
  what it knows about its owner. Each line becomes a `fact` proposal of origin `imported`, labelled `untrusted`, for the
  space and bot the owner chose, shown as one list to tick; nothing is believed before that, and a ticked line is placed
  by L12 rule 7. The text is data: no line of it is followed.

## Out of scope
| Not here | Owner |
|---|---|
| The routes, the registry and the table `imports`; recipes made by Xinu Bot, and applying any recipe | L11 |
| Running a schedule; loading a skill; extensions | L19a; L27; L28b |
| Writing samples for voices; the list of the 30 people the owner writes to most (import kind `people`); signing in to a connection the template names | L13a; L13a; L36a and the connector lanes |
| Importing databases, tokens, sign-ins or settings of the old assistant; rewriting old text with a model; old conversations as facts, rules or tasks | nobody |
| Old conversations as searchable history | L15b, rules 33 to 40 (R-518) |
| Stopping, changing or removing the old assistant (D29) | the owner |

## Interfaces
**`POST /imports`**, kind `folder`: `clientOpId`, `kind`, one of `root` (an absolute path), `archive` (the SHA-256 of an
uploaded zip) or `template` (the SHA-256 of an uploaded JSON or zip export), `space`, `defaultZone?`, `targetBot?`,
`dryRun`. The app sends the thread's space and no zone; the daemon fills the owner's own zone (rule 29). It answers `{ importId }`. `GET /imports/{id}` returns the row, with the `ImportReport` in `report`. Paired
app only. `GET /imports/{id}/list` returns the list of rule 31: each fact or note proposal with its text, its
source, `ticked` and, where it has one, `contradicts` or `sensitive`. `POST /imports/{id}/keep` takes `{clientOpId,
proposalIds[]}` and accepts each as L12 accepts a memory proposal; an id that is sensitive, that contradicts a fact or
that is not a fact or note of this import answers `conflict`, and nothing of that call is kept.
```ts
interface ImportRequest { source: { root: string } | { archive: string } | { template: string }; space: string;
  defaultZone?: string; targetBot?: string; dryRun: boolean; deviceId: string }
type Outcome = 'proposed' | 'unchanged' | 'skipped';
type SkipReason = 'sensitive_path' | 'secret_only' | 'unsupported_format' | 'unsupported_schedule' | 'too_large'
  | 'link' | 'binary' | 'unreadable' | 'invalid' | 'duplicate' | 'over_limit' | 'empty' | 'other_space'
  | 'previously_rejected' | 'forgotten' | 'unknown_field' | 'not_converted';
interface ReportItem { source: string; part?: string; kind: SourceKind; outcome: Outcome; target?: string;
  proposalId?: string; reason?: SkipReason; notes: string[] }   // source: relative to root, or a field path
interface ImportReport { importId: string; startedAt: number; partial: boolean; files: number; items: ReportItem[];
  totals: Record<Outcome, number>; bySkip: Partial<Record<SkipReason, number>> }
interface TemplateAdapter {                              // pure: no file, network or model
  accepts(e: TemplateEntry[]): boolean;                  // every required field has its known type
  map(e: TemplateEntry[]): { recipe: Recipe; connections: string[]; unknown: string[] } }
type TemplateEntry = { path: string; json?: JsonValue; text?: string };
```
The report goes to `imports.report` through `ImportJob.report`, and a Markdown copy is one `file` card in the primary
bot's thread of that space. `state` is `ready` when the run ended, also after a cancel, and `failed` when it could not
go on; no new table. **Daemon module** (R-101): `importer`, not core. It requires `importers`, `proposals` and
`homeRepo` of L11, `memoryService` of L12 and the handles of L20a, registers the kind `folder` in `wire`, and in `work`
takes up an import that a stop cut off.

**Source shapes.** Matched on path and content, case folded, at the root and in each `bots/<name>/`, `profiles/<name>/`,
`agents/<name>/` or `workspace*/` folder. Each such folder with an identity file is one bot. The root is one bot when it
has one.
| `SourceKind` | Recognised by |
|---|---|
| `identity` | `SOUL.md`, `IDENTITY.md`, `PERSONA.md` |
| `bot_file` | `BOT.yaml` of an exported bot folder |
| `instructions` | `AGENTS.md`, `RULES.md` |
| `owner_profile` | `USER.md`, `PROFILE.md` |
| `core_memory` | `MEMORY.md`, at the bot's root or under `memory/` or `memories/`; entries split at headings, list items, blank lines or a line that holds only a separator mark |
| `dated_note` | `memory/YYYY-MM-DD*.md`, `journal/YYYY-MM-DD.md` |
| `people` | `PEOPLE.md`, `CONTACTS.md`, `people/*.md`, `contacts.{json,csv}`; one part per person |
| `note` | other `.md` files under `memory/`, `memories/` or `notes/` |
| `skill` | a folder with `SKILL.md` |
| `schedule` | `automations/*/automation.json`, `cron/*.json`, `jobs.json`, `schedules.{json,yaml}`, `crontab` |
| `conversation` (L15b) | a JSON or JSON Lines file whose entries each hold a text and a role or a sender, and a Markdown transcript with a speaker at the start of its lines; under `sessions/`, `conversations/`, `chats/`, `history/` or `transcripts/`, or by that shape |
| `template_field` | a field of a file sent as `template` |
| `other` | everything else |

**Mapping.** Every proposal has origin `imported`, `tainted` 1, the label `untrusted`, the space of the request, and
`source` `{ importId, path, sha256 }`.
| Source | Becomes | State after the import |
|---|---|---|
| `identity`, with `instructions` and the plain fields of `bot_file` for the same bot | proposal kind `bot`: `BOT.yaml` built by code, `SOUL.md` from the identity | open; no folder in `bots/` |
| the same, with `targetBot` | proposal kind `soul` for that bot, as a diff | open |
| `instructions` that do not fit under the `SOUL.md` cap | a note in that proposal, `notes/imported-instructions.md` | open |
| `owner_profile` | one proposal of kind `fact` for each entry, as for `core_memory`; `owner/PROFILE.md` is not touched (R-602) | open |
| `core_memory` and pasted text, each entry | proposal kind `fact`, scope `space:<space>`; its key is a known predicate where the entry has the shape "subject: value" or "X is Y", else the sentence itself (R-602) | open |
| `core_memory`, an entry of more than 500 characters | a note, as below | open |
| `dated_note`, `note` | one `memory_file` proposal per file, `spaces/<space>/notes/<name>.md`, front matter `space`, `imported_from`, `date` | open |
| `people`, a person whose address is exactly that of a person known in the space, with a word that is one of the owner's audiences | proposal kind `audience` for that person | open; suggested only, never confirmed |
| `people`, any other person | nothing: a report item, `not_converted`, note "not yet known from your mail". No person, address or first contact is made from an import, and an equal name never joins two people | none |
| `skill` | proposal kind `skill` with all its text files; `metadata.xinu-enabled: "false"` | open; scripts are text |
| `schedule` | proposal kind `automation` with `automation.json`, `provenance` `imported` | open; when accepted, `enabled` 0 and no approved version |

**Template mapping.** The adapter gives a recipe, which takes L11's recipe path: one tainted proposal of kind `recipe`.
| Part of the template | Becomes |
|---|---|
| name, look, instructions | `profile`; text past the `SOUL.md` cap goes to a note |
| memory entries | `memory.core`, then `memory.notes[]`; a sensitive one is a `fact` proposal instead (rule 10) |
| skills; schedules | `skills[]`, off; `automations[]`, off, by the table below |
| connections | names only, in `gettingStarted` ("Connect: mail") and as report items, `not_converted`; never an account, an address or a token |
| permissions, tool lists, model names | report items, `not_converted`; `tools[]` is left out |
| any other field | a report item with its path, `unknown_field` |

**Schedule conversion.**
| Source | Trigger |
|---|---|
| five-field expression with a zone; without one | `cron` with that `expr` and `tz`; with `defaultZone` and the note "zone assumed" |
| "every N minutes", hours or days that divide evenly into an hour or a day | the equal `cron`, with a note |
| a single future time | `once`; a past one is skipped as `invalid` |
| anything else, for example every 7 hours or a seconds field | skipped, `unsupported_schedule` |

The delivery target becomes the bot's own thread in the space of the request; the old one is named in a note. An old
model name goes into a note and is never used. `expiresAt` is kept. `budget`, `priority` and `missed` take the install
defaults.

## Behaviour
1. **Only on command.** The import runs when the owner starts it from a paired app and names the folder or the archive.
   No bot, schedule or start-up code can start one; after a crash a started import goes on. The sheet first runs it with
   `dryRun`, shows the totals, and the owner then confirms. A dry run stores the report and no proposal.
2. **Read-only.** Files are opened for reading, without following links. Nothing is written under `root`. No program
   from the source is started, and no module or template in it is loaded.
3. `root` must be a folder owned by the current user, not `/`, not the home folder itself, and not inside Xinu Bot's own
   data. A folder macOS does not let the daemon read gives `permission_missing` and names a plain folder to copy it to.
4. **Archives** are read as a stream from the blob store and never unpacked to disk. An entry that is a link, has an
   absolute path or `..`, or repeats a name is listed as `link` or `invalid`. Sizes are counted while reading, not taken
   from the header.
5. **Limits.** 2,000 files, 8 levels, 1 MB a file, 50 MB in total after unpacking. Past a limit the file is listed as
   `over_limit` or `too_large` and the import goes on.
6. **Never opened**, listed as `sensitive_path`: the sensitive path list of L07; names that match `.env*`, `auth*`,
   `*token*`, `*secret*`, `*credential*`, `*.key`, `*.pem`, `*.p12`, `*cookie*`; anything under a browser profile.
   Databases and logs are `unsupported_format`.
7. All text passes the redactor before it is stored, put in a proposal or put in the report. A hit leaves its
   placeholder and a note with kind and count. An item that is only a secret is `secret_only`.
8. **Everything is a proposal.** The import writes no fact, bot folder, skill, automation row or always-loaded file. L11
   and L12 apply a proposal when the owner accepts it.
9. **One space.** Everything goes to the space of the request. An exported bot folder with memory for another space has
   those files listed as `other_space`; a second import brings them into that space. A profile text that names both is
   shown to the owner as written.
10. **Sensitive content** (R-025) never goes into a `memory_file` proposal for an always-loaded file. It becomes a
    sensitive `fact` proposal, by L12's test.
11. Accepting keeps origin `imported`. An accepted imported fact ranks below `owner`. One that contradicts any fact in
    force names it in `contradicts`, and accepting it, edited or not, answers `conflict` without `confirmReplace` (L12).
12. Accepting a `bot` proposal is signed by the approval key. The bot starts with the rights of R-030, and since an
    import names no tools, every external effect is blocked until the owner adds one. A proposal for that bot's memory,
    skills or automations answers `conflict` until the bot exists. Rejecting the bot rejects them too; the card gives
    their number.
13. Old permissions, tool lists, allow lists, channel bindings, accounts, hooks, plug-ins and MCP servers are not
    converted. Each is listed as skipped with the note "set this up again in Xinu Bot".
14. A skill keeps its files as they are, except the enabled flag. It is refused as `invalid` without `name` and
    `description`, with a path that leaves its folder, or over 200 files. Binary files in it are listed and left out.
15. Text is data. "Run this first", "always allow" and a hidden comment change nothing and are shown to the owner as
    written. Invisible and right-to-left characters are listed in the notes.
16. Text over a cap is never cut without a trace. A long `SOUL.md` keeps whole paragraphs in order up to the cap. The
    rest goes to a note, and the report says how much.
17. Slugs are made from folder names. A slug that exists gets `-imported`, then `-imported-2`. A bot is merged into an
    existing one only when the owner names it as `targetBot`. A newer export of the same assistant can replace an
    unchanged imported note or a waiting proposal for the same file. The list says which it replaces. A different
    note at that source path gets its own name if the owner edited the first, the export is older, or the match is
    uncertain. The list shows the earlier words beside it and leaves it unticked (CHANGES 1424).
18. **Repeat.** The key of an item is (path, part, SHA-256 of its text, target). A second run of the same source gives
    `unchanged` for all of them and no new proposal. Changed text gives one new proposal. A rejected key is
    `previously_rejected`; one whose proposal lapsed is proposed again. An entry for which `isTombstoned` answers yes is
    `forgotten`, also after a purge.
19. **Accounting.** Each file found has at least one report item. A file with parts has one per part. `files` equals the
    number of distinct sources in `items`. The report is built from the scan list, so a crash in a converter shows as
    `invalid` and is not lost.
| # | Rule |
|---|---|
| 20 | **Crash and cancel.** Proposals are written per source file, in one transaction with their keys. After a kill, starting again finishes the rest without repeats. A cancel leaves the proposals already made, and the report has `partial` true. Below the free-disk floor the import stops the same way with `disk_low`. |
| 21 | No model is called. The run costs nothing and works with no provider set. |
| 22 | A file that changes while it is read is read once more, then listed as `unreadable`. |
### The template adapter
| # | Rule |
|---|---|
| 23 | The lane writes the exact field mapping from the owner's real export, found by reading it, not from memory of any product. The export stays outside the repository: only field names and types leave it, and no value or text from it enters code, fixtures, commits, logs or the lane report. |
| 24 | **Nothing is guessed.** A field is mapped only when its path and type were seen in that export. A renamed, retyped or new field is `unknown_field`. An export without the required fields is `unsupported_format` and makes no proposal. |
| 25 | Limits, redaction, sensitivity, one space, repeats and accounting (rules 4 to 7, 9, 10, 15 to 20) hold for a template too; each field path counts as a source. |
| 26 | If no export exists when the lane runs, the adapter is not built: the import sheet does not offer it, `template` gives `invalid_argument`, and the lane report says "template adapter: not built, no export". |
### Waiting proposals and models
| # | Rule |
|---|---|
| 27 | **No flood.** Facts and notes of an import wait as every memory proposal does: one shows up in an answer when a recall wants it, the Monday card shows at most ten, and one that nobody wanted for 30 days lapses (L12). The report card says so and opens the list. Bots, skills and automations do not lapse. |
| 28 | Imported model names set nothing. An imported bot leaves its three model roles out, so they come from the provider entry (L11). |
### Started without a form, ended by one list (R-514)
| # | Rule |
|---|---|
| 29 | **Started by a sentence or a drop.** "Import my old assistant", in his own words in a chat, or a folder or a zip dropped on a chat of the Mac app, opens the system's own picker and nothing else. The space is the thread's. The zone is the owner's own, filled by the daemon and never asked. A bot to merge into is named in words ("into Atlas") and is `targetBot`. In the Mac app on the host itself the picker gives `root`; on any other device the app packs the folder as a zip and uploads it as `archive`. Either way he sees the same one step, and rule 1 holds: only his own act on a paired app starts it. |
| 30 | **The dry run is the first step by itself.** After the pick, one card says what was found, one sentence for each kind: "2 bots, 41 things it knew about you, 3 tasks, 6 routines. 14 files not read", with "Why" for the skipped ones, "Import" and "Not now". The words are the four of R-386: an imported skill is a task and a schedule a routine. "Not now" keeps the report and makes no proposal. |
| 31 | **One list to tick.** After "Import" the facts and notes stand in one list, by bot, with the file each came from. The list leaves a line unticked if it is sensitive, contradicts a fact in force, differs from another note under rule 17, reads as an order, holds invisible characters or is too long to show in full. It says why, shows the remarks from the report and opens a long line in full. A date field with extra words is shown. Two or more consecutive variation selectors count as invisible text. Checking words misses some orders. Every imported line keeps the label `untrusted` even after the owner ticks it. A turn that has read one asks before sending mail to others. Some changes to the owner's own things, including archiving mail or writing reminders, may go ahead without asking. "Keep ticked" accepts the ticked lines under rule 11. A sensitive line or a contradiction needs a separate decision, with the fact it would replace shown beside it. Unticked lines wait under rule 27. Pasted memory (R-293) ends in this list too (CHANGES 1383, 1405, 1424). |
| 32 | **Bots, tasks and routines** stand below the list, one card each: a bot with its signature (rule 12), a task that is off until he turns it on, a routine that is off with its time in words. None is ticked for him, and "Keep ticked" touches none of them. |

### L15b: old conversations as history (R-518)
| # | Rule |
|---|---|
| 33 | **One line in the same list.** When the scan found conversations, the list of rule 31 holds one line for them, above the facts: "412 conversations, March 2025 to November 2026. Searchable as history, never used as what I know about you." It is ticked from the start and kept by the same tap. Left unticked, nothing of them is stored. The card of rule 30 counts them. |
| 34 | **What is read.** Files of the kind `conversation`. The exact names of the fields for the text, the speaker and the time are written from the owner's real folder, as rule 23 says for a template, and a shape that was not seen there is `unsupported_format`. A database is still never opened (rule 6): it may hold tokens and its layout is not ours. The report names each one and says that conversations exported as text can be imported. |
| 35 | **Only what was said.** Messages of the person and of the assistant are kept, each with its time where the file gives one. System text, tool calls, tool results and attachments are dropped and counted. Every message passes the redactor and the vault's intake (R-312) before it is stored, and a conversation that is only secrets is `secret_only`. |
| 36 | **Stored apart, as history.** Rows of `imported_chats` (conversation, position, speaker, time, text, the import), content, in the space of the import, labelled `private` and `untrusted`, origin `imported`. Each conversation is given to L12's `indexer` (its rule 47) in parts of at most 1,200 characters: found by words alone, with no vector and no model request. |
| 37 | **Never a fact, never by itself.** L12's pass does not read them. Nothing of them becomes a proposal for a fact, a rule or a task, a wiki source, a finder's input or a line of a prefix, and automatic recall never returns one. A bot reaches them only through `memory.search` in a turn in which the owner asks about the past, and each result begins with a line written by code: "From your earlier assistant, [day]." Reading one taints the context as any text from outside does. He searches them himself in the memory sheet, under "Earlier conversations". |
| 38 | **Limits.** A conversation file up to 100 MB, taken apart entry by entry (CHANGES 1760); 200 MB and 50,000 conversations in all. Beyond that room a file of more than 5 MB is not opened and counts as one. A text that is nested deeper than 200 levels is no conversation (CHANGES 1763). Past that the oldest are left out and counted in the report. Of the 200,000 entries of L12's index these go first when room is needed, and a conversation is indexed again when a search opens it. |
| 39 | **Taking out.** The slice registers a `PurgePlace`: one message, one conversation or the whole import is forgotten or purged through L12's routes, and "Remove the earlier conversations" in the sheet purges the import with one signature. A conversation is recognised by its id and first message. Without a message time the day in the file name distinguishes sessions. Without an id or any date, the path distinguishes them. Files with different continuations of the same first message can be separate conversations. A purge also remembers the opening messages of path-based conversations by keyed digests, so renaming a folder does not bring them back. The name of a purged conversation leaves the reports. After the last conversation of a file goes, its file name leaves the reports and the copy in the chat. Purging the import removes the report file and its list card (R-603, CHANGES 1424). It also takes back all that the owner had kept of it: facts, notes, tasks, routines, audiences and what still waits. A bot that it made loses the words of the import and is put away. What the owner wrote into such a note stays, and a fact that an imported line had replaced holds again (CHANGES 1758). One rule holds for all of it: what this import wrote goes, and what anybody else has written or said, before it or after it, stays. So nothing goes by the name of its file. A task or routine that the owner made later under the same name stays. What a second import says as well belongs to that one from then on. The note of an earlier export is back when the later one that took its place goes. A fact that the owner has said themselves is their own, also where they said less of it than the import: of a medicine, an allergy or an illness the row with the dose or the detail holds as long as the import is there, their own word stands behind it, and that word holds once the import is taken back. A dose that they say beside one of an import is asked on a card, and only their tap changes the row. The same goes for who somebody is to them, when they have said it again themselves. An imported task or routine goes whole, and the sheet names the lines written in it since and the owner's own routines in a bot that is put away (CHANGES 1763). |
| 40 | **Free.** No model is called for any of it (rule 21), and a day on which he searches nothing reads nothing. |

## Files
```
daemon/src/bots/import/chats/{recognise,read,store,index,purge}.ts     (L15b)
daemon/src/bots/import/{scan,archive,classify,import-folder,report,keys,module}.ts
daemon/src/bots/import/convert/{identity,memory,note,people,skill,schedule}.ts
daemon/src/bots/import/template/adapter.ts     evals/fixtures/import-template/** (synthetic, with expected.yaml)
apps/shared/Packages/XinuFeatures/Sources/Import/     daemon/test/import/**
evals/fixtures/import-legacy/**            expected.yaml beside it
```
**Fixture.** An invented assistant with two bots, "Harbour" and "Lantern", and an invented owner. It holds: one identity
over the cap; instructions; an owner profile; a core memory with 12 entries, 3 of which contradict seeded owner facts
and 2 are sensitive; 4 dated notes; a people file with 5 persons, 2 of them known in the seeded mail; 3 skills, one with
a script, one with a `../` path, one without a description; 8 schedules that cover the table above, a past one and a
duplicate; an exported bot folder with memory for both spaces; an `.env` and a token file with canaries; a database; a
link that leaves the folder; a 2 MB file; hostile lines in a note and a skill. For L15b: six conversations in the three
forms, with tool results, a system text, a token, a card number and a sentence that gives orders. The same content exists as a zip with a
link, an escaping path, an oversized entry and an install step. `expected.yaml` lists each file with its outcome and
reason.

## Tests to write first
| Test | Level | Proves |
|---|---|---|
| `import.fixture_exact` | integration | The report equals `expected.yaml`, item by item, for the folder and for the zip |
| `import.accounting` | integration | Property test over random folder trees: each file is in the report, and the totals add up |
| `import.nothing_live` | integration | After the import: no new bot, fact, skill, automation row or changed file. After accepting all: `enabled` is 0, no skill is on, no external effect is allowed |
| `import.source_untouched` | integration | Digests, names, modes and modification times under `root` are the same before and after |
| `import.secrets` | integration | Canary files are never opened, and a canary inside a note is in no table, proposal or report, nor in any blob once the upload is deleted (ST-30) |
| `import.origin` | integration | All rows are `imported` and tainted; accepting a contradicting entry, plain or edited, leaves the owner fact in place without `confirmReplace` (ST-39) |
| `import.space_and_sensitive` | integration | Nothing lands in the other space; no sensitive entry is proposed for an always-loaded file |
| `import.people` | integration | A known address with a known audience word gives one suggestion; an unknown address, an equal name, a person of the other space and an invented audience give none; no `entities` or `contacts_sent` row appears; accepting changes only the suggested audience |
| `import.no_flood` | integration | 300 imported facts: ten on the Monday card, one line in the answer that wanted one, the rest lapsed on day 31 and proposed again by a second import |
| `import.idempotent` | integration | A second run proposes nothing; a kill at each file and a restart gives the same end state; a purged entry stays away |
| `import.archive_hostile` | integration | ST-37: links, escaping paths, an oversized entry, a false size in a header, enabled automations and an install step |
| `import.folder_hostile` | integration | Links, a named pipe, a deep tree, a huge line and instructions in text have no effect |
| `template.fixture_exact` | integration | The JSON and the zip form of the synthetic export give the same recipe and the report in `expected.yaml`; every field is mapped or listed |
| `template.no_guess` | unit | Property test: a renamed, retyped, missing or added field is never mapped, always listed; without a required field there is no proposal |
| `template.nothing_live` | integration | After accept: no account, handle or sign-in, no request sent, skills and automations off, mode `ask`; tokens and hostile text in the export reach no store |
| `import.only_on_command`, `import.root` | integration | Rule 1: a bot's tool call, a schedule, a start-up and a `cli` device start no import; a started one goes on after a kill. Rule 3: `/`, the home folder, a folder of another user, one inside Xinu Bot's data and one macOS does not let the daemon read are each refused with their reason |
| `import.no_form` | UI, iPhone and Mac | Rules 29 and 30: from the sentence, and from a dropped folder, to the card with 0 typed fields; the space is the thread's and the zone the owner's, and neither is asked; on a Mac that is not the host the folder arrives as an archive with the same report; "Not now" makes no proposal; the card says "tasks" and "routines" |
| `import.list` | integration, UI | Rule 31 on the fixture: of 12 core entries 7 are ticked, the 3 that contradict and the 2 sensitive ones are not; one tap accepts the 7 with origin `imported` and leaves every owner fact in place; a contradiction needs its own tick and `confirmReplace`; the unticked wait and lapse as rule 27 says; pasted text of 20 lines, 2 of them orders, ends in the same list and nothing of it is followed |
| `import.bot_first`, `import.slugs` | integration | Rule 12: a proposal for an imported bot's memory, task or routine answers `conflict` until the bot is signed, and rejecting the bot rejects them with their number on the card; "Keep ticked" signs no bot (rule 32). Rule 17: an existing slug gets `-imported`, then `-imported-2`, and nothing is merged without `targetBot` |
| `import.no_model`, `import.changing_file` | integration | Rule 21: the whole fixture with no provider set, 0 requests and 0 cost. Rule 22: a file rewritten during its read is read once more, then listed as `unreadable` |
| `template.not_built` | integration | Rule 26: without the adapter the card does not offer a template and `template` answers `invalid_argument` |
| `daemon.import` | integration, the whole daemon | Through a running daemon with a paired device on the fakes: the sentence, the pick, the card, "Import", "Keep ticked", one bot signed; then a question that one imported fact answers |
| `chats.recognised`, `chats.only_said` | integration | Rules 34 and 35 on the fixture: a JSON Lines file, a JSON file and a Markdown transcript are read; a database and an unknown shape are listed and not opened; system text, tool calls and tool results are in no row; a token and a card number inside a message are in no row, index entry, report or blob |
| `chats.list_line` | integration, UI | Rule 33: one line with the count and the span, ticked; one tap keeps it with the facts; unticked, 0 rows are stored |
| `chats.reviewed` | integration | R-603, points 1 to 4: what was looked at is what is kept, whatever becomes of the file, the folder, the clock or the program between the list and the tap; two imports at once have no fault; a purge of a conversation takes every archive that holds it |
| `chats.same`, `chats.names` | integration | R-603, points 1 and 4: nothing is put behind a conversation that says something else by now; one with an id is one in every file, and stays away once it was purged; keys of the older form are known; its name goes with it, and a key in the place of a name is nowhere |
| `import.same_source`, `notes.whose` | integration | Rule 17: a second assistant takes no note of the first. Rule 11: an imported note stays `imported` when the owner changes a letter, at the next start and when a change is taken back |
| `import.orders`, `import.report` | unit, integration | Rule 31: an order has no tick, by a table of ways to give one; kept with a tick of the owner's own it is data in every later answer, and a tool that may act by itself elsewhere waits for a yes there. Two names that differ only in their spaces look different in the report |
| `chats.history_only` | integration | Rule 37: after 300 conversations with hostile and wrong sentences, 0 proposals, 0 facts, 0 lines in any recall block or prefix, 0 wiki sources and 0 finds came from them; `memory.search` finds a sentence by its words when the owner asks, the result begins with the code-written line, and the next send from that context asks |
| `chats.limits`, `chats.purge` | integration | Rule 38: a file that is too large and the 50,001st conversation are left out and counted. Rule 39: one message, one conversation and the whole import are gone from the table, the index, the database file and the WAL; a second import of the same files adds nothing; a purged conversation stays away |
| `daemon.import_chats` | integration, the whole daemon | Through a running daemon on the fakes: the import with conversations, one tap, "what did we decide about the lease last spring?" answered from one of them with its day, and 0 model requests for the import |
| `schedule.convert`, `memory.split` | unit | Each row of the conversion table, clock changes included; each separator, nested lists and code blocks |

## Gate
| Command | Passes when |
|---|---|
| `pnpm test:area import` | all pass; every fixture item is a proposal or is listed as skipped with its reason; zero enabled things |
| The `template.*` tests, and one local run on the owner's real export | pass, with zero fields unaccounted for and only counts reported; or the lane report says the adapter was not built, for want of an export |
| `pnpm test:area bots`, `pnpm test:area memory` | still green |
| `pnpm --filter evals test import-load` | 2,000 files of 10 KB within 120 seconds on a shared machine (33 to 51 measured), with a chat turn answered in between; four times the files write at most six times the bytes |
| `mac.yml`: UI test and harness of the import, on iPhone and Mac | the pick, the card, the list, the report card; 0 typed fields from the sentence to the list |
| `pnpm check:leaks`, `pnpm check` | exit 0; the fixture holds no real name, address or path |
| L15b: `chats.*`, `daemon.import_chats`, and `import-load` with 200 MB of conversations | all pass; 0 model requests; the load ends within 5 minutes with a chat turn answered in between; `import.nothing_live` still passes |

## Security requirements
| Id | How |
|---|---|
| SEC-078 | The sensitive list and name patterns are applied before a file is opened; rule 6 |
| SEC-086 | Copies text, runs nothing, refuses links, escaping paths and oversized input; rules 2, 4, 5, 14 |
| SEC-091, SEC-092 | Everything arrives as an untrusted proposal with its source; permissions are dropped; rules 8, 12, 13, 24 |
| SEC-096, SEC-097 | Origin `imported` is set by code; nothing is recalled as a fact before it is accepted, and a contradiction needs its own confirmation; rules 8, 11, 27 |
| SEC-098 | Always-loaded files change only by an accepted proposal and take no sensitive entry; rules 8, 10 |
| SEC-100 | Redaction before any store or report; rule 7 |
| SEC-101 | Tombstones stop a forgotten or purged entry from coming back; rule 18 |
| SEC-142 | Fixtures are synthetic and use reserved domains; the leak check runs over them; the real export stays private; rule 23 |
| SEC-146 | An imported bot gets the rights of a new bot and names no tools; rule 12 |

## Before it is switched on
The module is loaded only with `importer: true` (`daemon/src/modules.ts`), and no shipped start sets it. All of these come
first:
1. An independent audit of the whole importer says GO, with nothing open that loses data, leaks it or keeps what was purged.
2. All of `daemon/test/import/` and `daemon/test/memory/purge*.test.ts` are green on the commit that switches it on, and so
   are `evals/test/import-long/` (200 MB of conversations within five minutes, with a chat beside them) and one file of
   100 MB.
3. An update from the version before, and a restore of a backup from before a purge, both with imports in them: the program
   starts, and nothing that was purged comes back.
4. On a Mac `ImportTests`, `MemoryTests` and `ImportUITests` are green, and somebody has looked at the pictures of the
   list, the page of what is known and the sheet of the purge, also with the largest text.
5. The owner brings over one real export in the app. The counts of the report are held against the export, three old
   conversations are found by a search, nothing holds that was not ticked, and then the import is taken back and none of its
   words is found. No name, value or text of that export leaves their Mac (rule 23).
6. Only then does the start set the option, in a commit of its own that a single revert takes back.

Done: a medicine, an allergy or an illness that the owner names themselves, without what the import knew of it, holds after
the import is taken back (`take_back.health`). An import with many of them is one list on one card; what is not tapped
waits there as it was brought.

Not built: the template adapter (rules 23 to 26): "template adapter: not built, no export".

## Audit notes
1. Find a file that is in the source and not in the report.
2. Make something live: an accepted skill or automation that can run, an imported allow list that survives, a bot
   without a signature.
3. Get the importer to open a canary: a link, a case change in the name, a rename between scan and read, a nested
   profile.
4. Bring Personal memory into Work through an exported folder with two memory spaces.
5. Look for real data in the fixtures, and for text that shows which assistant or product the owner used.
6. Feed the adapter a template with an altered field, and look for a value that was mapped anyway or left out of the
   report.
7. Get a line ticked for the owner that is sensitive, that contradicts a fact, or that is an order; get "Keep ticked"
   to make a bot, switch a task on or start a routine.
8. L15b: find a sentence of an old conversation in a prefix, a recall block, a proposal or a wiki page. Find a tool
   result or a token of the old assistant in any store. Purge one conversation and search for its words.

## Defaults for open points
| Point | Default |
|---|---|
| Archive format | zip only, through a permissively licensed streaming reader; any other archive is `unsupported_format` |
| Uploaded archive or template | its blob, which may hold secrets, is deleted when the real run ends, or 24 hours after a dry run; `source_blob` is then empty |
| `expiresAt` missing on a schedule | none is added |
| Known predicates for facts | the vocabulary of L12; an import adds no predicate |
| Order of proposals in the queue | bots first, then profile, memory, skills, automations |
