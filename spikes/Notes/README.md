# Notes: may the sandboxed Mac app ask Apple's Notes?

Brief: `docs/plan/lanes/W18-plans-to-calls.md`, section 7, and R-640. Result: `docs/plan/spike-results/Notes.md`.

Everything here refuses to start anywhere but on a Mac of GitHub's, which is gone after the job. The notes are made up.
Never start it on a Mac on which somebody has notes: it makes thousands and throws some away.

| File | Does |
|---|---|
| `main.swift` | A small app that asks Notes one thing for each start and says what came, how long it took, or the number of the error |
| `trial.sh` | Builds and signs it with different entitlements, starts it as macOS starts an app, and answers macOS's question at its window. It never writes into the list of permissions |
| `reader.sh`, `reader/main.swift` | Builds the code with which the Mac app reads Notes (`apps/mac-client/Platform/Notes`) into a small signed app, and checks what it says of made-up notes. It ends red when one check fails |
| `parts.sh` | What both share: the certificate, the signed app, and somebody who answers macOS's question |
| `lock.sh` | Locks one note at the window of Notes, as the dictionary has no way to do it |

```
lane-try <name> --mac --run 'bash spikes/Notes/trial.sh "$OUT" 2>&1 | tee "$OUT/notes.txt"'
```

With `short` as the second word it leaves out the ways that fail and the 5,000 notes, and takes about three minutes
instead of fifteen.
