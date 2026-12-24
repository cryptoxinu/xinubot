# E21. Spotlight from the sandboxed Mac app

| | |
|---|---|
| Phase | 2, when L35a exists. Half a day |
| Size | S |
| Needs | L35a |
| Unblocks | L47b |
| Branch, code, result | `spike/E21-spotlight`, `spikes/E21/`, `docs/plan/spike-results/E21.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Say whether the sandboxed Mac app can search a folder the owner chose in the system's panel, by name and by content,
through the public metadata query, with no Full Disk Access. L47b is planned on a yes. On a no, L47b is not built in
Phase 3: finding on the owner's Mac waits for a node's helper (L30), and no task or gate of Phase 3 depends on it.

## Questions

| # | Question | Passes when |
|---|---|---|
| Q1 | Does a query scoped to a folder opened by a security-scoped bookmark return hits by name and by content? | 20 of 20 planted files found, in a home folder and on an external volume |
| Q2 | Does it return anything outside the chosen folder, or from `Library`, with the same query? | 0 hits |
| Q3 | Does the bookmark still work after a restart of the app and of the Mac? | Yes, with no new panel |
| Q4 | What does a file not downloaded from a cloud folder look like, and is it found by name? | Recorded; found by name without a download |
| Q5 | What does one search cost? | Under 1 second of processor time and 30 MB in the app for 200 hits |
| Q6 | What happens when the index of the volume is off? | The query says so in a way code can read |

## Out of scope

Thumbnails, sending a file, the host's own folders (the helper there is not sandboxed).
