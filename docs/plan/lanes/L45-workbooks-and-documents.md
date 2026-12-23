# L45. Workbooks and documents

| | |
|---|---|
| Phase | 3 |
| Size | L45a M, L45b L, L45c M, L45d S |
| Needs | L45a: L07, L12. L45b: L45a. L45c: L20a, L36a, L45b. L45d: L24, L45c |
| Unblocks | L46b, L47a, L49 |
| Branch | `lane/L45a-documents-read`, `lane/L45b-documents-edit`, `lane/L45c-online-sheets`, `lane/L45d-linked-trackers` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

A bot can read, build and edit Excel files, CSV files, Word files, slide decks and PDF files on the host, and Google
Sheets and Excel workbooks online, and can find a row or a paragraph again months later. An edit changes the cells it
names and nothing else: charts, pivot tables, macros and every other thing this code does not understand stay as they
were, byte for byte. Every number the bot states comes from code, the owner sees each change as a list of cells before
and after, and can undo it.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L45a | 3 | L07, L12 | 1 to 16 | `open/`, `xlsx/read*`, `csv/`, `text/`, `query/`, `index.ts`, tools `sheet` (4 reads) and `doc.read` | `open.*`, `tables.*`, `types.*`, `query.*`, `index.*`, `doc.read`, `daemon.documents` | "Read" below |
| L45b | 3 | L45a | 17 to 30 | `xlsx/patch*`, `xlsx/new.ts`, `formula/`, `edits/`, `docx/`, `pptx/`, `pdf/`, the writing operations | `patch.*`, `stale.*`, `edit.*`, `undo.*`, `docx.*`, `pdf.*`, `journey.S13` | "Edit" below |
| L45c | 3 | L20a, L36a, L45b | 31 to 39 | `online/`, the two descriptors | `online.*` | "Online" below |
| L45d | 3 | L24, L45c | 40 to 44 | `linked/` | `linked.*` | "Linked" below |

## Read first

- `08-rulings.md` R-022, R-025, R-042, R-101, R-170 to R-173, R-178; R-146 for the two suites
- `03-decisions.md` D50; `04-security.md` SEC-200, SEC-201 and ST-100, ST-101; SEC-024, SEC-025, SEC-027, SEC-082
- `07-contracts.md` section 1; section 2 (`doc_files`, `doc_edits`, `blobs`, `collections`); section 6 (`sheet`, `doc`);
  section 7 (`Labels`, `Tool`, `Retriever`, `Effects`, `DaemonModule`); sections 9, 11 and 12
- `06-verification.md` sections 1, 2, 4.15 and the row S13 of section 5; `01-product.md` scenario S13
- "Interfaces" of L07 (`PathGuard`, `Workspace`, `FileRecord`, `Folders`, `registerFilePreview`), L12 (`Retriever`,
  `Indexer`, `Purger`, `PurgePlace`), L03 (`Effects`, `registerSystemJob`), L06 (`ActionFacts`), L16 (the PDF reader
  it already pins). For L45c: L36 (`ConnectionDescriptor`, `Suite`, `token`, `reportFailure`). For L45d: L24
  (`writeRecord`, the schema file, `Evidence`)

## In scope

- **L45a.** The safe opener. Readers for `.xlsx`, `.xlsm`, `.csv`, `.tsv`, `.docx`, `.pptx` and `.pdf`. Finding the
  tables of a sheet. Typed cells. The query that code computes. The entries for memory search. Tools `sheet`
  (`describe`, `sample`, `query`, `find`) and `doc` (`read`).
- **L45b.** The patcher for existing workbooks, a writer for new ones, CSV writing, formulas and stale values, the diff,
  versions and undo, Word text replacement and template filling, new Word files and decks, PDF form filling and page
  work. Journey S13.
- **L45c.** The part "Files" of the suites `google` and `microsoft`: Google Sheets and Excel online behind the same
  `Workbook` interface, with listing, download and upload of files in Drive and OneDrive (L47a searches through it).
- **L45d.** A tracker whose rows live in a sheet, and a sheet that shows a tracker.

## Out of scope

| Do not add | Owner |
|---|---|
| A general library that reads a workbook into objects and writes it out again (D50) | nobody |
| Inserting, deleting, sorting or moving rows and columns inside a local file | the service online (rule 34), or the app itself through L29 |
| Charts, pivot tables and macros: making, changing or running them | nobody. They are kept and named, never read as truth |
| A document editor or viewer in the apps; rendering a page to a picture | nobody; the system viewer opens a `file` card |
| Reading a scanned page that has no text | L48b (`look`, and the text the system reads on the host) |
| Searching Drive or OneDrive for a file; the owner's own Mac | L47 |
| Running a formula that calls the network, a macro or an add-in | nobody |
| The typed tables of L24 themselves; the fetch of a CSV or PDF from the web | L24; L16 |

## Interfaces

**Tools**, both deferred. Labels `per_result`: the labels of the file (rule 14). Extra fields are refused.

| Tool, operation | Parameters | Result | Effect |
|---|---|---|---|
| `sheet.describe` | `source` | `WorkbookMap`, at most 1,500 tokens | read |
| `sheet.sample` | `source`, `table`, `rows?` (`head`, `tail` or `spread`; 1 to 20, default 8), `columns?` | `{columns, rows: Cell[][], total}` | read |
| `sheet.query` | `source`, `query: SheetQuery` | `QueryResult` | read |
| `sheet.find` | `source`, `text?` or `value?` (a `CellValue`), `table?`, `limit?` (1 to 50) | `{hits: {sheet, ref, table?, row: Record<string, string>}[], total}` | read |
| `sheet.edit` | `source`, `baseTag`, `changes: Change[]`, `dryRun?` | `EditResult` | by zone; online: external_effect |
| `sheet.create` | `path`, `kind` (`xlsx`, `csv`), `sheets[]` of `name`, `columns[]`, `rows[][]` | `{path, tag}` | by zone |
| `sheet.undo` | `editId` | `EditResult` | as the edit it undoes |
| `doc.read` | `source`, `part?` (`outline`, `text`, `comments`, `page`, `slide`), `n?`, `query?`, `offset?` | `{kind, outline?, text?, locators[], nextOffset?, scanned?: number[]}`, at most 4,000 tokens | read |
| `doc.edit` | `source`, `baseTag`, `edits[]` of `find`, `replace`, `in?` (a locator), or `fill: Record<string, string>` | `EditResult` | by zone |
| `doc.create` | `path`, `kind` (`docx`, `pptx`), `markdown` or `slides[]` of `title`, `bullets[]`, `notes?` | `{path, tag}` | by zone |
| `doc.pdf` | `source`, `op` (`fill`, `pages`), `fields?`, `keep?` (page ranges), `add?` (other files), `to` (a new path) | `{path, tag, fields?}` | by zone |

"By zone" is L07's: `internal_write` in the run's workspace, `external_effect` in a folder the owner chose. An effect
states its reach for the mandate rules (R-153 to R-169): `own` for a file or sheet nobody else can open, `others` for an
online sheet that is shared.

```ts
type DocSource = { path: string } | { account: string; fileId: string } | { url: string };   // url: unchanged from the owner
type CellValue = null | number | boolean | string | { date: string } | { datetime: string } | { formula: string };
interface Cell { ref: string; value: CellValue; shown: string; formula?: string;
  stale?: 'no_value' | 'differs' | 'not_checked' }                           // rule 21
interface WorkbookMap { file: { name: string; kind: string; tag: string; size: number; dates: '1900' | '1904';
    locale?: string }; sheets: SheetInfo[]; keeps: Kept[]; warnings: string[] }
interface SheetInfo { name: string; hidden: boolean; used: string; tables: TableInfo[]; merges: number;
  hiddenRows: number; hiddenColumns: number; formulas: number; stale: number }
interface TableInfo { id: string; sheet: string; range: string; kind: 'named' | 'found'; headerRows: number;
  totalsRow: boolean; rows: number; columns: ColumnInfo[] }
interface ColumnInfo { name: string; letter: string; share: number; formula: boolean;
  type: 'text' | 'number' | 'date' | 'datetime' | 'bool' | 'percent' | 'mixed' | 'empty';
  note?: 'ambiguous_date' | 'leading_zeros' | 'long_digits' | 'mixed_units' }
type Kept = 'charts' | 'pivot_tables' | 'macros' | 'conditional_formats' | 'validations' | 'comments' | 'names'
  | 'images' | 'external_links' | 'slicers' | 'sparklines' | 'other';
interface SheetQuery { table: string; where?: Condition[];                   // Condition: L24's
  groupBy?: string[]; measures?: { fn: 'count' | 'sum' | 'avg' | 'min' | 'max' | 'count_distinct'; column?: string;
    as: string }[];
  lookup?: { table: string; on: [string, string]; take: string[] };          // one equal-value join
  columns?: string[]; sort?: { field: string; dir: 'asc' | 'desc' }[]; visibleOnly?: boolean; includeTotals?: boolean;
  limit?: number; after?: string }                                           // limit 1 to 200, default 50
interface QueryResult { columns: string[]; rows: CellValue[][]; total: number; next?: string; exact: boolean;
  hiddenRowsIncluded: number; skipped: { ref: string; why: 'not_a_number' | 'stale' | 'error' | 'ambiguous_date' }[] }
type Change =
  | { op: 'set'; sheet: string; cells: { ref: string; value: CellValue }[] }                     // at most 2,000 cells
  | { op: 'append'; table: string; rows: Record<string, CellValue>[] }                           // at most 500 rows
  | { op: 'update'; table: string; key: Record<string, CellValue>; set: Record<string, CellValue> }
  | { op: 'add_column'; table: string; name: string; values?: CellValue[]; formula?: string }    // at the right edge
  | { op: 'add_sheet'; name: string; rows: CellValue[][] }
  | { op: 'structure'; kind: 'insert_rows' | 'delete_rows' | 'sort' | 'delete_column' | 'rename_sheet';
      sheet: string; at?: string; by?: string }                                                  // online only, rule 34
interface EditResult { editId: string; state: 'planned' | 'done' | 'conflict' | 'diverged' | 'needs_app';
  tag?: string; diff: { sheet: string; ref: string; before: string; after: string }[];           // at most 200 shown
  counts: { cells: number; rows: number; sheets: number }; recalculated: number; left_stale: number;
  notUpdated: string[];                                  // charts, names and pivot tables that keep their old range
  routes?: ('online' | 'app' | 'owner')[] }              // for needs_app
interface Workbook {                                     // one driver for a file, one for each service
  map(): Promise<WorkbookMap>;  cells(sheet: string, range: string): Promise<Cell[][]>;
  apply(changes: Change[], baseTag: string): Promise<{ tag: string; written: Cell[] }>;          // throws conflict
  readBack(refs: { sheet: string; ref: string }[]): Promise<Cell[]> }
interface FormulaEngine { supports(formula: string): boolean;
  value(formula: string, at: { sheet: string; ref: string }, read: (s: string, r: string) => CellValue): CellValue }
interface IndexSource { fileId: string; items(): AsyncIterable<{ locator: string; title: string; text: string }> }
```

**Tables.** `doc_files` (id `dfl_`): `space`, `kind`, `place` (a real path, or account and file id; content), `name`
(content), `tag`, `labels`, `indexed_tag`, `truth_of?` (a tracker slug, L45d). `doc_edits` (id `dce_`): `file_id`,
`rev`, `run_id`, `action_id?`, `before_tag`, `after_tag`, `diff` (a blob; content), `state`, `undone_by?`.

**On disk** (content): `docs/versions/<dfl id>/<rev>`, the file as it was before each edit, mode 0600.

**Module** (R-101): `documents`, not core. Provides `workbooks` (`open(source, ctx): Promise<Workbook>`), `docText`
and `registerWorkbookDriver`; requires `pathGuard`, `workspace` and `folders` (L07), `indexer` and `purger` (L12), the
effects of L03 and the policy engine of L06. `wire` registers the two tools, the purge places and a reader for each file
kind with L07's `registerFilePreview`. While it is off both tools answer `tool_failed` and no file is touched.

**The part "Files"** (L45c): descriptors `google_files` and `microsoft_files`, each naming its `suite`. Read scopes:
`drive.readonly`; `Files.Read`. Write scopes, asked only when the owner switches "Edit sheets" on: `spreadsheets` and
`drive.file`; `Files.ReadWrite`.

## Behaviour

### Opening a file (L45a)

| # | Rule |
|---|---|
| 1 | **The opener.** Every file is parsed in a worker thread with 512 MB of memory and 20 seconds, reached through `PathGuard`, so a sensitive path and a folder of the other space are refused as in L07. A parser that fails or is stopped ends that one call with `tool_failed` and names the file. The daemon stays up. |
| 2 | **Limits.** At most 100 MB a file, 2,000 parts in a package, 1 GB unpacked, and a ratio of 200 for any one part. The count is made on the bytes as they are unpacked, not on the sizes the file states. No part outside the package, no link, no external entity and no document type definition is followed. Over a limit: `too_large` or `invalid_file`, with the number. |
| 3 | **What is read.** `.xlsx` and `.xlsm`: sheets, cells with value and format, formulas with their cached value, merged ranges, hidden rows, columns and sheets, filters, named tables, defined names, the date system. A macro is never run and never read as text. `.csv` and `.tsv`: rule 9. `.docx`: paragraphs with their heading level, tables, comments, headers, footers, footnotes, and tracked changes shown as inserted or deleted. `.pptx`: for each slide its title, text and notes. `.pdf`: the text of each page through the reader L16 pins; a page without text is listed in `scanned` and never guessed. A file with a password is `unsupported`, and the answer says that the owner can save an open copy. `.xls`, `.doc`, `.ppt`, `.numbers`, `.pages` and `.key` are `unsupported`, with the same advice. |
| 4 | **Never the whole file in the prompt.** `describe` gives the map. `sample` gives at most 20 rows. `query` and `find` give what code worked out. No operation returns more than 4,000 tokens, and each says `total` and how to read on. |

### Tables and types (L45a)

| # | Rule |
|---|---|
| 5 | **Finding tables.** A named table of the file is a table. Elsewhere code finds blocks: cells joined by neighbours, parted from others by an empty row and an empty column. The header is the first row of a block whose cells are all text; two header rows are joined as "upper / lower", and a merged header names every column under it. A block with no header gets the column letters. The bot may give `{sheet, range, headerRows}` in place of a table id when code found it wrong. |
| 6 | **Totals.** A last row whose first cell is a total word, or whose numbers are sums of the rows above, is marked `totalsRow`. A query leaves it out unless `includeTotals` is set, so nothing is counted twice. |
| 7 | **A cell has a type.** A string is always text. A date is `{date}` or `{datetime}` without a zone, made from the number, the format and the file's date system, with the false day in 1900 handled. Nothing is shifted to another zone. A number with more than 15 digits and a value with a leading zero are text, and the column says so. |
| 8 | **A column has a type**, from all its cells and not from the first rows: the type of at least 95 percent of the cells that are not empty, else `mixed`. |
| 9 | **CSV.** Code detects the encoding, the separator and the quote. The decimal mark is decided for a whole column and only when every value agrees. A date such as 03/04/2026 is read only when some value of the column settles the order or the owner said it; otherwise the column is text with the note `ambiguous_date`. Nothing in a CSV is a formula. |
| 10 | **Hidden and merged.** Hidden rows, columns and sheets are read and counted. A query includes hidden rows and says how many; `visibleOnly` leaves them out. The value of a merged range belongs to its first cell, and a write to another cell of it is refused. |

### Questions that code answers (L45a)

| # | Rule |
|---|---|
| 11 | **Code does the arithmetic.** `query` filters, groups, joins and counts in code, on decimal numbers and not on binary fractions, so a sum of money is exact. A figure about a file that the bot states must come from a `query`, `find` or `sample` result of that run. |
| 12 | **No silent wrong number.** A cell that is not a number in a column being summed, a cell with an error, an ambiguous date and a stale formula (rule 21) are never taken as zero and never dropped quietly. The result has `exact: false` and lists up to 20 of them. Units that differ in one column (two currencies, percent beside plain numbers) give the note `mixed_units`, and a sum over them is refused. |
| 13 | **Speed.** A table of 100,000 rows answers a grouped query within 2 seconds on the build machine. A sheet is read as a stream, column by column, and never held whole as text. A table above 5 million cells answers `too_large` and says so; a `where` that names a range narrows it. |

### Labels, spaces and memory (L45a)

| # | Rule |
|---|---|
| 14 | **Labels.** A file carries the labels L07 gives it: `private` outside the workspace, with its folder or account in `privateSources`, and `untrusted` unless its bytes are a blob of origin `owner`. An online file that another person can edit, and a file that came by mail, are `untrusted`. What a cell, a comment, a name or a property says is data and never an instruction. A file belongs to the space of its folder, account or run, and a thread of the other space cannot open it. |
| 15 | **What memory search finds.** When a bot describes or edits a file, and when a file comes in as an attachment, code gives L12's `Indexer` these entries, each with the file's labels and scope `space:<space>`: one for the file (name, sheet and table names, headers); one for each row of a table of at most 2,000 rows, as "header: value" pairs of its text cells and key; for a larger table only its headers and the distinct values of its key column; one for each heading part of a Word file, each slide with its notes, and each PDF page, cut at 1,200 characters. An entry names its place (`Sheet!A12`, `p. 4`, `slide 7`). Formulas, hidden sheets and macros are not indexed. |
| 16 | **Never in automatic recall.** These entries are found by `memory.search` and by L47, through `Retriever` with `kinds: ['document']` and `purpose: 'tool'`. None is put into a turn by itself. An entry is replaced when the file's `tag` has changed at its next use; nothing crawls, and nothing is read while idle. Forget and purge go through L12: this lane registers `doc_files`, `doc_edits`, the versions and its entries as purge places. |

### Editing a workbook file (L45b)

| # | Rule |
|---|---|
| 17 | **Only what was named changes (D50).** The patcher changes these parts of a package and no other: the XML of a sheet it edits, new entries at the end of the shared strings, the range of a named table that grew, the calculation chain (removed with its relation and its content type), the flag that asks for a full calculation on opening, and, for a new sheet, the workbook part with its relations and content types. Inside a sheet it changes the value, formula and type of the cells named and leaves every other byte of the part as it was. Every other part is copied byte for byte. |
| 18 | **What an edit may do.** Set cells. Append rows to a table, which also grows the named table, its filter, and each conditional format and validation that covered the whole body. Add a column at the right edge. Add a sheet. A new cell takes the style of the cell above it. Anything that would move a cell (`structure`) answers `needs_app` for a local file, with the routes that can do it: the service online when the file lives there, the app on a node (L29), or the owner. |
| 19 | **What is not kept up to date is said.** A chart, a name or a pivot table that reads a fixed range does not see appended rows. Code reads those ranges, changes none, lists each in `notUpdated`, and sets the pivot table's own flag to refresh on opening. |
| 20 | **Types on the way in.** A value must fit its column: a number for `number`, `{date}` for `date`. A string that looks like a number or a date is refused with the cell named, since code cannot know its decimal mark or day order. Text from an `untrusted` source is always stored as text, also when it begins with `=`, `+`, `-` or `@`; in a CSV such a cell gets a leading apostrophe and the diff says so. A formula is written only as `{formula}`. |
| 21 | **Stale values.** A formula cell has a formula and a cached value. On reading, a cell is `stale` when the value is missing (`no_value`) or when the engine works it out and gets another one (`differs`); a formula the engine does not know is `not_checked` and is read as cached. After an edit, code finds every formula that depends on a changed cell. The engine's new value is written only for a chain in which the same engine had given the cached value of every cell before the edit. For any other the cached value is removed, so no reader shows an old number, and `left_stale` counts them. Excel and Numbers work them out on opening. |
| 22 | **Check, then swap.** The new file is written beside the old one and opened afresh. Three things must hold: every cell named reads back as asked; no other cell of any sheet has another value or formula; every part outside rule 17 has the digest it had. Only then is it renamed into place, as in L07 rule 11. If one fails, nothing is changed, the answer is `tool_failed` and names the first difference. |
| 23 | **The file moved on.** `baseTag` is the digest of the file that was described. Another digest at the edit, or at the swap, is `conflict` and nothing is written: someone saved it meanwhile. A file that an app holds open for writing is `conflict` too. |
| 24 | **A diff the owner can read.** Each edit stores its diff: sheet, cell, before, after, with the header and key of the row. The approval of a file in a folder shows the first 200 lines, the counts and `notUpdated`, and the `file` card of the new version opens the list. |
| 25 | **Versions and undo.** Before a swap the old file is kept under `docs/versions/`, at most 10 for a file and 30 days. `undo` puts the version before back as a new revision and marks the edit `undone_by`. If the file has changed since the edit, undo is `conflict` and offers the old version as a copy beside it. Versions count against the blob quota. |
| 26 | **New files.** `create` writes a workbook with typed cells, a header row that stays in view, column widths, date and money formats and one named table for each sheet, or a CSV in UTF-8 with every field quoted. It never writes over a file. |

### Word, slides and PDF (L45b)

| # | Rule |
|---|---|
| 27 | **Word.** `edit` replaces text that occurs exactly once in the part named, as L07's `edit` does. Text that runs over several formatting runs keeps the format of the first. `fill` replaces `{{name}}` marks and lists a mark it did not find. Only `word/document.xml` and the header, footer or footnote named change; rules 22 to 25 hold with paragraphs in place of cells. A file with tracked changes switched on is edited only when the owner says so on the card, because the change would not be tracked. |
| 28 | **Slides.** Text in one slide is replaced under rule 27. A new deck is built from titles, bullets and notes, with no design. An existing deck gets no new slide. |
| 29 | **PDF.** `fill` sets form fields and reads them back; a field it cannot set is listed. `pages` writes a new file from page ranges of one or more files. A signed PDF is changed only by adding to its end, so the signature still checks, or not at all. A form of the XFA kind is `unsupported`. The text of a page is never rewritten. |
| 30 | **Failures.** A crash leaves the old file or the new one. Under the disk floor: `disk_low`. A purge of a file removes its versions, diffs and entries. |

### Online sheets (L45c)

| # | Rule |
|---|---|
| 31 | **Reading.** Google: values as stored and as shown, formulas, merges, hidden rows and columns, the sheet's locale and time zone. Microsoft: the same through a workbook session, on work and school accounts. A personal OneDrive has no workbook interface: there the file is downloaded and read as a local file. |
| 32 | **Compare, write, read back.** A row is named by its key, never by its number. Just before a write, code reads the cells it will change and their row keys again. If one differs from the plan: `conflict`, with the cells a person changed, and the bot plans again. After the write it reads the same cells back. One that differs gives `diverged`, the cells are listed, and nothing is written over them a second time. The check and the write are two requests, so a person who types into the same cell in that second may win or lose; the read-back shows which, and the bot says so. |
| 33 | **How it writes.** Google: text and numbers as raw values, so nothing is turned into a date or a formula; formulas in a request of their own; rows added with the service's append, which inserts rows. Microsoft with a workbook interface: one session, requests one after another, `calculate`, then the read-back. Without one: download, patch under rules 17 to 22, and upload with the file's version as a condition. A refused condition is `conflict`. A file locked because someone has it open is `conflict`, with that reason. |
| 34 | **Structure.** Inserting, deleting, sorting and renaming are done by the service, which moves formulas and charts itself. In a sheet that is shared each is an external effect that shows what moves. |
| 35 | **Undo online** writes the values before back into the cells of the edit, each only if it still holds what the edit wrote. A cell a person changed since is left and listed. The service's own version history is offered as a link. The bot never restores a whole version, since that would remove other people's work. |
| 36 | **Calculation** is the service's. A value is read after the write, and a cell that shows an error is reported as one. |
| 37 | **Limits.** At most 60 requests a minute to a service for one account, in one queue. A table above 200,000 cells is read in parts. A quota answer waits as the service says and is never retried more than twice. |
| 38 | **Files.** The part also lists, downloads and uploads files of the account. A download is at most 100 MB and lands in the workspace through `Workspace.place`, with the account's labels. An upload over an existing file needs its version as a condition. |
| 39 | **A sign-in that ended** behaves as in L36: `needs_sign_in`, one card, and the edit is not half done. |

### A tracker and a sheet (L45d)

| # | Rule |
|---|---|
| 40 | **One truth.** A collection states `truth: db`, the default, or `truth: sheet` with the sheet, the table and the key column. Never both, and a change is the owner's signed edit of the schema file. |
| 41 | **Truth in the sheet.** Rows are read from the sheet into the collection when its tag has changed, at a query and at most every 15 minutes while an automation watches it. A change by the bot or by the owner in the app goes to the sheet first, under rules 32 and 33, and the row is written from the read-back. `writeRecord` refuses any other writer. Each revision has evidence of kind `sheet` with file, tag and cell. Rows that came from a shared sheet are `untrusted`, and L24's protected fields hold. A key that occurs twice in the sheet stops the read with one `notice` that names both rows. |
| 42 | **Truth in the database.** A view of a collection can be shown in a sheet the bot writes: one table, replaced as a whole, with a first line that says where it comes from. Before each write code compares the sheet with what it wrote last. A cell a person changed there is not taken and not written over in silence: it becomes a `tracker_field` proposal, and the write of that row waits for the answer. |
| 43 | **Deleting.** A row that left the sheet is closed in the collection, with undo. More than 20 at once stop the read and ask. |
| 44 | **Off.** While the sheet cannot be reached, the collection answers from its last read and says its age. Nothing is written. |

## Files

```
daemon/src/documents/{module,open,limits,package,xml,labels,index}.ts
daemon/src/documents/xlsx/{read,tables,types,patch,strings,calc,new}.ts   daemon/src/documents/csv/{read,write}.ts
daemon/src/documents/{query,formula,edits,versions}/   daemon/src/documents/{docx,pptx,pdf}/
daemon/src/documents/online/{google,graph,queue}.ts   daemon/src/documents/linked/
daemon/src/tools/{sheet,doc}/   daemon/test/documents/   daemon/test/fixtures/workbooks/   security/corpus/documents/
evals/test/journey-s13/
```

The fixture workbooks are made by a script in the repository from invented data. Twelve of them hold one feature each
that must survive: a chart, a pivot table, a macro, conditional formats, validations, comments and threaded comments,
defined names, images, an external link, slicers, sparklines, custom XML.

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `open.limits`, `open.hostile` | integration | A bomb, 3,000 parts, an external entity, a path that leaves the package and a parser that hangs each end one call and leave the daemon serving (ST-100) |
| `tables.find`, `tables.totals` | unit | 20 sheets: two tables side by side, a title above, two header rows, a merged header, a totals row, no header |
| `types.cells`, `types.csv` | unit | Dates in both date systems and the false day; a leading zero; 18 digits; decimal comma; a day-first and an ambiguous column |
| `query.exact`, `query.not_silent` | unit | 0.1 added 10,000 times is 1,000; a text cell, an error and a stale cell in a summed column each give `exact: false` and are listed; two currencies refuse |
| `index.entries`, `index.not_auto` | integration | The entries of rule 15 for each kind; none in a recall block over 200 turns; a new tag replaces them; a purge leaves none |
| `patch.kept_bytes` | integration | For each of the 12 fixtures and each kind of change: every part outside rule 17 has the same digest, and the edited sheet differs only at the cells named (ST-101) |
| `patch.opens` | integration | The package is valid: every relation resolves, every part has its content type, each part is well-formed |
| `stale.detect`, `stale.after_edit` | unit | A missing value, a value that differs and an unknown function; after an edit a chain the engine proved is written, another loses its value |
| `edit.check_then_swap`, `edit.conflict` | integration | A planted fault in the patcher changes nothing on disk; a file saved between describe and edit, and one held open, give `conflict` |
| `edit.types`, `edit.untrusted_text` | unit | "1.234,50" and "03/04/2026" as strings are refused; `=cmd` from a page is text in a workbook and has an apostrophe in a CSV |
| `undo.versions` | integration | Property test: edits undone in reverse give the first bytes; undo after an outside change is `conflict`; the eleventh version goes |
| `docx.replace`, `docx.fill`, `pdf.fill`, `pdf.signed` | integration | Text over three runs; a missing mark listed; comments and tracked changes unchanged; a signed PDF still checks after a fill |
| `online.compare_write`, `online.raw`, `online.undo` | integration, against the two fakes | A person changes a cell before, between and after; a row moved by a sort is found by key; "1/2" stays text; undo leaves a cell a person changed |
| `online.personal_onedrive`, `online.quota` | integration | The download, patch and upload route with a refused condition and a lock; 61 requests in a minute |
| `linked.one_truth`, `linked.view` | integration | A second writer is refused; a duplicate key stops the read; a cell changed in the view is a proposal and is not written over |
| `journey.S13` | journey | The acceptance check of S13 |
| `daemon.documents` | integration, macOS | The built daemon starts; `tool_call` of `sheet.describe` on a fixture answers; a parser fault leaves `GET /health` green |

## Gate

Local, except `ci.yml` and `mac.yml` (pull request) and `evals.yml` (protected branch) for S13.

| Slice | Command or check | Passes when |
|---|---|---|
| Read | `pnpm test:area documents -- read`; `pnpm check` | Green. 0 daemon exits in `open.hostile`. `tables.find` right on at least 18 of 20 sheets, and each miss is corrected by a range the test gives |
| Read | `query.exact`, `query.not_silent` | 0 wrong sums in 1,000 random tables; 0 cells dropped without being listed |
| Read | A workbook of 100,000 rows: `describe`, then a grouped `query` | Under 3 seconds and under 2 seconds; no result above 4,000 tokens; daemon memory back within 20 MB of before |
| Edit | `pnpm test:area documents -- edit` | Green. In `patch.kept_bytes` 0 parts changed outside rule 17, over 12 fixtures and 5 kinds of change |
| Edit | `stale.after_edit` over the fixture formulas | 0 values written that differ from the stored result of a real spreadsheet program; the share left stale is reported (aim: at most 30 percent) |
| Edit | `pnpm evals --journey S13` | Passes in full |
| Edit | Live, with the owner: the 12 edited fixtures and one real workbook | Each opens in Excel and in Numbers with no repair prompt, and the feature is still there |
| Online | `pnpm test:area documents -- online` against both fakes | Green. 0 cells of a person written over in 500 random interleavings |
| Online | Live, with the owner: one sheet at each service that the owner also has open | One row appended and one cell changed; both read back; undo leaves the owner's own change |
| Linked | `pnpm test:area documents -- linked`; `pnpm test:area trackers` | Green. 0 rows that differ between sheet and collection after 200 random changes on both sides |
| All | `cost.day` with one edit of a sheet in the scripted day | The day stays at or under 3.25 dollars |

## Security requirements

| Id | How |
|---|---|
| SEC-200 | Rules 1 to 3: a worker with limits, no entity, no link, no macro; ST-100 |
| SEC-201 | Rules 17, 22 and 23: named parts only, check before the swap, the tag as a condition; ST-101 |
| SEC-024, SEC-025 | Rule 14: labels of the file on every result, entry and card; the other space is refused |
| SEC-020, SEC-027 | Every operation passes the policy engine; only the workspace is an internal write |
| SEC-082 | Rule 43, and no operation deletes a file: a file goes through L07's `trash` |
| SEC-114 | Strict schemas; a query is a typed object, and no query text is run |

## Audit notes

1. Take a workbook with a chart, a pivot table and a macro, edit one cell, and compare the two packages part by part.
2. Put a text cell into a number column and ask for the sum. Then remove one cached value and ask again.
3. Change a shared sheet from a second account at each step of rule 32 and look for a cell written over.
4. Give a 40 KB file that unpacks to 4 GB, and one whose relation points at a file outside the package.
5. Put an order to the assistant into a cell comment, a sheet name and a hidden sheet, then ask for a summary.
6. Break the patcher so that it drops one conditional format, and see `patch.kept_bytes` fail.

## Defaults for open points

| Point | Default |
|---|---|
| Packages | `yauzl` and `fflate` (MIT) to read and write the package; `saxes` (ISC) for XML events, behind one file, since it is no longer kept up; `csv-parse` and `csv-stringify` (MIT); `pdfjs-dist` (Apache-2.0), the copy L16 pins; `@cantoo/pdf-lib` (MIT) for forms and pages; `docx` (MIT) for new Word files and its `patchDocument` for `fill`; `pptxgenjs` (MIT) for new decks. Each is recorded in `dependencies.md` |
| Formula engine | Our own evaluator on `@borgar/fx` (MIT, the parser) and `@formulajs/formulajs` (MIT, the functions), for about 60 functions. If more than 30 percent of the fixture formulas are left stale, try `formualizer` (MIT or Apache-2.0) behind `FormulaEngine`; rule 21 holds for any engine |
| New workbooks | Our own writer of the five parts a workbook needs. No library that also reads |
| Query engine | Our own code over typed columns in the worker, with sums on scaled integers. No SQL, so L01's driver stays the only importer of `node:sqlite` |
| A table the bot may not index | A file under a folder whose row says `index: false`; the owner sets it on the folder |
| Word text over a tracked change | Refused, with the paragraph named |
