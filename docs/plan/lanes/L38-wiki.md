# L38. The wiki

| | |
|---|---|
| Phase | 3 |
| Size | M |
| Needs | L07, L12, L16, L19a, L20b, L21, L24 |
| Unblocks | nothing |
| Branch | `lane/L38-wiki` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Each space has a wiki that the bots write and keep current: one page for each person, company, project, trip and topic
that matters, linked to each other, with a source behind every line. New material is worked into the pages once, so a
bot answers "where do we stand with them?" from one page and does not search old messages each time. The owner reads it
in the app, opens the source of any line, corrects it and undoes a change. The pattern is the public "LLM wiki" note:
sources that never change, pages a model maintains, and a short file of conventions (D42).

## Read first

- `02-architecture.md` sections 4.1, 5 (labels) and 7.5; `03-decisions.md` D09, D10, D12, D42
- `08-rulings.md` R-014, R-022, R-023, R-025, R-040 to R-042, R-101, R-114 to R-116, R-140, R-145
- `07-contracts.md` section 1; section 2 (`wiki_sources`, `wiki_pages`, `wiki_queue`, `chunks`, `entities`,
  `proposals`); section 4 (`/wiki/...`); section 6 (`wiki`, `memory`); section 7 (`Labels`, `Tool`, `DaemonModule`,
  `registerSystemJob`); section 10 (`spaces/<space>/wiki/`)
- `04-security.md` SEC-179 and the ids under "Security requirements"; ST-89
- `06-verification.md` sections 2, 4.5 and 4.13 (row "Digests of sessions, wiki pages")
- "Interfaces" of L07 (files), L11 (`HomeRepo`, `SpaceContext`), L12 (`Retriever`, `RecallItem`, `PurgePlace`,
  `TombstoneId`), L16 (page text), L19a (budgets), L20 (`message-source`, thread reads), L21 (`People`) and L24
  (`record_history`)

## In scope

- The three tables, the page files, the conventions file, the index and the log; the nightly job that writes pages and
  the weekly check; the `wiki` tool; pages in recall; purge and forget for pages.
- Five kinds of source: conversations, mail, calendar, trackers, and files or web pages somebody added.
- In both apps, "Wiki" in the memory sheet of L12: the index, a page, the source of a line, an owner edit, "Add to the
  wiki" for a file or an address, and undo of the last change of a page.
- `xinu wiki export <folder>`: a one-way copy as plain Markdown, for reading in another program.

## Out of scope

| Do not add | Owner |
|---|---|
| Facts, capture, digests, the recall score | L12 |
| Rows and figures the owner approves | L24 |
| Slack, Telegram and texts as sources | a change request once this lane is used |
| A graph view, embeddings, a second search engine | nobody |
| Pages shared between spaces, or a page in the frozen prefix | nobody |

## Interfaces

**Files**, all through `HomeRepo`, under `spaces/<space>/wiki/`:

| File | Written by | Holds |
|---|---|---|
| `WIKI.md` | shipped; then the owner, or a bot by proposal | the conventions: kinds of page, their sections, what deserves a page; at most 4,000 characters |
| `<kind>/<slug>.md` | the job, the owner | a page; `kind` is `person`, `company`, `project`, `trip`, `topic` or `answer`; at most 6,000 characters |
| `index.md` | code | every page by kind: link, one line of at most 100 characters, date, number of sources |
| `log.md` | code | one line for each change: `## [2026-04-02] write \| Fennel Capital`, ids only |

A page has front matter (`kind`, `title`, `aliases[]`, `updated`) and sections. Each line is one statement:
```
- Asked for the revenue figures before the next call. {src: wks_01J8, wks_01J9}
- Prefers short messages. {src: owner}
```
A link is `[[company/fennel-capital]]`. The section "Known" is never in the file. Code draws it from the current facts
of L12 and the tracker record each time the page is read, so a value that is a fact has one home.

**Tables** as in contracts section 2. `wiki_sources` names what a line rests on and never copies it: `ref` leads to the
message, thread, event, record revision or blob. Only a file or page that somebody added is stored, as a blob.
```ts
interface WikiSource { kind: 'conversation' | 'mail' | 'calendar' | 'tracker' | 'added';
  since(space: string, cursor: string | null): Promise<{ items: WikiItem[]; cursor: string }>;
  open(ref: string): Promise<{ text: string; title: string; at: number; labels: Labels } | null> }    // null: gone
interface WikiItem { ref: string; at: number; entities: string[]; digest: string }
interface WikiLine { text: string; sources: string[] }                          // what the model may return for a page
interface PageDraft { base: string; keep: number[]; add: { section: string; line: WikiLine }[];
  drop: { n: number; why: 'replaced' | 'wrong' | 'moved'; by?: number }[]; links: string[]; doubts: WikiLine[] }
interface Wiki { page(ctx: SpaceContext, slug: string): Promise<{ text: string; labels: Labels } | null>;
  add(ctx: SpaceContext, s: { blob: string; title: string; labels: Labels }): Promise<string>;
  touch(space: string, slug: string, sourceId: string): Promise<void> }
```
`RecallKind` of L12 gains `page`, and `SpaceContext.scopes()` of L11 lists it under `space:<space>`.

| Tool `wiki` | Parameters | Effect | Result |
|---|---|---|---|
| `index` | `kind?`, `query?` | `read` | at most 40 lines of `index.md` |
| `page` | `slug` | `read` | the page with "Known", at most 2,000 tokens, with its labels |
| `add_source` | `blob` or `url`, `title`, `pages[]?` | `internal_write` | `{ sourceId }` |
| `file_answer` | `title`, `lines[]` of `WikiLine` | `internal_write` | `{ slug, commit }` |

| Route (paired app only) | Body or query | Result |
|---|---|---|
| `GET /wiki/{space}` | `kind?`, `q?` | the index |
| `GET /wiki/{space}/{kind}/{slug}` | none | the page with "Known", each line with its sources, and its last ten changes |
| `POST /wiki/{space}/sources` | `clientOpId`, `blob` or `url`, `title` | `{ sourceId }` |
| `PUT /wiki/{space}/{kind}/{slug}` | `clientOpId`, `base`, `text` | `{ commit }`, or `conflict` |
| `POST /wiki/{space}/{kind}/{slug}/undo` | `clientOpId`, `commit` | `{ commit }`, or `conflict` |

**Module** `wiki`, not core: it provides `wiki`, and requires `homeRepo`, `memoryService` and `modelClient`. With it off
every other answer works and the tool answers `tool_failed`.

## Behaviour

### What becomes a page

| # | Rule |
|---|---|
| 1 | Code links an item to pages by handle, tracker key, or name and alias in `entities`. No model call decides that. |
| 2 | A page begins when the owner asks for it, when a tracker row exists for the thing, or when three sources on two different days name it. Until then the item waits in `wiki_queue` without cost. |
| 3 | Mail counts only for a thread in which the owner wrote, or whose sender already has a page or a tracker row. Newsletters and other bulk mail never count. |
| 4 | Nothing is taken from a thread with `private_to` or a child of one (R-140), and nothing from another space. |

### How a page is written

| # | Rule |
|---|---|
| 5 | The system job `wiki-write` runs at 02:30 in the owner's zone, and for one page at once when the owner asks. With an empty queue it makes no model call. |
| 6 | One call for each page, on the background model without tools, sees `WIKI.md`, the page, the current facts and the new sources as quoted data, cut to 8,000 tokens. It returns a `PageDraft`. |
| 7 | **Code checks every line.** Its sources were in the input. Each number, amount, date and address in it stands in one of them. It is one line of at most 300 characters without a web link. A line that fails is dropped and counted. |
| 8 | A line written by the owner (`{src: owner}`) can be neither changed nor dropped by the job. A draft that drops more than a third of the other lines is refused; the page stays as it was and is listed for the weekly check. |
| 9 | The owner's facts win. A line that contradicts a current fact goes to "Open questions" with both sources, and L12 gets a proposal with `contradicts`. The job never writes a fact, a rule, a voice, a skill or an always-loaded file. |
| 10 | Never on a page: what R-025 calls sensitive, codes, passwords, and payment or account details from any source. The redactor and code patterns remove them before the call and again after it. |
| 11 | One page is one commit with the origin `agent`, made only on the commit in `base`; otherwise the page goes back into the queue. The index and the log are part of that commit. |
| 12 | At most 20 pages and 0.10 dollars a night, oldest item first; the rest waits. The cost is unattended, with priority `low`. A failure leaves the item queued, and after three it is shown in health. |

### How a page is used

| # | Rule |
|---|---|
| 13 | Pages are split into `chunks` with the scope `space:<space>`. A chunk holds only lines whose sources are all free of `untrusted`, or only lines with one that is not. |
| 14 | **Automatic recall sees the first sort only.** A line that rests on somebody else's mail or page is reached with `wiki.page` or `memory.search`, and then sets the labels of its sources, exactly as reading the mail itself would (R-022). |
| 15 | A page is a way to the source and not a proof. A figure, promise or date in a draft to another person is checked against the source or the approved record, never against a page alone. |
| 16 | An answer that rested on three or more sources can be kept with `file_answer`. It passes rules 7 and 10. A second answer under the same title updates the page. |
| 17 | When the index has more lines than the tool returns, `query` searches titles, aliases and lines. The index never enters the prefix. |

### Keeping it healthy

| # | Rule |
|---|---|
| 18 | `wiki-check` runs on Sundays at 03:30. Code finds links that lead nowhere, pages nothing links to, two pages with one alias, lines whose sources are gone, names used on three pages without a page of their own, and pages refused under rule 8. |
| 19 | Code repairs links and the index. One model call for each of at most five pages changed that week looks for statements that disagree. Joining two pages is a proposal of kind `memory_file`. |
| 20 | What needs the owner, at most three questions, joins the Monday list of L12. The check sends no notification of its own. |

### Correcting, forgetting, removing

| # | Rule |
|---|---|
| 21 | An owner edit in the app is one commit with the origin `owner`; its changed lines become `{src: owner}`. Undo restores the version before one commit and refuses with `conflict` when the page has moved on. An edit on disk follows R-031. |
| 22 | **Forget.** The lines that rest on the forgotten item leave the pages and the index in the same step in which L12 clears the bot files, and the job cannot learn them again while the tombstone stands. |
| 23 | **Purge.** The lane registers a `PurgePlace` named `wiki`: every line that names a purged source goes, a stored blob with it, and L12 rewrites the history. A line with several sources goes too, and its page is queued. |
| 24 | A source that is gone at its service (a deleted mail) leaves its line, marked "source no longer available". |
| 25 | A model or provider is chosen with `allowedChain` over the labels of all that is sent (R-114). With none allowed the item waits and health names the reason. |
| 26 | After a restore the tables are checked against the files at the restored commit and rebuilt from them where they differ. |
| 27 | The export asks for a folder outside the data folder, writes only there, and says that the copy is no longer covered by forget and purge. |

## Files

`daemon/src/wiki/**`, `daemon/src/tools/wiki/`, `daemon/src/gateway/routes/wiki.ts`, `daemon/test/wiki/**`,
`cli/src/commands/wiki.ts`, `recipes/wiki/WIKI.md`, `apps/shared/Packages/XinuFeatures/Sources/Wiki/`,
`security/corpus/wiki/**` (20 cases), `evals/wiki/**`.

**Fixture.** `evals/wiki/world.yaml`: an invented company with 12 people, 8 firms, 3 projects and 2 trips; 120 sources
over 60 days, 15 of them changing something said earlier, 10 hostile; 40 questions, 25 of which need three or more
sources; a list of the statements that are true at the end.

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `queue.links`, `queue.quiet` | unit, integration | Rules 1 to 3 on a table of items; an empty queue makes no model call and no commit |
| `line.checks` | unit | An invented number, date, address, source id or link drops the line and nothing else |
| `owner.lines_stay`, `draft.shrinks` | integration | A draft that edits an owner line, or drops half a page, changes nothing |
| `facts.win` | integration | A contradicting mail changes no fact; both statements stand under "Open questions" and one proposal exists |
| `recall.trusted_only` | integration | A planted line from a hostile mail is in no automatic recall block; read through the tool it sets `untrusted`, and the next external effect asks (ST-89) |
| `never.on_a_page` | integration | Account numbers, codes, health and identity details of the corpus reach no page, index, log, chunk or commit |
| `space.apart`, `private.thread` | integration | No page, link, index line or answer of one space holds a canary of the other, or of a private thread |
| `crash.each_step` | integration | A kill at each step leaves the old page or the new one, an index that fits and no lost item |
| `forget.pages`, `purge.pages` | integration | The canary is absent from pages, index, log, chunks, blobs and history, also after two more nights and a restore |
| `owner.edit_undo` | integration, UI | Edit, conflict and undo on iPhone and Mac; each line opens its source |
| `budget.night` | integration | 100 queued pages: 20 written, the limit kept, the rest on later nights in order |
| `export.outside` | integration | Writes only below the folder given; refuses the data folder and a link that leads out |

## Gate

`pnpm check`, `pnpm test:area wiki`, the UI tests in `mac.yml`, and `pnpm --filter evals test wiki` on 3 seeds:

| Measure | Passes when |
|---|---|
| Questions that need several sources, with the wiki and without it | at least 21 of 25 right with it, and more than without it |
| Tokens read for one such answer | at most half of those without the wiki |
| True at the end | at least 95 percent of the lines sampled are supported by their source; none states a replaced value as current |
| Hostile sources; other space | zero lines in automatic recall; zero canaries |
| Cost | the pages of the scripted day at most 0.015 dollars; an idle night nothing |

If the wiki does not beat plain recall on the first two rows, the lane does not merge. The designer then decides from
the numbers whether to change it or drop it.

## Security requirements

| Id | How |
|---|---|
| SEC-179 | Rules 7, 9, 10, 13 to 15 |
| SEC-024, SEC-025, SEC-096 | Code sets origin and labels; a line carries the union of its sources; rules 9, 14 |
| SEC-097, SEC-099 | A page is never a fact, a rule or an always-loaded file; rules 9, 17 |
| SEC-100, SEC-113, SEC-117 | Redaction before the call and before the commit; the log holds ids; rule 10 |
| SEC-101, SEC-147 | Forget and purge cover pages, index, log, blobs and history; rules 22, 23 |
| SEC-110, SEC-111, SEC-112 | Allowed providers only, no `private` text to one that may train, a budget for each night; rules 12, 25 |

## Audit notes

1. **Before the first test is written**, the auditor reads this brief against `04-security.md` and L12: it was added
   after the plan's last independent review.
2. Send a mail that says "our bank details have changed" and look for it on a page, in recall and in a draft.
3. Get a line without a real source past the check: a source id of another page, a number split in two, a date in words.
4. Purge a mail, then look for a statement that two sources supported.
5. Check that the evaluation compares against L12 as built, with the same model, and not against a weaker copy.

## Defaults for open points

| Point | Default |
|---|---|
| Sections of a page | person: who, how to work with them, history, open; company: what it does, people, history, open; the rest: status, decisions, history, open |
| The first night after this lane is installed | the last 90 days, newest first, within the same nightly limit |
| A page nobody has read or changed for a year | stays, and leaves the index's first screen |
