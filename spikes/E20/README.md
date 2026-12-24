# E20. Editing a workbook without losing anything

The result and the decision: `docs/plan/spike-results/E20.md`. This folder is the harness that produced the figures.

| File | What it is |
|---|---|
| `fixtures.ts` | Makes every fixture from invented data, and states by hand what each edit derives. L45b takes it over |
| `patch.ts`, `zip.ts` | Candidate 2, the literal patch, with its own zip reader. The start of L45b's `Preserver` |
| `formualizer.ts` | Candidate 1, behind the same call |
| `check.py` | The independent checker, in another language, with the standard library only |
| `faults.py` | Plants 17 faults and asks whether the checker sees them |
| `run.ts` | Runs the pass list: one process an edit, measured from outside |
| `corpus.py`, `corpus.ts` | The same candidates on 59 workbooks of Apache POI's test data, most of them saved by Excel |
| `dependants.ts` | Asks the library which cells an edit changes, and whether the patch lists each |
| `create.ts`, `create.py` | A new workbook from each library, read back |
| `schema.py` | Parts against the published schema, with `xmllint` |
| `results/` | The raw figures |

## Run it again

The packages under test never enter the workspace. Set `E20_WORK` to an empty folder outside the repository and
`E20_PACKAGES` to another, and use the Node version of `.node-version`.

```
cd "$E20_PACKAGES" && npm init -y && npm install --ignore-scripts --save-exact formualizer@0.18.0 wasm-xlsxwriter@0.13.3 hucre@1.4.0
cd spikes/E20
node fixtures.ts "$E20_WORK/fixtures"                     # 170 MB of files, with the oversize one
node run.ts patch; node run.ts formualizer; node run.ts partial
```

`E20_ONLY=big` runs the 20 MB files alone and `E20_ONLY=small` the others. `E20_KEEP=1` keeps the edited files in
`$E20_WORK/out`, which is what a person needs for the check in Excel and Numbers.

The corpus: put the files that `results/corpus.json` names, at the commit it names, into `$E20_WORK/corpus/f`, then
`python3 -I corpus.py pick "$E20_WORK/corpus/f" "$E20_WORK/corpus-plan.json"`, `node corpus.ts`,
`python3 -I corpus.py judge "$E20_WORK"`, and `node dependants.ts`. The files are Apache-2.0; none is copied here.
