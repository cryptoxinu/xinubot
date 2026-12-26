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
| Rows added, taken out or sorted where rules 15a and 15b refuse it; a formula written into an existing file | later work; until then `needs_app` |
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
| `sheet.edit` | `source`, `baseTag` (`file.tag` of `describe`), `changes: CellChange[]`, `to?` (`in_place`, `copy`), `separator?` | `EditResult` | by zone; online: external_effect |
| `sheet.create` | `path`, `kind` (`xlsx`, `csv`), `sheets[]` of `name`, `columns[]` (`name`, `type?`, `unit?`, `decimals?`, `total?`) and `rows[][]`; a cell is a value or `{formula}` | `{path, tag}` | by zone |
| `sheet.undo` | `editId` | `EditResult` | as the edit |
| `doc.read` | `source`, `part?` (`outline`, `text`, `comments`, `page`, `slide`, `form`), `n?`, `query?`, `offset?` | `{kind, tag, exact, outline?, text?, locators[], nextOffset?, scanned?: number[], notes?}`, at most 4,000 tokens | read |
| `doc.edit` | `source`, `baseTag`, `edits[]` of `find`, `replace`, `in?`; or `fill`; `untracked?` (only when the owner agreed to a change without a mark) | `EditResult`, always a new file | by zone |
| `doc.create` | `path`, `kind` (`docx`, `pptx`, `pdf`), `markdown` or `slides[]` | `{path, tag}` | by zone |
| `doc.pdf` | `source`, `to`; `fields` to fill a form, or `keep?` and `add?` (`source`, `pages`) to take pages | `{path, tag, fields?}` | by zone |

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
  lookup?: { source?: DocSource; separator?: string; table: TableRef; on: [string, string]; take: string[]; many?: boolean };
  columns?: string[]; sort?: { field: string; dir: 'asc' | 'desc' }[]; visibleOnly?: boolean;
  limit?: number; after?: string }                                           // limit 1 to 200, default 50
interface QueryResult { columns: string[]; rows: CellValue[][]; total: number; next?: string;
  exact: boolean; notes: string[]; units: Record<string, string>; hiddenRowsIncluded: number; totalsLeftOut: string[];
  leftOut: { count: number; first: { ref: string; why: Status | 'not_a_number' | 'ambiguous' }[]; next?: string } }
type CellChange = { op: 'set'; sheet: string; cells: { ref: string; value: CellValue }[] }      // at most 2,000 cells
  | { op: 'append'; table: TableRef; rows: Record<string, CellValue>[]; after?: number }        // rule 15a; alone
  | { op: 'arrange'; table: TableRef; remove?: Condition[]; sort?: { field: string; dir: 'asc' | 'desc' }[] }  // rule 15b; alone
  | { op: 'structure'; kind: 'insert_rows' | 'delete_rows'; sheet: string; at: string };  // online; alone
interface EditResult { editId: string;
  state: 'planned' | 'done' | 'copy' | 'conflict' | 'overwritten' | 'partial' | 'refused' | 'needs_app';
  path?: string; tag?: string; why?: string;             // copy: where it lies and why it is not in place
  diff: { sheet: string; ref: string; before: string; after: string; column?: string; row?: string;
    derived?: 'value_removed' }[];
  counts: { cells: number; derived: number } | { removed: number; moved: number }; notUpdated: string[];   // charts and pivot tables that show old numbers
  stale?: string[]; asText?: string[]; notes?: string[];   // typed numbers that may be wrong now; texts like a formula
  leadsOut?: string[];                                    // what the file starts or loads by itself when it is opened
  sends?: string[]; first?: true;                          // formulas that call out; the first copy of its kind here
  written?: string[]; notWritten?: string[] }            // partial, online
interface Workbook { map(): Promise<WorkbookMap>; cells(sheet: string, range: string): Promise<Cell[][]>;
  apply(changes: CellChange[], baseTag: string): Promise<EditResult>; readBack(refs: string[]): Promise<Cell[]> }
interface Preserver { apply(file: Blob, changes: CellChange[]): Promise<{ file: Blob; manifest: ChangedSpan[] }> }
interface ChangedSpan { part: string; was: [number, number]; now: [number, number];   // offsets in the old and the new part
  kind: 'cell' | 'cached_value' | 'calc_flag' | 'signature' | 'row' | 'place' | 'range' | 'formula' }
```

`Preserver` is filled by our own literal patch, which passed spike E20 (`docs/plan/spike-results/E20.md`); no edit of an
existing workbook ships before a person has opened its files in Excel ("By hand" there). `Formats` (`build`, `read`,
`patch`) is stated by the apps design in `07-contracts.md`; L45b provides it from rules 24 to 26, and its `patch`
answers with a new file.

**Tables.** `doc_files` (id `dfl_`): `space`, `kind`, `place` (content), `name` (content), `tag`, `labels`,
`indexed_tag`. `doc_edits` (id `dce_`) is stated in
`07-contracts.md`, section 2 (entry 508). This lane keeps no store of versions of its own.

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
| 1 | **One parser process.** A file is parsed in a child process of its own, started through L07's sandbox with no network and read access to that one file, or to the two that a `lookup.source` names, and a scratch folder. The parent streams the result and enforces the budget: 30 seconds of wall time, 20 of processor time, 512 MB of memory measured from outside, 1 GB of scratch. **A file that is saved while it is copied** is compared before and after by its size and times and copied once more; if it changed again, the answer is `conflict`: it is being written. Over any of the limits the process is killed, the call ends `too_large` or `timeout` with the number, and the scratch folder is removed. One parse runs at a time on the host; a second waits. **512 MB is what ends a parser; the real peak can stand above it between two looks,** for at most the 50 ms from one look at its memory to the next (a look at the whole family of processes comes every 250 ms). At the end of a job the highest memory that the system has kept for the process is compared with the limit: if it was over, the result is not used and the answer is `too_large`, so nothing passes unseen. The heap ends itself at 440 MB (`--max-old-space-size`). As one parser runs at a time, what stands over the limit never adds up. |
| 2 | **Limits before allocation.** A file of at most 50 MB through a transfer and 100 MB read in place; at most 2,000 parts; 400 MB unpacked, counted as bytes come out; for an edit at most 100 MB unpacked, else `too_large`, because its memory grows with that size; a ratio of 200 for a part; XML nesting of 64; a string of 1 MB; a range expanded to at most 2 million cells; a PDF page of at most 50 megapixels. Two parts whose names are equal after normalising, a relation that leaves the package, a document type definition and an entity are `invalid_file`. Nothing outside the package is followed. |
| 3 | **What is read.** Workbooks: sheets, cells with value and format, formulas with their stored value, merges, hidden rows, columns and sheets, filters, named tables, names, the date system, the calculation mode, protection, a signature. A macro is never run and never read as text. Word: paragraphs with heading level, tables, comments, headers, footers, footnotes, tracked changes as inserted or deleted. Slides: title, text and notes. A cell that spans columns or rows is followed by a mark (`←`, `↑`) at each other place it takes, so that every number stands under its own column. Boxes to tick are told as yes or no. Numbers of lists that the app works out, pictures, charts, equations and signs are counted as not read. PDF: the text of each page, with the values of form fields and typed-on texts each at its own place in the line, marked as filled in; an empty field stands there as `[empty]`, and a box says which one it is (`[box "No": yes]`), because it can stand before or behind its word; a field that cannot be read is counted; a page without text is listed in `scanned`, and one that is damaged or whose font does not name its letters is told as such. A web page and a plain text are documents for `doc`, whatever their name says, and never a table. A file with a password, and `.xls`, `.doc`, `.ppt`, `.numbers`, `.pages`, `.key`, are `unsupported`, with the advice to save an open copy. |
| 4 | **Never the whole file in the prompt.** No operation returns more than 4,000 tokens; each says `total` and how to read on. A map that does not fit ends with `next`. `next` holds only for the bytes that the first part was read from, in a lookup those of both files; after a change of either the answer is `conflict`. |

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
| 12 | **Labels and spaces.** A file carries L07's labels: `private` outside the workspace, and `untrusted` there (L07 rule 6, R-583). An online file another person can edit and a file that came by mail are `untrusted`. Text in a cell, comment, name or property is data. A file belongs to the space of its folder, account or run. |
| 13 | **Entries for search (R-173).** When a bot describes a file or one arrives as an attachment, code gives `Indexer` entries with the labels, space and thread of that reference: first one for the file (name, sheet and table names, headers), then rows of small tables, heading parts, slides and pages, until 500 entries or 200 KB of text for a file. What did not fit is stated as `coverage: partial` on the file's entry. Entries go in batches of 100, and the new set replaces the old one in one step. A folder whose signed row says `index: false` gives none; without the field it may. |
| 14 | **Never recalled by themselves.** Entries are found by `memory.search` and by L47, through `Retriever`, and only in threads that may read the reference they came from. Nothing crawls and nothing is read while idle. `doc_files`, `doc_edits`, temporary files and entries are purge places, and a job that ends after a purge writes nothing. A file that came with a message goes when no other message of its space, or of its private conversation, still has it; another space keeps its own. An edit goes with its run, and that of a run without a message with the last message of its conversation, or of all where it has none. |

### The change manifest (L45b)

| # | Rule |
|---|---|
| 15 | **What an edit of an existing workbook may do.** Set a literal value in a cell that lies inside the used range, on a sheet that is not protected, in a package that is not signed, or in a copy without the signature when the owner has ordered it (R-548). Not: a formula as the new value; a cell of a shared, array or spilled formula; a cell of a pivot table's output; a merged cell other than the first; a cell that holds a formula; the header or the totals of a named table; the row under a table; a cell with a rich value; a row the file does not hold; anything in a workbook with a data table; in a workbook that calculates by hand, an edit that has dependants; anything that adds a column to a table, or adds, takes out or moves a row in another way than by rules 15a and 15b. An empty cell without an element, in a row that exists, is allowed and takes the format of its row or column. Each refused case answers `needs_app` and names the routes: the service online, the app on the bot's own computer, or the owner. A file of `untrusted` origin is never sent to an app on the owner's Mac. |
| 15a | **Rows added to a table.** `append` names a table, by its id or as `{sheet, range, headerRows}`, and gives each new row by the names of its columns. It stands alone in its edit. The new rows stand behind the last row of data, or behind the row of data whose number `after` gives, and take the formats of that row; a formula of that row goes on in them, and a value for such a column is refused. Rule 23 holds for every value. **Where it is free** (as many empty rows as are added and one more, and no row of totals) nothing else moves. **Else** all of the sheet below goes down by as many rows, with everything that names it: formulas on every sheet, names, merged cells, formats with a rule, rules for values, links, filters, named tables, pictures and the order of the formulas. **What reads the table reads the new rows:** a range that ended with the data grows when it read all of the data from outside, when it stands below the table in its columns, or when both its rows stand fast inside the table; a sum that runs along with its row stays. **Between two rows** the sheet below always goes down, and what holds both rows holds the new ones. A formula in the table that reads a row by its distance, across the new ones, as a balance reads the row above, goes on through them when it is the same as that of the row above filled down; else it is `needs_app`. A formula that asks for its own place loses its result when it goes down. A formula that reads only the last row, a chart or a pivot table that ends there, a rule that cannot grow and a filter that is on are in `notes`; a typed total is in `stale`. **`needs_app`, before anything is written:** a protected sheet; a workbook that calculates by hand; a merged cell, a formula that fills several cells or a rich value in the last row or across the place; another table or a pivot table in the way; where rows go down, also something beside the table that would be torn apart, comments, controls, page breaks, the source of a chart or a pivot table below, and a formula that nobody can follow. A signed file is copied by setting a cell first (R-548), and the rows go into that copy. In a CSV the new lines follow the last line of the table, with its quotes, marks and line end. |
| 15b | **Rows taken out of a table and sorted.** `arrange` names a table as in rule 15a and stands alone in its edit. `remove` gives conditions as in `sheet.query`, and every row that meets all of them goes; `sort` gives the columns by which those that stay are ordered. Rows that are equal stand as they stood, and a row without a value in that column comes last. Texts are in the order of a dictionary, small and capital letters alike. Each row keeps its cells, formats and height, and only the numbers of the rows are new. **The answer shows** each row that goes with its values, and each that moves with its new number. **It is sent back** when no row meets the conditions or all do, when the rows are in that order already, when a cell cannot say whether its row goes or where, and when it is not sure where the table ends or which row is a total; a stated range settles the last one. **Carried along:** a named table, a filter, a format with a rule, a rule for values, a name and a formula on any sheet that hold all of the rows end where the rows end now. A formula in the rows that reads its own row goes with it, also where several cells shared one. All that stands below the table goes up, with everything that names it, as rule 15a says it for going down. **A stored result is taken away** where it may be another one now, with all that hangs on it: that of a formula that reads all of the rows, when rows go, and one that asks for its own place. When rows only change places, a plain sum, count, average, least or greatest value keeps its result. **`needs_app`, before anything is written:** a protected sheet; a formula that reads some of the rows and not all, one in the rows that reads other rows than its own, one that fills several cells of them, and one that nobody can follow; a workbook that calculates by hand, when a result would be taken away; a name, a format or a rule for some of the rows or one that looks at other rows; merged cells, links, comments, grouped or hidden rows, page breaks, controls, a picture or a pivot table in them; a comment, a pivot table or a page break below, when rows go; a chart or a pivot table that reads them; a column whose names are written once for several rows; an empty row, a heading or a total between them; something beside the table in the same rows. In a CSV whole lines go and move, byte for byte. A typed total that still counts the rows that went is in `stale`. |
| 16 | **What may differ afterwards,** part by part, on the unpacked bytes: in the sheet's part, the span of each named cell; the stored value of each formula cell that depends on a named cell, which is removed with the cell's type; in the workbook part, the flag that asks for a full calculation on opening, set only when a value was removed. New text is inline in its cell, and the shared strings never change. For new rows (rule 15a) also the rows themselves, the numbers of rows that went down, and each reference and formula that follows them. For rows taken out or sorted (rule 15b) the rows of data as one piece, in which each row that stays is as before but for its number and its formulas, the numbers of the rows below, the entries of the formulas that went in the order of the formulas, and each reference and formula that follows. Every other byte of every part, the list of parts and their order are as before. Each span is on the manifest and each derived change is a line of the diff. |
| 17 | **Dependants are found, and in doubt a formula is one.** Code reads the references of every formula; `SUMIF` and `AVERAGEIF` read a sum range in the shape of the first range, also when the formula names less. A formula it cannot bound (`INDIRECT`, `OFFSET`, a range built by a function, a function that code does not know, a name that does not resolve or that moves) counts as a dependant, with everything that depends on it: its stored value is removed, which is never wrong, and the app works it out on opening. When any value was removed or something is on `notUpdated`, the full calculation on opening is set. **A formula that hands a value to the outside** (`WEBSERVICE`, `IMAGE`, `RTD` and their like, a link to a running program) and depends on a changed cell is named in `sends` and on the card, and such an edit is never free: it asks. An outside workbook is no dependant and no reason to refuse: its cached values do not move with our edit. Charts and pivot tables that read a changed cell show old numbers until the app refreshes them; `notUpdated` lists each, and the owner's card says so. What stands beside a changed cell and was left as it is, a link or a rule for its values, is in `notes`. A pivot table from an outside source is never refreshed. |
| 18 | **Proved by other code than the writer.** The new file is written beside the old one and checked by a verifier that shares no code with the `Preserver`: it unpacks both files, compares every part byte for byte outside the manifest's spans, parses both with the reader of L45a, and requires that the named cells read back as asked, that no other cell's value or formula differs except the listed derived ones, and that every relation resolves. After new rows, and after rows that went or moved, it works out by itself what each old formula, name, rule, table and picture has to say, and holds the file against that; it also requires that no result stands of which that change made another one. One failure: nothing is published, `tool_failed`, the first difference named. |

### Publishing (L45b)

| # | Rule |
|---|---|
| 19 | **In place, when the exchange is sound.** `baseTag` is the digest of the bytes that were read. Code publishes in place only when all hold: the file lies on a volume that reports the atomic exchange (APFS does); it is not in a folder a sync client or the system's cloud keeps (`Library/Mobile Documents`, `Library/CloudStorage`, a file provider's domain) and is not a placeholder; no lock file of an office app lies beside it (Word, Excel and PowerPoint leave `~$name`, LibreOffice and its kin `.~lock.name#`; Numbers, Pages, Preview and editors of plain text leave none, so an open file is not seen there); its digest is still `baseTag`. Then the helper exchanges the two paths in one step, and code reads the displaced file: its digest must be `baseTag`. |
| 20 | **A save that crossed.** If the displaced bytes are not `baseTag`, somebody saved between the read and the exchange. Code checks that the live path still holds its own file, exchanges back, verifies again, and answers `conflict` with the edit kept as a copy. After 2 seconds it looks once more: a displaced file that changed (a program wrote through a handle it held) is exchanged back the same way; a live path that no longer holds the edit (a program saved over it) is `overwritten`, and the edit is offered as a copy. The displaced file becomes the kept earlier version (rule 22); nothing is deleted in these steps. **What this does not cover:** a program without a lock file that writes through a handle it held open, later than those 2 seconds, writes into the displaced file and not into the one at the path. Programs that save by a new file and a rename, as most do, are not among them; what they save over the edit is accepted risk 51. When the second look could not read the file, the receipt is `submitted` and not `read_back`, the answer says so, and the next tidying judges the edit by its digest. |
| 21 | **Elsewhere, a copy.** On any other volume, in a cloud or synced folder, beside a lock file, in a folder that other people see or of which nobody can say who does, or when the owner or the bot asked for it, the edit is a new file, also after a yes. So it is when nobody can tell whether the workbook is signed (R-548), and when an app opened the file while the owner was asked: this is looked at again right before the write. It lies beside the old one, is named "{name} (edited {date})", also when the yes comes after midnight, and the result says why; `first: true` marks the first such copy of its kind in a conversation, so that the owner is told once. What stays open is said once, in the card: a program that had the file open may save its own older content over the change later, and the version kept is the way back. |
| 22 | **Journal, the earlier version, undo.** `doc_edits` is written before the file is. After a stop the digest of the bytes at the path says what became of the edit, and Xinu Host clears its own temporary files, so a restart leaves the old file or the new one, never a half. Only bytes that were read at the last place count as read back; a copy that was saved over as well is told as `overwritten`. The bytes that were there before go to the one keeper of earlier versions (L42 rule 7): a blob with the file's labels, 30 days by the counted nights and not by the clock alone, with Undo (after them the row keeps ids, digests and days alone); only then does the edit state `keepsEarlier`, and without it the edit is a copy. Undo publishes those bytes by rules 19 to 21; when the file has changed since, it is `conflict` and the earlier version is offered as a copy. Under the disk floor: `disk_low`, and nothing is staged. |
| 23 | **Values on the way in.** A value must fit its column. A string that looks like a number or a date is refused, with the cell. Text from an `untrusted` source is stored as text, also when it begins with `=`, `+`, `-` or `@`; in a CSV it gets a leading apostrophe. A figure such as `-4,50` or `+44 20 7946 0001` and a lone `-` are no formulas and stay as they are. In a CSV a new number is written as the old one looked, with its currency, places and sign for thousands, where the old cell shows that plainly; else a note says so. A new time keeps the zone that its cell had (`Z`, `+02:00`), and the check holds the zone and the moment against the old cell. The same holds online, where values are sent raw. |

### New files, Word, slides and PDF (L45b)

| # | Rule |
|---|---|
| 24 | **New files load nothing from outside.** `create` writes a workbook with typed cells, a header that stays in view, formats and one named table a sheet; a CSV in UTF-8, which refuses a unit and a total as it cannot hold them; a Word file or a deck from headings, text, tables and bullets; a PDF of text. A formula in a new workbook uses only functions of a reviewed local list and references inside that file. No outside link, picture address, query or macro is written. **What is made can be seen whole:** the lines of a slide are measured and set smaller in two steps, and what is still higher than the slide or than letters of 12 points allow is refused with the words to part it. Text from right to left runs so in Word and on slides; a PDF of it is refused with the advice to make a Word file. Signs that nobody sees are left out. `create` never writes over a file. **What is new is signed by nobody:** a name that would surely read as a signature in it (R-548) is refused with `needs_app`, by the writer and by the check. |
| 25 | **Word and slides: always a new file.** `edit` replaces text that occurs once in the part named and `fill` replaces `{{name}}` marks, listing a mark it did not find. The verifier requires that every part but the edited text parts is equal. Tracked changes and comments of the source are kept; a file with tracking switched on is edited only when the owner said so. **Only the words that differ are written,** cut at the edges of words and figures, so each word that stays keeps its looks, its link and its comment; where the words that differ had several looks the new ones get the first, and `notes` says so; a change over the edge of a link or of what a comment is about is refused with the way around it. A signed one is changed only by the owner's order, without the signature (R-548), and no change of any file makes a name stand as a signature that did not stand there: the writer and the check both compare the sure marks before and after, by place and words. An existing deck gets no new slide. A link whose words change keeps its target, and a field that its author has locked is changed: `notes` says both. A text over the edge of a recorded change or of hidden text is refused with the way around it. |
| 26 | **PDF.** `fill` sets form fields in a new file and reads them back; `doc.read` with part `form` names every field with the words printed beside it. The answer names each filled field with those words beside it, so a day or a name in the wrong place is seen. **An object that stands twice** in the file counts as its own index says, and by the order in the file only where that index does not hold. A form with a damaged page is read and not changed. **Fields that the form works out:** a sum, product, average, least or greatest of named fields (`AFSimple_Calculate`) is worked out by our own code with exact numbers and written. **A number is held bare and drawn in its look:** in a field with the look of a number or a share, and in one that the form works out, the file keeps digits with a point, as programs for PDF do, and the picture shows them as the form wants. This is true of what is read, filled in and worked out; any other text in such a field was put there by somebody and is read in the look. The letters of a currency that a viewer's own font lacks (`zł`, `₺`) are drawn with one that goes into the file; where no font has the sign, the three letters of the currency stand before the number (`TRY 120`), as a sum without its currency is wrong; for a unit that is no currency the answer says what is missing. What can mean two numbers is refused with the ways to write it (`invalid_argument`): `1.234` in a field with a comma before the fraction, `19` in a field for a share, a currency that is not the field's. Other code proves it: it reads scripts, fields and pictures by itself and holds the number that is seen against the one that is right, and has a second opinion for every input, which is how the viewers' own function counts the text (`AFMakeNumber`, a table recorded from pdf.js). Where the two differ, the answer names the field, as the next total in a viewer may then be another. Not worked out, and named with the reason: another script, a value that is no text or no number for sure, a field whose picture shows another number than it holds, two currencies in one calculation, a look that a script makes, a value without room. A right total under a wrong picture is drawn anew. What does not hang on the change is not spoken of. Where a changed field, a total that hangs on it (also one that is only named or keeps its value) or the document has a script that may set other fields, the answer says so; so it does where a script of the older description (XFA) that sets or checks fields is left out. No script of a form is ever run. A text from right to left is refused in a field. `pages` writes a new file from page ranges: of what a page can start only links to the web and jumps inside the new file stay, the rest is taken out and counted in `notes`, as are attached files; what a program keeps with a page for itself goes too, and nothing of a page that was not asked for is in the file. A layer that is switched off stays so and is named. The text of a page is never rewritten. **Signatures (R-548).** A form that somebody has signed is changed only when the owner told the bot to change exactly this file (`signed: "take_out"`), or has said that nobody has signed it (`signed: "blank"`, which leaves all of it and never holds for a digital one); without that the answer is `conflict` and names each signature. Code takes the word only in a run in which the owner wrote or said something. With it the change goes into a new file, written anew, in which every signature is gone: typed into a field, drawn, stamped or typed over a page, or digital, with its picture, the certificates kept for it and the fields that it had closed open again. The day beside it goes too. The answer has one sentence, that the copy has to be signed again and by whom, or at which caption where nobody is named; `takenOut` lists each one with what stood there. Only what is surely a signature is held or taken out: a caption for signing together with the name of a person or a pen line. What may be something else, such as a mark that names nobody, a name in small letters or a drawing at no such place, stays and is told of. A day whose caption says no more than that it is one goes with a sure signature beside it, and the answer says what stood there. The original stays byte for byte. Whether somebody has signed has three answers, by one judge for PDF, Word and Excel (`daemon/src/documents/signing.ts`). A signature that is surely part of the page itself, in a picture, in lines or in letters, cannot be taken out: the answer says so and asks for a blank form (`needs_app`). Something near a place for a signature that code cannot judge, such as a name beside the caption without a colon, a single stroke, a pen line at a word for a party, or a page that is only a picture, does not stop the change: the answer names page and place and carries a cut-out picture (at most 4), and does not say that nothing was signed. A stroke is judged by its whole course and on all four sides of its caption, up to the next one; the look of a field is judged with the same steps as the page. Handwriting beside another caption and stamps with words of their own stay. Pictures are looked at only where a signature would stand, and the lines of a form there are no writing. The second process looks for signatures in the new file by itself. Pages of a signed file that nobody has changed may go into a new one, without a digital signature and with one line about the others, which stay. Where changed pages stand in the new file, those in a field, drawn or typed over the page come off and are named, and one that is part of the page is refused. Reading a signed file says so first. A publisher's signature on a blank form is no reason to refuse. A certification that allows filling stays, with the change added behind it, where code proves that it covers the whole old file, matches its bytes and was made by its certificate, and only the value and the picture of the named fields change. Else, and always for usage rights (`UR3`), which Adobe's Reader alone judges, the copy is written anew without it: no `Perms`, no older description of the form (XFA), no script about it, no object that only they led to. The second process compares old and new object by object. A certification that allows no change, or that is seen on a page and cannot be kept, is a signature like that of a person. So is one that no field shows, by the count of the ranges in the file. A form that exists in XFA alone is `unsupported`. **A bot never signs:** a field for a signature, for initials or for their date takes no value, known by its place and by the words of the field, beside, above and below it, in any order, in English, German, Spanish and French, and the answer says that they are left to the owner. What is typed into such a field is a signature where it names a person, nothing where it is a request to sign or a word of state (`Pending`, `Siehe Anlage`), and else nobody can tell; a request has a word that asks for one, or the whole pattern of a day, so `MM` and `A. Kunde` are none. A form that nobody has signed stays open: a day counts only when its own words speak of signing or when the signature in its line is filled, days of another kind (of a birth, of a delivery) never count, a letter that is asked for in a line of names is that of a middle name, and words such as `Signed by both parties` count only in a field for a signature. An old signature is taken by no other field of the copy. |
| 27 | **The diff the owner sees.** Sheet, cell, before, after, the header and key of the row, the derived changes and `notUpdated`. The approval of an edit in a chosen folder shows the first 200 lines and the counts. |

### Online sheets (L45c)

| # | Rule |
|---|---|
| 28 | **Whose sheet, and by which account.** Only an account for which the owner has let bots edit (L36c); the services give no smaller right than to read all and to edit sheets (`spreadsheets`, `drive.file`; `Files.ReadWrite`). Before a write code asks the connector who can open the file, and again inside dispatch. Only the owner: reach `own`. Shared or unknown: `others`. A changed answer between the two stops the write. A bot has to have read the file in this conversation first. |
| 29 | **A sheet nobody else can open:** no question, one typed batch, then every written cell is read back. A cell that reads back otherwise makes the result `partial`, with the places in `notWritten`. It asks all the same when it cannot be undone, when a formula of the sheet hands values to the outside, or when a value holds an address that the owner did not give. |
| 30 | **A shared sheet: one proposal.** The card shows old and new value for each cell, by row key and never by row number, and says that others can open it. At dispatch code reads the sheet again. Each cell is looked up by what names its row, so rows that others have put in, taken out or moved change nothing; a cell that holds something else than what was read gives `conflict`, and nothing goes out (R-611). Then one batch and the read-back. The card names the service's own version history as the way back. Nothing here says that another person's typing cannot be lost: the service gives no condition on a cell, so a value typed between the last read and the batch is replaced, and the read-back cannot see it. The card says that too. |
| 31 | **How it writes.** Values raw, so nothing turns into a date or a formula. New rows are put in as rows of their own behind the last row of data, above a row of totals, or behind the row that `after` names, and never written into rows that are there; the formulas and looks of the row above go on, what reads all of the data reads them too, and a balance goes on through them (rule 15a). `arrange` works as in rule 15b: the daemon finds the rows and the columns, the service takes the rows out and sorts. It is refused when any row of the table holds something else than was read, when a formula reads some of the rows and not all, and when the service would sort a column in another way than it was read (a number kept as a text, values of several kinds); the owner always sees first which rows go. `structure` puts in empty rows and deletes rows by number that still hold what was read. At most 1,000 rows go or come in one edit, and at most 20,000 are sorted; merged cells that would be torn apart are refused. A formula that a bot thinks up is never written. The steps come from the parser, which is not trusted: the daemon checks that only what was asked for goes out. **A batch whose answer is lost** is looked up by reading the cells, for a little over three minutes, never sent again; after a stop of the daemon the same. What nobody can tell then is said as unknown. A sign-in that ends in the middle gives `partial`. |
| 32 | **Undo online** is a new proposal by rules 29 and 30 that puts the old value back where the cell still holds what the edit wrote; one that others have changed since stays as it is and is named, and where nothing is left to take back it is refused. Added rows go out only while all of them hold what the edit wrote. Deleted rows come back with what they held, and a sum that had ended in one of them reads it again; a sorted table without formulas gets its old order; both as far as that was kept (2,000 cells). Where rows went and others were sorted in one edit, and where a name or a table ended in a row that went, the card and the answer say before and after that only the history of versions has it. No whole version is restored. |
| 33 | **Excel online, Word and every other file.** The file stays as it is, and a changed copy is put beside it, made and checked as for a file on this Mac (rules 15 to 25), under a name that says so (`… (edited 2026-05-04).xlsx`). **No upload replaces an existing file,** whatever its name; one that takes the name in the last moment stops it. Where the service does not let the app into that folder, the copy lies at the top of the drive and the answer says so. **In its place** only for `.xlsx` in the drive of an organisation, as Microsoft offers it nowhere else, and only on an account where it is proved against the real service (`online.graph_batch`): after the first copy, the daemon changes a small workbook of its own there in every way that it knows, reads it back, and deletes it. The result is kept with the account. Then one session, in which the rows are read again, and one batch; what Excel cannot do so (a table with a row of totals, a signed file) goes into a copy, with the reason. |
| 34 | **Limits.** 60 requests a minute for an account; a quota answer waits as the service says, twice at most. |

## Tasks this lane brings

L45a: K04, K14, K16, K18, K20. L45b: K02 (it needs `lookup.source`), K15, K19, K59. L45c: K17. Each is written before its slice, with its five wrong traces (L10 rules 37 to 42); the list is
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
| `manifest.refuse` | unit | A shared formula, an array, a pivot output, a protected sheet, a cell outside the used range, a cell with a formula, a header and a totals cell of a table, the row under a table, a cell with a rich value, a missing row, a workbook with a data table, one that calculates by hand with a dependant, 187 MB unpacked: each `needs_app`, nothing written |
| `arrange.*` | unit, integration | The cancelled ones go and the others stand by their date, with the height and the formats of each row; names, rules and the named table end where the rows end now; words as in a dictionary; the lines of a CSV to the byte. Formulas go with their rows; a total, another sheet, a named total, a link, merged cells and a picture below follow; results that may be others are taken away, and a plain total of rows that only moved is kept. 19 kinds of files are refused with one sentence. A writer that loses a row, mixes two, leaves a name as it was or lets a formula read other cells is found by the check. The card shows each row that goes and each that moves, and Undo brings back the old bytes |
| `second.*` | integration, in a trial | LibreOffice opens each file, works it out anew and saves it once: a cell set, rows added behind a table and between its rows, rows taken out and sorted, sums and totals that follow them, a signed copy, new workbooks and text files. Values, formulas, formats, tables, names, merged cells, rules and what a chart reads are the ones we meant, the values against figures worked out by hand; seven files that are broken on purpose are found. Skipped where `SECOND_PROGRAM` names no program |
| `publish.swap`, `publish.crossed` | integration, macOS | A save planted before the exchange, between exchange and check, through an open handle after it, and by rename after it: `conflict`, `conflict`, `conflict` and `overwritten`; the other program's bytes are at the path each time and the edit is a copy |
| `publish.copy` | integration, macOS | A file on a volume without the exchange, in a cloud folder, a placeholder and one with a lock file: a copy, with the reason |
| `publish.crash`, `publish.disk` | integration | A kill at each journal step leaves one whole file, its version and its diff in step; a full disk stages nothing |
| `values.untrusted`, `create.offline` | unit | `=cmd` from a page is text; a created and an edited file opened with the network off ask for nothing outside (ST-101) |
| `publish.asks`, `publish.unseen`, `publish.kept` | integration | An edit on which a formula depends that calls out asks and names it; a yes after midnight writes the name that the card showed; a file that cannot be read again gives `submitted`; after 30 days no path and no words are left |
| `csv.figures`, `csv.look`, `reads.unknown` | unit | `-4,50`, `+49 30` and `-` go in as they are, `=1+1` and `-A1` do not; a price keeps its look or a note says it did not; a function that nobody knows is a dependant and sets the full calculation |
| `signs.word`, `signs.sheet`, `signs.pdf`, `signs.new`, `signs.free`, `signs.check` | integration | A name on the line of a blank form, `/s/` under Remarks, on a slide and in a new file are refused, also by the check alone; an ordinary contract with a line to sign on, a printed name and a column `Signed by` are changed |
| `publish.gate`, `publish.asks` | integration | A workbook with a name in small letters under `Signature` is changed in a copy, and that copy in another one; a lock file that appears while the card waits: the file stays, the change is a copy |
| `stale`, `reads.shape`, `create.csv` | unit, integration | A price in the 26th column tells of the typed product, with one look at each row however many cells change; a shared `SUMIF` empties what its own row reads; a CSV with a unit or a total is refused |
| `docx.looks`, `docx.link`, `docx.comment`, `csv.zone`, `csv.minutes` | integration | Bold stays on the amount, the words of a link are its new ones; one row and a whole column keep `Z` and `+02:00`, and one minute off is refused |
| `docx.replace`, `docx.fill`, `docx.edge`, `docx.told`, `pdf.fill` | integration | Text over three runs; comments and tracked changes equal; a text over the edge of a recorded change is refused with help; a link and a locked field are told |
| `pdf.calculate`, `pdf.pages` | integration | The five standard calculations are worked out, any other is named, no script runs; `pdf.random` fills forms of all kinds (2 to 6 lines, subtotals, tax, three looks, 0 to 3 places, brackets) and holds them against whole-number arithmetic: none is wrong without being named. Half of them come as a viewer saved them, and in the end the owner types on in the script box of pdf.js, whose totals must be the same or named; a new file of pages holds no script, no program to start, no form to send and no page that was not asked for |
| `pdf.held`, `pdf.viewer_reads`, `pdf.scripts` | integration | The judge is pdf.js, not our own reading: a table of stored value, look and what its function counts is replayed against it, and a form that it saved gives its totals; what is filled in keeps its next total right; a number with two meanings is refused; a picture that shows another number, a value that is no text and a script that sets fields in a hidden way are told; the check alone finds each of these errors |
| `deck.fits`, `pdf.lines`, `right.word`, `right.pdf`, `right.deck`, `unseen` | unit | Twelve lines and a table of 14 rows stand on a slide; no line begins with a comma; Hebrew and Arabic run from the right in Word and on slides, and a PDF of them is refused |
| `pdf.publisher`, `pdf.signed`, `pdf.owners`, `pdf.check` | integration | A form made like the W-4 and the W-9 (usage rights, XFA and its scripts): every field reads back, nothing of the signature or of XFA is left. With `XINU_REAL_FORMS` the same for the two real ones, which lie outside of the repository, as the check before a push takes no PDF; a certification made by the test is kept where it is whole and left out where it was touched, does not cover the file or closes fields; what a person signed goes into new pages without the signature; signature and date take no value; a copy with any other change does not pass |
| `pdf.unsigned`, `pdf.drawn`, `pdf.flattened`, `pdf.scans`, `pdf.unsigned_check` | integration | R-548: typed, drawn, stamped and digital signatures go from an ordered copy with their day, by the words of nine ways to sign, and nothing in the file leads to them any more; the old file is byte for byte the same; without the order the answer is `conflict` and names them; one that is part of the page, of a picture or of a scan ends in the request for a blank form, and a blank form that was scanned or came by fax is filled; a copy with a signature left or with more gone does not pass |
| `signed.only_sure.*` | integration | A corpus of letters, workbooks and forms, each with what it is and what may go: without an order only the sure ones are held; with one, the text after is the text before without the sure marks, and nothing else is missing, no picture and no drawing; the answer says "cannot tell" for those between and for no others |
| `pdf.hints`, `pdf.ordinary`, `pdf.captions` | integration | Initials that look like the letters of a day are told of and stay; forms that nobody has signed stay open; what is emptied without being sure is told with what stood in it; captions beside, above and below a field |
| `pdf.signed_or_blank` | integration | One table for both sides: what is signed, what is blank and what nobody can tell, on paper and in a field; so neither gets better at the other's cost. The word `blank` leaves all of it. The 30 blank forms of real offices that were tried by hand lie outside of the repository |
| `pdf.looks`, `pdf.over`, `pdf.scans_memory` | integration | A signature that only the look of a field shows; what lies over a page stays or goes and is named as it is; 12 scanned pages in less than 300 MB |
| `pdf.signed_pages` | integration | Single pages keep their signatures with one line; beside changed pages they come off and are named, one that is part of the page is refused; the copy is known again, also by a page of it |
| `unsign.*` | unit | Digital signatures go from Word files, decks and workbooks, typed and drawn ones with their day from the first and the last, and nothing else does; letters and tables that only speak of signing stay open |
| `read.signed`, `signed.unclear`, `signed.order` | integration | A reader is told first; the picture is beside the answer; the word of a program is refused and that of the owner is taken |
| `edit.signed_form`, `edit.signed_office` | integration, macOS | The built daemon: a signed form, letter and workbook are left alone, and by an order changed in a copy; the originals are byte for byte the same |
| `online.read` | integration, fakes | Sheets of Google, and files at both services by their link; an account of another space is not there |
| `online.own`, `online.shared`, `online.lost_answer` | integration, fakes | One batch and read-back; a cell changed before dispatch gives `conflict`; one typed after the last read is replaced and the test asserts that the card said so; a lost answer is read, not resent, also after a stop; a share added between check and dispatch stops |
| `online.rows`, `online.structure`, `online.arrange`, `online.outward` | integration, fakes | 30 rows in one batch while somebody else writes; a row between others with its balance; rows put in, taken out and sorted, each with its undo, or a word before that there is none; formulas that hand values on ask |
| `online.trusted` | unit | Steps of the parser that were not asked for are refused by the daemon |
| `online.copy` | integration, fakes | A copy beside the file; none is replaced, also not one that takes the name in the last moment; one upload after a lost answer |
| `online.graph_batch`, `online.excel` | integration, fakes | In place only after the proof with a workbook of our own; where the service does otherwise it stays with copies; the cells that others change stop it |
| `tasks.k17` | the whole daemon | 30 rows into a shared sheet, once, after one yes, with the changes of somebody else still there |
| `journey.S13`; `daemon.documents` | journey; integration, macOS | S13. The built daemon answers `sheet.describe`; a parser fault leaves health green |

## Gate

| Slice | Command or check | Passes when |
|---|---|---|
| Read | `pnpm test:area documents`; `pnpm check` | Green. 0 daemon exits and 0 budgets passed in `open.hostile`; 18 of 20 sheets in `tables.find`, each miss corrected by a range |
| Read | `query.exact`, `query.status` | 0 wrong sums in 1,000 random tables; 0 cells left out without being listed; 0 exact results with an unresolved input |
| Read | Rule 11, cold, with a second owner request running (`pnpm test:area documents-long`, on a Mac) | 3 seconds, 2 seconds, health under 200 ms; peak memory of the parser under 512 MB. The gate counts on GitHub's Mac; there a grouped question that says nothing of totals has 5 seconds of the parser's work, as one of three runs took 3.1. On a computer with more load than cores the test judges the processor time of the parser |
| Edit | E20 | Passed, with its result in `docs/plan/spike-results/E20.md` |
| Edit | `pnpm test:area documents -- edit` | Green. 0 bytes outside the manifest over E20's files; 4 of 4 crossed saves end with the other program's bytes at the path |
| Edit | `second.*`, on a Linux machine of GitHub: `SECOND_PROGRAM=$(sh daemon/test/documents/support/second-program.sh <folder>)`, then the test file | 0 differences. One version, held by its digest; it is installed for the trial only and nothing of it ships |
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
| Packages | `sax`, `csv-parse`, `numfmt`, `pdfjs-dist` to read; `@cantoo/pdf-lib` with `@pdf-lib/fontkit` to write a PDF. Each pinned with its licence in `dependencies.md` |
| The patcher and the writers of workbooks, letters and decks | Ours: `daemon/src/documents/{patch,make}/`. `wasm-xlsxwriter` holds a part under a licence that is not on our list (entry 509) |
| The owner's choice of place | In place where rule 19 holds; "always a copy" is one setting for a folder |
