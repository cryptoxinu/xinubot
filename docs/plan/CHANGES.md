# Change requests

A builder who finds that a brief is wrong, or that an interface, a table, a decision or a security requirement must
change, adds an entry here. Small changes inside one lane go ahead and are reviewed in that lane's audit. Anything
that touches `proto/`, `07-contracts.md`, `03-decisions.md`, `04-security.md` or `08-rulings.md` waits for a ruling.

Everything settled before the build is recorded in `08-rulings.md`, rules R-001 to R-146. The table below starts empty
after it. An entry that is too long for a row has its list under a heading after the table.

| # | Date | Raised by | Lane | What and why | Touches | Ruling | Ruled by |
|---|---|---|---|---|---|---|---|
| 1 | 2026-12-23 | L00 builder | L00 | `ci.yml` and `mac.yml` run on every pull request and on pushes to `main`, not on pushes to other branches, which would run each check twice. `mac.yml` compares a pull request with its base instead of with the push before. With the brief's version an empty commit after a failed Mac job skips that job and turns the required check green. So the gate line "a second push with an empty commit" now reads: a pull request that touches none of the watched paths skips the Xcode jobs. The watched paths also include `tools/`, `.github/` and the workspace files, because the Mac jobs depend on them. | `lanes/L00-scaffold-and-ci.md`, `05-build-plan.md` section 3 | in-lane | L00 audit |
| 2 | 2026-12-23 | L00 builder | L00 | `check:workflows` refuses every `${{ }}` expression inside a `run:` block, not only the event fields, because an input or a variable can carry one of those too. The secret scan also refuses a `.gitleaksignore` file: the scanner obeys one in the tree it scans, whatever its options say. The leak check refuses binary files other than pictures and fonts, because it cannot read them. | `lanes/L00-scaffold-and-ci.md` | in-lane | L00 audit |
| 3 | 2026-12-23 | L00 builder | L00 | A test of the safety checks by an independent reviewer found gaps, and rules 7 to 13 and 15 of the brief are now stricter. **New workflow `pushed.yml`:** the secret scan and the leak check run on every pushed branch and tag, as a pushed branch is public before it has a pull request. **Secret scan:** it scans copies of every file version, file name, message, author and tag, so no git attribute, setting or ignore file in the tree matters any more (this replaces the refusal of `.gitleaksignore` in entry 2); it has rules of our own for the keys of the services in the plan, bearer headers and passwords in addresses. **Leak check:** hosts inside web addresses, author addresses and tags are covered; ids that code can also spell count only beside their name or in their usual place, and `account-id`, `team-id`, `personal-file` and `picture-with-text` can be lifted for one path. **Hook:** private words are found in joined, hyphenated, wrapped and accented spellings; branch names and tags are checked; what the remote has is asked of its address; `pnpm hooks:install` puts the hook into the common git folder, so a branch without a check cannot push. **Workflow check:** images need a digest, a job that may write must be listed in the check, and the two jobs that read the history must stay whole. Not covered and accepted: encoded private words, national phone numbers without a plus, public IP addresses, volume names, what a picture shows, and `git push --no-verify` before CI has run. | `lanes/L00-scaffold-and-ci.md`, `05-build-plan.md` section 3 | in-lane | L00 audit |
| 4 | 2026-12-23 | L01 builder | L01 | Additions to interfaces; nothing was renamed or removed. **`Host.need(module)` and `Host.health()`:** rule 26 lets a tool call start a module at once and tell why it is off, and L05 sees only `Host`. `Running`, which `serve` gets, has the same two. **`Host.log`:** the log writer. **`Store.findOp`:** the stored answer of an operation, read before slow `prepare` work. **`Mutations`** in `routes.ts` runs a mutation as rule 4 says, for L02 to call. **`Tx.putCard`** returns the id of the card. **`Tx.prepare`** refuses to write the tables whose text or order the store keeps (`events`, `messages` but for `run_id` and housekeeping, `cards`, `owner_state`, `client_ops`, `blobs`), so that no write skips the redactor. | `07-contracts.md` section 7, L02, L03, L05 | accepted | Orchestrator |
| 5 | 2026-12-23 | L01 builder | L01 | What the brief left open. **Paused:** `need` answers `ready` for a core module although its `work` waits, because it has been reconciled and the owner resumes through it; for any other module it throws `paused`, so a route that only reads must not call it. **Resume:** the host begins the modules that a paused start held back when `system.resumed` is committed; L03 has nothing to call. **No `work`:** such a module is `ready` as soon as step 8 begins. **Stored answers:** a repeat gets its stored answer also when the module of the route is off, unless the route has an `after`. **Archiving:** `thread.updated` makes the store count the inbox again. **Signals:** a stop signal during a start ends the process at once. **Damage:** after an unclean stop the check of rule 20 runs on a read-only connection before the one opening of step 4; a connection that may write would remove the log at its close, and the next start would take the damaged file for a clean one. | `lanes/L01-protocol-and-store.md`, L02, L03 | in-lane | |
| 6 | 2026-12-23 | Auditor, before the build | L38 | The audit of the wiki brief (`docs/build/audits/L38-brief.md`) held it with 13 must-fix and 4 should-fix findings: a purge could not find every line worked out from a mail, restore rebuilt trust from Markdown, a space page could show what one bot was told alone, labels followed what the model cited, and the nightly limit had no shared count. The designer checked each against the text and found all of them to hold for the brief as written. Most are answered by making the lane smaller, not by the machinery the audit proposed. **The wiki now:** pages are rows in five tables and no files, so there is no history to rewrite, no commit to race and nothing to rebuild after a restore; ids are opaque (`wkp`, `wks`, `wkl`). The only source is mail of the page's own space, one unchanging message at a time, named by its whole `MailRef`, account and `binding`, and only after the owner has signed the switch `wiki.<space>` (the allowance of SEC-111). One function publishes, in one transaction, on the page's `rev`. No line is in automatic recall; a page read carries the labels of every source ever worked into it. Forget and purge reach the wiki only through L12: forget hides a line or closes a page, purge goes by source, empties every page the source was worked into and blocks the message by a digest in the ledger entry. **Ruling on M12:** the `wiki` tool only reads (`index`, `page`, `source`). `add_source` and `file_answer` are removed, nothing in the lane fetches an address or stores a file, and SEC-027 keeps its four internal writes. **Ruling on M13:** one allowance for each owner-local date in `wiki_nights`, at most 20 model calls and 0.10 dollars, taken at worst-case price before each attempt, shared by both spaces, retries, the first 30 days and rebuilt pages, beside L03's own limits. **Moved to "Later"** (listed with reasons in the brief): conversations, calendar, tracker revisions, files and web addresses as sources; pages from tracker rows and tracker values in "Known"; `file_answer` and pages of kind `answer` and `topic`; an owner edit of a line and undo; the weekly model check, joining pages and wiki questions on the Monday list; mail older than 30 days. **Owed by L12**, stated in its brief before it is built: `PurgePlace.derived` and `.hide`, `remove` given the entry's digests, and the test `place.hooks`. L11 owes nothing new. L38 no longer needs L07, L16, L20b or L24. | `lanes/L38-wiki.md`, `lanes/L12-memory.md`, `08-rulings.md` R-145, `03-decisions.md` D42, `04-security.md` SEC-179 and ST-89, `07-contracts.md` sections 1, 2, 4, 6, 10 to 12, `06-verification.md` 4.10, `05-build-plan.md` section 6, `02-architecture.md` 4.1 and 7.5 | accepted with changes: narrowed, not extended | Designer |
| 7 | 2026-12-23 | Orchestrator, for the owner | L38 | Entry 6 left mail as the wiki's only source. The owner asked for the wiki of the "LLM wiki" note, which its owner feeds and corrects, so L38 becomes two slices. **L38a** is the brief of entry 6, unchanged. **L38b**, built when L38a has passed its audit, adds three things on L38a's tables, `publish` and nightly allowance: (1) text files and web pages the owner adds by hand, in either app or by a fixed phrase in the owner's own typed or spoken words with exactly one attachment or address, each stored once, `untrusted`, one source row, purged like any source; an address is fetched once through L16 as one that came unchanged from the owner, and no model, tool call or text that was read can add a source or cause a fetch; (2) the owner's own messages in chats of the space, one message a source, never from a private thread, an "only you" message or another space, and only when the signed switch lists that kind; (3) "Correct" on a line: it becomes an owner line that the job cannot drop, a later line that disagrees must name it and is shown beside it, and a purge removes it only when it names the purged source. The tool still only reads and SEC-027 keeps four writes. **New machinery, all small:** five columns and one state, the route `POST /wiki/{space}/sources` and the line route, `MemoryService.onOwnerWords` in L12 and `fetchPage` in L16. **Limits the designer states plainly:** code cannot see a disagreement the model does not mark, so the gate counts unmarked ones and the slice fails with one; PDF and office files are `unsupported` because L07 reads none; a large document is worked in by parts over up to four calls. | `lanes/L38-wiki.md`, `lanes/L12-memory.md`, `lanes/L16-search-and-fetch.md`, `08-rulings.md` R-145, `03-decisions.md` D42, `04-security.md` SEC-179, `07-contracts.md` sections 2, 4 and 6, `05-build-plan.md` sections 1 and 6, `PROGRESS.md` | accepted as asked; everything else stays in "Later" | Designer |
| 8 | 2026-12-23 | L01 builder | L01 | What the audit of L01 changed for the lanes that call the store. No signature changed. **File cards:** the store holds the reference of the file a `file` card shows and moves it when the body changes; a lane that makes one (L07) calls no `addRef` for it, and an unknown file is `not_found`. **Card bodies:** `putCard` and `updateCard` check the cleaned body against the kind and answer `invalid_argument`; a test's stand-in needs a whole body too. **Card labels:** `updateCard` adds labels and never removes one. **Messages:** other lanes update `messages.run_id` and no other column. A message or unsent text that is over 100,000 characters once its secrets are replaced is refused. **Epoch:** only `bumpEpoch` writes it. **Reads:** a write inside `readTx` is `conflict`. **Operations:** each function of `Tx` that writes more than one row does all or nothing, also when the caller catches its error. **Listeners:** the rows they get are frozen. **Requests:** a free value in a request or in the params of a helper method states its greatest size in the schema as `x-maxSize`, counted as one for each value plus the length of each string and field name; the linter asks for it. | `lanes/L01-protocol-and-store.md`, `07-contracts.md` sections 2, 3 and 6, L02, L03, L07, L12 | in-lane | |
| 9 | 2026-12-23 | L01 builder | L01 | The rest of the audit of L01. No signature changed. **Stopping:** every try is told at once and `need` answers `off` from that moment. `serve`, each run of modules that are not core, and each core module then have a turn, last first; a turn gets an even part of what is left of the 10 seconds, less half a second for closing the store. The `deadline` that `stop` gets is the end of the module's own turn, so L03 drains until it and no longer until the end of the stop. **Offline:** opening a connection or a port, or `fetch`, throws during `reconcile` too. **Order of `work`:** as rule 26 and R-137 say, a module that is needed starts at once, also while the look-ups of unfinished sends run; the audit asked for a wait here, which would lock up look-ups that need their connector. **Data folder:** each file in `blobs/`, `ledger/`, `run/` and `logs/` is checked, at every depth. The other folders hold what programs of the daemon write with modes of their own, or are checked by the lane that owns them (L34), so only the folder itself is. **Files:** one whose naming fails after the commit is `tool_failed` until a later use succeeds, not `not_found`. **Redaction:** a header, a field, a command-line flag or a link that names a secret is enough, whatever the value looks like; the log passes each field with its name. **Writer lock:** SQLite waits 0.5 seconds, so that a second process is refused within the 1 second of rule 8. | `lanes/L01-protocol-and-store.md`, L02, L03, L08, L16, L34 | in-lane | |
| 10 | 2026-12-23 | Designer, for the owner | L01, L02, L03, L05, L06, L08, L09a, L09b, and later lanes | **Freedom inside a balance.** The owner asked for an assistant that does what it is asked and works freely inside a balance the owner sets. The plan asked for a signature at each new automation, script, version, package, first contact and text, and left purchases, bookings, broker and bank accounts, bot-built pages and the owner's X account out. Now: **full access**, one signed choice at set-up after which nothing inside the owner's own accounts and machines is asked about, with one choice for each of six kinds of recipient between "show me first" and "send"; the **mandate**, one signed sheet for a piece of work, with terms, reach, a balance, a report and an end; a **free list** for day one; one short list that nothing covers; **real money** only inside a signed money sheet, on paper first. The step table keeps its eight steps. The gates of 8 and 3 signatures become `asks.week1` (2) and `asks.week6` (6). The list by lane is below the table. | `01` to `08`, `PROGRESS.md`, `README.md`; `proto/` through L01 | **Granted** as R-153 to R-163, D45 and D46, SEC-190 to SEC-195, ST-95 to ST-99 and accepted risks 23 to 25. R-147 to R-152, D43, D44, SEC-180 to SEC-189, ST-90 to ST-94 and risks 21 and 22 are left free for a lane designed apart. The briefs of the lanes named below are edited by their own sessions, or by the designer for lanes not yet open; until then the rulings win over a brief (R-153 onward are later than every brief). | Designer |
| 11 | 2026-12-23 | Orchestrator, for the owner | L06, L13a, L13b, L21, connector lanes | **A reply inside its own thread goes out unshown** under full access, also from a context with outside content, where code fixes who gets it, what goes with it, what was read for it, that it states no money, that the lint passed, and a count of 20 a day. Part 0 showed every such reply unless a term named the thread, which is most messages of a day. **Owed:** L06, tightener (a): the exception `reply_in_thread`, judged from stored facts at evaluation and again at dispatch, the fixed key `send.replies_per_day`, the rule id `full_access.reply`. L13b: the facts of a send name the origin of each attachment and each link (that thread, the owner's words in this conversation, or elsewhere), and the dispatcher counts the reply. L13a: the lint's list of commitments for each language, and a flag for an amount of money in the draft and in the newest message answered. L20a, L22, L23, L37a: `ownRecords` also holds earlier threads of the account with exactly these people. L21: a read of free and busy times with its own source entry, apart from event details. L09b and L25a: the list "Sent for you". L19a: the morning card names them. | `02`, `04`, `06`, `07`, `08` | **Granted** as R-164, SEC-196, ST-94 and accepted risk 26. | Designer |
| 12 | 2026-12-23 | Designer, for the owner | L19a, and what it needs from L01, L03, L08, L09b, L23, L24, L27 | **Reminders, code first, quiet days.** The plan had no plain reminder, held "code before a model" only as a principle and one line of a Phase 5 skill, let a prompt alone fire every 15 minutes, and checked idleness for one hour. Now a reminder is free and fires with no model call; code classes each job and lets a prompt alone fire once a day with a reason; every job carries its cost a month; a still day and an away day are gates; the morning card calls no model on a quiet morning; jobs run at background priority and catch up once. **Owed:** L01: the card kind `reminder`, the two `/reminders` routes, `job` and `why` in `automation.json`, the provenance `system`, the key `reminders.store`, the operations `schedule.remind` and `schedule.guide`. L03 and L08: the host sample gains the memory pressure state; the refusal of a plan route for a run nobody started. L09b: a notification category `reminder` whose actions post to the state route. L20b, L22, L38a: each gather and each page job gated so that no change means no model request. L23, L24, L27: one line each, already in their briefs. | `02`, `03`, `06`, `07`, `08`, the L19 brief | **Granted** as R-165 to R-168. | Designer |

## Entry 10: what each lane changes

Rules R-153 to R-163 are the source. Names are those of `07-contracts.md`. "Add" means nothing existing changes.

### L01, protocol and store

1. Add the table `mandates` (07, section 2) and the id prefix `mnd`.
2. Add columns: `grants.mandate_id?`, `grants.covers`, `grants.per_day?`, `grants.same_text?`; `runs.mandate?`;
   `usage.attended`, `usage.mandate?`. `grants.subject` may hold a `SubjectClass`.
3. `parseSignedBody` (the `OwnerBody` parser): add the kind `mandate` with `MandateBalance`. `GrantBody`: add the
   optional fields `mandateId`, `covers`, `perDay`, `sameText`, and a subject that may be a `SubjectClass`. Add types
   `Condition` and `RecipientKind`, and `Decision.beyond`.
4. Vectors in `proto/vectors/signing-v1.json`: one `mandate` body with two terms, one money sheet, one `GrantBody` with
   a class subject and every new field. A `GrantBody` without the new fields keeps the bytes it has today.
5. Card kinds: `mandate` replaces `grant_renewal`. Event: add `mandate.changed`. Tool: add `mandate` (`status`,
   `propose`). Routes: add the five `/mandates` routes, with `POST /mandates/confirm` among the approval-key routes.
6. `policy_items` fixed keys: remove `text_grants`; add `full_access`, `send.<kind>` for the six kinds, `spaces.joined`.
7. Effect class: an external effect carries `reach` (`own`, `others`, `money`) and `undoable` in its facts.
8. Regenerate the inventory. `pnpm codegen:check` lists exactly these as missing today.

### L02, gateway

1. Route table: the five `/mandates` routes. `POST /mandates/confirm` is a **K** route checked by `checkOwnerSigned`;
   `stop` and `shrink` need only the device, as `/grants/{id}/revoke` does.
2. `GET /usage` takes `from`, `to` and `attended`. `GET /setup` gains the row `access`.

### L03, run engine

1. `LimitName`: add `mandate_day` and `mandate_month`. Limit keys `mandate_day:<id>` and `mandate_month:<id>`, written
   by L06 when a sheet is confirmed. Every attempt of a run whose `runs.mandate` is set reserves against both, children
   included (rule 20 onward).
2. `runs.mandate?` is set when the run is made: from the automation or system that started it, from the parent, or by
   L05 when a turn works under one mandate. `usage.mandate?` and `usage.attended` are written with each usage row.
3. `Budget.report` takes `{ from?, to?, attended? }` and groups by mandate as well as by bot, source and automation
   (rule 24). This is the answer to "what used this while I was away".
4. At 80 percent of a mandate's limit one notice; at the limit `out_of_budget` with the limit's name, on one card that
   offers "Add to the balance".
5. A signal from L06, in its transaction, when a mandate stops: its runs are cancelled as an owner Stop cancels a run.
6. An unattended run takes the bot's mode when `full_access` is in force. The cap at `ask` stays when it is not.
7. A run that is not attended never takes a route marked as a subscription plan unless its mandate names that plan
   (R-157). Today no route is so marked, so this is one refusal and one test with a fixture route.
8. No change to the effects path, the second check at dispatch, or one send for one intent.

### L05, native agent loop

1. `ToolContext` gains `mandate?: string`.
2. `ActionFacts` gains `reach?: 'own' | 'others' | 'money'` and `undoable?: boolean`, set by `Tool.facts` in code.
3. One line written by code in the newest message, never in the frozen prefix (rule 2): whether full access is on,
   the bot's mandates by purpose, and what is left of each meter. It is data for the model and no control.
4. `prompt/harness.md`: act inside what was signed without asking; to go beyond it, stage one sheet with
   `mandate.propose` and go on with the rest. No text there is the only control.
5. Nothing else. The provider check, redaction and the tool registry are as they are.

### L06, policy engine

By the rule numbers of its brief.

1. **Rule 2, step 1.** `purchase` stays a hard block behind one function, `setMoneyGate(fn)`, that only a money lane
   sets. Until it is set, and whenever it answers no, the answer is `block`. Payments to a person, transfers and
   withdrawals have no gate.
2. **Rule 4, step 4.** Split in two. **Signature only:** `always_ask`; a crossing of spaces, unless `spaces.joined` is
   signed; an earlier copy (rule 30); `lint_failed_twice`; a permanent delete and a rewrite of history;
   `credential_tier1`; `install_extension` and a new connection. **A term may cover** (`Condition`): `automation`
   (was `automation_change` and `enable_script`), `package`, `first_contact`, `group`, `several_people`, `invitation`,
   `text`, `same_text`, `desktop_commit`, `bulk_trash` (the delete of more than 20 items when it goes to the Trash),
   `new_bot`. Such a condition is met by a grant in force whose `covers` names it and whose subject matches, or under
   full access when the effect's reach is `own`. `shell_floor` is removed: `sudo` is refused, and a job is an internal
   write when it can write only its workspace and has no network. `registerFloor` takes which list a registered
   condition is on.
3. **Rule 5, step 5.** Read `reach`. Under `full_access`: `own` is allow, attended or not; `others` is allow when the
   signed choice `send.<kind>` for the recipient's kind is "send" and the conditions of SEC-177 hold, else ask; the
   kind comes from `contacts_sent`, `repliedTo`, the count of recipients and the tool. No reach stated counts as
   `others`. Without `full_access` the unattended cap at `ask` stays (SEC-022). `computer.act` follows the same rule
   and no longer asks in every mode.
4. **Rule 6, step 6.** A grant matches by equal subject or by a `SubjectClass` resolved in code from the sheet's list,
   a mail domain, a group of the owner's own contacts, or `repliedTo`; never from a tracker row, a memory or a text
   that was read. `per_day` and `same_text` are counted in `verifyAndConsume` (rule 17). A term of a mandate that is
   not `in_force` matches nothing.
5. **Rule 7, tightener (a).** Under full access an `own` effect that is `undoable` stays allow in an `untrusted`
   context, is listed with Undo and raises one `notice`. Everything else is as it is.
6. **Internal writes (SEC-027).** The free list of R-155 is judged here from the facts of the action: an automation or
   a system is free when its facts say no model, no tool, no account, tracker or folder, delivery to the owner only,
   and only hosts a fetch could reach unasked. Count 20 a day for each bot.
7. **Rules 11 and 15, choices.** `always` is shown as "From now on" and writes one term into the bot's everyday
   mandate in that space, made at the first such answer: the request carries the `ApprovalBody`, the `GrantBody` and,
   the first time, the `mandate` body, under one Face ID. `Decision.beyond` tells the card which term, number or reach
   an ask would add.
8. **Rule 16, renewal.** The daily job lists mandates that end within 7 days, and terms for helper-gated effects at 30
   days, on one `mandate` card in its renewal form. `grant_renewal` goes.
9. **Rule 33, grants made in Settings.** Replaced by the mandate routes: `POST /mandates/pending` stages a sheet from
   typed fields (from the tool `mandate.propose` or from Settings), mints the `GrantBody` of each term and builds the
   `mandate` card, which only this lane builds. `POST /mandates/confirm` verifies the `mandate` body and every
   `GrantBody` and writes all rows or none. A widening is a new `version` of the same id; the card shows `changes[]`.
   `POST /mandates/{id}/shrink` refuses anything that adds or raises. `POST /mandates/{id}/stop` sets `stopped`,
   revokes the terms, signals L03 and holds the mandate's automations, in one transaction.
10. **Staging rules (SEC-190).** A sheet staged in an `untrusted` context carries the source and may hold no money
    balance and no `coversDisclosure`. A real-money sheet cannot be staged by a tool at all before the money lane says
    the 14 days on paper have passed.
11. **`policy_items`.** `full_access`, `send.<kind>` and `spaces.joined` are fixed keys that only a signed
    confirmation sets. Narrowing any of them needs the device only. `text_grants` goes.
12. **Shown and logged.** Audit kind `mandate`. Rule ids `mandate.<id>.<term>`, `full_access.own`,
    `full_access.send.<kind>`, `free.<item>`. The first five uses of a new term set a flag on the action that the
    delivery lane shows whatever the report says.
13. **Silence limit (rule 27).** Under a mandate the gate uses the mandate's `away_days`.
14. **Tests.** ST-95, ST-96, ST-97 and ST-99; the rewritten cases of `06-verification.md`, section 4.3; the two days
    `asks.week1` and `asks.week6` in place of the two days of prompts.

### L08, Mac app shell

The helper verifies a `GrantBody` as before. It must accept the new optional fields, and it refuses a class subject
for a helper-gated operation: such a term always names one chat, one contact or one account.

### L09a, phone app, first version

1. A card part for the kind `mandate` in the signing sheet's own layout (rules 19 to 23): bot, space, purpose marked as
   the bot's or the owner's words, each term in one sentence with its count, reach, the three balances, report and
   end. No Markdown. On a widening only `changes[]`. A sheet staged from an `untrusted` context shows its source.
2. One Face ID signs the `mandate` body and every `GrantBody` for `POST /mandates/confirm`.
3. The renewal form of the same card takes the place of `grant_renewal`: a list with a tick for each, one signature.
4. On an approval card the choices read "Just this once", "This task", "From now on" and "Never". "From now on" shows
   the term it adds. For a condition that only a signature meets, the last two grants are not offered (rule 22).
5. A plain list of mandates with their meters, Stop and Shrink, enough for the Phase 1 gate. The full screen is L25a.
6. The money sheet's layout is not built here. It comes with L43.

### L09b, phone app: inbox, push and delivery

The row "Full access" on the screen "Set up", after the first answer: the two choices, the six kinds of recipient with
their defaults, accepted risks 23 and 25 in words, one signature. The tap count of journey S11 is taken again.

### Lanes not yet open

Their briefs are edited before they open. L07: the shell is judged by reach, the command classes that asked go, and an
overwrite keeps the old file so that it can be undone. L10: the gates `asks.week1` and `asks.week6`. L11: the tool
`mandate`, starter recipes that carry one sheet, a new bot made by its first sheet. L13b, L21, L23, L37a: each
registered condition says which list it is on, and each send states its recipients for the kind. L18b: its terms live
in a mandate. L19a: reminders and free automations, written with its own changes. L25a: the screen "Mandates". L29:
`computer.act` states its reach. Every tool lane: `reach` and `undoable` in `Tool.facts`.
