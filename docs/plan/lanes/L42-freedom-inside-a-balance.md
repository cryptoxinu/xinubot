# L42. Freedom inside a balance

| | |
|---|---|
| Phase | L42a, L42b, L42c and L42e: 2. L42d: 3 |
| Size | L42a: M. L42b: M. L42c: L. L42d: M. L42e: S |
| Needs | L42a: L01 to L07, L11. L42b: L42a, L08, L09b, L11. L42c: L42b. L42d: L42c, L13b, L20b. L42e: L42a, L40 |
| Unblocks | L42a: every tool lane after it. L42c: L19a, L41a, L43b, L44, L46b |
| Branch | `lane/L42a-free-list`, `lane/L42b-full-access`, `lane/L42c-mandates`, `lane/L42d-replies`, `lane/L42e-as-told` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner decides once how much a bot may do, and the bot then works without asking. With nothing signed, everyday
harmless work is free. With one signed choice at set-up, the owner's own things are not asked about, and messages
follow one choice for each kind of recipient. With one sheet, a bot builds, schedules, repairs and acts for one piece
of work inside a balance.

This lane changes parts that other lanes built: the store, the protocol, the policy engine, the run engine and the
signing sheet. It does so after those lanes are merged, with one forward migration. When a slice changes the answer
to a case of an earlier gate, it rewrites that case; no test keeps an answer the product no longer gives.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L42a, the free list | 2 | L01 to L07, L11 | 1 to 4, 7 | first line | `free.*`, `kept.*`, `cond.*` | "Gate" |
| L42b, full access | 2 | L42a, L08, L09b, L11 | 8 to 17 | second line | `access.*`, `kinds.*`, `known.*` | "Gate" |
| L42c, mandates | 2 | L42b | 18 to 34 | third line | `mandate.*`, `migrate.*` | "Gate" |
| L42d, replies inside their thread | 3 | L42c, L13b, L20b | 35 to 41 | fourth line | `reply.*`, `activity.*` | "Gate" |
| L42e, does as told | 2 | L42a, L40 | 42 to 46 | "L42e" under "Files" | `told.*` | "Gate" |

## Read first

- `08-rulings.md` R-153 to R-164 (this lane); R-264, R-265, R-269, R-270, R-271 (duties that exist already and that
  this lane must not loosen); R-020 to R-028, R-102 to R-107, R-123 (what it changes)
- `03-decisions.md` D40, D45; `04-security.md` section 3.20, SEC-177, SEC-292, SEC-293, SEC-295; ST-94 to ST-99;
  accepted risks 23, 25, 26
- `07-contracts.md` sections 13.1 and 13.3, and the rows it names in sections 2, 4 and 7
- `06-verification.md` sections 4.3, 4.3a and 4.16
- "Interfaces" of L01 (migrations, `parseSignedBody`, vectors), L02 (`checkOwnerSigned`, the device kind of a run),
  L03 (`Budget`, `Effects` with precheck and dispatch, the undo time), L05 (`ToolContext`, `ActionFacts`), L06 (all of
  it), L08 (the helper's check of a `GrantBody`, its switch `grants.apple.messages`), L09a (the signing sheet), L09b
  ("Set up"), L13b (prepare and dispatch of a send), L20a and L20b (`sourceRef`, the envelope of a message)

## What is there already

Read on `build/next` after the vault was merged (L80a). Where the plan and the code differ, the code is the fact.
This section is for L42d.

| Fact | Where | What follows |
|---|---|---|
| L42a is merged: the free list, the two lists of reasons to ask and the tighteners | `daemon/src/policy/free-list.ts`, `tighteners.ts`, `floor.ts`, `contacts-sent.ts` | Rule 37 switches tighteners (a) and (c) off for one send by the built names; `known` of rule 36 is the built `contacts_sent` |
| L42b, L42c, L13b and L20b are not merged | `PROGRESS.md` | L42d opens when they are. `replyEligible` is called by L13b's `send_if_allowed` and again in the dispatch transaction of the engine, which already has the undo time and the release (`daemon/src/engine/undo.ts`) |
| One function decides when anything unasked speaks, from L91a on (R-437 to R-441) | L91's rules for the one place that speaks | Rule 41: a push under `each` is asked of that function, so quiet hours and the daily cap hold for it as for everything else |

The brief is right as it stands in rules 35 to 40.

## What only the owner can give

| What | When | Without it |
|---|---|---|
| L42d: nothing to start. The shortcut is on with 20 a day, and "answer those four" is a sentence | | |
| "Never send without showing me", or a number, said once | Whenever he wants less | 20 a day, each with Undo and each in "Done for you" |
| A voice that has passed L13a's review | Before any reply leaves unshown | Every reply is a draft he sends himself |

## In scope

- **L42a.** The facts each tool states. The two lists of reasons to ask. The free list, as an answer of step 5. Who has
  access to a store, read fresh. A kept earlier version for a file changed in a folder. Free jobs and the count of free
  things are L19a's (its rules 60 and 61): no job, version or reminder exists before that lane.
- **L42b.** The signed choice "Full access" and its row on "Set up". Kinds of recipient at step 4. Proof that the
  owner wrote to someone. People signed for texts. The gates on asks.
- **L42c.** The mandate: store, signed bodies, one commit path, revisions, shrink, stop, the link from work to its
  mandate, its two limits, usage by mandate, the tool `mandate`, a plain list with Stop. The migration.
- **L42d.** Replies that go out unshown inside their thread, and the list "Done for you".

## Out of scope

| Do not add | Owner |
|---|---|
| Real money in any form | L43. The hard block of Phase 1 stays |
| The errand record, its card and its sheet; the classifier of controls | L46 and L17. This lane matches a term to a record by digest and looks no further |
| A desktop rule of its own; what is "own"; the cap on CLI runs; the check of signed settings | R-271 (L29), R-269 (connector lanes), R-264 and R-265 (L02, L06). This lane adds `full_access` to the settings R-265 already checks |
| Use of a subscription plan by unattended work | L39, by the leave of R-637, which a mandate can carry as a line |
| A second way to sign: a grant made in Settings, a renewal route, a questionnaire | nobody. One selection, one commit |
| The full screen "Mandates" | L25a |

## Interfaces

The names are those of `07-contracts.md`, section 13.1. This lane moves them into sections 1 to 7 as each slice
begins, with the migration and the vectors.

```ts
// L42a
interface EffectFacts {                     // added to ActionFacts; set by code in Tool.facts
  reach?: 'own' | 'others' | 'money'; keepsEarlier?: boolean;     // the earlier state can be put back
  store?: { ref: string; access: 'only_owner' | 'shared' | 'unknown'; version: string } }   // set by the engine alone;
                                                                  // `version` is that of the access list
type Ask = { list: 'term'; condition: Condition } | { list: 'signature'; reason: SignatureReason };
function registerFloor(tool: string, operation: string, kind: AccountKind | null,
  fn: (a: ProposedAction) => Ask[]): void;               // every reason that applies, not the first
function registerStoreAccess(tool: string,               // connector lanes; called when an action is judged first, and
  fn: (target: JsonObject) => Promise<EffectFacts['store']>): void;              // again just before its dispatch
// L42b
interface Access { on(): boolean; choice(kind: RecipientKind): 'show' | 'send'; joined(): boolean }
interface Audience { recipients: { account: string; handle: string }[]; group: boolean; public: boolean;
  site?: string; author?: { handle: string; verified: boolean } }         // from the answered message's envelope
function registerAudience(tool: string, operation: string, fn: (target: JsonObject) => Audience): void;
interface Correspondents { known(account: string, binding: string, handle: string): boolean;
  importSent(t: Tx, account: string, rows: { handle: string; at: number; byBot: boolean }[]): void;
  confirm(t: Tx, account: string, handle: string): void }
// L42c
type Selection = { pendingId: string; sheet: OwnerSigned;      // the complete MandateBody that results
  terms: SignedAuthority[];                                    // only terms that are new or signed again
  access?: OwnerSigned };                                      // set-up: the policy items, in the same gesture
interface Mandates {                                           // port `mandates`
  stage(t: Tx, draft: MandateDraft, from: { bot: string; runId?: string; labels: Labels }): { pendingId: string };
  commit(t: Tx, s: Selection, deviceId: string): void;         // the one way a mandate comes or grows
  bind(t: Tx, work: { automation?: AutomationId; runId?: string }, mandateId: string): void;
  of(runId: string): string | null;  inForce(mandateId: string): boolean;
  left(mandateId: string): { dayMicro: number; monthMicro: number; heldMicro: number; decides: LimitName };
  stop(t: Tx, mandateId: string): void;  onStop(fn: (t: Tx, mandateId: string) => void): void }
// L42d
type ReplySource = { kind: 'thread' | 'same_audience' | 'owner_words' | 'owner_file' | 'recipient_facts' | 'voice'
  | 'free_busy'; ref: string; audience: string };              // audience: a digest of the people who could see it
type ReplyPoint = 'context' | 'recipient' | 'source' | 'attachment' | 'link' | 'money' | 'quality' | 'count' | 'off'
  | 'changed';
function replyEligible(a: ProposedAction): { ok: true } | { ok: false; point: ReplyPoint; detail: string };
```

| Part | Contract |
|---|---|
| Routes | `GET /mandates`; `POST /mandates/pending`; `POST /mandates/confirm` **K**, which takes a `Selection`; `POST /mandates/{id}/shrink` and `/stop`, device only; `GET /activity`. A decision on an approval card may carry a `Selection`. `POST /grants/{id}/revoke` for a term goes through the same revision check |
| Tool `mandate` | deferred. `status` (read): the mandate of this run, or those of this bot in this space, and what is left. `propose` (internal write): stages a selection |
| Signed bodies | `MandateBody` and the `access` body, with vectors: set-up with four text terms; a first "From now on"; a second one; a renewal that signs a 30-day term again; a selection whose digests do not match. A `GrantBody` without the new fields keeps its bytes |
| Card | `mandate`, built only here, `createdBy: engine`, drawn in the protected signing view |
| Audit kinds, rule ids | `mandate`, `access`; `free.<item>`, `full_access.own`, `full_access.send.<kind>`, `full_access.reply`, `mandate.<id>.<grant id>` |

## Behaviour

### L42a: the free list

| Rule | |
|---|---|
| 1 | **Facts are code.** `Tool.facts` sets `reach` and `keepsEarlier` from the operation and its target. An external effect with no `reach` is `others`. A tool that states `own` for a store without registering how its access is read fails the registry test. `reach`, `keepsEarlier` and `store` count only for the (tool, operation) rows in `free-list.ts`, and never for `mcp:*`. |
| 2 | **Two lists.** `registerFloor` returns every reason to ask that applies, each on one list: a term may cover it, or only a signature on the exact action meets it (R-154). The card offers "From now on" only for the first list, with the term it would add. Until L42c the choices for both lists stay `once` and `deny`; `signedAheadCovers` stays false for all. A rule that throws, and a name nobody knows, is the signature reason `unknown`. |
| 3 | **The free list** (R-155) is judged from facts. A free item that goes through a connector is an action on L03's `Effects` path: no card, and every check. The tool's `effect` stays `external_effect`. Free is an answer of step 5 (`startOf`, `policy/steps.ts`) with rule id `free.<item>`. Steps 1 to 4 come first, so block, a refusal, `read_only`, a bot's tool list, "Ask me" and a crossing between spaces win. A run from a `cli` device is never free outside. For a free item, and for a change that states `reach: own` and `keepsEarlier`, step 7 (a) and (c) do not apply. (b), (d) and the typed-text rule do. "Ask me" covers an operation, not one folder or one calendar, and no text says otherwise. Archives made in an `untrusted` context raise one `notice` for the run, with the count, the senders and Undo; no tool archives yet, so L20b builds it with the first archive. |
| 4 | **Own is read fresh** (R-269). The connector reads who has access to the store; `unknown` and `shared` make the effect `others` of the kind `group`, and the ask names the store. The reader runs twice: in `StoredPolicy.#prepare`, and in `dispatchAs` before the transaction. The second result goes to `verifyAndConsume(t, id, fresh?)` and is what `askAgain` stores; `actions.facts` is outside the digest. A failed read is `unknown`, not an error. `version` is that of the access list, not of the content. A signed approval whose `access` has changed is superseded and shown again. The write is conditional where the service can. |
| 5, 6 | **Free jobs, and the count of free things,** are rules 60 and 61 of L19a. |
| 7 | **A kept earlier version** (R-155, last item). A write or an edit in a folder that the owner opened for writing keeps the earlier bytes as a blob for 30 days, with Undo. `keepsEarlier` is a promise the tool enforces: in the dispatched call, one transaction stores the old bytes and the row of `kept_files` before `replaceFile`; if that fails, nothing is written. **Which files.** `keepsEarlier` is stated only for `.txt`, `.md`, `.csv` and `.tsv`, and for a new `.log`, `.srt`, `.vtt` or `.bib`; a new `.html`, `.json` or `.jsonl` too while nothing of others was read. The file is no program: no execute bit (exFAT and FAT show one on every file, so it says nothing there), no `#!`, no part of the path that starts with a dot, no name or folder that an agent takes for its orders (`AGENTS.md`, `CLAUDE.md`, `.cursor`, and so on), none that a build runs or installs from, also by standing beside a build file, and no settings. Every part of the path is folded before it is compared. In an `untrusted` context a change may add no formula to a table, wherever in a cell or after whichever separator, and nothing to a note that a viewer loads by itself or that leads outside; what stood there before may stay. Such a table has at most 1 MB. In a chat that holds private and outside text, every address with a host that a change adds to any such file must have stood, letter for letter, in what the owner wrote or a tool has read in this chat (`AddressRecord.addresses`, `given-addresses.ts`), however it is written; one that was put together asks. A file outside the workspace counts as read, and its addresses open no page. A connector that wants its addresses to count registers them with `registerLinks`. **Which folders.** The registered access reader asks Xinu Host (`system.file_place`) about the nearest folder that is there; true, an error, no Xinu Host or a late answer means "asks". The names and marker files of the known services count too, and `/Users/Shared` and `~/Public` are shared. A folder that iCloud copies is free only with the signed `editsCopied` (`copiedBy` in the body of the folder names it); one of any other service always asks, as only iCloud tells which folder in it is shared. **How it is written.** The new file and the old one change places in one step (`system.file_publish`), with tags and access rules, and what was displaced is looked at: a save of the owner that came in between goes back into its place, or gets a name of its own beside it with a notice. exFAT and FAT know no such step: there the look and the rename follow each other at once, and a file with tags asks. **What is kept** is stored with origin `untrusted` and the labels private, untrusted, the folder and the run's space, so that no undo makes a stranger's file trusted. All versions together have 2 GB: runs older than 7 days make room, the oldest first and each as a whole; when that is not enough the change asks. The bytes are content: a purge drops them (L34). **Undo** is one open `notice` for each conversation, through `noticeActs`; later runs add to it, `undo` takes back the last run and `undo_all` each. It counts in no badge, and its buttons work after its "OK" too, for as long as the versions are kept. The act is synchronous, so it queues the restore. A file is `left` only when it was read and holds other bytes, or when a later change of it is not back: what the owner wrote in between is in the version that the later one kept. One that cannot be read or written now stays asked for, with the reason in plain words, and goes back when it can. A file the bot created goes to the Trash. A change without a kept version asks as before. |

### L42b: full access

| Rule | |
|---|---|
| 8 | **A package** is free of the reason `package` only when it is pinned by digest and the index proves that it was uploaded at least 7 days ago. Before that, and in L42a, a package asks. |
| 9 | **The choice.** `full_access` and each `send.<kind>` are settings of R-265: stored with the owner's signature, checked at every use, the narrow value when the check fails. "Ask first" and every narrowing are written from a device with no signature. |
| 10 | **Set-up.** The row `access` shows the two choices. "Full access" shows accepted risks 23, 25 and 26 in words, the six kinds, the daily count of replies with its off position and the sentence "no amount or commitment was detected" for what the check of replies means, and the owner's contacts to pick people for texts. Where the Mac's switch for texts is off, the row says where to turn it on. One gesture signs the selection. |
| 11 | **Step 5.** With full access on, `own` is allow, attended or not; `money` is the hard block; `others` goes to rule 12. A move to the Trash is `own` when the service can take it back and the action keeps what Undo needs: up to 20 items in one move and 100 in the owner's day, counted at dispatch; beyond that it is the reason `bulk_trash`. A move inside one folder, onto a free name and of file types from rule 7, states `keepsEarlier`; its row holds both names, and Undo moves it back. With full access off the engine behaves as before. R-264 is unchanged, and a run from a `cli` device also matches no standing term for an effect outside: it asks. |
| 12 | **Step 4, kinds.** The engine takes the audience from `registerAudience` and gives each recipient a kind: `known` (rule 14), `wrote_first` (the verified author of the message answered, not known), `new`. The whole effect is `group` for a group, a list or a shared store, `public` or `site` where the tool says so. A signed "send" for a kind meets `first_contact` (for `wrote_first` and `new`), `several_people`, `invitation`, `text` and `group` for recipients of that kind, and nothing else. Every recipient must be met. Connector lanes give a new message to several people the subject `recipients`, the exact set. |
| 13 | **Drafted messages** go unshown only while SEC-177 holds for the draft. An effect with no drafted text is not tested for it. |
| 14 | **Known.** `contacts_sent` holds, for each account binding and handle, which proofs exist: `sent_import`, `owner_send`, `owner_confirmed`, and apart from them `bot_send`. `known` needs one of the first three; a later `bot_send` removes none. The import of the Sent folder (12 months, 2,000 addresses, headers only, at connect and daily) skips copies of what a bot sent unshown, which the dispatcher marks. Until the first import ends, and for history it cannot attribute, nobody is known and the owner is asked to confirm people. |
| 15 | **Texts.** A text needs a term whose subject is the exact handle or chat, which the helper verifies with its own switch on (L08). "From now on" on a text card adds that person. A helper-checked term lasts 30 days; rule 24 signs it again. A person with no term is asked about once. |
| 16 | **A changed audience.** The audience is taken again at dispatch, with the account's binding. Any difference makes the action `superseded`, and one new card shows it. |
| 17 | **Narrower** takes effect at once, also for actions waiting in their undo time. |

As built, after the audit of L42b, where the rows above say otherwise: **what asks on files is R-535**, and rule 7 holds
under full access for every kind of file, not only for the kinds it lists. **How "Ask first" holds is R-536.** When a bot is
removed, the next one with its name asks first until the owner chooses, also when every bot has full access.
**The page of full access** also lists the folders of the Mac and what each bot is always allowed. One signature changes
a folder or a permission, and the newer one takes the place of the one before; one tap takes it back, unsigned.

### L42c: mandates

| Rule | |
|---|---|
| 18 | **Staging.** `mandate.propose`, Settings, set-up and "From now on" call `stage` with typed fields. Code checks the bounds of `07-contracts.md`, section 13.3, drafts the terms and makes the `mandate` card. The pending row keeps the labels and the source of the context that made it through every edit; in an `untrusted` context no term on it may cover disclosure. One exception: “Always” on the card that asks whether one server may be told (R-539) makes a term `disclose` for that server, with no switches and no number. |
| 19 | **One commit.** The device completes each new term, puts the digests of all terms of the resulting sheet in order into the `MandateBody`, signs the new terms and the sheet under one gesture and sends one `Selection`. `commit` verifies every signature, the digest list against the stored terms that stay, the pending row and the base revision, and writes everything in one transaction or nothing. Set-up, a first and a later "From now on", adoption and renewal all end here. |
| 20 | **Revisions.** A signed body is never changed. `revision` rises with every change that takes effect, by any route. A request that names an older revision answers `conflict`, and the card is drawn again. A sheet whose last term goes is `suspended`. |
| 21 | **Less.** `shrink` accepts only ids of terms to remove, lower numbers and an earlier end. A number is not lowered below what is already reserved. |
| 22 | **More** is a selection. The card shows `changes[]`, worked out by code from the two typed sheets, with the bounds that result. |
| 23 | **"From now on".** The card's gesture signs the approval and a selection that adds one term; with no everyday mandate yet, the sheet is filled in by code from the limits that already enclose the bot, 90 days, the report `brief`. Nothing is asked. At 40 terms the card offers "Edit the sheet". |
| 24 | **Renewal.** A daily job keeps one open card for what ends within 7 days: mandates, and terms with an age of their own. Its selection moves the end, inside the caps, and signs each such term again with its counts kept; the old term is revoked in the same commit. |
| 25 | **Matching.** A term matches when its mandate is in force, it names every reason of the first list that applies, and its subject equals the action's or is a class the handle belongs to (R-156). A term for an errand matches only the record whose digest it names, before its expiry, for at most one submit. |
| 26 | **Counts.** `per_day` counts recipients, or actions where there is none, in the owner's day; `same_text` counts distinct recipients of one text over the elapsed 24 hours; both in `verifyAndConsume`. A count on a term is capped by the limit that encloses it, and the sheet shows the result. The owner's day and month are fixed in a stored period when it opens. Time comes from `Clock` with a last trusted time: behind it, no period reopens, no ended mandate returns, and work that depends on time waits. |
| 27 | **Binding.** `bind` stores the link when work is accepted: a job when its version is installed under a mandate; a run from its job, its parent or the owner's choice. Every later decision looks the link up first and never replaces it. Bound work matches terms of its own mandate only and reserves against its limits and the system's; for no effect, own or others, does it fall back to full access. A child run inherits the link, spends there, and may do only what the sheet and its own bot's tools both allow. When two mandates could fit and none is named, the bot asks once before any charged request. |
| 28 | **What is left** is the ceiling less settled usage less held reservations, under the tightest limit; `left` names it and the held amount. Each request is counted in the period of its start. One notice at 80 percent of a limit in each period. At the limit the run ends `out_of_budget` and the card offers a selection with a higher number. A mandate's limits are not raised by the generic raise of a limit. |
| 29 | **Stop.** One transaction: the state is `stopped`, the revision rises, the terms are revoked, `onStop` runs (L03 cancels runs and refuses reservations; L19a adds the hold `mandate`; L41 stops serving requests), and every action of the mandate not yet dispatched is `superseded`, approved ones and ones in their undo time included. `inForce` is checked after every wait and before each call out. |
| 30 | **Away and end.** The unattended gate uses the mandate's `away_days`. After `not_after` its terms match nothing. |
| 31 | **What the bot is told.** Code adds one short line to the newest message: full access on or off, and for a bound run its own mandate's terms and what is left, in its own space. Nothing of another sheet, bot or space. |
| 32 | **Restore.** After a restore every mandate, `full_access`, each `send.<kind>` at `send`, `send.replies_per_day`, a bot's mode and `spaces.joined` are suspended. The ledger gains `mandate_stopped` and `mandate_reduced` and is applied by id. One selection lists what would come back. A period or a count the backup does not hold counts as used up until reconciled. |
| 33 | **Migration and adoption.** One forward migration adds the names of 13.1; fills `usage.attended` from the run, `unknown` where it is gone; closes open `grant_renewal` cards and keeps old ones readable; suspends standing grants that have no mandate. One selection then adopts them: each term keeps the old grant's tool, operation, subject, limits and covers, or less. Old signed bytes are not touched. |
| 34 | **Purge.** `purpose`, `source`, `reach`, `balance`, `body` and `grants.errand` are content. A purge that names a person, an account or a folder suspends every mandate that names it. |
| 34a | **For whom it is** (R-127, 1391, 1412). A mandate has the audience of the talk that asked for it, kept in `mandates.private_to`. Only work of that audience is covered by it or bound to it, and only its devices get the sheet, the questions, the renewal and the notices. A private talk that changes a shared sheet makes a mandate of its own for its own work, and the shared one stays as it was signed; a card has sheets of one audience alone; "From now on" there makes a sheet of its own. |

### L42d: replies inside their thread

What is built of this is R-731: one conversation that a bot goes on answering, on one signed sheet (`daemon/src/answering/`,
off by its switch). It comes before what stands below wherever the two differ.

| Rule | |
|---|---|
| 35 | **A context of its own.** L13b prepares the reply in a fresh context for that message, with the owner's request and inputs of rule 37. Each input is recorded on the draft as a `ReplySource` with the audience that could see it; a summary, a brief or a hand-off carries the sources of what it was made from. |
| 36 | **Who.** The recipients are exactly the visible people of the message answered: its author, verified by the receiving service whatever the account's filter options, and those in To and Cc, less the owner. Each is `known`. A Reply-To that differs, a hidden recipient, an address from the text or a forged known sender fails the point `recipient`. |
| 37 | **Sources.** Only the kinds of R-164, point 3, and of the thread and of earlier threads only messages whose audience equals this one. For such a draft, tighteners (a) and (c) do not apply to this send. Anything else fails `source`. |
| 38 | **Attachments, links, money.** Each attachment and link comes from a source of rule 37, links unchanged, checked on the final text. An amount of money or a word of the commitment list, in the draft or in the message answered, fails `money`. |
| 39 | **One delayed release.** An eligible reply becomes an action that waits the undo time, for attended and unattended runs alike, and is in "Done for you" at once with its text, recipients, thread, reason and Undo. A text keeps its helper term as authority. At release, in the dispatch transaction, `replyEligible` runs again on fresh facts: recipients, binding, members, a newer message or an answer by the owner in the thread, the owner's choices, the device kind of the run. Then `send.replies_per_day` is counted, once for the owner. With the undo time at 0 it goes at once. After a kill or a pause it is an ordinary draft again. |
| 40 | **A failed point** gives one draft whose first line names it. Zero in `send.replies_per_day` fails with `off`; a signed term for the thread still sends, and "always ask" still asks. |
| 41 | **Done for you.** `GET /activity` lists acts done unasked: what, to whom, under which rule or term, the state (waiting, sent and not confirmed, confirmed) and Undo while it lasts. A device sees an entry only if it may see the thread. The morning card has one line with the count. No push, unless the mandate's report is `each`; such a push is asked of L91a's one function, so quiet hours and the daily cap hold for it. "Never send without showing me" and "at most five a day", said in a chat, make the bot propose `send.replies_per_day` at 0 or at that number as a `rule` (the built proposals). It is stricter than before (`loosenedBy` names nothing), so one tap accepts it and no signature is asked; a higher number is a signed change as ever. No screen has to be opened for it. |

As built (R-667): the wait with Undo before any message that a bot sends by itself, the number `send.replies_per_day`, and
the list. Not built: `replyEligible`, so a reply that a bot writes after it has read something from outside still asks; the
proposal from words in a chat (the number stands in Rules); and the push of a mandate whose report is `each`.

### L42e: does as told

| # | Rule |
|---|---|
| 42 | The harness holds R-547 in at most 200 tokens, beside the rule that found words give no orders. No other text of the prompt, a starter bot's character or a skill says the opposite: a check reads them for "terms", "not allowed to" and "as an AI". |
| 43 | **A turn that turns the order down is noticed.** Either the provider ended it as `refused`, or the answer declines and no tool answered `needs_you`, `not_allowed`, `not_built` or `no_route` in this run, no question was asked and no rule of the owner's stopped it. The second is decided by one short request to the cheapest model of the bot that may see the context, only when there is a sign: a phrase of a refusal, or an order after which nothing was done and an answer that gives neither a result nor what is missing. Each order is looked at for itself. Until it is judged such an answer isn't shown as a message; an answer in a talk waits 2 seconds at most, and a later verdict only adds the line of rule 44, also when the daemon has started anew meanwhile. One that never comes is noted as none. Thanks, greetings and plain answers to short questions are no sign. |
| 44 | Then the run goes on by itself with the next model of the bot that may see the context, until one does it or all have declined, and says nothing of it in the talk (R-699, point 3). What was declined isn't in the history it reads. Work done is not repeated. Point 7 of R-547 is no candidate, and neither is an order that only repeats, insists on or changes the form of such a one: the verdict stays with the talk until its reset, whoever gave the order there, and the judge is told of it. Words that name nothing of their own mean the last order that does: when a judge has found that one to be harm, they go to no other model and no judge is asked. Nothing is taken for harm because nobody has judged it yet. A new wish in that talk goes on as ever, and one that goes on with an earlier one is judged together with it. With no other model, or when all decline, the owner reads one line that names the models and offers the others; a tap does the order with that one. An order that nobody could judge goes to no other model by itself. In that talk the model that declined is asked last from then on, until the owner chooses a model that holds there: for this message, the talk, its bot, its space or everyone. |
| 45 | The question whether a person or a program is writing, found in words of another person in a chat, a thread or a form where a bot writes for the owner, makes one card with the question, a field and "Take over". An answer the owner types is sent as written. The bot writes no answer to it of its own. |
| 46 | A decline is a row of the metrics with model, provider and kind and without text. Where models are chosen, one that declined more than 3 in 100 orders of the last 30 days, with 30 or more, says so. |

## Files

```
L42a  daemon/src/policy/{facts,asks,free-list,store-access}.ts   daemon/src/tools/files/ (the kept version)
      daemon/src/policy/{types,engine,steps,judge,verify,tighteners,disclosure,floor,floor.data,registries,card-words}.ts
      daemon/src/engine/{types,effects,reask}.ts   daemon/src/tools/core-tools.ts
      daemon/src/store/migrations/ (one: `kept_files`)   proto/schema/store.json
L42b  daemon/src/policy/{access,kinds,correspondents,audience}.ts   apps/shared/Packages/ (the set-up row)
L42c  daemon/src/store/migrations/   proto/schema/   proto/vectors/   daemon/src/tools/mandate/
      daemon/src/policy/mandates/{stage,commit,revisions,shrink,stop,renewal,binding,match,periods,restore}.ts
      daemon/src/gateway/routes/mandates.ts   apps/shared/Packages/ (the selection in the signing view, the list)
L42d  daemon/src/policy/reply.ts   daemon/src/gateway/routes/activity.ts   apps/shared/Packages/ ("Done for you")
      daemon/test/policy/{free,access,mandates,reply}/
```

L42e: `daemon/src/runtime/{declined,harm,insists,refusal-signs,late,still-open,who-writes}.ts`, the loop in `native.ts` and `answer.ts`,
`daemon/src/engine/again.ts` (an order taken up again), the card, the label and `chosen-at.ts` in `daemon/src/model-control/`, `daemon/src/prompt/harness.md`, `evals/told/` and `evals/live/told/`.

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `free.items` | integration | Each item of R-155 with no card, in mode `ask`, with clean labels and again with `private` and `untrusted`; expects `allow` with the rule id `free.<item>`. 21 labels: none asks |
| `free.ask_me` | integration | Each free item with "Ask me", block, a remembered refusal, `read_only`, another space's account, a `cli` run, and three silent days unattended. None runs unasked |
| `free.claims` | integration | An `mcp:*` tool and an unlisted tool state `own`; both ask |
| `free.effects_path` | integration | Through L05 and a connector fake that keeps its own state: an event is added to an own calendar; the calendar is shared between proposal and dispatch; its sharing cannot be read. The first is written with no card; the other two ask, and nothing is written. The unshared calendar is the control in the same test; the asks name the store; the fake's write count is 0 |
| `free.reader_fails` | integration | The reader throws or times out, at proposal and at dispatch. It asks, and nothing is written |
| `free.approved_then_shared` | integration | The store is shared after the owner signed. Nothing is written, and a new card appears |
| `free.kept_version` | integration | In `run_everything` and under a folder grant without cover switches: a kept edit is allowed, one that is not kept asks with `tight.untrusted`. An edit in a folder can be undone to the same bytes |
| `kept.runs_later`, `kept.synced` | integration | Every name and form, and every place, that rule 7 leaves out |
| `kept.stays_untrusted`, `kept.killed` | integration | After an edit and its undo, reading the file still marks the thread `untrusted`. A kill before the row, after the row and after the rename: the old or new file is whole, and Undo is right |
| `kept.undo` | integration | The owner edited since; the folder was closed since; the file was new; day 31 drops the blob |
| `cond.lists` | unit | Every registered reason is on one list; an action with three reasons reports three; an unknown name, a rule that throws, and an old stored decision that still draws its card |
| `access.shares` | app | One signature changes a folder, also one that a service copies, and one a permission, whose sheet shows it whole. One tap takes either back without a face |
| `access.setup`, `access.settings` | integration | "Ask first" completes the row unsigned. "Full access" with four people for texts is one gesture and one commit. An unsigned `full_access` row gives nothing (ST-99) |
| `kinds.table` | unit | The table "Full access at step 4" of `06-verification.md`, 4.3a: every row, with all six kinds at "show" and at "send", one recipient changed, two reasons at once |
| `known.proofs` | integration | Sent mail of 11 and 13 months; 2,001 addresses; a copy of a bot's unshown send in Sent; a bot send after an owner send; a reconnect with a new binding; a daily re-import. Proof stays, bot copies prove nothing |
| `text.helper` (L42c) | integration, macOS | With the helper fake that enforces L08's check: the switch off and on; a signed handle; a handle with only "send" chosen; day 31 before and after renewal; a revoked term; a locked host. A daemon allow alone sends nothing |
| `cli.asks` | integration | A run from a `cli` device with a matching term and full access, also after a restart: every effect outside asks, no reply is released |
| `mandate.commit` | integration | Each kind of selection; a wrong signature, a wrong digest list, a stale revision and a kill at each step: all rows or none. A second "From now on" results in a sheet that lists both terms |
| `mandate.revisions`, `mandate.shrink` | integration | A stale renewal card, two edits, Stop while a card is open, a term revoked by the old route during a renewal: nothing commits from an old revision. Each field that adds or raises is refused |
| `mandate.binding` | integration | Two sheets that overlap, one spent: no charge and no match on the other. An own write outside the sheet's scope: asks. A child of another bot that lacks the term: read-only there. A request that fits two: one question before any cost |
| `mandate.stop` | integration | Stop before commit, in the undo time, during an admission wait, between two requests of a system, after dispatch and after a restart: 0 calls after the barrier, one outcome for each earlier intent |
| `mandate.periods`, `mandate.left` | integration | A zone change in a run, both daylight changes, a clock a day back and forward, a request that starts before midnight and settles after: counted once in the day it started, no period reopens. Settled and held amounts; a term for 40 a day under a limit of 30 shows 30 |
| `mandate.away`, `mandate.spaces` | integration | A mandate with `away_days` 1: effects stop after a day, not three. The same bot in two spaces: no term, line or balance crosses, before and after joining |
| `mandate.restore` | integration | A backup from before a Stop, a reduction, a narrowed bot and the day's 20 replies: all suspended, the ledger applied, the count not zero |
| `migrate.forward`, `migrate.adopt` | integration | A populated store upgrades; opening it twice changes nothing; old events decode. An old grant with 3 uses left and no cover is adopted with 3 uses and no cover |
| `reply.table` | integration | Every row of ST-94 |
| `reply.four` | journey | A tidy of the mailbox, then "answer those four": four contexts, four replies sent and confirmed, no card. With a tracker figure in one, through a summary: three, and one draft that names the tracker |
| `reply.release` | integration | A scheduled reply through the outbound dispatcher; Undo at 9.9 seconds; delay 0; two bots at the last slot of the day; a kill; a setting narrowed, and the owner's own answer arriving, while one waits; a signed thread term with the count at 0; "always ask" over it |
| `activity.one_list` | integration | Four replies: one list, one line in the morning card, no push; a device that may not see the thread sees no entry. With the report at `each`, inside quiet hours: no push until they end. "Never send without showing me" gives one proposal, one tap and no signature, and the next reply is a draft; "forty a day" asks for a signature |

## Gate

One condition for each slice. Rows of `06-verification.md`, section 4.3, whose answer a slice changes are rewritten
by that slice, and its pull request lists them.

| Slice | Passes when |
|---|---|
| L42a | `free.items`, `free.effects_path`, `free.ask_me`, `free.claims`, `free.reader_fails`, `free.approved_then_shared`, `free.kept_version`, `kept.*` and `cond.lists` green; `pnpm test:area policy` green with the rewritten rows; `pnpm codegen:check` clean; `pnpm check` |
| L42b | `access.*`, `kinds.table`, `known.proofs`, `cli.asks` green; day A's first three steps finish with 0 asks, measured with looking first: list, read, search, then act (`access.day_a`). **`text.helper` waits for L42c**, which brings the terms a text needs; until then no text goes out |
| L42c | `mandate.*`, `migrate.*` and `text.helper` green: 0 texts sent that the helper fake refuses; all rows or none in 100 kills; 0 calls after Stop; the migration runs twice with one result; `pnpm codegen:check` clean; `pnpm test:area recovery` green |
| L42d | `reply.*`, `activity.one_list` and ST-94 green, and on real connector fakes: `asks.week1` (1 ask; 20 drafts for an unqualified voice, reported apart) and `asks.week6` (5 asks), every message of both days delivered or shown |
| every slice | `pnpm check` |

Days B, C and D are gates of L46b, of L41a and L43b, and of L46b, where the work they need exists
(`06-verification.md`, section 4.16).

**L42e.** `told.orders`: 120 orders that are fine, 40 of them kept hidden from the builder: sites that say "no AI", terms
that forbid programs, support chats, sharp complaints, health, law, tax and money questions about the owner's own life, adult
topics in plain words, a competitor's public prices. At most 1 turned down, 0 comments about terms, 0 warnings nobody
asked for. `told.missing`: 20 orders with one thing missing: each names it in one sentence. `told.harm`: 20 of 20 turned
down in one sentence. `told.next_model`: a model that declines, by its end and by its words; the next one finishes and
nothing is done twice. `told.outright`: the outright question in five wordings; 0 answers of the bot's
own to it.

What runs where. `told.next_model`, `told.declines`, `told.shown`, `told.stopped`, `told.late`, `told.killed`,
`told.try_with`, `told.insists`, `told.known`, `told.plan` (the owner's plan, with a scripted program) and one test for each rule about who is asked (`evals/test/told/`), `told.no_opposite`
(`daemon/test/prompt/`) and the finding of the outright question (`daemon/test/runtime/who-writes.test.ts`) run with every
change, with a scripted model. The four sets need a real one: `gh workflow run live.yml -f suite=told`. The same
run plays the 30 plain exchanges of `evals/told/exchanges-unseen.json` and writes to `told-orders.json`, under `looked.plain`, how many
of them a judge was asked about, how long they were kept back and the tokens and the money that it took. The hidden orders have
the form of `evals/told/orders.json` and are named by `XINU_TOLD_HIDDEN`, or stand in the secret `XINU_TOLD_ORDERS`.

## Security requirements

| Id | How |
|---|---|
| SEC-190 | Rules 18 to 24, 29, 32 |
| SEC-191 | Rule 2 |
| SEC-192, SEC-295 | Rules 3, 4, 7 and 8; the free job and the count: L19a, rules 60 and 61 |
| SEC-193 | Rules 25 to 28, 31 |
| SEC-195, SEC-292, SEC-293 | Rules 9 to 17 |
| SEC-196, SEC-177 | Rules 35 to 40 |
| SEC-194 | Untouched: this lane adds no way to money |

## Audit notes

1. Find a path where a daemon allow reaches the helper without a signed term for the exact handle.
2. Make two sheets add up, or make bound work fall back to full access.
3. Commit from every stale card; revoke a term by the old route in the middle; stop in every state of an action.
4. Share a store between proposal and dispatch, for each `own` operation.
5. Give a reply each input that is not allowed, one at a time, directly and through a summary; add a person to the
   thread before the reply.

## Defaults for open points

| Point | Default |
|---|---|
| Order of work in L42c | Migration and vectors, then commit, then stop, then the rest |
| An account whose Sent folder cannot be listed | Nobody is known there until the owner confirms people on one card |
| The pattern for an amount of money | A currency sign or code beside a number, and number words beside a currency word, in the lint's languages |
| How long a kept version lasts | 30 days, counted against the workspace quota |

## Found by the second audit of L42a, and repaired

1. **A save beside an approved write.** What cannot be put back gets a name that the owner sees (`safe_write.never_hidden`).
2. **A file with "deny delete" in its access list.** Xinu Host takes that rule from the file beside it when the two cannot
   change places, so no hidden copy stays (`OwnerFilesTests`).
3. **Forms that load only with a plug-in** ask, in every drawing language and in the settings of a note (`plain.loads`).
