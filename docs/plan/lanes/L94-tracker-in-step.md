# L94. A tracker in step with a sheet

| | |
|---|---|
| Phase | 3 |
| Size | M |
| Needs | L24, L19b, L45a. Its second gate also L45c. Rule 12 also L45b |
| Unblocks | nothing |
| Branch | `lane/L94-tracker-in-step` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner keeps a list himself, in a workbook or a CSV file in one of his folders, later in an online sheet. He says
once that a tracker should stay in step with it. From then on a change of the sheet shows in the tracker within a
minute of being seen, by code alone, with one Undo for each step. The sheet is his and wins. Nothing is set up, no
column is typed, and no model is asked.

## What is there already

Read on `build/next`. Where the plan and the code differ, the code is the fact.

| Fact | Where | What follows |
|---|---|---|
| Trackers and the readers of files are built, triggers are not | `daemon/src/trackers/`, `daemon/src/documents/`; `daemon/src/scheduler/` fires `cron` and `once` alone | The next section says what this lane can do before L19b |
| `tracker.fill` writes all rows of a file as one change with one Undo, copies every value by code and never replaces a value the owner wrote | L24, rules 41 to 43 (R-511) | A step is a `fill` with a kept map and the three-way rule of this brief in place of rule 42's card |
| A trigger on a file of a chosen folder exists as a kind | L19, "Interfaces" (`{ kind: 'file'; path: { folderId, relPath } }`) | The link is an automation with that trigger and a code step, no prompt and no model. It is free under R-155 only when the folder is his own and nothing leaves; code classes it (R-166) |

## What can be built now, and what waits

Written when L24 was joined.

| Part | What | Needs, beside L24 and L45a | Now? |
|---|---|---|---|
| 1. The step | Rules 3 to 8 and 13: the two tables, the three-way rule, rows and keys, the changed shape, Undo of a step, purge and restore of the link | nothing | yes |
| 2. The link | Rules 1 and 10: `tracker.link` and `tracker.unlink`, "Keep in step" under the answer of a `fill` | a small addition to L24: the notice of a `fill` remembers the file, the table and the map of its columns | yes, with part 1 |
| 3. What starts a step | Rules 2 and 9 | The `file` trigger of L19b, which is not built: `automation.ts` knows its form, and enabling one answers `unsupported` | in one of two ways, below |
| 4. An online sheet | Rule 11 | L45c | built since (CHANGES 1197, R-629) |
| 5. Both ways | Rule 12 | L45b | built since (CHANGES 1295), for a CSV file and a sheet of Google. A workbook in a folder waits for E20's check by hand |

**What starts a step before L19b.** Parts 1 and 2 without a start would be a link that never moves, so they are not
shipped alone. A system job of the engine (`registerSystemJob`, once a minute, as the check of the home folder has it)
can look at the size and the time of change of each linked file and read only a file that differs. It makes no model
request and writes nothing on a still day. When L19b is built, its `file` trigger takes this over and the job goes; the
step, the link and the tables stay as they are. What the job lacks beside the trigger: the link does not stand in the
list of automations, so the line of rule 9 and "Stop following the sheet" are the only places where it is seen.
(CHANGES 1188: it was so, and is over. See "As built".)

**One thing the reader of files has to gain:** `Workbooks.rows` takes the context of a tool in a run. A step has none, so
the reader needs a way in for code that names the folder and the space.

## As built (parts 1 and 2, R-594)

- `tracker.link` takes no `source`: the sheet is the one that the last `fill` of this tracker read. So no path is typed, and
  none can be named that no list came from.
- `sheet_base` has one row for each line and not for each cell, with the line before the last step beside it.
- What starts a step is an automation for each link (CHANGES 1188; R-594, points 9 to 11): the job `follow_sheet` behind the
  source `registered:sheet`, both in `sheet-links/`, made and ended by the port `ownJobs` of the scheduler. An online sheet
  (rule 11) can be told by the same source.
- A file that is being written is read again after 30 seconds, and then left until its next change.
- The history of the tracker's rows is the line of rule 9: a revision of a step says "Your sheet", its file and line, and
  "Undo all" takes the step back.

- **An online sheet (CHANGES 1197, R-629)** is a link with an account and the id of a file in the place of a folder. Its pace,
  who has to be able to open it and the owner's yes to what others may have written are in `sheet-links/online.ts` and
  `review.ts`; the step is the same.

- **Both ways (CHANGES 1295; R-517, point 7).** `sheet-links/out.ts` finds what was changed here alone, `writer.ts` puts it into the
  cells as an edit of L45b or L45c with its own Undo. Migration 0090 keeps the direction and what was tried last.
- **A sheet that the owner shares on purpose (CHANGES 1296; R-629, points 8 to 11).** `cloudFiles.people` names who can open it, the
  owner signs for them (`policy/sheet-items.ts`, `sheet-links/readers.ts`), and `trackers/sheet.ts` writes such rows as from others.
- **What an audit found in both ways (CHANGES 1389, migration 0145).** What goes out is noted before it does (`sent.ts`) and is the
  known word of the sheet once it is there, so a tracker never takes its own write for an edit. Only what is changed after both ways
  begin goes out by itself, none of it while a question about that field is open, and nothing is written over a cell that holds words
  or a formula: one card names those cells, with "Put it there after all" (`marks.ts`, `stays.ts`). A value that the file refuses
  holds up no other. A row that only the owner may take away stays when its line is gone, and one card asks (`gone.ts`). A step that
  fails three times for one reason says so. What code writes for a run names that run (`engine/behind.ts`), so triggers end their
  circle. A stop by the owner is undone by no signature for another tracker, and what was signed goes with its account.

**Owed:**

- **Both ways for a workbook in a folder** (E20's check by hand). Until then the answer of `link` says that it needs a CSV file or a
  sheet of Google. A sheet online also needs an account that may edit, which a tracker never asks for.
- **Both ways for a sheet that others can open.** It stays one way.
- **A link that OneDrive gives to some people alone** counts as open to anybody, since not all of its answers name them.
- **A short sharing between two looks** is noticed at Google alone, by the versions that somebody else wrote (`sheet.let_in_between`).
  An edit that Google puts into one version with a later one of the owner goes unnoticed, and so does whoever only read it. The
  versions of Microsoft have no address to hold against the signed ones. The words that the owner signs say so.
- **What was changed in the seconds between the words "both ways" and the first look** counts as an old difference: it is on the card.
- **The rest of a long list of changes.** The card names twenty rows and counts the others, which the owner finds in the sheet.

## Read first

- `08-rulings.md` R-517, R-511, R-510, R-166, R-155
- `lanes/L24-trackers.md`: "Interfaces" (`fill`, `writeRecord`, `Evidence`), rules 3, 4, 6, 11, 12, 38, 41 to 44
- `lanes/L19-scheduler-and-automations.md`: "Interfaces" (the `file` trigger, `recheck`); `lanes/L45-workbooks-and-documents.md`:
  "Interfaces" of L45a (the reader, a stable id for a line where the file has none), and for the second gate L45c
  (the change source of an online sheet), for rule 12 L45b (the edit of two cells)
- `07-contracts.md` section 13.24

## In scope

- The link between one tracker and one sheet; a step on each change of the sheet; the three-way rule; rows that
  come and go; a sheet that changed shape; Undo of a step; the one line of the tracker's history for each step.
- Second gate: the same for an online sheet of L45c.
- Rule 12: both ways, when he says so and the edit of the file is merged.

## Out of scope

| Do not add | Owner |
|---|---|
| Reading a file; the trigger; the tracker's rows and Undo | L45a; L19b; L24 |
| A formula carried over, a second sheet for one tracker, a tracker for two sheets, a sheet of another person | nobody |
| A model that maps columns at a step, or that judges a conflict | nobody: the map is the one of the first `fill`, and the rule is code |
| A screen for links | nobody: a link is one line of the tracker's note in "What changed" and is ended by saying so |

## Interfaces

```ts
interface SheetLink { id: string; space: string; collection: string;
  source: { folderId: string; relPath: string } | { account: string; fileId: string; name: string };   // the second: online
  columns: Record<string, string>;            // column to field, as the first fill kept it
  keyColumns: string[]; direction: 'sheet_to_tracker' | 'both'; state: 'on' | 'held' | 'ended';
  lastStep?: { at: number; fileDigest: string; undo: string } }
interface StepResult { added: number; changed: number; removed: number; keptHere: number; replacedHere: number;
  undo: string } | { shape: 'column_gone' | 'key_changed' | 'too_many_gone'; detail: string }
function step(t: Tx, link: SheetLink, rows: SheetRow[]): StepResult;      // pure for a database state and a file
```

- **Tables:** `sheet_links` (the link) and `sheet_base` (link, key, field, the value at the last step), content,
  registered with L12's `Purger` by tracker and by file.
- **Tool:** `tracker.link` (`collection`, `source`), `tracker.unlink` (`collection`): internal writes, free when the
  file lies in a folder the owner chose and the tracker is one the bot may write. No other operation.
- **Automation:** one for each link, `provenance: system`, the source `registered:sheet` (R-594, point 9), a code step, class
  "a job that ships" (R-166). Its sentence is written by code: "Pipeline follows its sheet", when pipeline.csv changes.
- **Module** `sheet-links`, not core; requires the ports of L24, L19b and L45a. Off, links are held and say so.

## Behaviour

| Rule | |
|---|---|
| 1 | **Said once.** "Keep the pipeline in step with this sheet", in his own words, or "Keep in step" under the answer of a `fill`, makes the link from that `fill`'s file and columns. The answer is one line with Undo: "Pipeline now follows pipeline.xlsx. The sheet wins." A file outside a chosen folder is copied nowhere: the line asks him to put it in a folder he gave, and makes no link. |
| 2 | **A step is code.** When the trigger fires, code reads the file through L45a, takes the mapped columns, and calls `step`. No model request is made, at the first step or at any later one. A file that is open in an app and half written is read again once after 30 seconds, then left until its next change. |
| 3 | **Three-way, for each cell.** With `base` the value at the last step: sheet changed and tracker not, the sheet's value is written. Tracker changed and sheet not, the tracker keeps its value. Both changed to different values, the sheet's value is written, the tracker's goes to the history, and the step counts it in `replacedHere`. Both changed to the same value, nothing is written. A field with no column is never touched. |
| 4 | **Whose value.** A value written by a step has origin `owner`, the evidence kind `file` with the file's digest and the line, and the labels of the file. Rule 12 of L24 does not make a proposal here: the sheet is the owner's own list, and he asked for this. A protected field with a column is written; one without is not. |
| 5 | **Rows.** A line with a new key is a new row. A line that is gone removes its row only when every revision of that row came from this link; a row that anything else wrote stays and is counted in `keptHere`. A row removed in the tracker and still in the sheet comes back at the next change of that line, not before. |
| 6 | **Keys.** The key columns are those of the tracker's `key`. Two lines with one key: the step writes nothing and answers `shape: 'key_changed'`. A key edited in the sheet is a line gone and a line new, as rule 5 says. |
| 7 | **A sheet that changed shape writes nothing.** A mapped column is gone or renamed, a key column is empty in more than a tenth of the lines, or more than a fifth of the link's rows would be removed: no row changes, the link is `held`, and one card says which, with "Use the sheet as it is now" (a new first `fill` with its own Undo) and "Stop following". |
| 8 | **One Undo for a step.** Undo restores every row and `sheet_base` to before the step and sets the link to `held` for that digest of the file, so the same file is not applied again. The next change of the file steps as usual. |
| 9 | **Quiet.** A step speaks only when it replaced a value he changed here ("3 of your changes in Pipeline were replaced by the sheet. Undo") or was refused by rule 7. Otherwise it is one line of the tracker's history: when, the counts, Undo. Nothing is offered to `Attention` above a row. |
| 10 | **Ended by saying so.** "Stop following the sheet" ends the link; the rows stay as they are. A file deleted or moved out of the folder holds the link and says so once. |
| 11 | **An online sheet** (second gate) is the same link with an account and a file there. One request for its facts every five minutes, a step reads it through L45c after a change alone, and rules 2 to 10 hold but for what R-629 says: only a sheet that nobody else can open is followed, or nobody but the people whom the owner has signed for, and a held link goes on by "Go on". A sheet the connection can no longer read holds the link. |
| 12 | **Both ways, only when he says it.** "Both ways" sets `direction: 'both'`. Then a value changed in the tracker and not in the sheet is written into its cell: through L45b's edit for a file, through L45c's for an online sheet, as one edit with that lane's own Undo and under that lane's rules for a write. A conflict is still the sheet's. Never written: a new or removed row, a name, a cell with a formula, a time of day, and what came from outside. A cell that holds words which are no value of its field, and what was different before both ways began, are written only by a tap of the owner. For a workbook in a folder the words are answered with what is needed instead, and nothing is set. |
| 13 | **Failures.** A crash leaves a step whole or not begun: rows, `sheet_base` and the link's `lastStep` are one transaction. A file the reader refuses (too large, a format it does not read, a password) holds the link with the reader's own sentence. |

## Files

```
daemon/src/sheet-links/{link,step,base,shape,undo,module}.ts   daemon/src/tools/tracker/link.ts
daemon/test/sheet-links/   evals/fixtures/sheet-links/ (invented workbooks and CSV files, each with its later versions)
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `step.said_once` | integration | Rule 1: his sentence and the tap each make one link from the last `fill`; the same words pasted or in a bot's message make none; a file outside a chosen folder makes none and is copied nowhere |
| `step.no_model` | integration | Rule 2: a first step and 50 later ones with no provider set: 0 requests; a half-written file is read once more and then left |
| `step.three_way` | unit, property | Rule 3 over every case of base, sheet and tracker for a cell, and 1,000 random histories: the result is the table's, a field with no column never changes, and a step applied twice equals once |
| `step.whose_value` | integration | Rule 4: origin `owner`, the file and line as evidence; no proposal card; a protected field with a column is written |
| `step.rows`, `step.keys` | integration | Rules 5 and 6: a new line, a line gone whose row came from the sheet, one that a bot later changed, a row removed here; two lines with one key write nothing |
| `step.shape` | integration | Rule 7: a renamed column, an emptied key column and a file cut to half its lines each change no row, hold the link and raise one card; "Use the sheet as it is now" is one new fill with its Undo |
| `step.undo` | integration | Rule 8: Undo after three steps restores rows and base of the third only, the same file is not applied again, the next change is |
| `step.quiet`, `step.ended` | integration | Rule 9: 20 steps that replace nothing raise no card and no notice; one that replaces 3 says so once. Rule 10: the words end it and the rows stay; a deleted file holds it and says so once |
| `step.online`, `daemon.sheet_online` | integration, the fake of L45c; the whole daemon | Rule 11 and R-629: the same cases over an online sheet; the pace; each way in which somebody else can open it; the yes to what they may have written; a connection that lost its right holds the link |
| `both.words`, `both.no`, `both.begin`, `both.asked`, `both.their_words`, `sheet.gone`, `sheet.failed`, `sheet.stopped`, `sheet.account_gone`, `restore.sheet_readers`, `daemon.both_ways_again`, `daemon.both_ways_words`, `daemon.both_ways_killed_edits`, `daemon.both_ways_killed_online`, `daemon.both_ways_purged`, `daemon.sheet_shared_later`, `daemon.sheet_loop` | integration; the whole daemon | CHANGES 1389: each edit of the owner follows the last one, also after a kill at each point; what stays is named once; no line holds up a step; the edits go with their rows; the circle of two automations ends |
| `sheet.let_in_between`, `sheet.versions_unanswered`, `sheet.purged`, `named.writers` | unit, integration | CHANGES 1388: what somebody wrote who was let in and out between two looks waits for a yes; without an answer nothing is taken; what was signed goes with the last tracker of its sheet |
| `both.value`, `both.said`, `both.cells`, `both.outside`, `daemon.both_ways`, `daemon.both_ways_killed`, `daemon.both_ways_online` | integration; the whole daemon | Rule 12: a value changed here lands in its cell and nowhere else, with that lane's Undo; what came from outside does not; for a workbook in a folder the words set nothing |
| `named.google`, `named.microsoft`, `named.signed`, `daemon.sheet_shared` | unit; the whole daemon | R-629, points 8 to 11: who can open it by address; nothing is read before the signature; a word of the owner is not replaced without their tap; one more reader ends it |
| `step.crash` | integration | Rule 13: a kill at each write leaves the step whole or not begun; a password-protected file holds the link with the reader's sentence |
| `daemon.sheet_link` | integration, the whole daemon | Through a running daemon with a paired device on the fakes: a sheet of 40 lines is filled, "keep it in step" is said, three lines are changed in the file, the tracker shows them, Undo takes them back, and the meter shows 0 requests after the first turn |

## Gate

| Command or check | Passes when |
|---|---|
| `pnpm test:area sheet-links`, `pnpm check` | All green |
| First gate (a file) | `step.three_way` in full; 0 model requests in `step.no_model`; `daemon.sheet_link`; `idle.still_day` still at 0 with ten links on |
| Second gate (an online sheet), after L45c | `step.online`, `daemon.sheet_online`; no read without a change |
| Rule 12 | `both.cells`, `daemon.both_ways`, `daemon.both_ways_killed`, `daemon.both_ways_online`; no cell changed that the step did not name |

## Security requirements

| Id | How |
|---|---|
| SEC-020, SEC-027 | `link` and `unlink` pass the policy engine; a step writes only through `writeRecord` and reads only a file of a chosen folder |
| SEC-024, SEC-025 | Rows carry the file's labels (rule 4) |
| SEC-101 | `sheet_links` and `sheet_base` are purged with their tracker and with their file |
| SEC-114 | No model sees the file after the first `fill`; no request leaves for a step |

## Audit notes

1. Make a step write a value that the file does not hold, or touch a field that has no column.
2. Empty a tracker through the sheet: delete lines, rename the key column, swap the file for another.
3. Look for a model request in a step, and for a request to an online sheet that no change caused.
4. Undo a step, then look for the same file being applied again.

## What only the owner can give

| What | When | Without it |
|---|---|---|
| The sheet, in a folder he gave the bots, and one sentence | Whenever he wants it | No link; `fill` still takes a list once |
| "Both ways", if he wants it | Whenever he says it | The sheet fills the tracker and nothing is written into it |
| His signature for the people of a sheet that he shares | When a tracker is to follow one | It is not followed; `fill` still takes its list once |

## Defaults for open points

| Point | Default |
|---|---|
| How soon a change is seen | At once where the system tells of it, five seconds after the last write; else within five minutes |
| A file with several sheets | The sheet of the first `fill` |
| The share of rows that may go in one step | A fifth, and never more than 200 |
