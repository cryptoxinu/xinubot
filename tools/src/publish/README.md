# The clean edition

`node tools/src/publish.ts --out <folder> [--commit <id>] [--words <file>]` makes the tree of this repository without
its working plan, in a folder outside the repository. It sends nothing anywhere.

| File | Holds |
|---|---|
| `plan.ts` | What is left out, and which parts of the plan the code reads and where they go |
| `codes.ts`, `phrases.json` | How the codes of the plan leave comments, names of tests and values |
| `people.ts` | The owner as "they" |
| `edits.json` | Sentences that no rule can put well, each by its exact words |
| `pages/` | The pages for readers from outside, word for word. One takes the place of a page of the same path |

Beside the folder stands `<folder>-to-read.md`: codes that are left, and edits whose words have changed since. It has to be
empty. The command fails on a link that leads nowhere, a mention of the plan, a code in a file name and, with `--words`,
a private word.

`check.sh <folder>` then runs every check and test of the repository in the new tree, as its first commit. It belongs on
a runner of GitHub, not on somebody's own computer.
