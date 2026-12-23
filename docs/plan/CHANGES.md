# Change requests

A builder who finds that a brief is wrong, or that an interface, a table, a decision or a security requirement must
change, adds an entry here. Small changes inside one lane go ahead and are reviewed in that lane's audit. Anything
that touches `proto/`, `07-contracts.md`, `03-decisions.md`, `04-security.md` or `08-rulings.md` waits for a ruling.

Everything settled before the build is recorded in `08-rulings.md`, rules R-001 to R-146. The table below starts empty
after it.

| # | Date | Raised by | Lane | What and why | Touches | Ruling | Ruled by |
|---|---|---|---|---|---|---|---|
| 1 | 2026-12-23 | L00 builder | L00 | `ci.yml` and `mac.yml` run on every pull request and on pushes to `main`, not on pushes to other branches, which would run each check twice. `mac.yml` compares a pull request with its base instead of with the push before. With the brief's version an empty commit after a failed Mac job skips that job and turns the required check green. So the gate line "a second push with an empty commit" now reads: a pull request that touches none of the watched paths skips the Xcode jobs. The watched paths also include `tools/`, `.github/` and the workspace files, because the Mac jobs depend on them. | `lanes/L00-scaffold-and-ci.md`, `05-build-plan.md` section 3 | in-lane | L00 audit |
| 2 | 2026-12-23 | L00 builder | L00 | `check:workflows` refuses every `${{ }}` expression inside a `run:` block, not only the event fields, because an input or a variable can carry one of those too. The secret scan also refuses a `.gitleaksignore` file: the scanner obeys one in the tree it scans, whatever its options say. The leak check refuses binary files other than pictures and fonts, because it cannot read them. | `lanes/L00-scaffold-and-ci.md` | in-lane | L00 audit |
