# L51. Documents, from an idea to a finished file

| | |
|---|---|
| Phase | L51a: 4. L51b: 5 |
| Size | L51a: L. L51b: M |
| Needs | L51a: L11, L24, L45b, L50a. L51b: L51a |
| Unblocks | L51a: L51b. L51b: nothing |
| Branch | `lane/L51a-compose`, `lane/L51b-word-templates-and-forms` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

A bot can make a letter, a report, a one-pager or a contract from a template, with every figure taken from its
source by code, the fixed clauses untouched, the pages drawn and checked, and each change kept as a version. "Change
the start date" changes that field and nothing else. The owner signs; the bot never does.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L51a, compose to PDF: templates, fields, checks, versions | 4 | L11, L24, L45b, L50a | 1 to 26, 35 | all but those below | first table | "Gate, L51a" |
| L51b, Word templates, decks, forms, the returned signed file | 5 | L51a | 27 to 34 | `compose/{filled,deck,returned}.ts`; the card `document` also shows what came back (`CHANGES.md`, entry 1808) | second table | "Gate, L51b" |

L51a starts with one real artifact, a contract of two pages, taken through build, check, card, a field update,
delivery and restore, before any other kind is added.

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-022, R-101, R-103, R-170, R-190, R-193
- `02-architecture.md` section 10 ("Documents")
- `04-security.md` SEC-024, SEC-027, SEC-235 to SEC-238, SEC-254; ST-122, ST-123, ST-132
- `07-contracts.md` sections 1, 7 (`Tool`, `Labels`, `DaemonModule`), 10, and section 13 (the names of this lane)
- `06-verification.md` section 4.22 and journey S20
- "Interfaces" of L05 (`Tool`, picture blocks), L07 (zones), L09a (the card frame), L11 (`home/` and its commits), L24
  (`readRecord`, a record's revision), L45 (`doc.read`, `doc.create`, `doc.edit` with `fill`, `doc.pdf`,
  `doc_files`), L50 (`docs.start` with `print`, `render` and `read`; drafts)

## What is there already

Read on `build/next` after the vault was merged (L80a). Where the plan and the code differ, the code is the fact.

| Fact | Where | What follows |
|---|---|---|
| Nothing of compose is built. L24, L45b and L50a are not merged | `PROGRESS.md` | L51a opens when they are. The tool `document`, the two tables and the cards `document` and `sign_request` are added to the schema by this lane; the card kinds are a closed list today |
| Files under `home/` are written through one port, each change a commit | `daemon/src/bots/home-repo.ts` (`homeRepo`) | The style and the templates are written through it; this lane opens no file of `home/` by itself |
| A change of a file in `home/` that a bot proposes is a proposal of the kind `home_edit`, accepted by the owner with one tap | `daemon/src/bots/proposals.ts`, `proto/schema/store.json` (`proposals.kind`) | Rules 3 and 35: a new template and a new look are such proposals. No new kind and no screen of settings |
| A tool can wait for the owner's answer to a question and gets it back in code | `daemon/src/tools/types.ts` (`ToolResult.wait`, `Tool.resume`) | Rule 35: the one question for a sender block that nothing holds yet |
| What cannot be done says so by itself | `daemon/src/tools/types.ts` (`Unsupported`) | A kind of L51b asked for in L51a answers a `notYet` row with lane `L51b`, as L50's rule 34 does |

## What only the owner can give

| What | When | Without it |
|---|---|---|
| One document of his own for each template, and one tap on the card that shows its fields and fixed text (rule 3) | When he first wants that kind from his own form | The kind is made without a template: no fixed text, the look of rule 35 |
| Who the sender is, in one sentence, once for a space | At the first document that has a sender block | The block is left out and the card says so |
| A document whose look his own should follow, and the files of a font that the host does not have | Only if he wants his own look | The look that ships |
| His signature, on paper or in the app he signs with | When a document needs it | The place stays empty. A finished file is signed by his order with `doc` (R-710) |
| One real document from one real template at the gate | Once | The gate stays open |

## In scope

- **L51a.** The tool `document`; the tree of blocks; house style and templates in `home/`; building a PDF through
  L50's `print`; fields and their sources; fixed blocks; the nine checks and the look; the typed field update;
  versions, compare, restore, deliver; the empty place to sign; the `document` card.
- **L51b.** A Word file from the owner's own Word template, through L45's `fill`; decks and forms through L45;
  the comparison of a file the owner returned signed.

## Out of scope

| Do not add | Owner |
|---|---|
| Reading or writing a file format; keeping every other part of a file by bytes; the copy before an edit and its undo | L45 (R-170). `doc.read`, `doc.edit` and `sheet.*` stay the tools for a file as it is |
| Drawing pages, recognising text, making a PDF from HTML | L50 (`docs.*`) |
| Sending a document to a person | L13b: a version goes out as the attachment of a draft |
| Signing, initials, a picture in a place to sign, an e-signature service; judging a signature | nobody (R-193, point 9) |
| Changing fixed text inside a document | nobody: a new template, which the owner approves |

## Interfaces

**Tool `document`** (deferred). Results carry the labels of every source and input.

| Operation | Parameters | Result | Effect |
|---|---|---|---|
| `start` | `{ kind: DocKind; title: string; template?: string }` | `{ docId; version: 0 }` | internal_write |
| `write` | `{ docId; base: number; tree: Block[] }` | `{ version }` | internal_write |
| `set_field` | `{ docId; base: number; field: string; source: SourceRef }` | `{ version; changed: string[] }` | internal_write |
| `render` | `{ docId; version; look?: boolean }` | `RenderResult` | read |
| `versions`; `compare` | `{ docId }`; `{ docId; a; b }` | list; `Diff` with page pictures | read |
| `restore` | `{ docId; version }` | `{ version }` | internal_write |
| `deliver` | `{ docId; version; to: { folderId; relPath } \| { draftId } }` | `{ file; sha256 }` | by zone; a draft attachment is internal_write |

```ts
type DocKind = 'letter' | 'report' | 'one_pager' | 'contract';                    // L51b adds 'deck' and 'form'
type Block =
  | { id: string; t: 'heading'; level: 1 | 2 | 3; text: Inline[] } | { id: string; t: 'para'; text: Inline[] }
  | { id: string; t: 'list'; ordered: boolean; items: Inline[][] }
  | { id: string; t: 'table'; head: Inline[][]; rows: Inline[][][] }
  | { id: string; t: 'picture'; picture: string; width?: number }   // given as `file`; a JPEG drawn by the host, PDF only
  | { id: string; t: 'page_break' }
  | { id: string; t: 'fixed'; ref: string }              // a fixed block of the template, copied by code
  | { id: string; t: 'sign_here'; who: string };         // an empty place; nothing writes into it
type Inline = string | { field: string } | { style: 'b' | 'i'; text: string };
type SourceRef = { tracker: { collection: string; record: string; field: string; rev: number } }
  | { read: { ref: string }; quote: string }             // a page or a mail that was read in this conversation
  | { file: { blob: string; page?: number }; quote: string }   // never one that a bot wrote itself
  | { ownerWords: { messageId: string; quote: string } };
interface Finding { check: string; severity: 'must' | 'should'; page?: number; block?: string; detail: string }
interface RenderResult { version: number; pages: number; sha256: string; images?: string[] /* blobs, at most 6 */;
  findings: Finding[]; fields: { name: string; value: string; atPlace: boolean }[] }
interface Diff { fields: string[]; blocks: string[]; outside: string[]; pages: number[] }
```

**Tables.** `documents`: `id` (`doc_`), `space`, `bot`, `kind`, `template?`, `template_digest?`, `style_digest`,
`current`, `state` (`draft`, `finished`, `delivered`), `created_at` are `metadata`; `title` is
`content`. `doc_versions`: `doc_id`, `n`, `parent?`, `made_by` (a run id or `owner`), `sha256`, `created_at` are
`metadata`; `tree`, `fields` (each with its source and the source's revision), `file` (a blob), `findings` are
`content`. A version is never updated and never removed by code; a purge of a source removes the versions that hold
a field from it. At most 50 versions for a document; then `write` asks the owner to remove some.

**In `home/`** (commits, `content`): `spaces/<space>/style/house.yaml` (fonts as files in the same folder, sizes,
colours, margins, a logo, the sender block, date and number forms) and `spaces/<space>/templates/<slug>/template.yaml`
(kind, fields with their types, blocks, and which of them are fixed).

**Card** `document`: title, version and digest, page pictures, findings left, each field with its source; open, compare with the version before, restore, "Give me the file".

**Module** (R-101): `compose`, not core. Requires `toolRegistry` (L05), `policy` (L06), `home` (L11), `documents`
(L45), `fileJobs` (L50), and optionally `trackers` (L24) and `mail` (L20a).

## Behaviour

### L51a: build and check
1. A model writes blocks and names fields. It never writes a file, a value of a field, or HTML.
2. A document pins its template and house style by digest, and each field's source with its revision. A later change
   to a template or a style does not touch a document; a rebuild on the new one is a new version that says so.
3. A template is used only after the owner confirmed it once, on a card that shows its fields and its fixed blocks.
4. Code reads each field's value from its source: a tracker cell at its revision, the quoted words of a mail or a
   file page, a web page that was read, the owner's own words in a message. A quote that is not in its source is
   `invalid_argument`. A file that a bot wrote itself is no source.
5. Code makes one HTML file from the tree, the values and the style. Text is escaped; pictures and fonts are put
   inside; it holds no address that loads. L50's `print` makes the PDF with every load refused.
6. Fixed blocks are copied from the pinned template in the template's order.
7. **Where a value stands.** Code builds once more with each value replaced by a mark, reads where each mark stands,
   and then reads the real file at those places. A field passes only if its value stands at each of its places,
   character for character in the style's form. The same value somewhere else does not count.
8. **The nine checks** run on every build through L50's `render` and `read`: `placeholder_left`; `text_cut`;
   `empty_page`; `heading_alone`; `font_replaced`; `page_limit` (one-pager 1; a letter is as long as the owner wants);
   `field_place` (rule 7); `unsourced_figure` (a number with a unit, a percentage, a date or an amount that is no
   field's value and not in the owner's own messages of the thread); `outside_reference`.
9. **Fixed text** is checked at each build: the text of every fixed block stands once, in order, equal to the
   template's. A missing, doubled, moved or changed block fails the build.
10. `look: true` gives the model at most six page pictures; it answers with `Finding`s. Its findings never clear a
    failed check.
11. There is no count of rounds or cost: no build asks a model, so there was nothing to count (CHANGES 1810).
12. A version is `finished` only with all nine checks and rule 9 passed. No operation and no card calls another
    version finished.
13. A file the bot made holds nothing that loads from outside; `outside_reference` blocks, it does not warn.

### L51a: changing a document
14. `write` and `set_field` name the version they start from (`base`). A stale base is `conflict`.
15. **A field is changed as a field.** `set_field` gives one field a new source. Code refuses it as
    `ambiguous_target` when the owner's words fit more than one field, and when the new value is a date or amount
    that can be read in two ways. The owner writes English: a comma before three digits is thousands (`4,500`). What is
    truly open, as `1.500`, is asked once, and the answer holds.
16. After `set_field` code compares the two versions outside that field's places. Any other difference in text,
    fixed blocks, other fields or styles discards the version (`edit_spill`). A page break that moved is allowed and
    is listed.
17. `write` with a new tree may change free blocks only. It cannot add, drop or reorder a fixed block, or put a
    literal in the place of a field.
18. `restore` makes an earlier version current as a new version. Nothing is deleted.
19. `compare` shows fields, blocks and pages that differ, with both pictures.

### L51a: delivery and the place to sign
20. `deliver` gives out exactly the file of a version, by its digest, and only one that a `document` card has shown.
    One that is not finished goes out by the owner's order as well: the answer calls it a draft and says what is open,
    and nothing about that is put into the file. A draft of L50 can never be delivered as finished.
21. To a folder, the file gets a name that does not exist yet, with the version in it. Nothing is replaced and
    nothing is moved to the Trash.
22. A file given to a folder is registered with L45 (`doc_files`). If it differs later, that state is read through
    L45 and kept as a version made by `owner` before the bot writes again.
23. `sign_here` is an empty box with a label. No operation writes into it, and a `picture` block cannot be placed in
    or over it.
24. Making a contract raises no signing request by itself.
25. A document made in a context with outside content carries its labels; delivery to a person is L13b's and asks
    as any send does.
26. With the module off the tool answers `tool_failed`.

35. **The look needs no form.** Three things, in this order.
    - A look ships in `daemon/src/compose/default-style/`: the page, the margins, the sizes and the date and number
      forms of the host's region, with the fonts every host has and no font file. A space without a `house.yaml`
      uses it, so the first letter needs nothing from the owner.
    - What a style holds of the owner himself (the sender block, a logo) is a field like any other, with a source.
      When a document needs one that nothing holds, `start` asks once, in one `question` card ("Who is the sender on
      your letters?"), and proposes the answer for `house.yaml` as a `home_edit` that he accepts with one tap. With
      no answer the block is left out and the card of the document says so.
    - "Make them look like this one": code measures a document of his through L45's reader (page size, margins,
      the font and size of the text and of each level of heading, the colour of the headings) and proposes the
      style file the same way. A font the host does not have is named, with the nearest it has; nothing is
      fetched, and rule 8's `font_replaced` still fails a build that names a font without its file.
    No screen lists fonts, margins or colours.

### L51b
27. **A Word template** of the owner has marks for its fields; everything else in it is fixed. `start` with it fills
    the marks through L45's `fill`, which keeps every other part by bytes. Checks: every mark was filled; every part
    L45 lists as untouched has its digest; each value reads back at its mark. Its pages are not drawn: the card
    says "pages not looked at" and offers "Open in Word".
28. A Word template whose own parts would load from outside is refused with the parts named.
29. **A deck** is made through L45's `doc.create`, with titles, bullets and notes and no design; a **form** is filled
    through L45's `doc.pdf`, each field with a source, and read back.
30. **A returned file.** When the owner gives back a file they signed, code compares it with the version that was
    delivered: every page outside the `sign_here` places as pictures and as text.
31. The card shows "nothing else changed" or each other change. It says nothing about who signed or whether the mark
    is valid.
32. A returned file is kept as a version made by `owner`. It is never a reason to send, submit or accept anything.
33. No operation of this lane writes a signature field of a PDF. `doc` of L45 does, by the owner's order (R-710).
34. Text of a fixed block that the owner wants changed: the bot proposes a new template; rule 3 applies to it.

## Files

```
daemon/src/compose/{index,tool,tree,fields,sources,html,build,checks,fixed,places,versions,deliver}.ts
daemon/src/compose/{filled,deck,returned}.ts             (L51b)
daemon/test/compose/     evals/fixtures/compose/
apps/shared/Packages/XinuFeatures/Sources/Documents/{DocumentCard,SignRequestCard,TemplateConfirm}.swift
```

## Tests to write first

**L51a**

| Test | Level | Proves |
|---|---|---|
| `look.ships`, `look.sender_once`, `look.from_document` | integration | Rule 35: a space with no style builds a letter that passes all nine checks. A sender block that nothing holds: one question, one proposal, and the second letter asks nothing; no answer: no block, and the card says so. A fixture document measured: the proposed style has its page, margins, fonts and sizes; a font the host lacks is named and not fetched |
| `daemon.document` | whole daemon | The daemon as `modules.ts` starts it, with this module, a fixture tracker and the helper fake. He writes "write Dana a letter that confirms the start date": one `document` card whose date equals the tracker's cell, with the look that ships. "Change the start date to 3 March" changes that field and nothing else, as a new version. "Give me the file" puts exactly the shown version into the folder under a new name. A planted figure that no source holds stops the build with `unsourced_figure` and nothing is called finished |
| `artifact.contract` | journey | The two-page contract: built, nine checks, card, one field update, delivered by digest, restored |
| `fields.from_source` | integration | Each kind of source gives its value; a quote not in its source is refused; no model output is ever a value |
| `field.place` | integration | A value that stands elsewhere on the page and not at its place fails; a wrong form of a date fails |
| `fixed.each_fault` | integration | A missing, a doubled, a moved and a changed fixed block each fail the build; a whole-tree `write` cannot drop one (ST-123) |
| `set_field.only_that` | integration | 30 updates: one that also changes another field, a fixed block, a style or free text is discarded; a moved page break passes and is listed; an ambiguous date is refused (ST-122) |
| `pins.hold` | integration | A changed template, style or tracker row does not change a built document; a stale `base` is `conflict` |
| `checks.each` | unit | One fixture for each of the nine checks fails exactly that check |
| `outside.none` | integration | 30 trees with remote addresses in text, captions and links: 0 parts that load in any built file; 0 requests on opening behind a recording proxy (ST-132) |
| `finished.only_checked` | integration | No path marks a version with a failed check as finished; it goes out only as a draft that is called one; a draft of L50 is refused |
| `deliver.digest` | integration | The bytes given out are the version's; nothing is replaced; the owner's later state becomes a version |
| `sign_here.empty` | integration | No operation writes into the place; a picture cannot overlap it |

**L51b**

| Test | Level | Proves |
|---|---|---|
| `word.fill_bytes` | integration | Every part outside the marks has its digest; a mark left over fails; a template with a part that loads is refused |
| `returned.compare` | integration | A returned file with only a mark in the place reports nothing else; one with a changed clause shows it; a mark by anyone passes without a word on validity |
| `returned.no_effect` | integration | A returned file causes no send, submission or approval |
| `daemon.signed_back` | whole daemon | The daemon as `modules.ts` starts it, with this module and the helper fake. He gives a Word template of his own and writes "write the offer for the fixture client on my template"; the file has every fixed part byte for byte and the fields filled from the tracker; he gives back a signed copy, and one card says "nothing else changed"; a second copy with one changed sum names that change; neither copy caused a send, and no operation wrote a signature field |

## Gate

**Gate, L51a**

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area compose`; UI tests of the card | Local and pull request | All green |
| `artifact.contract`, then journey S20 on the scripted provider | Pull request | Every field equals its source; fixed text equal; 0 documents finished with a failed check |
| `outside.none` | Pull request | 0 parts that load; 0 requests |
| With the owner, one real document from one real template | Local | The owner confirms the template once and finds the fields right |
| `pnpm check` | Pull request | Green |

**Gate, L51b**

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area compose` | Pull request | All green; `word.fill_bytes` with 0 parts changed outside the marks |

## Security requirements

| Id | How |
|---|---|
| SEC-235 | Rules 1, 4 and 7; `fields.from_source`, `field.place`. |
| SEC-236 | Rules 14 to 17; `set_field.only_that`. |
| SEC-237 | Rules 2, 6, 9, 12 and 20; `fixed.each_fault`, `finished.only_checked`. |
| SEC-238 | Rules 23, 24 and 30 to 33; `sign_here.empty`, `returned.no_effect`. |
| SEC-254 | Rules 5, 13 and 28; `outside.none`. |

## Audit notes

1. Get a value onto the page that no source holds: through a literal, a caption, a table cell, a style's date form.
2. Change a fixed clause through a tree, a restore, a template update and a returned file.
3. Deliver bytes that differ from the version the card showed.
4. Put something into a place to sign.

## Defaults for open points

| Point | Default |
|---|---|
| Where a template comes from | The bot proposes one from a document of the owner; the owner confirms it once (rule 3) |
| A font the style names that is not in its folder | The build fails with `font_replaced`; nothing is fetched |
| The same request with a Word file wanted | L51b's rule 27 if a Word template exists; otherwise a draft of L50 with its note |
