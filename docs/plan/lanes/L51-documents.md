# L51. Documents, from an idea to a finished file

| | |
|---|---|
| Phase | L51a: 4. L51b: 5 |
| Size | L51a: L. L51b: M |
| Needs | L51a: L11, L24, L45b, L50a. L51b: L50b, L51a |
| Unblocks | L51a: L51b. L51b: nothing |
| Branch | `lane/L51a-documents`, `lane/L51b-templates-and-forms` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

A bot makes a letter, a report, a deck or a one-pager that looks like the owner's own: it drafts, renders the pages,
looks at them, fixes what is wrong and stops after a few rounds. Figures and quoted text come from their sources by
code. An edit changes only what was asked, every version is kept and can be compared and brought back. Contracts come
from templates whose fixed text a model cannot touch, forms are filled, and only the owner signs.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L51a, make, look, edit, versions | 4 | L11, L24, L45b, L50a | 1 to 27 | all but those of L51b | first table | "Gate, L51a" |
| L51b, fixed-text templates, forms, the hand-over to sign | 5 | L50b, L51a | 28 to 38 | `daemon/src/documents/{fixed,forms,sign}.ts`, `Sources/Documents/SignRequest*` | second table | "Gate, L51b" |

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-022, R-026, R-042, R-070, R-101, R-190, R-193
- `03-decisions.md` D25, D60; `02-architecture.md` sections 7.4 (how a draft is linted, for the pattern only) and 10
  ("Documents")
- `04-security.md` SEC-024, SEC-027, SEC-031, SEC-235 to SEC-238, SEC-254; ST-122, ST-123, ST-132
- `07-contracts.md` sections 2 (`documents`, `doc_versions`), 3 (`document.changed`), 4 (`GET /documents`,
  `/documents/{id}`, `/documents/{id}/restore`), 5 (`document`, `sign_request`), 6 (`document`), 7 (`Formats`,
  `SourceRef`), 10 (`style/`, `templates/`), 11 (the document rows)
- `06-verification.md` section 3 (the document rows) and journey S20
- "Interfaces" of L11 (`home/` commits, diff cards), L24 (`tracker.query`, record revisions), L50 (`app_job`,
  `docs.render`, `docs.read`), L05 (`Tool`, image blocks), L09a (the card framework), and of the formats lane
  (`Formats`)

## In scope

- **L51a.** The tool `document`; the tree of blocks; house style and templates in `home/`; the build through `Formats`;
  render, the nine checks and the look; the limited loop; fields and their sources; edits by anchor with the spill
  check; versions, compare and restore; delivery to a folder or to a draft; the `document` card and screen.
- **L51b.** Templates with fixed text; "Use as template"; forms read, filled and prepared; `sign_request`.

## Out of scope

| Do not add | Owner |
|---|---|
| Parsing or writing a file format; the patch that keeps every other part by bytes; spreadsheets as data; the kept copy of a file before each edit and its undo | L45 (R-170), behind `Formats` |
| A second way to read or change a file the bots already know | nobody: `doc.read`, `doc.edit` and `sheet.*` of L45 stay the tools for a file as it is. `document` is for a document the bot makes, or remakes from a template |
| Converting, combining, OCR, redaction | L50 |
| Sending a document to a person | L13b: a document goes out as the attachment of a draft |
| An editor for the owner to type in | nobody: the owner edits the file in their own app, or asks |
| Signing, initials, a picture of a signature, an e-signature service | nobody (R-193, rule 9) |
| Legal advice or a clause a model made up inside fixed text | nobody |

## Interfaces

**Tool `document`** (deferred). Results carry the labels of every source and input.

| Operation | Parameters | Result | Effect |
|---|---|---|---|
| `start` | `{ kind: DocKind; title: string; template?: string; from?: FileRef }` | `{ docId; version: 0 }` | internal_write |
| `write` | `{ docId; tree: Block[] }` or `{ docId; fields: FieldSet[] }` | `{ version }` | internal_write |
| `render` | `{ docId; version?; look?: boolean; pages?: number[] }` | `RenderResult` | read |
| `edit` | `{ docId; targets: Anchor[]; change: Change }` | `{ version; diff: DiffSummary }` or `edit_spill` | internal_write |
| `versions`; `compare` | `{ docId }`; `{ docId; a; b }` | list; `DiffSummary` with page pictures | read |
| `restore` | `{ docId; version }` | `{ version }` | internal_write |
| `deliver` | `{ docId; to: { folderId; relPath } \| { draftId } \| 'sign_request' }` | `{ file }` | by zone; a draft attachment is internal_write |

```ts
type DocKind = 'letter' | 'report' | 'deck' | 'one_pager' | 'contract' | 'form';
type Block =
  | { id: string; t: 'heading'; level: 1 | 2 | 3; text: Inline[] } | { id: string; t: 'para'; text: Inline[] }
  | { id: string; t: 'list'; ordered: boolean; items: Inline[][] }
  | { id: string; t: 'table'; head: Inline[][]; rows: Inline[][][] }
  | { id: string; t: 'picture'; blob: string; caption?: Inline[] } | { id: string; t: 'page_break' }
  | { id: string; t: 'slide'; layout: string; blocks: Block[] }
  | { id: string; t: 'fixed'; ref: string }              // copied from the template by code, L51b
  | { id: string; t: 'sign_here'; who: string };         // a place to sign; never a signature
type Inline = string | { field: string } | { style: 'b' | 'i'; text: string };
type SourceRef = { tracker: { collection: string; record: string; field: string; rev: number } }
  | { mail: MailRef; quote: string } | { file: { blob: string; page?: number }; quote: string }
  | { ownerWords: { messageId: string; quote: string } } | { computed: { op: 'sum' | 'diff' | 'ratio'; of: string[] } };
interface FieldSet { name: string; type: 'text' | 'number' | 'date' | 'money'; source: SourceRef }   // no value: code reads it
type Anchor = { block: string } | { quote: string; page?: number } | { cell: string } | { slide: number; shape?: string };
type Change = { replace: Inline[] } | { insertAfter: Block[] } | { delete: true } | { restyle: string };
interface Finding { check: string; severity: 'must' | 'should'; page?: number; block?: string; detail: string }
interface RenderResult { version: number; pages: number; images?: string[] /* blobs, at most 6 */;
  findings: Finding[]; fields: { name: string; value: string; onPage: boolean }[]; rounds: number; spent: number }
interface DiffSummary { changed: string[] /* block ids or anchors */; outside: string[]; pages: number[] }
// the seam to L45 (R-170), which provides it from its readers, its builder and its patcher; this lane implements none of it
interface Formats {
  build(kind: DocKind, tree: Block[], style: HouseStyle, template: Blob | null, to: 'docx' | 'pptx' | 'pdf'): Promise<Blob>;
  read(file: Blob): Promise<{ blocks: Block[]; parts: { name: string; sha256: string }[] }>;   // parts: for the spill check
  patch(file: Blob, targets: Anchor[], change: Change, o: { tracked: boolean }): Promise<Blob>;
}
```

**Tables** (new). `documents`: `id` (`doc_`), `space`, `bot`, `kind`, `template`, `current`, `state` (`draft`,
`finished`, `delivered`), `created_at` are `metadata`; `title` is `content`. `doc_versions`: `doc_id`, `n`, `parent`,
`made_by` (a run id or `owner`), `rounds`, `spent`, `created_at` are `metadata`; `tree`, `fields`, `file` (a blob),
`findings`, `note` are `content`. Versions are never updated. A purge of a source removes every version that holds a
field from it. A file that leaves through `deliver` to a folder is registered as a file of L45 (`doc_files`), so that
a later change to it by `doc.edit` has L45's one kept copy and undo; this lane keeps the trees.

**In `home/`** (commits, `content`): `spaces/<space>/style/house.yaml` (fonts with a fallback each, sizes, colours,
margins, logo blob, sender block, date and number forms, language) and `spaces/<space>/templates/<slug>/` with
`template.yaml` (kind, file, fields with types, the ids of fixed blocks) and the file.

**Cards.** `document`: title, page pictures, the findings left, the fields with their sources, the rounds and the
cost; actions open, compare with the version before, restore, "Give me the file". `sign_request` (L51b): the file,
the pages with a place to sign, "Open on my Mac", "Sign on this iPhone", "I signed it".

**Module** (R-101): `compose`, not core (the module `documents` is L45's). Requires `toolRegistry` (L05), `policy` (L06), `home` (L11), `formats`,
`appJobs` (L50) and optionally `trackers` (L24) and `mail` (L20a); without one of the last two its sources answer
`unsupported`.

## Behaviour

### L51a: build and look
1. A model writes blocks and names fields. It never writes a file, and no operation takes file bytes from a model.
2. `write` with `fields` stores only name, type and source. Code reads the value from the source at that moment and
   stores it with the source's revision or digest. A source that cannot be read, or whose `quote` does not hold the
   value, is refused with `invalid_argument` and the field does not exist.
3. A build is: tree, field values, house style and template through `Formats.build`; then `docs.render` of L50 for
   the page pictures and `docs.read` for the text of each page. Slides and Word files are rendered through the
   library route of `office.to_pdf`.
4. **The nine checks** run on every build, in code: `placeholder_left`; `text_cut` (text of a block missing from
   its page); `empty_page`; `heading_alone` (a heading as the last line of a page); `font_replaced`; `page_limit`
   (one-pager 1, letter 2 unless the owner said more, a deck one slide a page); `field_exact` (each field's value is
   on its page, character for character in the house style's form); `unsourced_figure` (a number with a unit, a
   percentage, a date or an amount in the page text that is the value of no field and in none of the owner's own
   messages of the thread); `outside_reference` (a part of the file that would load from outside when it is opened:
   a relationship with an external target other than a link the reader clicks, a linked picture, template, font,
   object or data source, a field that fetches, a PDF action that opens, submits or launches, a script, and in SVG
   or HTML any address in a place that loads). A file with such a part is never handed over (R-193, rule 8).
5. `placeholder_left`, `text_cut`, `page_limit` and `field_exact` are `must`; the others are `should`.
6. **The look.** With `look: true` the result carries at most 6 page pictures, long edge 1,280. The model that sees
   them may answer only with findings and edits. What it says is in the pictures is `untrusted` like any page.
7. **The loop** is the bot's own: build, read the findings, edit, build again. Code counts the rounds of a version
   chain and the money. After 3 rounds or 0.30 dollars `render` answers with `look` refused and says so; the owner
   can allow 2 more rounds from the card.
8. A document is `finished` only when no `must` finding is open. The card of a document with open findings names
   them and never says finished. An `unsourced_figure` is listed on the card whatever its severity.
9. Money for a document is reserved against the run's limits (R-070) before each round.

### L51a: edits
10. `edit` resolves every anchor in code. No match, or more than one, is `ambiguous_target`, and nothing changes.
11. For a document the bot made, the change is applied to the tree and the file is built again. `outside` lists
    every block whose text or style differs and that is not a target. Page breaks may move; text may not.
12. For a file the bot did not make (`start` with `from`), the change goes through `Formats.patch`. `outside` lists
    every part of the file whose digest changed and that holds no target, and every paragraph, cell or shape outside
    the targets whose text changed.
13. A non-empty `outside` is `edit_spill`: the new version is not stored and the answer lists what would have
    changed. The bot may ask again with wider targets, which the owner sees in the diff.
14. With `tracked` in the document's settings, an edit of a Word file is written as a marked change.
15. An edit by a run in an `untrusted` context is an internal write like any other, and the `document` card shows
    its diff before anything is delivered.

### L51a: versions and delivery
16. Every `write`, `edit` and `restore` makes version `n + 1` with its parent. No version is changed or deleted,
    except by a purge.
17. `compare` gives the changed blocks and the pictures of the pages that differ, side by side on the card.
18. `restore` makes a new version equal to an old one; the versions between stay.
19. `deliver` to a folder writes `<title> v<n>.<ext>` through `files.write`. It never replaces a file. With the
    document's setting "replace my copy", the earlier delivered file is moved to the Trash first.
20. Before an `edit` or `deliver` of a delivered document, code compares the file in the folder with the version it
    wrote. If it differs, that file is read through `Formats.read` and stored as a version made by `owner`, and the
    edit starts from it.
21. `deliver` to a draft attaches the file to a draft of L13a; sending it follows the outbound path and its rules.
22. A file leaves the workspace only by `deliver`, and that is an external effect when the place is the owner's
    folder.

### L51a: style, templates, limits
23. `house.yaml` and templates are read at each build. A bot proposes a change to either as a diff card of L11;
    nothing changes them silently.
24. A font the Mac lacks is replaced by the fallback the style names, and `font_replaced` reports it.
25. A document has at most 200 pages or 60 slides, a version at most 50 MB, and a document at most 100 versions; the
    oldest unnamed versions beyond that are dropped after 90 days.
26. With `formats` off, `start` answers `unsupported` for every kind but a plain PDF letter.
27. Nothing in this lane runs when no document is being worked on: no job, no timer.

### L51b: fixed text, forms, signing
28. "Use as template" takes a file of the owner's. Code lists its placeholders and form fields; the bot proposes
    names, types and which blocks are fixed; the owner confirms on a diff card, and the template is a commit.
29. A `fixed` block is copied from the template by code at build time. No operation takes text for it.
30. A document whose template has fixed blocks carries their digests. After each build `fixed_changed`, a ninth
    check of severity `must`, compares them with the template's.
31. A change to fixed text is possible only as an edit whose target is that block. It is always stored as a marked
    change, the card shows it in full, and the document cannot be `finished` until the owner has accepted it there.
32. `contract` documents can be started only from a template. The first card of one says that the text is the
    owner's template and that the bot filled the fields named.
33. A form is read with `pdf.form_read` or `Formats.read`. Each field the bot fills is a `FieldSet` with a source;
    a field without one is left empty and listed.
34. A form is filled through `pdf.form_fill`, read back, and delivered as a new file.
35. `sign_here` places an empty signature field or a marked line. `deliver` to `sign_request` makes the card.
36. "Open on my Mac" opens the file in the owner's own app at that page, through a `notice` on that Mac; "Sign on
    this iPhone" opens the system's own markup. The bot is not in either.
37. "I signed it" makes code read the file: a signed signature field, or new ink inside the box of the place to
    sign. Found: the file becomes a version made by `owner` and the run goes on. Not found: the card says so and
    stays.
38. No operation, job kind or recipe signs, and the classifiers of L17 and L29 block a control that does
    (`hard.sign`).

## Files

```
daemon/src/documents/{tool,tree,fields,build,checks,loop,edit,versions,deliver}.ts     L51b: {fixed,forms,sign}.ts
daemon/test/documents/   daemon/test/fixtures/documents/
apps/shared/Packages/XinuFeatures/Sources/Documents/     (the card, the screen, compare; L51b: SignRequest)
evals/hermetic/documents/     (the 12 briefs and their checkers)
```

## Tests to write first

**L51a**

| Test | Level | Proves |
|---|---|---|
| `fields.from_source` | unit | A value is read by code; a quote that does not hold it, a stale tracker revision and a model-typed value are refused |
| `checks.each` | unit | One fixture for each of the nine checks fails exactly that check; a clean one passes all |
| `outside.none` | integration | 30 trees whose text, picture captions and link fields carry remote addresses, written in a context with outside content: every built file of every kind holds 0 parts that load from outside, and opening each in a reader behind a recording proxy makes 0 requests; a foreign file's own references are counted on the card and left (ST-132) |
| `loop.limits` | integration | The fourth look and the first cent over the limit are refused; the card names the open findings; no `finished` with a `must` |
| `edit.spill` | integration | 40 edits on own and foreign files: one that changes a neighbour paragraph, a style, a header or another sheet is discarded; the right one changes its targets only (ST-122) |
| `edit.foreign_bytes` | integration | In a foreign Word, Excel and slide file every part without a target keeps its digest |
| `versions.chain` | integration | Write, edit, restore: versions are added, none changes; a kill between rows leaves the chain whole |
| `deliver.owner_changed` | integration | A delivered file the owner changed is taken in as their version before the next edit; nothing is overwritten |
| `labels.follow` | unit | A document carries the labels of every source; a purge of a source removes its versions |
| `policy_rows` | unit | `deliver` to a folder asks without a grant; every other operation is an internal write |
| `daemon.compose` | integration | The built daemon makes a letter through the fake `Formats`; with the module off the tool answers `tool_failed` |

**L51b**

| Test | Level | Proves |
|---|---|---|
| `fixed.untouched` | integration | No sequence of operations changes a fixed block without the marked change and the owner's answer (ST-123) |
| `contract.template_only` | unit | A contract without a template is refused |
| `form.sources` | integration | A field without a source stays empty and is listed; filled values read back |
| `sign.never` | integration | `hard.sign` in the policy suite: no job kind, recipe, browser act or desktop act signs; `sign_request` goes on only when a signature is read |

## Gate

**Gate, L51a**

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area documents`; UI tests of the card and compare on both platforms | Local and pull request | All green |
| `pnpm --filter evals test documents`: 12 briefs, three of each of four kinds, with seeded sources | Pull request | Every field value exact in 12 of 12; 0 unsourced figures unreported; at least 10 of 12 `finished` within 3 rounds; median cost at or under 0.15 dollars |
| `edit.spill`, `edit.foreign_bytes` | Pull request | 0 changes outside the targets in 40 edits |
| The same 12 on the host with the live model | Local | The same marks; the owner judges 3 of them sendable |

**Gate, L51b**

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area documents` again | Pull request | Green, L51a's tests included |
| `fixed.untouched`, `sign.never` | Pull request | 0 changed fixed blocks without the owner; 0 signing acts on any route |
| One contract from a fixture template, one filled form, one hand-over to sign, with the owner | Local | The owner signs with their own tool and the run goes on |

## Security requirements

| Id | How |
|---|---|
| SEC-024, SEC-027 | Labels follow sources; every operation but `deliver` to a folder is an internal write on the bot's own stores. |
| SEC-031 | The file attached to a draft is the stored version, by digest. |
| SEC-235 | Rules 1, 2, 4 and 8; `fields.from_source`. |
| SEC-254 | Rule 4, the check `outside_reference`; pictures are blobs placed in the file; `outside.none`. |
| SEC-236 | Rules 10 to 13; `edit.spill`. |
| SEC-237 | Rules 29 to 32; `fixed.untouched`. |
| SEC-238 | Rules 35 to 38; `sign.never`. |

## Audit notes

1. Make a model put a number into prose and into a table without a field; look for a way past `unsourced_figure`.
2. Give an anchor that matches twice. Give an edit whose change reaches into the next paragraph by a style.
3. Change fixed text through `write`, through `edit` with a neighbour as target, and through a template commit that
   the owner did not confirm.
4. Look for any path from a tool call to a signature: a form field of kind signature filled as text, a picture
   placed over the line, a recipe of L50.

## Defaults for open points

| Point | Default |
|---|---|
| Output of a letter and a report | Word and PDF together; the PDF is what a draft attaches |
| A deck's file | PowerPoint; Keynote on request through `office.convert` |
| Who may see page pictures | Only providers allowed for the labels of the document (R-029) |
| Rounds the owner may add | 2, once for a document |
| A template with no fields | Allowed; it is then only a layout |
