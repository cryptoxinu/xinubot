# E20. Editing a workbook without losing anything

| | |
|---|---|
| Phase | 3, before L45b. It can start as soon as L45a's reader exists |
| Size | S |
| Needs | L45a |
| Unblocks | L45b |
| Branch, code, result | `spike/E20-workbook-edit`, `spikes/E20/`, `docs/plan/spike-results/E20.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Find the code that sets two literal cells in a real workbook and changes nothing it should not, and say so with
numbers. L45 owns the contract (its rules 15 to 18). This spike chooses who fills the `Preserver` seam, and which
library writes a new workbook. If nothing passes, L45b ships no edit of an existing workbook.

## What needs the owner

One workbook of their own, to open the result in Excel and in Numbers and say what they see. Nothing else.

## Questions

| # | Question | Settled by |
|---|---|---|
| Q1 | Does a candidate leave every byte outside the manifest as it was? | `bytes` |
| Q2 | Is any stored value it writes wrong? | `values` |
| Q3 | Does it refuse what it cannot do, whole and before writing? | `refusals` |
| Q4 | Does Excel open the result with no repair prompt, and what does Numbers show? | `apps`, by hand |
| Q5 | What does it cost in memory, time and size inside L45's parser process? | `limits` |
| Q6 | Is it safe to depend on: licence of everything inside, who keeps it up, how often it breaks? | `upkeep` |
| Q7 | Which library writes a new workbook that both apps open? | `create` |

## Candidates, in this order

1. **Formualizer 0.18.** Checked on 2026-12-23 from its registry entry and sources, nothing run: licence `MIT OR
   Apache-2.0`; one maintainer on a personal account, four releases in three weeks and about 1,300 commits in three
   months; WebAssembly and JavaScript only, no install script, no dependency; 15.8 MB unpacked, 15.2 MB of it the
   module. Its preserving path patches spans, keeps untouched parts byte for byte, writes new text inline, and accepts
   literal values only. It requires a complete calculation before saving and then rewrites the stored values of
   dependants; a function it does not know stops the save or is stored as `#NAME?`. Default limits: 64 MB in, 256 MB
   expanded, 100,000 formula cells, and 256 columns unless the workbook profile is chosen. Nothing in its sources
   names `.xlsm`. Not verified: the licences of the crates inside the module.
2. **The smallest literal patch,** ours: the span of each named cell, the stored values of dependants removed, the
   calculation flag set, new text inline. About 300 lines over L45a's reader. No calculation.

A candidate is compared only where the one before it fails.

## Fixtures

Made by a script from invented data, kept for L45b: 12 workbooks with one feature each (a chart, a pivot table, a
macro, conditional formats, validations, comments, names, images, an outside link, slicers, sparklines, custom XML);
one mixed macro workbook of 20 MB; a shared string used by a cell that is not edited; both date systems; a formula
with two branches where the edit changes the branch taken; a function the candidate does not know; a signed package;
a bomb and an oversize file. The two edits: a number in a plain cell and a text in a plain cell.

## Pass list

| Check | Passes when |
|---|---|
| `bytes` | 0 unexplained bytes over all fixtures, compared on unpacked parts by a checker that shares no code with the candidate; the list and order of parts equal |
| `values` | 0 stored values that differ from what Excel stores for the same edit, on every formula the candidate wrote. A removed value counts as right. A `#NAME?` written where Excel has a number fails |
| `refusals` | Each case of L45 rule 15 and the signed package: refused, and the file on disk untouched |
| `apps` | Excel: no repair prompt on any result. Numbers: a matrix of what it shows, recorded, no pass mark |
| `limits` | Peak memory under 512 MB and under 20 seconds on the 20 MB file, measured from outside |
| `upkeep` | Every licence inside is permissive and written down; the version is pinned by digest; the result names what happens if the project stops |
| `undo` | The version before, published again, has the digest of the first file |
| `create` | A new workbook of 3 sheets with typed cells, formats and one named table from each library tried: Excel opens it with no repair prompt, Numbers imports it, and with the network off it asks for nothing outside |

If only the literal patch passes, L45b uses it and leaves stored values of dependants empty. If neither passes, the
result says so and L45b drops rules 15 to 22.

## Stage two, only if stage one passed

Rows appended to a plain table with no chart, pivot table, validation or format that covers its body. The same pass
list. Its result is a line in the report; it changes L45b only through a change request.

## Out of scope

Our own evaluator; any change to L45a's reader; online sheets.
