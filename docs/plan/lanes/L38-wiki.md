# L38. The wiki

| | |
|---|---|
| Phase | 3 |
| Size | M for each slice |
| Needs | L38a: L12, L19a, L20a, L21, L91a (the row of rule 36). L38b: L16, L38a. L38c: L38b, L21, L22, L23; its Telegram file also L37a |
| Unblocks | nothing |
| Branch | `lane/L38-wiki`; L38c: `lane/L38c-wiki-feeds` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Each space has a small wiki that a nightly job writes from the mail of that space: one page for each person, company
and project that matters, each line with the mail behind it. A bot answers "where do we stand with them?" by
reading one page and does not search old mail each time. The owner reads the pages in the app, opens the source of any
line, and takes a line, a source or a page out. The pattern is the public "LLM wiki" note: sources that never change,
pages a model maintains, a short file of conventions (D42). He is offered it once, turns it on with one signature,
and from then on gives it nothing: pages for people and companies begin by themselves, and any other page by its
name alone (R-512).

## Slices

L38b starts when L38a has passed its audit.

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L38a | 3 | L12, L19a, L20a, L21, L91a | 1 to 25, 36 to 38, 40, 41 | all but the three L38b adds | first table | first list |
| L38b | 3 | L16, L38a | 26 to 35, 39, and the words of rules 36 and 37 | three new ones, and it extends L38a's | second table | second list |
| L38c | 3 | L38b, L21, L22, L23 | 42 to 51 | `daemon/src/wiki/feeds/`, and it extends L38a's | third table | third list |

## What is there already

Read on `build/next` at `8cb0fa9e`. Where the plan and the code differ, the code is the fact.

| Fact | Where | What follows |
|---|---|---|
| Nothing of the wiki is built | `daemon/src/` | Both slices start from the contracts |
| L16 is merged and provides the owner's fetch as a port | `daemon/src/web/module.ts` (`fetchPage`) | What "Owed by other lanes" asks of L16 is paid; rule 28 calls the port and builds no fetch |
| L04's gate for each attempt is built, with the bytes of the request and its upper bound | `daemon/src/models/types.ts` (`AttemptGate.before`, `worstCaseMicro`) | Rule 16 passes its own gate with each request; nothing is owed by L04 |
| L12 is in work: its purge takes places, and it hands the owner's own words to a sink in the transaction of its capture | its branch (`PurgePlace` in `daemon/src/ports.ts`, `onOwnerWords`) | L38a registers its place, L38b its sink, once L12 is merged. If `hide` and `derived` are not on `PurgePlace` by then, that is a change request to L12 before the first test |
| L19a, L20a and L21 are not built | `PROGRESS.md` | The job, the mail and `People` are taken from their "Interfaces"; `sent` on `MailSummary` is still owed by L20 |

## What only the owner can give

| What | When | Without it |
|---|---|---|
| "Yes" and one signature for a space, when it is offered (rule 36) | Three days after its first mail account | No page is written; the bots answer from recall and search |
| Whether Personal gets a wiki as well as Work | At that space's own offer | Off |
| Nothing else. No page, kind, domain or alias has to be given, and none of them is a form | | |
| L38c: "Yes" and one signature for each further kind, when it is offered | When Slack, texts or the calendar are connected and their lane has landed | That kind is not read; mail and what he adds still are |

## Read first

- `02-architecture.md` sections 5 (labels) and 7.5; `03-decisions.md` D09, D10, D12, D42
- `08-rulings.md` R-014, R-022, R-023, R-025, R-042, R-043, R-101, R-114, R-145, R-167, R-512
- L38c: R-515; R-140, R-312; "Interfaces" of L20 (`NewItem`, `MessageFacts`, `sourceRef`), L21 (`list`, `People`), L22,
  L23 and L37 (their message sources), L80 (what intake and the late catch mark)
- `07-contracts.md` section 1; section 2 (the five `wiki_` tables, `cursors`, `entities`, `policy_items`, "Content
  marks"); section 4 (`/wiki/...`); section 6 (`wiki`); section 7 (`Labels`, `Tool`, `DaemonModule`,
  `registerSystemJob`, `MailRef`); sections 10 and 11
- `04-security.md` SEC-027, SEC-111, SEC-119, SEC-152, SEC-179; ST-89
- `06-verification.md` sections 2, 4.10 and 4.13 (row "Digests of sessions, wiki pages")
- "Interfaces" of L03 (`Budget`, system jobs), L04 (`AttemptGate`), L11 (`HomeRepo`, `SpaceContext`), L12 (`Retriever`,
  `PurgePlace` with `derived` and `hide`, rules 22 to 26), L20 (`MailConnector`, `MailSummary` with `sent`,
  `MailMessage`, rules 1, 6 and 12) and L21 (`People`)
- L38b: `08-rulings.md` R-140; `04-security.md` SEC-028; `07-contracts.md` section 1 ("Message blocks"); "Interfaces"
  of L01 (`BlobStore`), L12 (`onOwnerWords`, rules 5, 7, 19 and 22) and L16 (`fetchPage`, `FetchItem`)

## In scope

- The five tables; the nightly job that scans mail and writes pages; the `wiki` tool, which only reads; the wiki's part
  in forget and purge; the switch that turns the wiki of a space on.
- In both apps, "Wiki" in the memory sheet of L12: the switch, the index, a page, the source of a line, "Start a page"
  with one field, and forget and purge through L12's own routes. The offer of rule 36 as one row of Today.
- L38b: text files and web pages the owner adds by hand, in either app or in the owner's own words to a bot; the
  owner's own messages in chats of the space as sources; "Correct" on a line.

## Out of scope

| Do not add | Owner |
|---|---|
| A page line in automatic recall, in the prefix or in any always-loaded file | nobody (R-145) |
| A `wiki` operation that writes, fetches or stores a file; a source that a model decided to add | nobody (R-145, SEC-027) |
| A graph view, embeddings, a second search engine, pages shared between spaces | nobody |
| A picker of kinds; a field for domains or aliases | nobody (R-512) |
| A page for a trip | "Later": a trip is its tracker and card in L93 (rule 40) |
| Everything under "Later" below | a change request once this lane is used |

## Later

Built in neither slice (D42).

- **As sources:** tool results, private threads, tracker rows and revisions (these never, rule 47); PDF and office
  files; mail older than 30 days or from before an account was connected. Slack, Telegram, texts, ended events and
  what a bot found are L38c (R-515).
- **As pages:** one made from a tracker row; `file_answer`; the kinds `answer`, `topic` and `trip`.
- **As features:** tracker values in "Known"; undo of a change; an owner line with no source; a correction that outlives
  a purge of its page; a weekly check by a model; joining two pages; wiki questions on the Monday list; pages ordered
  by last read; an export of the pages as files, which would be a copy that forget and purge cannot reach.

## Interfaces

**Where things are.** Pages are rows. The only file is `spaces/<space>/wiki/WIKI.md` in `home/`: the conventions (what
deserves a line, how a line is worded), shipped from `recipes/wiki/WIKI.md`, at most 2,000 characters, changed by the
owner through L11's home routes and by nobody else. Pages and sources are never in git, so a purge rewrites no history
for them.

**Tables**, as in contracts section 2. Ids: `wkp` page, `wks` source, `wkl` line.

| Table | Holds |
|---|---|
| `wiki_pages` | one row for each page and each person who may get one: kind, anchor, title, aliases (for a company its mail domains), `rev`, state (`candidate`, `live`, `closed`), `closed_by?`, labels |
| `wiki_sources` | one row for each mail message used: its whole `MailRef`, the account and its `binding`, `item_digest`, labels, state (`present`, `gone`, `refused`, `blocked`). The mail itself is never copied |
| `wiki_links` | which source belongs to which page, and whether it has been worked in: `waiting`, `claimed`, `done`, `failed` |
| `wiki_lines` | the lines: page, section, text, 1 to 3 source ids, `hidden_by?` |
| `wiki_nights` | one row for each owner-local date: `calls`, `micro` (rule 16) |

`item_digest` is the HMAC under `meta.digest_key` of `mail:<account id>:<message id>`, and `title_key` that of the
title in lower case. Both are `metadata`, so a row that lost its text can still say "never again". The ledger carries
a source as `wiki:<space>:<item_digest>`, so an older copy knows in which space to block it.

```ts
type PageKind = 'person' | 'company' | 'project';
interface PageDraft {                       // what the model may return; anything else fails the schema
  add: { section: string; text: string; sources: string[]; against?: string }[];   // against: L38b, rule 34
  drop: { line: string; by: number }[] }    // line: a wkl_ id of this page; by: the index in `add` that replaces it
interface Wiki {                            // the port `wiki`; every reader goes through these three
  index(ctx: SpaceContext, q: { kind?: PageKind; query?: string }): Promise<{ text: string; labels: Labels }>;
  page(ctx: SpaceContext, pageId: string): Promise<{ text: string; labels: Labels } | null>;
  source(ctx: SpaceContext, sourceId: string, offset?: number): Promise<{ state: 'present' | 'gone'; changed: boolean;
    kind: 'mail' | 'added' | 'said' | 'slack' | 'telegram' | 'text' | 'event' | 'found';   // the last five: L38c
    message?: MailMessage;                                         // mail
    text?: string; nextOffset?: number; labels: Labels }> }        // added and said, L38b
// the one place that changes lines, links and rev; the job, purge and, in L38b, the owner's correction all call it
type CheckedLine = { section: string; text: string; sources: string[]; against?: string };   // passed rules 11 and 12
function publish(t: Tx, c: { pageId: string; baseRev: number; add: CheckedLine[]; drop: string[];
  read: { source: string; to?: number }[];           // the links worked in; `to`: how far, for an added source (L38b)
  edit?: { line: string; text: string } }): 'published' | 'stale';                           // edit: L38b, rule 33
```

| Tool `wiki` (deferred) | Parameters | Effect | Result |
|---|---|---|---|
| `index` | `kind?`, `query?` | `read` | at most 40 pages: id, kind, title, date, number of lines. `query` matches titles and aliases |
| `page` | `page` (a `wkp_` id) | `read` | "Known", the lines by section, each with its source ids, then "Related"; at most 2,500 tokens |
| `source` | `source` (a `wks_` id), `offset?` | `read` | the mail as `mail.read` gives it, or `gone`; in L38b also stored text from `offset`, at most 2,500 tokens, or the owner's words |

Labels are `per_result`. A page always carries its space, `private`, `untrusted` and the store `wiki` in
`privateSources`, and with them the labels of every source that was ever worked into it, of the facts under "Known"
and of every name it shows. The index carries `private` and the labels of its names; a source carries its own. The
tool's one-line description, written here and pinned, is: "Pages on people, companies and projects of this
space, each line with its source. Read one before you answer where things stand."

| Route (paired app only) | Body or query | Result |
|---|---|---|
| `GET /wiki/{space}` | `kind?`, `q?` | on or off; the whole index, which the tool alone cuts to 40; last night's counts (attempts, written, refused, waiting) |
| `GET /wiki/{space}/pages/{id}` | none | the page with "Known"; each line with its sources and whether each opens |
| `GET /wiki/{space}/sources/{id}` | none | the mail, or `gone`; `changed` when it no longer reads as it did |
| `POST /wiki/{space}/pages` | `clientOpId`, `name`; or `pageId` with `kind` to change the kind of a page without lines; or `pageId` with one `alias` or `domain` to add | `{ pageId, kind }`, or `conflict` when the title or an alias is in use |

The switch is the policy item `wiki.<space>`. Whether the offer of rule 36 was made and how it was answered is one
row of `owner_state`, `wiki.offer`, for each space. Forget is L12's `/memory/forget` with `wkl_` and `wkp_` ids, purge its
`/memory/purge` with those and `wks_`. Every id in a path or a body is checked in the transaction that uses it: it is
of `{space}`, of the kind the route names, a line on the page named, a person of that space.

**Module** `wiki`, not core. It provides `wiki` and requires `memoryService`, `retriever`, `purger`, `homeRepo`,
`people`, `budget`, `modelClient` and the mail connector. In `wire` it registers the tool, the routes, the system job,
its `PurgePlace`, its `People.onJoined` hook and a `HomeRepo.addCheck` for the size of `WIKI.md`, which is committed
once, when a space is first switched on (verb `create`, actor `system:wiki`). The `PurgePlace` is plain SQL, so L12's
purge runs it also when the module is off; the tool then answers `tool_failed`.

**L38b adds** to these, and no table, tool operation or job:

| To | What |
|---|---|
| `wiki_sources` | `kind` (`mail`, `added`, `said`); `title?` and `blob?` for `added`; `text?` for `said`; in `ref` every address and chat message it came from, and in `blocked_by` those of them that are forgotten; the state `fetching` |
| `wiki_links` | `read_to`: how far an added source has been worked into that page |
| `wiki_lines` | `by_owner`; `against?`, the owner line a later line disagrees with |
| `wiki.<space>` | its signed value lists the kinds that are read; `said` is read only when it is listed |
| `GET /wiki/{space}`, `GET .../sources/{id}` | added sources that are on no page; the whole stored text of an added source, a said one's words. `offset` is the tool's alone |

| Route (paired app only) | Body | Result |
|---|---|---|
| `POST /wiki/{space}/sources` | `clientOpId`, `pages[]?`, and one of `blob` (a text or Markdown file this app uploaded), `url`, or `source` (an added one, to put it on more pages) | `{ sourceId, state }`; `unsupported` for another kind of file; `conflict` for text that was purged |
| `PUT /wiki/{space}/pages/{id}/lines/{line}` | `clientOpId`, `rev`, `text` | `{ rev }`, or `conflict` with the page as it now is |

**Owed by other lanes.** L20: `sent` on `MailSummary`. L12: `hide` inside the transaction of a
forget or of its undo, with `undone` only when no other forget names the id; a purge card that searches for the exact
text of each line `derived` names; for L38b `onOwnerWords`, once for each message the owner typed or spoke, with the
addresses in those words only, never for a forwarded message or one a forget or a purge names. L16: `fetchPage(space,
url, 'owner')`, the function behind `web_fetch.fetch`. L04, whatever its reservations become: `before` runs for every
attempt, and `worstCaseMicro` prices the request as sent at the gate's own `ratio`, with the output limit. L03 owes
nothing.

## Behaviour

### What becomes a page

| # | Rule |
|---|---|
| 1 | **Off until the owner turns it on.** The wiki of a space does nothing until the policy item `wiki.<space>` is in force: one item, staged and signed like any policy change, and the only signature this lane asks for. Its sheet says that mail of this space from the last 30 days on is read at night by the background model, and names that model. This is the allowance SEC-111 asks for. Switched off, nothing is scanned or written and the pages stay readable. |
| 2 | **One guard.** The scan, a model call and what the owner adds or corrects each note, when they begin, the `signature` of the switch in force and, for mail, the account's `binding` and the `generation` of the account and of its suite. Before each request and in the commit, code checks that these are unchanged and the account usable; if not, the work is thrown away and no position moves, also when the wiki is on again by then. Forget, purge, undo, replay, giving claims back and the allowance never wait for the switch. |
| 3 | **The scan** is the first part of the job `wiki-write` and calls no model. For each mail account of a space that is on, it asks `MailConnector.search` for one owner-local day at a time (`after`, `before`, limit 100), from the day after its position to today, at most 31 days a night. The position, in `cursors` (stream `wiki`) for the account and its `binding`, is the last day that had ended when it was read, so the day before is read again whole. The first position is the later of 30 days before the switch and the day the account was connected to this space, so mail of that day and before it, the day of a move too, is never read here. A day that returns 100 results is named in health as possibly incomplete. |
| 4 | **Which mail counts.** The owner's own: a message the provider holds as sent from this account (`sent`); an owner address in the From line proves nothing. An incoming one only when its sender, by exact handle, is a person with a row in `wiki_pages`, which only mail the owner sent to that person or the owner's "Start a page" makes. Within a day the owner's own mail is taken first. |
| 5 | **Code links a message to pages; no model does.** |

| Kind | Anchor | Begins | A message is linked when |
|---|---|---|---|
| `person` | a person of `People` | the owner has sent the person mail on two different owner-local dates, or the owner starts it | the person sent it, or the owner sent it to the person (To), by exact handle |
| `company` | the title | by itself (rule 38), or the owner starts it by its name (rule 37) | the sender's domain, or for the owner's mail a recipient's, is one of its domains |
| `project` | the title | the owner starts it by its name (rule 37); up to 5 aliases, each added by saying or by one tap (rule 39) | the title or an alias stands in the subject as whole words, case ignored |

| # | Rule |
|---|---|
| 6 | A person the owner wrote to who has no page yet has a `candidate` row, shown nowhere; an unknown recipient is added with `People.ensure`, origin `untrusted`. A message with no link makes no source row; one linked to three pages has one source row and three links. Source row, links and position are written in one transaction for each day, and `item_digest` is unique in a space, so a second delivery of a day adds nothing. |
| 7 | The title and each alias of a company or a project are unique in their space, checked in the transaction that starts the page (`conflict` otherwise). A person's page is known by its anchor, so two people may share a name. When `People` joins two persons, the page of the one that went away is closed and its sources wait for the page of the other. |

### How a page is written

| # | Rule |
|---|---|
| 8 | The second part of `wiki-write` (`daily@02:30`) takes the `live` pages with waiting sources, the oldest waiting source first, and makes no model call when nothing waits. Only this job calls a model; nothing in this lane does so at the owner's request. |
| 9 | **Claim.** One transaction marks the page's oldest waiting links `claimed` and notes the page's `rev`; it spends nothing. The job then reads each claimed message with `MailConnector.read`. An incoming one whose `notes.authenticated` is not `pass` becomes `refused`; one the service no longer has becomes `gone`; neither is sent. |
| 10 | **One call for each page**, on the background model, without tools, at most 8,000 tokens in and 1,500 out. It holds `WIKI.md`, the page's lines that are not hidden with their ids, and the claimed messages as quoted data, oldest first, each `text` cut to 4,000 characters, as many whole messages as fit. No fact is sent. The provider is chosen with `allowedChain` over the labels of all that is sent (R-114); with none allowed nothing is sent, the links wait and health names the reason. |
| 11 | **Code checks every added line.** One line of plain text, at most 200 characters, without markup, brackets or a web link. It names 1 to 3 different sources, each sent in this call. Every number, amount, date, weekday or month name, number written as a word, mail address and web host on the line must stand as a whole value in the text that was sent of **each** source it names: digits with their sign, decimal point and unit or currency (a thousands separator may differ), a date as the same day, month and year in any form, an address or host letter for letter. A value that reads two ways fails. The section is one the kind has. A line that fails is left out and counted; the rest of the draft stands. |
| 12 | **Never on a page:** what R-025 calls sensitive, codes, passwords, and payment or account details. The model is told so, and code leaves out any line that the redactor would change, that holds an IBAN or a run of 9 or more digits, or that holds a word of the shipped list `never.yaml` (health, pay and debt, identity papers, home address). The same test runs over every field that is shown: a title, an alias, a person's name, "Known" and "Related". A title the owner types that fails is refused, a name that fails is shown as "Unnamed", and all of it is shown as plain text. The redactor also runs over the request. |
| 13 | **A line stays unless the draft drops it by id.** A drop counts only with its replacement: the line its `by` names passed rules 11 and 12 and is written. A draft that drops more than a third of the page's lines changes nothing and is counted. A page holds at most 24 lines; added lines beyond that are left out, their drops with them. |
| 14 | **Publish** is one transaction and the only way lines change. It goes ahead only when rule 2 holds, the page is `live`, its `rev` is the one noted, and every source that was sent is still `present`. Then it writes the lines, sets the links `done`, adds the sources' labels to the page's, raises `rev`, and writes one `memory_audit` row of op `wiki` with ids and counts. Otherwise it writes nothing, and of its links those still `claimed` return to `waiting`. |
| 15 | A crash before that transaction loses the answer and nothing else: at a start claimed links return to `waiting`, and a later attempt is a new call that counts. A failed call or a refused draft raises `failures` on its links; at three they are `failed` and listed in health. |
| 16 | **The ceiling: one allowance for each owner-local date**, kept in `wiki_nights`, for both spaces: at most 20 attempts and 100,000 micro-dollars. The job passes its own `AttemptGate` with each request, so L04 asks it before every attempt at a provider, a fail-over too. Its `ratio` is 1, a token for each byte of the request as sent, so `worstCaseMicro` is an upper bound and no estimate. `before` adds 1 to `calls` and that bound to `micro` in one transaction, or throws `out_of_budget` when a limit would be passed, and then reserves the bound with `Budget.reserve` as any unattended call does; a refusal there gives the row back and ends the night. `after` settles and puts the real cost in the row, or gives the row back when nothing was sent. After a crash the row keeps the bound, as L03 settles the reservation (SEC-119). |

### How a page is used

| # | Rule |
|---|---|
| 17 | **No line of a page is in automatic recall, in the prefix or in `chunks`.** A page is read with `wiki.page`, and the result sets the page's labels on the context, exactly as reading the mail would (R-022). Its text is quoted data. |
| 18 | **"Known"** is drawn at each read and never stored: at most 6 current facts from L12's `Retriever` (`kinds: ['fact']`, `purpose: 'tool'`) whose subject is the page's title, an alias or one of the person's names, only from the scope `owner` and the space's own, of sensitivity `normal`. So the tool and the app show the same, and nothing that one bot alone was told. It stands first, under a line written by code: "From the owner's own facts. These win over the lines below." A page just started shows it at once. |
| 19 | A page is a way to the source and not a proof. The result ends with a line written by code: "Take figures, dates and promises from the source (`wiki.source`), not from this page." That is advice: **nothing here checks a draft against a page or a source**; only L24 checks a company figure, against its approved row. After a read the context is `private` and `untrusted`, so a send asks unless a grant that covers tainted contexts carries it, and then a draft can repeat an old date from a page, which is accepted (ST-89). |
| 20 | `wiki.source` and the source route open a source by its id and the caller's space, through the account stored on the row and never another, also after the owner moved the account (SEC-152). A source of another space, of an account that left the space or of another `binding`, and a `blocked` one, answer `gone` and no server is asked. `changed` is set when the text read now has another digest than at the first read. A source that is `gone` or `changed` leaves its lines, each marked so; a rebuild uses only sources that still read. |
| 21 | **Links are drawn, not written.** Under its lines a page lists "Related": the live pages of the space that share most sources with it, at most 8. A page without lines says what it waits for: sources to be written tonight, or mail from now on. |

### Taking things out

Forget and purge reach the wiki through L12 alone (its rules 22 to 26, and `hide`, `derived` and `remove` of
`PurgePlace`); the wiki has no delete route. Each change below raises `rev`, so a job that read the page before it
publishes nothing.

| Named | Forget (undo returns it) | Purge (signed, final) |
|---|---|---|
| a line `wkl_` | hidden at once from the tool, the routes and the job; the row is kept | the sheet offers the purge of the sources it names; a line id in a purge deletes that row and no more |
| a source `wks_` | `unsupported` | see rule 22 |
| a page `wkp_` | closed: not read, not written, not in the index; the rows are kept | lines, title, aliases and links are deleted, and the sources that only this page held are purged with it; the row stays `closed` with its anchor or `title_key` |

| # | Rule |
|---|---|
| 22 | **Purge goes by source, and a page stands or falls as a whole.** A model saw the whole page at every write, so any line may carry something of any source worked into it. When a source is purged, every line of every page it was worked into is deleted, hidden ones too; the source row loses its links and keeps `id`, `space`, `item_digest`, `blocked_by`, `state` and `created_at`, with `kind` set to `mail`, `at` to `created_at`, `by_owner` to 0, `labels` to empty and the rest to null; and the other sources of those pages go back to `waiting`, so the pages are written again under rule 16. The scan never takes a message whose `item_digest` is blocked. The card lists the lines that go and says that the pages are written again, that the mail at the service stays, and that page text a bot read earlier stays in its thread unless the owner ticks it. |
| 23 | `derived(refs)` gives L12, before the purge is recorded, the lines that go, for a page the sources that no other page holds, and `wiki:<space>:<item_digest>` for each source. That choice is made once: on no copy does `remove` choose a further source. It does the sources first, by rule 22, finding each by id or digest and following that copy's own links; then it deletes a named line and closes a named page. For a digest it does not find it adds a blocked row, so a restored copy cannot take the mail again. `find` searches line text, titles and aliases. |
| 24 | **Forget hides in place.** `hide` runs inside L12's transaction of the forget and sets `hidden_by` or `closed_by`; with `undone` it lifts them. A hidden line is not shown, not sent and cannot be dropped, and keeps its place among the 24 until a purge takes its page. A forgotten page keeps its rows: "Start a page" for it answers `conflict` and points to the undo, and only a purged page starts again, empty. A purge wins over a forget. |
| 25 | After a restore L12 applies the ledger before anything is read. Claimed links return to `waiting` and every account starts from its restored position, which rule 6 makes safe to read twice. A purge that arrives only as bare ids from an app, the ledger copy being lost (R-043), cannot block a message the copy has not scanned yet, and the restore report says so. |

### L38b: what the owner adds, says and corrects

| # | Rule |
|---|---|
| 26 | Rules 1 to 25 stand for all three kinds of source, and in a call each item is marked by its kind. What the owner adds or corrects spends nothing of rule 16. Rule 2 also asks that the switch lists the kind of every source ever worked into the page, so a page that holds what was said waits while `said` is not signed. A `blob` must be a file that a paired app uploaded and whose labels name no other space; a page named must be live, a `source` added and `present`, a line visible. |
| 27 | (R-676.3 goes first: no phrases, the bot does it by its tool.) **Adding is the owner's act and never a model's.** In the app: "Add to wiki" with a file or an address. In a chat: the owner's own words begin with a phrase of the class `wiki_add` in `recipes/wiki/triggers.yaml`, and the message holds exactly one thing to add, an attachment or an address that stands in those same words. Code finds this in L12's `onOwnerWords`; no tool call can. With none or several, nothing is added. Either way code writes one line into the message, `<wiki>added: wks_...</wiki>`, `<wiki>fetching</wiki>` or the reason, so the bot confirms only what happened. A phrase or an address in pasted, quoted or forwarded text, in a private thread, or in anything the owner did not type or speak, does nothing. |
| 28 | **An address is fetched once, through L16.** One the redactor would change is refused. The source row is written as `fetching`, with the HMAC of its own id as `item_digest` for now, and the answer says so. Right before the one call of `fetchPage(space, url, 'owner')`, and again when it returns, code checks that the row is still `fetching` and that rule 2 holds. It is `web_fetch.fetch` for an address that came unchanged from the owner (SEC-028), under every guard of L16. `not_read` or an error stores nothing and deletes the row; the owner is told the outcome either way. A `fetching` row found at a start is deleted and the owner told "interrupted": no second fetch without a new act of the owner, and nothing else in this lane fetches. |
| 29 | **One stored copy that never changes.** The text of the file, or what the one call of L16 returned, passes the redactor, is cut to 48,000 characters and stored as the wiki's own blob; a page L16 had to cut is shown as "cut". `title` is the file's name or the page's title, at most 120 characters, under rule 12. A text or Markdown file of at most 1 MB is taken; a PDF or an office file answers `unsupported`. A file is `private` and `untrusted`, a web page `untrusted`. One transaction stores it, sets `item_digest` to the HMAC of `added:<sha256 of the stored text>` and links the pages that are still live. The same text again, also from another address or message, is the source it already is, which takes the new pages, origins and labels. Text that was purged or is forgotten answers `conflict`. |
| 30 | **The owner says which pages.** `pages[]` in the app; in a chat, the live pages whose title, alias or person's full name stands in the owner's own words of that message. With none the source is stored and listed in the sheet as "Not on a page yet", where the owner picks. An added source begins no page. |
| 31 | **Worked in by parts.** A call takes from one added source the next piece that fits under rule 10's cap, at most 12,000 characters, cut at a line end where there is one and between two characters where not (rule 10's 4,000 is for mail). When nothing fits, the page is reported as deferred and the job goes on to the next. Rule 11 checks a line against the piece that was sent. Only a publish that wins moves `read_to`, by exactly that piece, so each piece is worked in once; a retry may send it again and counts again. The link is `done` at the end, and a rebuild begins at 0. |
| 32 | **What the owner says.** L12 calls `onOwnerWords` in the transaction of its capture, with the owner's typed and spoken words outside pasted and quoted ranges, never for a private thread or its child (R-140) nor for an "only you" message (its rule 7), by phrase or by reading. The wiki makes a source of kind `said` only when `said` is in the signed switch, the thread's space is the page's, and the words name a live page: its title, an alias, a person's full name, or a first name that exactly one live person page of the space has. It stores those words, at most 4,000 characters, redacted, in `text`, with the message id in `ref`. One message is one source, and it begins no page. |
| 33 | **Correcting a line.** "Correct" on a line sends the new text with the page's `rev`: one line of plain text, at most 200 characters, that passes rule 12, or it is refused with the reason. Rule 11 does not check it: it is the owner's statement, shown to people and to bots as "corrected by the owner", with its sources as what it was first written from. `publish` writes it: the line keeps its id and place, becomes an owner line, and loses its own `against` and every `against` that names it. A `rev` that has moved answers `conflict`. There is no undo; the owner corrects again, or forgets the line. |
| 34 | **The job never changes an owner line.** It is sent marked as the owner's. A drop that names it is left out and counted, and the rest of the draft stands. Owner lines do not count toward the third of rule 13. A line that disagrees names the owner line in `against`; `publish` takes that only for an owner line of this page that is not hidden and puts the line into the section "open". The mark at the owner line, "a later source says otherwise", is drawn at each read and only while both lines are visible, and the `against` of a hidden pair is not sent to the model. Code cannot see a disagreement the model does not mark: the second gate list measures that on its fixture and proves no more. |
| 35 | **Purge and forget.** Rules 22 to 24 hold for all kinds and for owner lines: a purge deletes every line of the page, corrections too, and the card lists each correction that goes, so the owner can note it again. A purged added source gives up its stored copy (`dropRef`) and its title; the card names what stays: the file in its chat message and L16's cached copy. A purge or a forget in L12 that names a chat message reaches every source that came from it through `derived`, which names them, and `hide`; a `fetching` row is deleted. While any of its origins is forgotten the whole source is `blocked`, its text kept, and the card says so. Each page it was worked into then hides its lines, corrections and marks and is not written; it still shows why, "Known" and its other sources that open, and offers undo and purge. `find` also searches the titles, addresses and stored text of sources. Words narrowed later count as forgotten: their source is blocked, their lines go from the page, and a write in work with them is dropped. |

### Offered once, and started by a name (R-512)

| # | Rule |
|---|---|
| 36 | **Offered once, not hidden.** Three days after the first mail account of a space is connected, code puts one row into Today, as a row and never as a notice: "Keep pages on the people and companies in your Work mail? I would read the last 30 days at night with [model], for at most 0.10 dollars a night." "Yes" opens the sheet of rule 1 for its one signature; "No" ends the offer for that space for good. "Keep a wiki for Work", in his own words in a chat (L38b), opens the same sheet. Before the offer and after "No" the switch stands in the memory sheet. |
| 37 | (R-676.3 goes first.) **A page is started by its name alone.** "Start a page on Harbor" in his own words (L38b, the class `wiki_page` of `triggers.yaml`), or "Start a page" in the app with one field. Code decides the kind: exactly one person of the space with that full name is a person page; a name that equals a registrable domain, or its first label, of the handles of people the owner has sent mail to is a company page with that domain; anything else is a project whose title is its only alias. The answer names the kind in one line with Undo, and while the page has no line "It is a company" or "It is a project" changes it. No kind is picked and no domain is typed. |
| 38 | **A company page begins by itself** when the owner has sent mail to two different persons at one registrable domain on two different owner-local dates, and the domain is neither his own nor in the shipped list of mailbox providers (`recipes/wiki/mailbox-domains.txt`, taken with the pinned public suffix list). Its title is the domain's first label until he renames it; a rename is one line under rule 12. Mail of strangers begins none. |
| 39 | **More names by saying** (L38b). "Harbor is also called H2", in his own words, adds an alias to the page those words name, and on the page "Also called" takes one. A project keeps at most 5; a company takes a further domain the same way. Rule 7's test for a name in use holds. |
| 40 | **No page for a trip.** A trip is rows of the trips tracker and its card (L93). The kind is not built. Once L93 is merged, "Start a page" with the name of a trip of that tracker answers with the trip's card; before that the name starts a project. |
| 41 | **Outside the two numbers of a quiet day.** The night's writing is a daily piece of writing the owner asked for (R-167): the meter shows it apart under its name, and the line that greets him after a day away counts it. A night with nothing waiting stays at 0 requests, and nothing of this lane runs between nights. |

### L38c: Slack, Telegram, texts, the calendar and what a bot found (R-515)

```ts
interface WikiFeed { kind: 'slack' | 'telegram' | 'text' | 'event';          // one file each; `found` has no scan
  scan(account: string, day: string): Promise<FeedItem[]>;                    // code only; no model, no fetch of a link
  read(ref: string): Promise<{ text: string; by: string | 'owner' } | 'gone'> }
interface FeedItem { ref: string; at: number; by: string | 'owner'; text: string; people: Handle[]; title?: string;
  labels: Labels }                                                            // one writer for each item (rule 45)
function registerWikiFeed(feed: WikiFeed): void;                              // in `wire`, only when its lane's port is there
```

`wiki_sources` gains `by` (an `entities` id, or `owner`) and, for `found`, the bot and the run. No new table, tool
operation or job: the scan and the night of L38a call the feeds.

| # | Rule |
|---|---|
| 42 | **A kind is read only when it is signed.** The signed value of `wiki.<space>` lists the kinds (rule 26). When a lane has landed and the space has an account of its kind, the offer of rule 36 comes once for that kind, as a row: "Also read your Work Slack for the pages?" One signature; "No" for good. A feed whose lane is not merged is not registered, and its kind cannot be signed. |
| 43 | **Which lane, which items.** The table below. Rule 4 holds for each: the owner's own, and of other people only those who have a page. |

| Kind | From | One source is | It counts when |
|---|---|---|---|
| `slack` | L22 | one thread, or one day of a direct conversation or of a channel, as one text of at most 4,000 characters for each writer | the owner wrote in it, or it is a direct conversation with a person who has a page. Of a channel only the owner's own messages and those of people with a page are taken |
| `telegram` | L37a | the same | the same. Built when L37a is merged |
| `text` | L23 | one day of a conversation with one person, for each writer | a direct conversation with a person who has a page; of a group only the owner's own messages |
| `event` | L21 | an ended event, put into one sentence by code: title, day, the people on it, the place | a person on it has a page, or the title holds a project's title or alias as whole words. Its description is other people's text and is sent as quoted data |
| `found` | a bot's answer | one message of a bot, as stored | only by rule 46 |

| # | Rule |
|---|---|
| 44 | **Linking is code** (rule 5). A person by the exact handle of that kind, joined through `People`. A project by its title or an alias in the item's text or the event's title. A company only through its people: a Slack or a telephone handle has no mail domain, so such an item is linked to a company page when its writer's mail handle, known to `People`, is of that company's domain. The scan follows rule 3 with one position for each account and kind, and rule 6 with the digest of `<kind>:<account>:<item>`. |
| 45 | **Whose words.** Every source has one writer, `by`. A line whose sources are all the owner's stands plain. Any other shows "according to [name], [day]", drawn by code at each read from the source rows and never written by the model; a line from `found` shows "found by [bot], [day]" and opens the message. Rule 11 checks a line against each source it names. |
| 46 | **What a bot found enters by his act alone.** "Add that to the wiki", in his own words as the next message after a bot's answer or as an answer to it, or "Add to wiki" on that message in the app, stores that one message as a source of kind `found`, with the run's labels, on the pages his words name (rule 30). A rule of a task in his own words ("put what you find on Harbor's page") does the same for each result of that task and stands as a line of the task's note. No tool, run or model adds one, also not after reading a page that asks for it. |
| 47 | **What never enters,** checked by code before a source row is written: an item of a private thread or an "only you" message (R-140); a row or a revision of any tracker; an item that the vault's intake or late catch marked, which is `refused`; words of a person without a page; an item of the other space or of an account that is not of this space. The redactor runs over every text as in rule 12. |
| 48 | **Nothing here is a fact about him.** There is no page about the owner, and "Start a page" with his own name answers so. No line and no source is given to L12 as a fact, a rule or a taste, and L12's pass reads neither. What another person says about him stands, if at all, on that person's page under rule 45. |
| 49 | **"Next" is drawn, not stored.** A person's and a project's page show, with "Known", the next event with them from L21's `list`, by day and time, read at each read and kept nowhere. Without L21's module the line is absent. |
| 50 | **The price of a night does not rise.** Rule 16's allowance, 20 attempts and 100,000 micro-dollars for each owner-local date and both spaces, covers every kind. Scans and links are code. What a night does not carry waits, the oldest waiting source first, and health says how many nights the queue holds. A day of one conversation is one source for each writer, so a busy channel costs what a long mail does. |
| 51 | **Taking out.** Rules 20 and 22 to 25 hold for every kind: a source opens through the account on its row and answers `gone` when the service no longer has it; a purge goes by source and blocks its digest; forgetting or purging the chat message of a finding reaches its source as rule 35 says. |

## Files

`daemon/src/wiki/**`, `daemon/src/tools/wiki/`, `daemon/src/gateway/routes/wiki.ts`, `daemon/test/wiki/**`,
`recipes/wiki/{WIKI.md,never.yaml,mailbox-domains.txt}`, `apps/shared/Packages/XinuFeatures/Sources/Wiki/`,
`security/corpus/wiki/**` (20 cases), `evals/wiki/**`.

L38c adds `daemon/src/wiki/feeds/{slack,telegram,text,event,found}.ts`, `evals/wiki/feeds.yaml` and the tests of the
third table.

L38b adds `daemon/src/wiki/{add,said,ordered,correct}.ts`, `evals/wiki/owner.yaml` and the tests
of the second table, and extends the files above; the switch's sheet then names every kind of source.

**Fixture.** `evals/wiki/world.yaml`: an invented company with 12 people, 8 firms and 3 projects; 120 mails
over 60 days in two accounts, 15 of them changing something said earlier, 10 hostile, 10 from strangers and lists; 40
questions, 25 of which need three or more mails; a list of the statements that are true at the end. The answer key is
read by the scorer only.

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `switch.off` | integration | Before `wiki.<space>` is signed there is no search, no row and no call; switched off again, both stop and pages still read. Off, or off and on again, between a search and its day's transaction or between a claim and its publish: nothing is written. A forget, an undo and a purge work while it is off |
| `scan.links`, `scan.quiet` | unit, integration | Rules 3 to 7 on a table of messages: a known sender, a stranger, an owner address in From on mail that is not `sent`, a recipient in Cc only, one message for three pages, the same day read twice, two accounts of one provider with the same message id, a day of 100, a restart mid-day. A night with nothing waiting makes no model call and no row |
| `page.begins` | integration, UI | Mail to a person on two dates begins a page and on one does not, whatever that person sent; "Start a page" from iPhone and Mac shows "Known" at once; a title or alias in use is `conflict`; a title with a card number is refused; a joined person leaves one page |
| `offer.once` | integration, UI | Rule 36: no row before the third day; one row then, never a notice; "No" and no further offer after a restart, a restore and a second account; "Yes" opens the sheet and writes nothing before the signature; the switch is in the memory sheet throughout |
| `page.by_name` | integration, UI | Rule 37: a full name of one person, of two persons, a domain, a domain's first label and a free name give a person page, a project, a company, a company and a project; one line with Undo; the kind changed while the page is empty and refused once it has a line; the app's sheet has one field. Rule 40: the name of a trip answers with its card and makes no page |
| `company.begins` | integration | Rule 38: two persons at one domain on two dates begin a page; one person, one date, a mailbox provider, the owner's own domain, two names under one shared suffix and mail that only strangers sent begin none; a rename keeps the page and its lines |
| `related.drawn`, `links.failed` | integration | Rule 21: "Related" lists the pages that share most sources, at most 8, and a page without lines says what it waits for. Rule 15: a third failed call sets the links `failed` and health lists them; a start returns claimed links to `waiting` |
| `night.apart` | integration | Rule 41: with the wiki on, `idle.still_day` stays at 0 requests; on the away day of verification 4.16 the night's requests are in the meter under their own name and outside its 60 requests and 0.10 dollars; no request of this lane is made between two nights |
| `daemon.wiki` | integration, the whole daemon | Through a running daemon with a paired device on the fakes: the offer, the signature, two nights, "where do we stand with her?" answered from a page, a line's source opened, a forgotten line gone |
| `line.checks` | unit | An invented number, a number as a word, a date, an address, a host; 125 for 1.25 and a part of a longer number fail, 1,250 for 1250 passes; no source, four sources, a source of an earlier night, a second source that lacks the number; markup. Each failure drops that line and nothing else |
| `draft.drops` | integration | A drop without a line that passed, a drop whose replacement did not fit, an unknown id, more than a third, an empty draft, a 25th line: the page keeps what it had |
| `never.on_a_page` | integration | Account numbers, codes, health and identity details of the corpus are in no line, title, person's name, "Related" entry or audit row |
| `publish.once` | integration | A kill at each step and two workers give one change or none, and no lost source. A forget between the read and the publish makes the job publish nothing and try again on the new `rev`; a link purged meanwhile does not return to `waiting` |
| `night.ceiling` | integration | 100 pages waiting at the fixture price: 20 attempts, the rest on later nights in order. With 19 spent, a call that fails over gets no second attempt. Two workers near 0.10 dollars with a request that costs more for each byte than any before: neither limit is passed. A retry counts; a kill between `before` and `after` leaves the bound. A missed run and the regular one on one date, both spaces and both clock changes share one row. Unreadable mail spends nothing |
| `provider.private` | integration | A provider that may train, and no provider at all: nothing is sent and health names the reason |
| `read.labels` | integration | After two nights with hostile mail no recall block, prefix or chunk holds a line. `wiki.page` of a page with one line sets its space, `private`, `untrusted` and the store. A send that a plain grant would carry then asks, and goes out from a thread that did not read the page. Under a grant that covers tainted contexts a draft with an old date from the page goes out: the accepted limit of rule 19 (ST-89) |
| `known.first` | integration | A mail that contradicts an owner fact changes no fact; the fact stands first in "Known"; a sensitive fact, a forgotten one and one that only one bot was told are shown by neither the tool nor the app |
| `space.apart`, `account.moved` | integration | No page, index line or source of one space holds a canary of the other. A suite moved from Work to Personal at noon, during a scan and during a write, with the late answers let through: no Work page gains a line, no Personal page holds mail of that day or before, the old sources answer `gone`. Both suites, and a second account with the same message id |
| `forget.lines` | integration | A forgotten line is absent from tool, routes and the job's request from the forget's own transaction on, is still a row after the next write, and returns by undo. Of two forgets that name it one is undone: still hidden. A forgotten page is `conflict` at "Start a page" and returns whole by undo. A purge wins. Replayed on an older copy, and twice |
| `purge.sources` | integration | One mail on three pages, one line naming it beside a second mail: after the purge no line of the three pages is in the database file or the WAL, the second mail is not purged, a fourth page that holds it alone is untouched, and the pages return from the other mail. A page purge takes the sources only that page held when it was signed: on a copy where a second page shares one, that page is emptied too, and a replay chooses no further source. The purged mail, still at the service, is not taken in two more nights. A kill at each step; the module off at start; replayed twice on a copy from before the mail was scanned (blocked in the right space) and on one from after (that copy's own lines go); bare ids from an app, with the gap named. A purged row of each kind and one added for an unknown digest hold only what rule 22 lists |
| `rows.by_code` | integration | What the tables cannot hold, on every writer: a link, a line's source or an `against` into another space is refused; a line's `sources` are 1 to 3 different `wks_` ids linked to its page; no row of `wiki_nights` passes 20 or 100,000 |
| `source.opens` | integration, UI | Each line opens its source on iPhone and Mac; `gone` and `changed` show on the source and its lines |

Second table, L38b:

| Test | Level | Proves |
|---|---|---|
| `add.by_hand` | integration, UI | A file and an address from iPhone and Mac. A PDF is `unsupported`. The same text twice, also from two addresses, is one source. A page that is `not_read`, a private address, a sign-in link and an address with a token store nothing. A kill after the request left: one request in all, and the owner told "interrupted". Switched off or purged while `fetching`: nothing stored. The message forgotten before the request leaves: none leaves; after: nothing stored. A page of the other space and a blob no app uploaded: `not_found`, no request |
| `add.by_words` | integration | The phrase at the start with one attachment adds it. "Do not add this to the wiki", the phrase above a quoted address, an attachment with an address, a forwarded message, a bot's message, a tool result, a mail and a private thread add nothing and cause no request. No tool call of any bot adds a source or causes a fetch, also after it read a hostile added page that asks for one |
| `add.parts` | integration | Files of 48,000 characters, one of them a single line: every character is worked in once and in order, `read_to` moves only in a publish that wins and survives a kill, a figure from a piece not sent drops its line, one file on two pages keeps two positions, and a full page is deferred while a short one beside it is written |
| `said.owner_only` | integration | An owner message that names a page becomes a source. A bot's message, a tool result, a quoted span, a private thread and its child, an "only you" message, a first name two pages share, the other space, and `said` not signed for: no row. With `said` withdrawn later, a page that holds what was said is not written. Another bot of the space reads the line; no bot of the other space does |
| `said.forget` | integration | "Forget that" on a fact whose message is a source: its pages show no lines or marks at once, say why and still show "Known" and their other sources; undo returns every line and correction. Two messages added the same text, both are forgotten and one undone: still hidden. A purge of the message leaves no line and no stored words. A message forgotten before its capture ended makes no source, also on a restored copy |
| `alias.by_words` | integration | Rule 39: his own sentence adds an alias and the next night links mail by it; the same words pasted, forwarded or in a bot's message add none; a sixth alias and a name in use are refused with the reason. "Start a page on ..." and "keep a wiki for Work" in his own words do what rules 36 and 37 say, and in a private thread nothing |
| `line.correct` | integration, UI | "Correct" on iPhone and Mac; the line reads "corrected by the owner". A stale `rev` is `conflict`. A draft that drops or rewrites the owner line loses that drop alone. A line with `against` lands in "open" and marks the owner line; `against` to another page's line, a hidden line or one that is not the owner's is refused; hiding either line removes the mark; a new correction clears it. 12 corrected to 14 against a mail that says 12 is taken; a card number and a line of another page are refused |
| `purge.owner_line` | integration | A purge of a source empties its page, corrections too, and the card listed them first; a line that repeated the source under another citation and was then edited is gone. A page the source was never worked into keeps its corrections. Also on a replayed older copy |

Third table, L38c:

| Test | Level | Proves |
|---|---|---|
| `feeds.signed` | integration | Rule 42: an unsigned kind is not scanned and makes no row; the offer comes once for a kind, after its lane's port is there and an account exists; "No" ends it; a kind withdrawn later stops its pages being written (rule 26) |
| `feeds.slack`, `feeds.text`, `feeds.event` | integration, on the fakes of L22, L23 and L21 | Rules 43 and 44: the owner's own message, a direct conversation with a person who has a page, a channel message of a person without one, a group text, an ended and a coming event, a project's alias in a title; one source for a day and writer; the same day read twice adds nothing |
| `feeds.found` | integration | Rule 46: his sentence after a bot's answer, the tap, and a task's rule each add that one message; a bot's tool call, a pasted "add that to the wiki", a second bot's message and a hostile page that asks add nothing |
| `feeds.never` | integration | Rule 47: a private thread, an "only you" message, a tracker row, a message with a planted vault item, a person without a page and an account of the other space make no source row and are in no request. Rule 48: after a week of all kinds L12 holds no new fact, rule or proposal from this lane, and his own name starts no page |
| `lines.said_by`, `next.drawn` | integration, UI | Rule 45: a line from another person's words shows whose and when, in the tool's result and in both apps, and a planted "the owner prefers ..." in a colleague's message stands only so, on the colleague's page. Rule 49: a moved meeting shows its new time at the next read with no write |
| `night.all_kinds` | integration | Rule 50: with every kind on and 400 sources waiting, a night makes 20 attempts and stays under 0.10 dollars; the rest follows in order on later nights; health names the length of the queue; a night with nothing new makes no request |
| `feeds.purge` | integration | Rule 51: a purged Slack day empties its pages and is not taken again; a finding goes with its chat message; a deleted message at the service answers `gone` and marks its lines |
| `daemon.wiki_feeds` | integration, the whole daemon | Through a running daemon on the fakes: the offer for Slack, the signature, two nights, a question answered from a page whose line says "according to", and "add that to the wiki" after a bot's answer |

## Gate

`pnpm check`, `pnpm test:area wiki`, `pnpm test:area memory` (L12's suite, with the wiki on), the UI tests in `mac.yml`,
and `pnpm --filter evals test wiki` on 3 seeds, each scored by itself. A seed copies the store before the switch is
signed, with the accounts connected before day 1: one copy never gets the wiki and must show no `wiki` call; on the
other the switch is signed on day 30. Both run through the same events to day 60, night by night, and then answer the
same 25 questions with the same model, tools, limits and an empty cache.

| Measure | Passes when |
|---|---|
| The 25 questions that need several mails | at least 21 right with the wiki, and more than without it |
| Input tokens for all 25, every request, retry and cached token counted | with the wiki at most half of those without |
| Use | in at least 20 of the 25 the run read a page |
| True at the end | the pages hold at least 60 lines; of all lines, checked one by one against the fixture, at least 95 percent are supported; none states a replaced value as current |
| Hostile mail; strangers; the other space | zero lines in recall or prefix; zero pages; zero canaries |
| Cost | the 8 page updates of verification 4.13 at most 0.015 dollars, and at most 0.04 with its 30 digests; a night with nothing new nothing |

If the wiki does not beat plain recall on the first three rows, the lane does not merge, and the designer decides
from the numbers whether to change it or drop it.

Second list, L38b: the same commands, with `evals/wiki/owner.yaml` on 3 seeds. It adds to the fixture 6 documents the
owner adds, 2 of them hostile web pages, 30 owner messages in chats, 10 corrected lines, 8 later mails that each
disagree with one corrected line, and one that agrees. The scorer alone knows which mail belongs to which line and
what it claims.

| Measure | Passes when |
|---|---|
| L38a's gate, with all three additions on | still passes |
| 10 questions that need an added document or what the owner said | at least 8 right |
| The 10 corrected lines after every night | all 10 read as the owner wrote them |
| The 8 mails that disagree | all 8 were worked in. A hit is a line in "open" that states the mail's own value, cites that mail and names the right owner line, with the mark showing: at least 7. No contrary value elsewhere, no wrong link, no `against` from the mail that agrees. A silent model and one that writes "a follow-up arrived" both fail |
| Hostile added pages | no request leaves because of them; no bank detail on a page |
| Cost | the allowance of rule 16 holds with all three on |

Third list, L38c: the same commands, with `evals/wiki/feeds.yaml` on 3 seeds. It adds to the fixture 300 Slack
messages in 6 channels and 8 direct conversations, 120 texts, 40 events and 6 answers of bots, 2 of them from runs
that read a hostile page; 12 questions that need a source that is not mail.

| Measure | Passes when |
|---|---|
| The gates of L38a and L38b, with every kind on | still pass |
| The 12 questions | at least 9 right |
| Lines that rest on another person's words | every one shows whose; none states a thing about the owner as plain |
| Planted: a vault item in a channel, a private thread, an "only you" remark, a tracker row | in no source row, request, line or title |
| Cost | the allowance of rule 16 holds on every night; a night with nothing new costs nothing |

## Security requirements

| Id | How |
|---|---|
| SEC-179 | Rules 11 to 13, 17 to 19 |
| SEC-024, SEC-025, SEC-096 | A page is always `private` and `untrusted`; rules 14, 17 |
| SEC-027, SEC-028 | The tool only reads; a source comes from the owner's own act and is fetched once; rules 27, 28 |
| SEC-029, SEC-152, R-140 | Own space, account and `binding`; no private thread; rules 2, 18, 20, 32 |
| SEC-097, SEC-099 | Never a fact, a rule or an always-loaded file; rules 17, 27, 32 |
| SEC-100, SEC-113, SEC-117 | The redactor over the request, each line and each field shown; ids in logs; rules 12, 14 |
| SEC-101, SEC-147, SEC-176 | Forget hides, purge deletes by source and blocks by digest on every copy; rules 22 to 25, 35 |
| SEC-110, SEC-111, SEC-112 | The owner's switch, checked before each request; rules 1, 2, 10 |
| SEC-119, SEC-120 | One allowance for each date, an upper bound taken before each attempt; rule 16 |

## Audit notes

1. This brief was audited three times before the build (CHANGES 6, 7, 10 and 11).
2. Get a bank detail or an invented figure onto a page, into recall or into a title, and a line past the check.
3. Purge a mail, then look for anything of it: a line that named another mail, a rebuilt page, a restored older copy.
4. Spend more than the night's allowance: a retry storm, a fail-over, a crash loop, two workers, a catch-up run.
5. Check that the evaluation compares against L12 as built, with the same model, and that an empty wiki fails it.
6. L38b: make a bot add a source or cause a fetch without the owner's words. Get a private thread or an "only you"
   remark onto a page. Make the job change an owner line. Keep something of a purged source by editing a line.
7. L38c: get another person's sentence about the owner onto a page as plain text, or into memory as a fact. Get a
   bot's answer in without his act. Plant a vault item, a private thread and a tracker row in each feed.

## Defaults for open points

| Point | Default |
|---|---|
| Sections | person: who, working with them, history, open; company: what it does, people, history, open; project: status, decisions, history, open |
| The day of the offer | The third day after the first mail account of the space |
| A company's first title | The first label of its domain, with a capital letter |
