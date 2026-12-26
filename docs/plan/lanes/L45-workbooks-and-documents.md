# L45. Workbooks and documents

| | |
|---|---|
| Phase | L45a: 2. L45b and L45c: 3 |
| Size | L45a M, L45b M, L45c M |
| Needs | L45a: L07, L12. L45b: E20, L08, L45a. L45c: L36c, L42a, L45b |
| Unblocks | L47a, L48b, the app jobs and documents of the apps design |
| Branch | `lane/L45a-documents-read`, `lane/L45b-documents-edit`, `lane/L45c-online-sheets` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

A bot opens, reads, creates and edits Excel, CSV, Word, slide and PDF files on the host, and Google Sheets and Excel
workbooks online. Reading comes first and needs no approval. An edit changes what it names and nothing else, and code
proves that before the owner's file is touched: this lane owns the contract of what is preserved, and spike E20
decides which code does the patching. Every number the bot states comes from code.

## Slices

| Slice | Phase | Needs | Rules | Gate |
|---|---|---|---|---|
| L45a Read | 2 | L07, L12 | 1 to 14 | "Read" |
| L45b Edit | 3 | E20, L08, L45a | 15 to 27 | "Edit" |
| L45c Online sheets | 3, last | L36c, L42a, L45b | 28 to 34 | "Online" |

Reading does not wait for the spike. L45b starts only when E20 has passed; if it fails, L45b ships reads, new files
and proposed corrections as a copy, and no edit of an existing workbook.

## Read first

- `08-rulings.md` R-022, R-025, R-042, R-101, R-170, R-171, R-173; for L45c the rules on own stores of the balance
  design (lane L42, rule 4)
- `03-decisions.md` D50; `04-security.md` SEC-200, SEC-201, ST-100, ST-101
- `07-contracts.md` sections 1, 6, 7, 9, 11 and 13; `06-verification.md` section 4.17 and journey S13
- "Interfaces" of L07 (`PathGuard`, `Workspace`, `Folders`, the sandbox), L12 (`Retriever`, `Indexer`, `Purger`),
  L03 (`Effects`), L08 (helper namespaces), L36 (the part "Files", which reads and searches cloud files)

## In scope

- **L45a.** One parser process with hard limits. Readers for `.xlsx`, `.xlsm`, `.csv`, `.tsv`, `.docx`, `.pptx`,
  `.pdf`, web pages and plain texts. Tables, typed cells, the query that code computes, entries for memory search. Tools `sheet` (`describe`,
  `sample`, `query`, `find`) and `doc` (`read`).
- **L45b.** Literal values set in existing cells of a workbook, proved against the change manifest, published in
  place where that is safe and as a copy elsewhere; versions and undo; new workbooks, CSV, Word files, decks and PDF
  files; text replaced and marks filled in a copy of a Word file; PDF forms and pages. The interface `Formats` that
  the apps design calls. Journey S13. `lookup.source` in a `query`: a second file read in the same process, so that
  two exports can be compared (task K02; `CHANGES.md` entry 444). Rule 1 then allows that process both files.
- **L45c.** Writes to Google Sheets and Excel online.

## Out of scope

| Do not add | Owner |
|---|---|
| Our own formula evaluator, and a second engine | nobody. E20 says whether a library recalculates |
| Rows appended, inserted, deleted, sorted or moved in a local file; a formula written into an existing file | later work, after E20's second stage; until then `needs_app` |
| Charts, pivot tables and macros: making, changing, refreshing or running them | nobody. They are kept and named |
| A tracker whose rows live in a sheet, and a sheet that shows a tracker | later work (R-172) |
| Reading, listing and searching files in Drive and OneDrive | L36, the part "Files" |
| A scanned page with no text | L48b |
| Fetching a file from the web | L16; the file then lies in the workspace |

## Interfaces

**Tools**, both deferred. Labels `per_result`: those of the file (rule 12). Extra fields are refused.

| Tool, operation | Parameters | Result | Effect |
|---|---|---|---|
| `sheet.describe` | `source`, `after?` | `WorkbookMap`, at most 1,500 tokens, with `next?`. All four take `separator?` (`;`, `tab`, `\|`, `,`) for a CSV | read |
| `sheet.sample` | `source`, `table`, `rows?` (`head`, `tail`, `spread`; 1 to 20), `columns?` | `{columns, rows: Cell[][], total, exact, notes[]}` | read |
| `sheet.query` | `source`, `query: SheetQuery` | `QueryResult` | read |
| `sheet.find` | `source`, `text?` or `value?`, `table?`, `limit?` (1 to 50) | `{hits[], total, exact, notes[]}` | read |
| `sheet.edit` | `source`, `baseTag`, `changes: CellChange[]`, `to?` (`in_place`, `copy`) | `EditResult` | by zone; online: external_effect |
| `sheet.create` | `path`, `kind` (`xlsx`, `csv`), `sheets[]` | `{path, tag}` | by zone |
| `sheet.undo` | `editId` | `EditResult` | as the edit |
| `doc.read` | `source`, `part?` (`outline`, `text`, `comments`, `page`, `slide`), `n?`, `query?`, `offset?` | `{kind, tag, exact, outline?, text?, locators[], nextOffset?, scanned?: number[], notes?}`, at most 4,000 tokens | read |
| `doc.edit` | `source`, `baseTag`, `edits[]` of `find`, `replace`, `in?`; or `fill` | `EditResult`, always a new file | by zone |
| `doc.create` | `path`, `kind` (`docx`, `pptx`, `pdf`), `markdown` or `slides[]` | `{path, tag}` | by zone |
| `doc.pdf` | `source`, `op` (`fill`, `pages`), `fields?`, `keep?`, `add?`, `to` | `{path, tag, fields?}` | by zone |

"By zone" is L07's: an internal write in the workspace, an external effect in a folder the owner chose. A local file
states the reach `own`. An online sheet states what its connector read about who can open it (rule 28).

```ts
type DocSource = { path: string } | { account: string; fileId: string };
type CellValue = null | string | boolean | { n: string }                     // n: the decimal digits as written
  | { date: string } | { datetime: string };
type Status = 'ok' | 'cached' | 'differs' | 'no_value' | 'unverified' | 'error';   // rule 9
interface Cell { ref: string; value: CellValue; shown: string; formula?: string; status: Status }
interface WorkbookMap { file: { name: string; kind: string; tag: string; size: number; dates: '1900' | '1904';
    calc: 'auto' | 'manual'; signed: boolean }; sheets: SheetInfo[]; keeps: Kept[]; exact: boolean; warnings: string[]; next?: string }
interface SheetInfo { name: string; hidden: boolean; protected: boolean; used: string; tables: TableInfo[];
  merges: number; hiddenRows: number; hiddenColumns: number; formulas: number; notOk: number }
interface TableInfo { id: string; sheet: string; range: string; kind: 'named' | 'found'; headerRows: number;
  totals: 'none' | 'marked' | 'maybe'; totalsRef?: string; rows: number; columns: ColumnInfo[] }
interface ColumnInfo { name: string; letter: string; share: number; formula: boolean;
  type: 'text' | 'number' | 'date' | 'datetime' | 'bool' | 'percent' | 'mixed' | 'empty';
  years?: string; unit?: string; note?: 'ambiguous_date' | 'ambiguous_decimal' | 'leading_zeros' | 'long_digits' | 'mixed_units'
    | 'numbers_as_text' }
type Kept = 'charts' | 'pivot_tables' | 'macros' | 'conditional_formats' | 'validations' | 'comments' | 'names'
  | 'images' | 'external_links' | 'slicers' | 'sparklines' | 'other';
type TableRef = string | { sheet: string; range: string; headerRows: number };  // the range, when code found it wrong
interface SheetQuery { table: TableRef; where?: Condition[]; totals?: 'leave_out' | 'keep';   // Condition: L24's
  groupBy?: string[]; measures?: { fn: 'count' | 'sum' | 'avg' | 'min' | 'max' | 'count_distinct'; column?: string;
    as: string }[];
  lookup?: { table: TableRef; on: [string, string]; take: string[]; many?: boolean };
  columns?: string[]; sort?: { field: string; dir: 'asc' | 'desc' }[]; visibleOnly?: boolean;
  limit?: number; after?: string }                                           // limit 1 to 200, default 50
interface QueryResult { columns: string[]; rows: CellValue[][]; total: number; next?: string;
  exact: boolean; notes: string[]; units: Record<string, string>; hiddenRowsIncluded: number; totalsLeftOut: string[];
  leftOut: { count: number; first: { ref: string; why: Status | 'not_a_number' | 'ambiguous' }[]; next?: string } }
type CellChange = { op: 'set'; sheet: string; cells: { ref: string; value: CellValue }[] }      // at most 2,000 cells
  | { op: 'append'; table: string; rows: Record<string, CellValue>[] }                          // online only
  | { op: 'structure'; kind: 'insert_rows' | 'delete_rows' | 'sort'; sheet: string; at?: string; by?: string };  // online
interface EditResult { editId: string;
  state: 'planned' | 'done' | 'copy' | 'conflict' | 'overwritten' | 'partial' | 'refused' | 'needs_app';
  path?: string; tag?: string; why?: string;             // copy: where it lies and why it is not in place
  diff: { sheet: string; ref: string; before: string; after: string; derived?: 'value_removed' }[];
  counts: { cells: number; derived: number }; notUpdated: string[];   // charts and pivot tables that show old numbers
  written?: string[]; notWritten?: string[] }            // partial, online
interface Workbook { map(): Promise<WorkbookMap>; cells(sheet: string, range: string): Promise<Cell[][]>;
  apply(changes: CellChange[], baseTag: string): Promise<EditResult>; readBack(refs: string[]): Promise<Cell[]> }
interface Preserver { apply(file: Blob, changes: CellChange[]): Promise<{ file: Blob; manifest: ChangedSpan[] }> }
interface ChangedSpan { part: string; was: [number, number]; now: [number, number];   // offsets in the old and the new part
  kind: 'cell' | 'cached_value' | 'calc_flag' }
```

`Preserver` is filled by our own literal patch, which passed spike E20 (`docs/plan/spike-results/E20.md`); no edit of an
existing workbook ships before a person has opened its files in Excel ("By hand" there). `Formats` (`build`, `read`,
`patch`) is stated by the apps design in `07-contracts.md`; L45b provides it from rules 24 to 26, and its `patch`
answers with a new file.

**Tables.** `doc_files` (id `dfl_`): `space`, `kind`, `place` (content), `name` (content), `tag`, `labels`,
`indexed_tag`. `doc_edits` (id `dce_`): `file_id`, `rev`, `run_id`, `action_id?`, `before_tag`, `after_tag`, `diff`
(a blob; content), `state` (`staged`, `swapped`, `settled`, `copy`, `conflict`, `overwritten`, `undone`), `temp`
(content), `earlier?` (the blob of the kept earlier version), `undone_by?`. This lane keeps no store of versions of
its own.

**Module** (R-101): `documents`, not core. Provides `workbooks`, `docText` and `formats`. While it is off both tools
answer `tool_failed`. Helper operation `files.swap` (L45b): an atomic exchange of two paths on one volume. L42a has built
that step as `system.file_publish` (tags and access rules go along); use it, and `KeptFiles`, instead of a second one.

## Behaviour

### The rule above all others (L45a)

**`exact: true` is said only when every row and every cell that went into the answer was understood.** Whatever was left
out, guessed or not understood takes `exact` away and stands in the answer in one short line with a count. "None" is
said only when the condition could be compared with the cells; where it could not, the question is refused with the form
that is expected and one example from the column.

**`exact` is earned (second look, S1 to S14).** One class decides it for every operation (`documents/telling.ts`). It
holds a list of claims: the file and its letters, the rows, the totals, one unit, conditions that compare like with like,
columns read without a guess, cells that could all be used. Each claim has to be settled for this answer, and one that
nobody settled takes `exact` away by itself. So a new operation or reader that forgets a claim says too little and never
too much.

**A doubt is not a refusal, and it stands only where it changes this answer.** A `query` is worked out in the most
likely reading of the table and once more in each other one: with and without the rows that may be totals, headings,
remarks or a second table, and with empty cells read as the name above them. Where the figures agree nobody is told.
Where they differ the answer is the most likely figure, with one sentence on what it rests on, what the other figure is
and how to settle it.

`exact.test.ts` holds it for every operation and every kind of trouble. `random.test.ts` makes tables from a small
grammar, with the truth known from the making: no answer may be wrong and `exact`, and of plain tables fewer than 3 in
100 may be doubted. A new reader or operation has to pass both.

**`exact` is a promise about totals too (last look, L1 and L2).** It is said only when no row of the figure can be the
sum of others. `documents/sums.ts` weighs a fit against chance and says what a row most likely is; `documents/fits.ts`
explains nothing away. There a row counts that is the sum of all others, of the rows of one name, of a block beside it, or
of all above or below it, and so does a table that falls whole into totals with their parts. A sum may miss by half a unit
of the last shown place for each part, and by no more than 1 %, since published figures are rounded one by one. The search
runs over the table and again over the rows that the conditions kept, group by group. What takes a row out of it: a proven
total that adds it up, and a name that most often stands at rows that are no sum. With 30 groups or more the same search
over shifted numbers tells how many fit by chance, and when as many do, only rows without a name or with one such as
`World` stay in doubt. `fits.test.ts` holds it with 1,000 tables with totals of any name and 1,000 without.

**A list with subtotals over some of its rows (second round, R1 to R6).** In `Rent, Food, Groceries, Restaurants, Phone`
nothing but the names says that Food holds the two rows below it, and in honest lists a row equals its neighbours by
chance too. So the name decides (`Fits.saidBeside`, `query/subtotals.ts`): with a wide name (`World`, `All regions`) or
none it is a doubt; with any other name `exact` stays, for the arithmetic is right, and a note names the row, its
neighbours and the other figure. A row that is named as a whole and is the sum of nothing gets such a note as well. The
tool's own text has the bot say it when the owner asks for a total. The limit of 1 % does not hold for a wide or a missing
name, nor for the first or the last row against four others or more: 45 above 12, 13, 12 and 7 is 1 off. An empty cell below
a year, a whole number or a code says what stands above it where the question filters or groups by equal values; in a
column that is put together or compared by size only years and days do. Neighbours are
looked at in answers over 2,000 rows at most.

### Opening a file (L45a)

| # | Rule |
|---|---|
| 1 | **One parser process.** A file is parsed in a child process of its own, started through L07's sandbox with no network and read access to that one file and a scratch folder. The parent streams the result and enforces the budget: 30 seconds of wall time, 20 of processor time, 512 MB of memory measured from outside, 1 GB of scratch. **A file that is saved while it is copied** is compared before and after by its size and times and copied once more; if it changed again, the answer is `conflict`: it is being written. Over any of the limits the process is killed, the call ends `too_large` or `timeout` with the number, and the scratch folder is removed. One parse runs at a time on the host; a second waits. **512 MB is what ends a parser; the real peak can stand above it between two looks,** for at most the 50 ms from one look at its memory to the next (a look at the whole family of processes comes every 250 ms). At the end of a job the highest memory that the system has kept for the process is compared with the limit: if it was over, the result is not used and the answer is `too_large`, so nothing passes unseen. The heap ends itself at 440 MB (`--max-old-space-size`). As one parser runs at a time, what stands over the limit never adds up. |
| 2 | **Limits before allocation.** A file of at most 50 MB through a transfer and 100 MB read in place; at most 2,000 parts; 400 MB unpacked, counted as bytes come out; for an edit at most 100 MB unpacked, else `too_large`, because its memory grows with that size; a ratio of 200 for a part; XML nesting of 64; a string of 1 MB; a range expanded to at most 2 million cells; a PDF page of at most 50 megapixels. Two parts whose names are equal after normalising, a relation that leaves the package, a document type definition and an entity are `invalid_file`. Nothing outside the package is followed. |
| 3 | **What is read.** Workbooks: sheets, cells with value and format, formulas with their stored value, merges, hidden rows, columns and sheets, filters, named tables, names, the date system, the calculation mode, protection, a signature. A macro is never run and never read as text. Word: paragraphs with heading level, tables, comments, headers, footers, footnotes, tracked changes as inserted or deleted. Slides: title, text and notes. A cell that spans columns or rows is followed by a mark (`←`, `↑`) at each other place it takes, so that every number stands under its own column. Boxes to tick are told as yes or no. Numbers of lists that the app works out, pictures, charts, equations and signs are counted as not read. PDF: the text of each page, with the values of form fields and typed-on texts each at its own place in the line, marked as filled in; an empty field stands there as `[empty]`, and a box says which one it is (`[box "No": yes]`), because it can stand before or behind its word; a field that cannot be read is counted; a page without text is listed in `scanned`, and one that is damaged or whose font does not name its letters is told as such. A web page and a plain text are documents for `doc`, whatever their name says, and never a table. A file with a password, and `.xls`, `.doc`, `.ppt`, `.numbers`, `.pages`, `.key`, are `unsupported`, with the advice to save an open copy. |
| 4 | **Never the whole file in the prompt.** No operation returns more than 4,000 tokens; each says `total` and how to read on. A map that does not fit ends with `next`. |

### Tables, types and questions (L45a)

| # | Rule |
|---|---|
| 5 | **Finding tables.** A named table is a table. Elsewhere code finds blocks parted by an empty row and column, with a header row of text cells; two header rows are joined, and a merged header names each column under it for display only. A second header row is taken only when a merged header stands above it or the first row names fewer than half of the columns; where it could be data, the answer says so. Rows that go on below a blank row in the same columns, or below the end of a named table, belong to it and count, and an answer that they change says so with the other figure. A row of units below the names, a heading over a group and a remark below the table are no records. A cell that is empty below a name written once, or below a merged one, is read as that name when one groups or filters by it. In a CSV the mark between the fields is the one that parts the most lines alike; on a tie `;` or a tab goes before a comma, the answer says that it was a guess, and `separator` states it. The bot may give a range in place of a table id. |
| 6 | **Totals are found by their numbers, and a name only helps.** Any row may be a total, wherever it stands and whatever it is called: above or below its rows, over groups, in an outline, with a name in any language or none. Each row is compared with the sum of the rows beside it, in all columns of numbers, and a fit counts only when chance does not explain it: how often sums of such numbers would meet by themselves is worked out from the column. **A name or a formula over its own column and numbers that fit:** `marked`, left out, and the answer says how many. **Numbers alone, or a name whose numbers do not fit:** `maybe`. An answer that it changes is given as the row is most likely meant, with the other figure; `totals` (`leave_out`, `keep`) settles it. **No row that can be the sum of others stands under `exact`,** also where chance could explain it, its name is on no list, or it was rounded by itself (see above). Whoever says `leave_out` has such a row left out, and keeps the doubt when only its numbers speak for it. **The question settles it too:** a condition that names the total reads it, and a kind of row that comes again and again ("Total income" beside "Total expense", "World" beside its regions) counts for whoever asks for that kind or for each apart. A longer name with such a word that is the sum of nothing ("Total Wine") is a row like any other, and is named. |
| 7 | **Types.** A number is kept as the digits the file holds, never through a binary fraction. A date is made from the number, the format and the date system, with the false day of 1900, and shifted to no zone. More than 15 digits and a leading zero are text. A column's type is that of at least 95 percent of its cells, from all of them. In a CSV the decimal mark and the day order are decided for a whole column, and only when its values settle them or the query states them; else the column is text with a note. Days with the name of a month and years of two digits are days (00 to 68 is 20xx); `describe` names the span of years, and where such a year lies ahead the century is a doubt in each answer that uses the column. `$(1,250.50)` is below zero, and `1,50,000` is a number as it is written in India. A code such as `12E3` is no number. |
| 8 | **Code does the arithmetic,** in decimal. **A condition is compared with cells of its own kind:** a day in ISO form, a month as `2026-03`, a quarter as `2026-Q1`, a share as `5%`, a mark of an order both as a number and as a text; months and quarters that stand as text (`Jan 2024`, `Q1 2024`, `03/2024`) are compared and put in the order of time; other text has no order. A value that no cell has is told, with cells that are near it. A column that can be read two ways is compared or sorted only after `read` says how. Anything else is refused with the expected form and an example. A figure the bot states about a file comes from a `query`, `find` or `sample` result of that run. A `lookup` needs a key that occurs once in the other table; a key that occurs twice refuses the query with the keys, unless `many` is set, and then the answer names the figure without the rows that count twice. Two units in one measured column refuse the measure; two currencies or units that a column beside it names, also one that the `lookup` takes, are a doubt when the rows that were kept have both. The result carries each column's unit. |
| 9 | **Status travels.** A literal is `ok`. A formula's stored value is `cached`: what the app last worked out. It is `no_value` when missing, `error` when it is one, and `unverified` when the workbook calculates by hand or asks for a full calculation. For a plain `SUM`, `AVERAGE`, `COUNT`, `MIN` or `MAX` over ranges of the same workbook, code works the value out itself and marks a stored one that is not equal `differs`. The answer shows the stored value and says that it differs; a number of our own never stands in its place. A formula with a reference that is not wholly understood is not checked. In a file that our own edit wrote (its tag is an `after_tag` of `doc_edits`) the flag that asks for a full calculation is ours: a value outside that edit's `derived` list keeps the status it had, and an emptied cell is `no_value` until an app has saved the file, which the bot says. A cell that is not `ok` or `cached` is never taken as zero and never dropped quietly, in a filter, a join, a measure or a sample: the result has `exact: false`, a count, the first 20 with their reason, and `next` for the rest. The bot may not state such a result as the answer without saying what was left out. |
| 10 | **Hidden and merged.** Hidden rows, columns and sheets are read and counted; a query includes hidden rows and says how many; where the sheet hides every row that it does not list, the answer says that. The value of a merged range belongs to its first cell. One that lies across two columns of an answer, or over a column that is added up, is a doubt. |
| 11 | **Speed, cold.** A new process on a file not read before: a table of 100,000 rows answers `describe` within 3 seconds and a grouped `query` within 2 on the build machine, while `GET /health` answers within 200 ms. |

### Labels and memory (L45a)

| # | Rule |
|---|---|
| 12 | **Labels and spaces.** A file carries L07's labels: `private` outside the workspace, and `untrusted` unless its space knows its bytes as a file of origin `owner` (L07 rule 6). An online file another person can edit and a file that came by mail are `untrusted`. Text in a cell, comment, name or property is data. A file belongs to the space of its folder, account or run. |
| 13 | **Entries for search (R-173).** When a bot describes a file or one arrives as an attachment, code gives `Indexer` entries with the labels, space and thread of that reference: first one for the file (name, sheet and table names, headers), then rows of small tables, heading parts, slides and pages, until 500 entries or 200 KB of text for a file. What did not fit is stated as `coverage: partial` on the file's entry. Entries go in batches of 100, and the new set replaces the old one in one step. A folder whose signed row says `index: false` gives none; without the field it may. |
| 14 | **Never recalled by themselves.** Entries are found by `memory.search` and by L47, through `Retriever`, and only in threads that may read the reference they came from. Nothing crawls and nothing is read while idle. `doc_files`, `doc_edits`, temporary files and entries are purge places, and a job that ends after a purge writes nothing. |

### The change manifest (L45b)

| # | Rule |
|---|---|
| 15 | **What an edit of an existing workbook may do.** Set a literal value in a cell that lies inside the used range, on a sheet that is not protected, in a package that is not signed. Not: a formula as the new value; a cell of a shared, array or spilled formula; a cell of a pivot table's output; a merged cell other than the first; a cell that holds a formula; the header or the totals of a named table; the row under a table; a cell with a rich value; a row the file does not hold; anything in a workbook with a data table; in a workbook that calculates by hand, an edit that has dependants; anything that adds a row or column to a table. An empty cell without an element, in a row that exists, is allowed and takes the format of its row or column. Each refused case answers `needs_app` and names the routes: the service online, the app on the bot's own computer, or the owner. A file of `untrusted` origin is never sent to an app on the owner's Mac. |
| 16 | **What may differ afterwards,** part by part, on the unpacked bytes: in the sheet's part, the span of each named cell; the stored value of each formula cell that depends on a named cell, which is removed with the cell's type; in the workbook part, the flag that asks for a full calculation on opening, set only when a value was removed. New text is inline in its cell, and the shared strings never change. Every other byte of every part, the list of parts and their order are as before. Each span is on the manifest and each derived change is a line of the diff. |
| 17 | **Dependants are found, and in doubt a formula is one.** Code reads the references of every formula; `SUMIF` and `AVERAGEIF` read a sum range in the shape of the first range, also when the formula names less. A formula it cannot bound (`INDIRECT`, `OFFSET`, a range built by a function, a name that does not resolve or that moves) counts as a dependant, with everything that depends on it: its stored value is removed, which is never wrong, and the app works it out on opening. An outside workbook is no dependant and no reason to refuse: its cached values do not move with our edit. Charts and pivot tables that read a changed cell show old numbers until the app refreshes them; `notUpdated` lists each, and the owner's card says so. A pivot table from an outside source is never refreshed. |
| 18 | **Proved by other code than the writer.** The new file is written beside the old one and checked by a verifier that shares no code with the `Preserver`: it unpacks both files, compares every part byte for byte outside the manifest's spans, parses both with the reader of L45a, and requires that the named cells read back as asked, that no other cell's value or formula differs except the listed derived ones, and that every relation resolves. One failure: nothing is published, `tool_failed`, the first difference named. |

### Publishing (L45b)

| # | Rule |
|---|---|
| 19 | **In place, when the exchange is sound.** `baseTag` is the digest of the bytes that were read. Code publishes in place only when all hold: the file lies on a volume that reports the atomic exchange (APFS does); it is not in a folder a sync client or the system's cloud keeps (`Library/Mobile Documents`, `Library/CloudStorage`, a file provider's domain) and is not a placeholder; no lock file of an office app lies beside it; its digest is still `baseTag`. Then the helper exchanges the two paths in one step, and code reads the displaced file: its digest must be `baseTag`. |
| 20 | **A save that crossed.** If the displaced bytes are not `baseTag`, somebody saved between the read and the exchange. Code checks that the live path still holds its own file, exchanges back, verifies again, and answers `conflict` with the edit kept as a copy. After 2 seconds it looks once more: a displaced file that changed (a program wrote through a handle it held) is exchanged back the same way; a live path that no longer holds the edit (a program saved over it) is `overwritten`, and the edit is offered as a copy. The displaced file becomes the kept earlier version (rule 22); nothing is deleted in these steps. |
| 21 | **Elsewhere, a copy.** On any other volume, in a cloud or synced folder, beside a lock file, or when the owner or the bot asked for it, the edit is a new file beside the old one, named "{name} (edited {date})", and the result says why. What stays open is said once, in the card: a program that had the file open may save its own older content over the change later, and the version kept is the way back. |
| 22 | **Journal, the earlier version, undo.** `doc_edits` is written before each step, with the temporary path, so a restart finishes or takes back an edit and leaves the old file or the new one, never a half. The bytes that were there before go to the one keeper of earlier versions (L42 rule 7): a blob with the file's labels, 30 days, with Undo; only then does the edit state `keepsEarlier`, and without it the edit is a copy. Undo publishes those bytes by rules 19 to 21; when the file has changed since, it is `conflict` and the earlier version is offered as a copy. Under the disk floor: `disk_low`, and nothing is staged. |
| 23 | **Values on the way in.** A value must fit its column. A string that looks like a number or a date is refused, with the cell. Text from an `untrusted` source is stored as text, also when it begins with `=`, `+`, `-` or `@`; in a CSV it gets a leading apostrophe. The same holds online, where values are sent raw. |

### New files, Word, slides and PDF (L45b)

| # | Rule |
|---|---|
| 24 | **New files load nothing from outside.** `create` writes a workbook with typed cells, a header that stays in view, formats and one named table a sheet; a CSV in UTF-8; a Word file or a deck from headings, text, tables and bullets; a PDF of text. A formula in a new workbook uses only functions of a reviewed local list and references inside that file. No outside link, picture address, query or macro is written. `create` never writes over a file. |
| 25 | **Word and slides: always a new file.** `edit` replaces text that occurs once in the part named and `fill` replaces `{{name}}` marks, listing a mark it did not find. The verifier requires that every part but the edited text parts is equal. Tracked changes and comments of the source are kept; a file with tracking switched on is edited only when the owner said so. An existing deck gets no new slide. |
| 26 | **PDF.** `fill` sets form fields and reads them back. `pages` writes a new file from page ranges. A signed PDF is changed only by adding to its end, or not at all. An XFA form is `unsupported`. The text of a page is never rewritten. |
| 27 | **The diff the owner sees.** Sheet, cell, before, after, the header and key of the row, the derived changes and `notUpdated`. The approval of an edit in a chosen folder shows the first 200 lines and the counts. |

### Online sheets (L45c)

| # | Rule |
|---|---|
| 28 | **Whose sheet.** Before a write code asks the connector who can open the file, and again inside dispatch. Only the owner: reach `own`. Shared or unknown: `others`. A changed answer between the two stops the write. |
| 29 | **A sheet nobody else can open:** one typed batch, then every written cell is read back. A cell that reads back otherwise makes the result `partial`, with both lists. |
| 30 | **A shared sheet: one proposal.** The card shows old and new value for each cell, by row key and never by row number. At dispatch code reads those cells and keys again; one that differs from the card gives `conflict` and a new proposal. Then one batch and the read-back. The card names the service's own version history as the way back. Nothing here says that another person's typing cannot be lost: the service gives no condition on a cell, so a value typed between the last read and the batch is replaced, and the read-back cannot see it. |
| 31 | **How it writes.** Values raw, so nothing turns into a date or a formula; appended rows through the service's own append, with the receipt kept; structure (insert, delete, sort) by the service. A batch whose answer is lost is looked up by reading the cells, never sent again. A sign-in that ends in the middle gives `partial`. |
| 32 | **Undo online** is a new proposal by rules 29 and 30 that puts the old value back where the cell still holds what the edit wrote. No whole version is restored. |
| 33 | **Excel online** is written only on an account where one batch in one workbook session is proved against the real service (`online.graph_batch`). On a personal OneDrive, and until that proof, the file is read through L36 and an edit is a new file uploaded beside it. No upload replaces an existing file. |
| 34 | **Limits.** 60 requests a minute for an account; a quota answer waits as the service says, twice at most. |

## Tasks this lane brings

L45a: K04, K14, K16, K18, K20. L45b: K02 (it needs `lookup.source`), K15, K19. L45c: K17. Each is written before its slice, with its five wrong traces (L10 rules 37 to 42); the list is
`06-verification.md`, section 4.19.

## Files

```
daemon/src/documents/{module,parser-process,limits,package,labels,index,verify,publish,journal}.ts
daemon/src/documents/{xlsx,csv,docx,pptx,pdf,query,online}/   daemon/src/tools/{sheet,doc}/
apps/mac/Packages/HelperCore/Sources/Files/Swap.swift   daemon/test/documents/   daemon/test/fixtures/workbooks/   security/corpus/documents/
evals/test/journey-s13/
```

`daemon/test/fixtures/workbooks/real/` holds three small public files with their source and licence. The other fixtures are those of E20, made by a script from invented data; `spikes/E20/fixtures.ts` moves to `daemon/test/fixtures/workbooks/`.

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `exact` | unit | The rule above all others: each trouble by each operation is refused or not exact with a count; sound files are exact |
| `query.conditions` | unit | Each kind of value against each kind of column: compared, or refused with the form and an example |
| `real` | unit | Counts and sums of the three public files equal those of another program |
| `fits.*` | unit | A survey with a total of all industries that is up to 2 off its parts, by year: never doubled. Head counts, round budgets and thousands with totals of nine names and none. 1,000 random tables with such totals: 0 wrong and `exact`; 1,000 without: fewer than 3 in 100 doubted |
| `lists.*` | unit | The tables of the audit's second round: names written once (years, orders, codes, days), a subtotal over some neighbours with six names, small figures rounded one by one, World beside countries. 400 random lists of each kind in the usual run: a subtotal is always told, one with a wide name is never `exact`, and fewer than 4 in 100 honest lists of small and round numbers are doubted |
| `open.limits`, `open.hostile` | integration | A bomb, 3,000 parts, two parts of one name, an entity, a relation that leaves, a parser that hangs and one that eats memory each end one call; peak memory, processor time and scratch are recorded and under rule 1; the scratch folder is gone; health stays under 200 ms (ST-100) |
| `tables.find`, `tables.totals` | unit | 20 sheets. A last sale of 30 after 10 and 20 is `maybe`: the answer names both figures; a marked totals row is left out and named |
| `doubts.*`, `random` | unit | The cases of the second look, S1 to S14. 800 tables from a grammar in the usual run, thousands by `RANDOM_TABLES`: 0 wrong and `exact`, fewer than 3 in 100 plain ones doubted; seeds that failed once stay |
| `types.cells`, `types.csv` | unit | Both date systems; a leading zero; 18 digits; "1.234,50"; a day-first and an ambiguous column |
| `query.exact`, `query.status` | unit | 0.1 added 10,000 times is 1,000; a `no_value`, an `error` and a `differs` cell in a filter, a join and a sum each give `exact: false` and are listed; 60 skipped cells page; a duplicate lookup key refuses; two currencies refuse |
| `index.entries`, `index.scope` | integration | Headers first; a cap gives `partial`; a file used in a private thread is not found from another thread; a purge during indexing leaves nothing; `index: false` gives none |
| `manifest.bytes` | integration | E20's files and both changes: 0 bytes differ outside the manifest; the dependants of arrays, shared formulas and table columns; a formula with `INDIRECT` or `OFFSET` and what depends on it are emptied; a volatile formula and a stale value that depend on nothing named stay; a planted fault in the `Preserver` (a dropped format, a changed shared string) fails (ST-101) |
| `manifest.refuse` | unit | A shared formula, an array, a pivot output, a protected sheet, a signed package, a cell outside the used range, a cell with a formula, a header and a totals cell of a table, the row under a table, a cell with a rich value, a missing row, a workbook with a data table, one that calculates by hand with a dependant, 187 MB unpacked: each `needs_app`, nothing written |
| `publish.swap`, `publish.crossed` | integration, macOS | A save planted before the exchange, between exchange and check, through an open handle after it, and by rename after it: `conflict`, `conflict`, `conflict` and `overwritten`; the other program's bytes are at the path each time and the edit is a copy |
| `publish.copy` | integration, macOS | A file on a volume without the exchange, in a cloud folder, a placeholder and one with a lock file: a copy, with the reason |
| `publish.crash`, `publish.disk` | integration | A kill at each journal step leaves one whole file, its version and its diff in step; a full disk stages nothing |
| `values.untrusted`, `create.offline` | unit | `=cmd` from a page is text; a created and an edited file opened with the network off ask for nothing outside (ST-101) |
| `docx.replace`, `docx.fill`, `pdf.fill`, `pdf.signed` | integration | Text over three runs; comments and tracked changes equal; a signed PDF still checks |
| `online.own`, `online.shared`, `online.lost_answer` | integration, fakes | One batch and read-back; a cell changed before dispatch gives `conflict`; one typed after the last read is replaced and the test asserts that the card said so; a lost answer is read, not resent; a share added between check and dispatch stops |
| `journey.S13`; `daemon.documents` | journey; integration, macOS | S13. The built daemon answers `sheet.describe`; a parser fault leaves health green |

## Gate

| Slice | Command or check | Passes when |
|---|---|---|
| Read | `pnpm test:area documents`; `pnpm check` | Green. 0 daemon exits and 0 budgets passed in `open.hostile`; 18 of 20 sheets in `tables.find`, each miss corrected by a range |
| Read | `query.exact`, `query.status` | 0 wrong sums in 1,000 random tables; 0 cells left out without being listed; 0 exact results with an unresolved input |
| Read | Rule 11, cold, with a second owner request running (`pnpm test:area documents-long`, on a Mac) | 3 seconds, 2 seconds, health under 200 ms; peak memory of the parser under 512 MB. The gate counts on GitHub's Mac; there a grouped question that says nothing of totals has 5 seconds of the parser's work, as one of three runs took 3.1. On a computer with more load than cores the test judges the processor time of the parser |
| Edit | E20 | Passed, with its result in `docs/plan/spike-results/E20.md` |
| Edit | `pnpm test:area documents -- edit` | Green. 0 bytes outside the manifest over E20's files; 4 of 4 crossed saves end with the other program's bytes at the path |
| Edit | `pnpm evals --journey S13` | Passes in full |
| Edit | By hand, once: the edited fixtures and one real workbook | Each opens in Excel with no repair prompt; the import into Numbers is recorded as a matrix, not as a pass |
| Online | `pnpm test:area documents -- online` against both fakes | Green. 0 writes after a changed share; 0 batches sent twice |
| Online | By hand, once, at each service the owner connected | One cell in an own sheet and one proposal in a shared one, both read back |
| All | `cost.day_plus` with two edits of a sheet | At most 0.05 dollars for an edit (06, section 4.13) |

## Security requirements

| Id | How |
|---|---|
| SEC-200 | Rules 1 to 3: one process with no network, budgets from outside, no entity, link or macro; ST-100 |
| SEC-201 | Rules 15 to 22: the manifest, a verifier apart from the writer, the exchange with its check, the journal; ST-101 |
| SEC-024, SEC-025 | Rules 12 to 14: labels and scope of the reference on every result and entry |
| SEC-020, SEC-027 | Every operation passes the policy engine; only the workspace is an internal write |
| SEC-114 | Strict schemas; a query is a typed object |

## Audit notes

1. Edit one cell of a workbook with a chart, a pivot table and a macro, and compare the two packages part by part.
2. Save the file from another program at each step of rule 19 and see whose bytes are at the path.
3. Put a text cell and a cell without a stored value into a summed column, and a total-looking last row.
4. Change a shared sheet from a second account after the last read and read the card's words.
5. Give a 40 KB file that unpacks to 4 GB and watch the parser's memory from outside.

## Defaults for open points

| Point | Default |
|---|---|
| Packages | `yauzl`, `fflate` (MIT); an XML event parser that is kept up, chosen at adoption (not `saxes`, which is archived); `csv-parse`, `csv-stringify` (MIT); `pdfjs-dist` (Apache-2.0); `@cantoo/pdf-lib` (MIT); `docx`, `pptxgenjs` (MIT). Each pinned with its transitive licences in `dependencies.md` |
| The patcher and the writer of new workbooks | Ours, from `spikes/E20/patch.ts`; `wasm-xlsxwriter`, pinned, with its crates' notices in ours, and `hucre` as the second choice behind the same function |
| The owner's choice of place | In place where rule 19 holds; "always a copy" is one setting for a folder |
