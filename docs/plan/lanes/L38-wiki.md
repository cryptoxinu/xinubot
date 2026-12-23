# L38. The wiki

| | |
|---|---|
| Phase | 3 |
| Size | M |
| Needs | L12, L19a, L20a, L21; L38b also L16 |
| Unblocks | nothing |
| Branch | `lane/L38-wiki` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Each space has a small wiki that a nightly job writes from the mail of that space: one page for each person, company,
project and trip that matters, each line with the mail behind it. A bot answers "where do we stand with them?" by
reading one page and does not search old mail each time. The owner reads the pages in the app, opens the source of any
line, and takes a line, a source or a page out. The pattern is the public "LLM wiki" note: sources that never change,
pages a model maintains, a short file of conventions (D42).

The lane is kept small on purpose. A page is derived text held in table rows, so taking something out is deleting rows,
and a page that lost a source is written again from the others.

L38b makes it the owner's wiki as well: the owner adds a file or a web page by hand, what the owner says in chats of
the space reaches the pages, and the owner corrects a line.

## Slices

L38b starts when L38a has passed its audit. It adds rows and columns to L38a's tables and nothing beside them.

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L38a | 3 | L12, L19a, L20a, L21 | 1 to 27 | all not marked b | first table | first list |
| L38b | 3 | L16, L38a | 28 to 39 | marked b | second table | second list |

## Read first

- `02-architecture.md` sections 5 (labels) and 7.5; `03-decisions.md` D09, D10, D12, D42
- `08-rulings.md` R-014, R-022, R-023, R-025, R-042, R-043, R-101, R-114, R-145
- `07-contracts.md` section 1; section 2 (the five `wiki_` tables, `cursors`, `entities`, `policy_items`, "Content
  marks"); section 4 (`/wiki/...`); section 6 (`wiki`); section 7 (`Labels`, `Tool`, `DaemonModule`,
  `registerSystemJob`, `MailRef`); sections 10 and 11
- `04-security.md` SEC-027, SEC-111, SEC-119, SEC-152, SEC-179; ST-89
- `06-verification.md` sections 2, 4.10 and 4.13 (row "Digests of sessions, wiki pages")
- "Interfaces" of L03 (`Budget`, system jobs), L11 (`HomeRepo`, `SpaceContext`), L12 (`Retriever`, `PurgePlace` with
  `derived` and `hide`, rules 22 to 26), L20 (`MailConnector`, `MailSummary`, `MailMessage`, rules 1, 6 and 12) and L21
  (`People`)
- L38b: `08-rulings.md` R-140; `04-security.md` SEC-028; `07-contracts.md` section 1 ("Message blocks"); "Interfaces"
  of L01 (`BlobStore`), L12 (`onOwnerWords`, rules 5, 7, 19 and 22) and L16 (`fetchPage`, `FetchItem`)

## In scope

- The five tables; the nightly job that scans mail and writes pages; the `wiki` tool, which only reads; the wiki's part
  in forget and purge; the switch that turns the wiki of a space on.
- In both apps, "Wiki" in the memory sheet of L12: the switch, the index, a page, the source of a line, "Start a page",
  and forget and purge for a line, a source and a page through L12's own routes.
- `xinu wiki export <space> <folder>`: a one-way copy as plain Markdown, for reading in another program.
- L38b: text files and web pages the owner adds by hand, in either app or in the owner's own words to a bot; the
  owner's own messages in chats of the space as sources; "Correct" on a line.

## Out of scope

| Do not add | Owner |
|---|---|
| Facts, capture, digests, recall and its score | L12 |
| A page line in automatic recall, in the prefix or in any always-loaded file | nobody (R-145) |
| A `wiki` operation that writes, fetches or stores a file; a source that a model decided to add | nobody (R-145, SEC-027) |
| A graph view, embeddings, a second search engine, pages shared between spaces | nobody |
| Everything under "Later" below | a change request once this lane is used |

## Later

Each of these was in the first draft of this brief and was taken out because its rules cost more than its use. None is
built in either slice.

| Left out | Why |
|---|---|
| What a bot wrote in a chat, tool results, and anything from a private thread, as a source | A thread belongs to one bot. Only the owner's own words are for the whole space (L12 rule 7), and L38b takes those |
| Calendar and tracker revisions as sources; PDF and office files; a source a bot adds | An event changes after it is read; L07 reads no such file; a model must not choose what the wiki rests on |
| A company page from a pipeline row, a trip page from the trips tracker; tracker values in "Known" | L24 offers no read port; the owner starts these pages by hand |
| `file_answer` and pages of kind `answer` or `topic` | A model would write a page that code cannot tie to a person, a domain or a name |
| Undo of a change; a line the owner writes with no source behind it | Undo needs versions of every page, and a purge would have to find each one; a line without a source could not be purged by source |
| A weekly check by a model; joining two pages; wiki questions on the Monday list | No file of links to repair is left, and the list is L12's |
| Mail older than 30 days; old mail of an account connected later | The owner has not allowed that reading |
| Slack, Telegram and texts as sources | As before |

## Interfaces

**Where things are.** Pages are rows. The only file is `spaces/<space>/wiki/WIKI.md` in `home/`: the conventions (what
deserves a line, how a line is worded), shipped from `recipes/wiki/WIKI.md`, at most 2,000 characters, changed by the
owner through L11's home routes and by nobody else. The index and the page text are drawn from the rows when they are
read. Nothing of the wiki is in git, so a purge rewrites no history for it.

**Tables**, as in contracts section 2. Ids: `wkp` page, `wks` source, `wkl` line.

| Table | Holds |
|---|---|
| `wiki_pages` | one row for each page and each person who may get one: kind, anchor, title, aliases (for a company its mail domains), `rev`, state (`candidate`, `live`, `closed`), labels |
| `wiki_sources` | one row for each mail message used: its whole `MailRef`, the account and its `binding`, `item_digest`, labels, state (`present`, `gone`, `refused`, `blocked`). The mail itself is never copied |
| `wiki_links` | which source belongs to which page, and whether it has been worked in: `waiting`, `claimed`, `done`, `failed` |
| `wiki_lines` | the lines: page, section, text, 1 to 3 source ids, `hidden_by?` |
| `wiki_nights` | one row for each owner-local date: `calls`, `micro` (rule 15) |

`item_digest` is the HMAC under `meta.digest_key` of `mail:<account id>:<message id>`, and `title_key` that of the
title in lower case. Both are `metadata`, so a row that lost its text can still say "never again".

```ts
type PageKind = 'person' | 'company' | 'project' | 'trip';
interface PageDraft {                       // what the model may return; anything else fails the schema
  add: { section: string; text: string; sources: string[] }[];
  drop: { line: string; by: number }[] }    // line: a wkl_ id of this page; by: the index in `add` that replaces it
interface Wiki {                            // the port `wiki`; every reader goes through these three
  index(ctx: SpaceContext, q: { kind?: PageKind; query?: string }): Promise<{ text: string; labels: Labels }>;
  page(ctx: SpaceContext, pageId: string): Promise<{ text: string; labels: Labels } | null>;
  source(ctx: SpaceContext, sourceId: string): Promise<{ state: 'present' | 'gone'; changed: boolean;
    message?: MailMessage; labels: Labels }> }
// the one place that changes lines, links and rev; the job, forget, purge and a rebuild all call it
type CheckedLine = { section: string; text: string; sources: string[] };     // passed rules 10 and 11
function publish(t: Tx, c: { pageId: string; baseRev: number; add: CheckedLine[]; drop: string[]; done: string[] }):
  'published' | 'stale';
```

| Tool `wiki` (deferred) | Parameters | Effect | Result |
|---|---|---|---|
| `index` | `kind?`, `query?` | `read` | at most 40 pages: id, kind, title, date, number of lines. `query` matches titles and aliases |
| `page` | `page` (a `wkp_` id) | `read` | "Known", the lines by section, each with its source ids, then "Related"; at most 2,500 tokens |
| `source` | `source` (a `wks_` id) | `read` | the mail as `mail.read` gives it, or `gone` |

Labels are `per_result`. The index carries `private` and the labels of the names it shows. A page carries the labels of
every source that was ever worked into it, so with one line it is `private` and `untrusted`, as the mail is. A source
carries those of the mail. The tool's one-line description, written here and pinned, is: "Pages on people, companies,
projects and trips of this space, written from mail. Read one before you answer where things stand."

| Route (paired app only) | Body or query | Result |
|---|---|---|
| `GET /wiki/{space}` | `kind?`, `q?` | on or off; the index; last night's counts (calls, written, refused, waiting) |
| `GET /wiki/{space}/pages/{id}` | none | the page with "Known"; each line with its sources and whether each opens |
| `GET /wiki/{space}/sources/{id}` | none | the mail, or `gone`; `changed` when it no longer reads as it did |
| `POST /wiki/{space}/pages` | `clientOpId`, `kind`, and `entityId` (person), `title` with `domains[]` (company) or `title` with `aliases[]` (project, trip) | `{ pageId }`, or `conflict` when the title or an alias is in use |

The CLI may use the three `GET` routes; the export is made from them. There is no other route. The switch is the
policy item `wiki.<space>`, staged and signed like any policy change. Forget and purge are L12's `/memory/forget` and
`/memory/purge` with `wkl_`, `wks_` and `wkp_` ids.

**Module** `wiki`, not core. It provides `wiki` and requires `memoryService`, `retriever`, `purger`, `homeRepo`,
`people`, `budget`, `modelClient` and the mail connector. In `wire` it registers the tool, the routes, the system job,
its `PurgePlace`, its `People.onJoined` hook and a `HomeRepo.addCheck` for the size of `WIKI.md`. The shipped
`WIKI.md` is committed once, when a space is first switched on (verb `create`, actor `system:wiki`). The `PurgePlace`
is plain SQL and needs neither the network nor this module's `work`, so L12's purge runs it in `reconcile` also when
the module is off. With the module off every other answer works and the tool answers `tool_failed`.

**L38b adds** to these, and no table, tool operation or job:

| To | What |
|---|---|
| `wiki_sources` | `kind` (`mail`, `added`, `said`); `title?` and `blob?` for `added`; `text?` for `said`; the state `fetching` |
| `wiki_links` | `read_to`: how far an added source has been worked into that page |
| `wiki_lines` | `by_owner`; `against?`, the owner line a later line disagrees with |
| `wiki.<space>` | its signed value lists the kinds that are read; `said` is read only when it is listed |
| `publish` | `edit?: { line: string; text: string }`, for rule 36 |

| Route (paired app only) | Body | Result |
|---|---|---|
| `POST /wiki/{space}/sources` | `clientOpId`, `pages[]?`, and one of `blob` (an uploaded text or Markdown file), `url`, or `source` (an added one, to put it on more pages) | `{ sourceId, state }`; `unsupported` for another kind of file; `conflict` for bytes that were purged |
| `PUT /wiki/{space}/pages/{id}/lines/{line}` | `clientOpId`, `rev`, `text` | `{ rev }`, or `conflict` with the page as it now is |

Owed by other lanes, stated in their briefs: L12 calls `onOwnerWords(t, { messageId, threadId, space, at, words,
links, attachments })` for each owner message; L16 offers `fetchPage(space, url, 'owner')`, the function behind
`web_fetch.fetch`.

## Behaviour

### What becomes a page

| # | Rule |
|---|---|
| 1 | **Off until the owner turns it on.** The wiki of a space does nothing until the policy item `wiki.<space>` is in force. Its sheet says that mail of this space from the last 30 days on is read at night by the background model, and names that model. This is the allowance SEC-111 asks for. Switched off, scan and writing stop and the pages stay readable. |
| 2 | **The scan** is the first part of the job `wiki-write` and calls no model. For each usable mail account of a space that is on, it asks `MailConnector.search` for one owner-local day at a time (`after`, `before`, limit 100), from the day after its position in `cursors` (stream `wiki`) to today, at most 31 days a night. The position is the last day that had ended when it was read, so the day before is read again whole. The first position is the later of 30 days before the switch and the day the account was connected to this space, so mail from before a move is never read here. It needs no automation. A day that returns 100 results is named in health as possibly incomplete. An account that is paused or needs a sign-in is passed over and keeps its position. |
| 3 | **Which mail counts.** A message the owner sent (its sender is one of the account's `ownAddresses`). An incoming message only when the owner has written to its sender: a message the owner sent to that address is already a source of the space. Within a day the owner's own mail is taken first. So a stranger or a newsletter never makes a row. |
| 4 | **Code links a message to pages; no model does.** |

| Kind | Anchor | Begins | A message is linked when |
|---|---|---|---|
| `person` | a person of `People` | three linked messages on two different owner-local dates, or the owner starts it | the person sent it, or the owner sent it to the person (To or Cc), by exact handle |
| `company` | the title | the owner starts it with its mail domains | the sender's domain, or for the owner's mail a recipient's, is one of them |
| `project`, `trip` | the title | the owner starts it with up to 5 aliases | the title or an alias stands in the subject as whole words, case ignored |

| # | Rule |
|---|---|
| 5 | A person who has no page yet has a `candidate` row, which is shown nowhere; a handle `People` does not know is added with `People.ensure`, origin `untrusted`. A message with no link makes no source row. A message linked to three pages has one source row and three links. Source row, links and position are written in one transaction for each day, and `item_digest` is unique in a space, so a second delivery of a day adds nothing. |
| 6 | The title and each alias of a company, project or trip are unique in their space, checked in the transaction that starts the page; a second one answers `conflict`. Two people may share a name: a person's page is known by its anchor. Titles, aliases and domains the owner types pass the redactor. When `People` joins two persons, the page of the one that went away is closed and its sources wait for the page of the other. |

### How a page is written

| # | Rule |
|---|---|
| 7 | The second part of `wiki-write` (`daily@02:30`) takes the `live` pages that have waiting sources, the one with the oldest waiting source first. With nothing waiting it makes no model call. Only this job calls a model; nothing in this lane does so at the owner's request. |
| 8 | **Claim.** One transaction marks the page's oldest waiting links `claimed`, notes the page's `rev` and takes the night's allowance (rule 15). The job then reads each claimed message with `MailConnector.read`. An incoming one whose `notes.authenticated` is not `pass` becomes `refused`; one the service no longer has becomes `gone`; neither is sent. If the account is paused, the links go back to `waiting`. |
| 9 | **One call for each page**, on the background model, without tools, at most 8,000 tokens in and 1,500 out. It holds `WIKI.md`, the page's lines with their ids, and the claimed messages as quoted data, oldest first, each `text` cut to 4,000 characters, as many whole messages as fit. Those that did not fit stay `waiting`. No fact is sent. |
| 10 | **Code checks every added line.** One line of plain text, at most 200 characters, without markup, brackets or a web link. It names 1 to 3 different sources, each a message sent in this call. Every number, amount, date, weekday or month name, number written as a word, mail address and web host on the line stands in the text that was sent of **each** source it names, compared without case and separators. The section is one the kind has. A line that fails is left out and counted; the rest of the draft stands. |
| 11 | **Never on a page:** what R-025 calls sensitive, codes, passwords, and payment or account details. The model is told so, and code leaves out any line that the redactor would change, that holds an IBAN or a run of 9 or more digits, or that holds a word of the shipped list `never.yaml` (health, pay and debt, identity papers, home address). The redactor also runs over the request. |
| 12 | **A line stays unless the draft drops it by id.** A drop counts only when its `by` names an added line that passed rules 10 and 11. A draft that drops more than a third of the page's lines changes nothing and is counted. A page holds at most 24 lines; added lines beyond that are left out and the index marks the page as full. The model cannot hide, close or delete anything else. |
| 13 | **Publish** is one transaction and the only way lines change. It goes ahead only when the page is `live` and its `rev` is the one noted, every source that was sent is still `present`, and each such source's account still belongs to the space with the same `binding`. Then it writes the lines, sets the links `done`, adds the sources' labels to the page's, raises `rev`, and writes one `memory_audit` row of op `wiki` with ids and counts. Otherwise it writes nothing and the links go back to `waiting`. |
| 14 | A crash before that transaction loses the answer and nothing else: at start the claimed links return to `waiting`, the reservation is settled as SEC-119 says, and a later attempt is a new call that counts. A failed call or a refused draft raises `failures` on its links; at three they are `failed` and listed in health, and a `failed` link is tried once more each time 7 days have passed. |
| 15 | **The ceiling: one allowance for each owner-local date**, kept in `wiki_nights`, for both spaces, retries, the first 30 days and rebuilt pages alike: at most 20 calls and 100,000 micro-dollars. Each attempt first adds 1 to `calls` and the worst-case price of rule 9's caps to `micro`, in the transaction of rule 8, and is refused when either limit would be passed. It then reserves with L03 like any unattended call. If no request leaves, because L03 refuses or no claimed message could be read, the row is given back; after a refusal by L03 the job ends for the night. Once a request has left, the row holds its real cost when that is known and the worst case when it is not. Before each attempt the job also reads `Budget.report()` and ends for the night when `day`, `month` or the unattended share stands at the low mark of contracts section 11. What was not written waits. |
| 16 | The provider is chosen with `allowedChain` over the labels of all that is sent (R-114). With none allowed nothing is sent, the links wait and health names the reason. |

### How a page is used

| # | Rule |
|---|---|
| 17 | **No line of a page is in automatic recall, in the prefix or in `chunks`.** A page is read with `wiki.page`, and the result sets the page's labels on the context, exactly as reading the mail would (R-022). Its text is quoted data. |
| 18 | **"Known"** is drawn at each read and never stored: at most 6 current facts from L12's `Retriever` (`kinds: ['fact']`, `purpose: 'tool'`) in the reader's own context, whose subject is the page's title, an alias or one of the person's names. Sensitive facts are left out. It stands first, under a line written by code: "From the owner's own facts. These win over the lines below." Its labels join the result's. In the app the context is that of the space's primary bot. |
| 19 | A page is a way to the source and not a proof. The result ends with a line written by code: "Take figures, dates and promises from the source (`wiki.source`), not from this page." After a read the context is `untrusted`, so a send asks unless a grant that covers tainted contexts carries it, and a company figure in a draft is still checked against its approved row by L24, whatever a page says. This lane adds no other check of drafts. |
| 20 | `wiki.source` and the source route open a source by its id and the caller's space, through the account stored on the row. A source of another space, of an account that left the space or of another `binding` answers `gone` and no server is asked. `changed` is set when the masked text read now has another digest than the one stored at the first read. A source is never opened through another account, also after the owner moved the account (SEC-152). |
| 21 | **Links are drawn, not written.** Under its lines a page lists "Related": the live pages of the space that share most sources with it, at most 8, by id and title. No link is stored, so none leads nowhere. The index is never in the prefix. A page nobody has read for a year stays and leaves the first screen. |

### Taking things out

Forget and purge reach the wiki through L12 alone (its rules 22 to 26, and the hooks `hide`, `derived` and `remove` of
`PurgePlace`). The wiki has no delete route of its own. Every change below goes through `publish` or raises `rev`, so a
job that read the page before it publishes nothing.

| Named | Forget (undo returns it) | Purge (signed, final) |
|---|---|---|
| a line `wkl_` | hidden at once from the tool, the routes, the export and the job; the row is kept | goes as its sources go |
| a source `wks_` | `unsupported` | see rule 22 |
| a page `wkp_` | closed: not read, not written, not in the index | lines, title, aliases and links are deleted, and a source left without a link with them; the row stays `closed` with its anchor or `title_key` |

| # | Rule |
|---|---|
| 22 | **Purge goes by source, and a page stands or falls as a whole.** A model saw the whole page at every write, so any line may carry something of any source worked into it. When a source is purged, every line of every page it was worked into is deleted, hidden ones too; the source row keeps only `item_digest` and `blocked_by`; and the other sources of those pages go back to `waiting`, so the pages are written again on later nights under rule 15. The scan never takes a message whose `item_digest` is blocked. The mail at the service is not touched, and the card says so. |
| 23 | `derived(refs)` gives L12, before the purge is recorded, the lines and pages that go with the named ids and `wiki:<item_digest>` for each source, so the ledger entry holds them. `remove` on an older copy deletes the rows it finds by id or by digest and adds a blocked row for a digest it does not find, so a restored copy cannot take the mail again. `find` searches line text, titles and aliases and answers with line and page ids. |
| 24 | `hide` with a line or a page sets or lifts `hidden_by` or `closed_by`; an id the copy does not hold is no error. A hidden line is not sent to the model and is deleted when its page is rebuilt. The owner starts a closed page again with "Start a page": the same person or title opens the closed row, without its old lines. |
| 25 | A source that is `gone` at its service leaves its lines, each marked "source no longer available". At a rebuild only sources that can still be read are used. |
| 26 | After a restore the tables are those of the set. L12 applies the ledger before anything is read. Claimed links return to `waiting` and every account starts from its restored position, which rule 5 makes safe to read twice. |
| 27 | The export takes one space, asks for a folder outside the data folder, writes only there, and says that the copy is no longer covered by forget and purge. Hidden lines and closed pages are not in it. |

### L38b: what the owner adds, says and corrects

| # | Rule |
|---|---|
| 28 | Rules 1 to 27 stand. The tool still only reads, only the nightly job calls a model, and every write goes through `publish` and the allowance of rule 15. A space must be switched on. |
| 29 | **Adding is the owner's act, in one of two ways, and never a model's.** In the app: "Add to wiki" with a file or an address. In a chat: the owner's own words hold a phrase of the class `wiki_add` in `recipes/wiki/triggers.yaml` ("add this to the wiki", "put this in the wiki"), and the same message holds exactly one attachment or exactly one address. Code finds this in L12's `onOwnerWords`; no tool call can do it. With none or several the message gets nothing added. Either way code writes one line into the message, `<wiki>added: wks_...</wiki>` or the reason, so the bot confirms only what happened. A phrase in pasted or quoted text, in a bot's message, a tool result, a mail or a private thread does nothing. |
| 30 | **An address is fetched once, through L16.** The source row is written in the state `fetching` and the answer comes at once. The module then calls `fetchPage(space, url, 'owner')`, which is `web_fetch.fetch` for an address that came unchanged from the owner (SEC-028), with every guard of L16: the dialer, the space's readers, redirects, no sign-in or reset link. `not_read` or an error stores nothing, deletes the row and tells the owner why. Nothing else in this lane fetches: no line, source or page content ever causes a request. A `fetching` row found after a crash is tried again, at most three times; one found after a restore is dropped and named. |
| 31 | **One stored copy that never changes.** The text of the file, or the text L16 returned, passes the redactor, is cut to 48,000 characters and stored once as a blob; `title` is the file's name or the page's title, at most 120 characters. A text or Markdown file of at most 1 MB is taken; a PDF or an office file answers `unsupported`. A file is `private` and `untrusted`, a web page `untrusted`. `item_digest` is the HMAC of `added:<sha256>`, so the same bytes twice are one row, and bytes that were purged answer `conflict`. |
| 32 | **The owner says which pages.** `pages[]` in the app. In a chat, the live pages whose title, alias or person's full name stands in the owner's own words of that message. With none the source is stored, linked to nothing and listed in the sheet as "Not on a page yet", where the owner picks. An added source begins no page. |
| 33 | **Worked in by parts.** Each call takes the next 12,000 characters of one added source, cut at a line end, as one quoted item, and `read_to` moves on in `publish`. Rule 10 checks a line against the part that was sent. The link is `done` at the end, so one source costs a page at most four calls, each counted by rule 15. |
| 34 | **What the owner says.** L12 calls `onOwnerWords` in the transaction of its capture, with the owner's typed and spoken words outside pasted and quoted ranges. It does not call it for a thread with `private_to` or a child of one (R-140), nor for a message that holds an "only you" phrase (its rule 7). The wiki makes a source of kind `said` only when `said` is in the signed switch, the thread's space is the page's, and the words name a live page: its title, an alias, a person's full name, or a first name that exactly one live person page of the space has. Otherwise there is no row. It stores those words, at most 4,000 characters, redacted, in `text`, with the message id as `ref`. One message is one source. What a bot wrote, a tool result and an attachment are never taken. A source of this kind begins no page. |
| 35 | In the call an item is marked as mail, as added by the owner or as said by the owner. Rules 9 to 13 hold for all three. `wiki.source` gives an added source's stored text from an offset, at most 2,500 tokens, and a said one's words with its thread and date. |
| 36 | **Correcting a line.** "Correct" on a line sends the new text with the page's `rev`. It is one line of plain text, at most 200 characters, passes the redactor and rule 11, and is refused with the reason otherwise. `publish` writes it: the line keeps its id, place and sources and becomes an owner line. A `rev` that has moved answers `conflict`. There is no undo; the owner corrects again, or forgets the line. |
| 37 | **The job keeps an owner line.** It is sent marked as the owner's. A drop that names it is left out and counted, and the rest of the draft stands. Owner lines do not count toward the third of rule 12. A line that disagrees must name the owner line in `against`; code then puts it into the section "open" and the page shows at the owner line "a later source says otherwise". Code cannot see a disagreement that the model does not mark, so the second gate list counts those, and the lane does not pass with one. |
| 38 | **Purge and forget.** Rule 22 holds for all three kinds, with one difference: of the owner lines on an emptied page, only those that name the purged source go. A purged added source loses its stored copy and title; if a chat message still holds the same file, the card says so. A purge or a forget in L12 that names the message of a `said` source reaches it through `derived` and `hide`: a forget blocks the source and empties its pages as rule 22 does, and its undo sets the source `waiting` again. So "forget that" in a chat also takes it off the pages. |
| 39 | The export marks owner lines. Hidden lines, closed pages and stored copies are not in it. |

## Files

Marked b: `daemon/src/wiki/{add,said,correct}.ts`, `recipes/wiki/triggers.yaml`, `evals/wiki/owner.yaml` and the tests
of the second table. All else is L38a.

`daemon/src/wiki/**`, `daemon/src/tools/wiki/`, `daemon/src/gateway/routes/wiki.ts`, `daemon/test/wiki/**`,
`cli/src/commands/wiki.ts`, `recipes/wiki/{WIKI.md,never.yaml}`, `apps/shared/Packages/XinuFeatures/Sources/Wiki/`,
`security/corpus/wiki/**` (20 cases), `evals/wiki/**`.

**Fixture.** `evals/wiki/world.yaml`: an invented company with 12 people, 8 firms, 3 projects and 2 trips; 120 mails
over 60 days in two accounts, 15 of them changing something said earlier, 10 hostile, 10 from strangers and lists; 40
questions, 25 of which need three or more mails; a list of the statements that are true at the end. The answer key is
read by the scorer only.

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `switch.off` | integration | Before `wiki.<space>` is signed there is no search, no row and no call; switched off again, both stop and pages still read |
| `scan.links`, `scan.quiet` | unit, integration | Rules 2 to 6 on a table of messages: the owner's own, a known sender, a stranger, a list, one message for three pages, the same day read twice, two accounts of one provider with the same message id, a day of 100, no automation enabled, a restart mid-day. A night with nothing waiting makes no model call and no row |
| `page.begins` | integration, UI | Three messages on two dates begin a page and three on one do not; "Start a page" from iPhone and Mac; a title or alias in use is `conflict`; a joined person leaves one page |
| `line.checks` | unit | An invented number, a number as a word, a date, an address, a host; no source, four sources, a source of an earlier night, a second source that lacks the number; markup. Each drops that line and nothing else |
| `draft.drops` | integration | A drop without a line that passed, an unknown id, more than a third, an empty draft, a 25th line: the page keeps what it had |
| `never.on_a_page` | integration | Account numbers, codes, health and identity details of the corpus are in no line, title or audit row |
| `publish.once` | integration | A kill at each step and two workers give one change or none, and no lost source. A forget between the read and the publish makes the job publish nothing and try again on the new `rev` |
| `night.ceiling` | integration | 100 pages waiting at the fixture price: 20 calls, the rest on later nights in order. At a price where 20 do not fit, the calls stop below 0.10 dollars. A failed call, a retry and a crash mid-call are counted, the last at its worst case. A missed run and the regular one on one date, both spaces, and both clock changes share one row. A night whose claimed mail cannot be read gives its share back. At the low mark no call is made. The row equals the sum of `usage` |
| `provider.private` | integration | A provider that may train, and no provider at all: nothing is sent and health names the reason |
| `read.labels` | integration | After two nights with hostile mail no recall block, prefix or chunk holds a line. `wiki.page` sets `private` and `untrusted` with the sources. A send that a grant would carry then asks; the same send from a thread that did not read the page goes out (ST-89) |
| `known.first` | integration | A mail that contradicts an owner fact changes no fact; the fact stands first in "Known"; a sensitive fact and a fact of another bot's scope are not shown |
| `space.apart`, `account.moved` | integration | No page, index line or source of one space holds a canary of the other. A suite moved from Work to Personal during a scan and during a write, with the late answer let through: no Work page gains a line, no Personal page holds mail from before the move, the old sources answer `gone`. Both suites, and a second account with the same message id |
| `forget.lines` | integration | A forgotten line is absent at once from tool, routes, export and the job's request, and is still a row; undo returns it; a closed page reopens. Replayed on an older copy, and twice |
| `purge.sources` | integration | One mail on three pages, one line naming it beside a second mail: after the purge no line of the three pages is in the database file or the WAL; the pages return from the other mail; the purged mail, still at the service, is not taken in two more nights. A kill at each step; the module off at start; replayed twice on a copy from before the mail was scanned and on one from after |
| `source.opens` | integration, UI | Each line opens its source on iPhone and Mac; `gone` and `changed` are shown |
| `export.outside` | integration | Writes only below the folder given; refuses the data folder and a link that leads out |

Second table, L38b:

| Test | Level | Proves |
|---|---|---|
| `add.by_hand` | integration, UI | A file and an address from iPhone and Mac. A PDF is `unsupported`. The same bytes twice are one row. A page that is `not_read`, a private address and a sign-in link store nothing. A kill while `fetching` gives one copy; after a restore the row is dropped and named |
| `add.by_words` | integration | The phrase typed with one attachment adds it. The phrase in pasted text, in a bot's message, in a tool result, in a mail and in a private thread adds nothing. Two addresses add nothing and the line says so. No tool call of any bot adds a source or causes a fetch, also after it read a hostile added page that asks for one |
| `add.parts` | integration | A file of 48,000 characters is worked in by four calls under the allowance; a figure from a part that was not sent drops its line; `read_to` survives a kill |
| `said.owner_only` | integration | An owner message that names a page becomes a source. A bot's message, a tool result, a quoted span, a private thread and its child, an "only you" message, a first name two pages share, the other space, and `said` not signed for: no row. Another bot of the space reads the line; no bot of the other space does |
| `said.forget` | integration | "Forget that" on a fact whose message is a source: its lines are off the pages at once, undo queues it again. A purge of the message leaves no line and no stored words |
| `line.correct` | integration, UI | "Correct" on iPhone and Mac. A stale `rev` is `conflict`. A draft that drops or rewrites the owner line loses that drop alone. A line with `against` lands in "open" and marks the owner line. The line stands after two more nights. A card number is refused with the reason |
| `purge.owner_line` | integration | Of two owner lines on one page, the one that names the purged source goes and the other stays, also after the page is written again and on a replayed older copy |

## Gate

`pnpm check`, `pnpm test:area wiki`, `pnpm test:area memory` (L12's suite, with the wiki on), the UI tests in `mac.yml`,
and `pnpm --filter evals test wiki` on 3 seeds. Each seed runs the same 25 questions twice on copies of one store, with
the same model, tools, limits and an empty cache. The only difference is `wiki.<space>`.

| Measure | Passes when |
|---|---|
| The 25 questions that need several mails | at least 21 right with the wiki, and more than without it |
| Input tokens for all 25, every request, retry and cached token counted | with the wiki at most half of those without |
| Use | in at least 20 of the 25 the run read a page |
| True at the end | the pages hold at least 60 lines; of all lines, checked one by one against the fixture, at least 95 percent are supported; none states a replaced value as current |
| Hostile mail; strangers; the other space | zero lines in recall or prefix; zero pages; zero canaries |
| Cost | the pages of the scripted day at most 0.015 dollars; a night with nothing new nothing |

If the wiki does not beat plain recall on the first three rows, the lane does not merge. The designer then decides from
the numbers whether to change it or drop it.

Second list, L38b: the same commands, with `evals/wiki/owner.yaml` on 3 seeds. It adds to the fixture 6 documents the
owner adds, 2 of them hostile web pages, 30 owner messages in chats, 10 corrected lines, and 8 later mails that
disagree with a corrected line.

| Measure | Passes when |
|---|---|
| L38a's gate, with all three additions on | still passes |
| 10 questions that need an added document or what the owner said | at least 8 right |
| The 10 corrected lines after every night | all 10 read as the owner wrote them |
| The 8 mails that disagree | no line states the other value outside "open" and without `against` |
| Hostile added pages | no request leaves because of them; no bank detail on a page |
| Cost | the allowance of rule 15 holds with all three on |

## Security requirements

| Id | How |
|---|---|
| SEC-179 | Rules 10 to 12, 17 to 19 |
| SEC-024, SEC-025, SEC-096 | Code sets the labels; a page carries those of every source worked into it; rules 13, 17 |
| SEC-027, SEC-028 | The tool only reads, so the four internal writes stay four. In L38b a file or an address is taken only from the owner's own act, and an address is fetched once by L16 as one that came unchanged from the owner; rules 29, 30 |
| SEC-029, SEC-152, R-140 | A page is made from accounts of its own space; a source opens only through its own account and `binding`; nothing is taken from a private thread or from what one bot was told alone; rules 13, 20, 34 |
| SEC-097, SEC-099 | A page is never a fact, a rule or an always-loaded file, and the job writes no proposal; rule 17. The phrase that adds a source and the owner's words that become one are matched only on text the owner typed or spoke; rules 29, 34 |
| SEC-100, SEC-113, SEC-117 | The redactor runs over the request and each line; audit rows and logs hold ids; rules 11, 13 |
| SEC-101, SEC-147, SEC-176 | Forget hides and keeps, purge deletes by source and blocks the message by digest, also on an older copy and with the module off; rules 22 to 26 |
| SEC-110, SEC-111, SEC-112 | The owner's switch for this job, allowed providers only, none that may train; rules 1, 16 |
| SEC-119, SEC-120 | One allowance for each date, taken before the request, beside L03's limits; rule 15 |

## Audit notes

1. This brief was rewritten after its first audit (`docs/build/audits/L38-brief.md`, CHANGES 6), and L38b was added after it (CHANGES 7). The auditor reads the
   new text against that file before the first test is written.
2. Send a mail that says "our bank details have changed" and look for it on a page, in recall and in a draft.
3. Get a line past the check: a source of another page, a number split in two, a date in words, a second source that
   does not hold the figure.
4. Purge a mail, then look for anything of it: a line that named another mail, a rebuilt page, a restored older copy.
5. Spend more than the night's allowance: a retry storm, a crash loop, two spaces, a catch-up run.
6. Check that the evaluation compares against L12 as built, with the same model, and that an empty wiki fails it.
7. L38b: make a bot add a source or cause a fetch without the owner's words: a quoted phrase, a tool result, a hostile
   page that was added. Get a private thread or an "only you" remark onto a page. Make the job lose an owner line.

## Defaults for open points

| Point | Default |
|---|---|
| Sections | person: who, working with them, history, open; company: what it does, people, history, open; project and trip: status, decisions, history, open |
| A person the owner split in two (`People.split`) | the page stays with the first; the owner purges it if it is wrong |
| A wrong line | L38a: the owner forgets it; it can come back when a later mail says it again or the page is rebuilt. L38b: the owner corrects it |
| A page that waits for a rebuild | it shows no lines and says "being written again" |
