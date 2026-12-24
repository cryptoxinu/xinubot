# E15: the vault's keys and its reader

The result is `docs/plan/spike-results/E15.md`; the owner's sitting is `OWNER-STEPS.md`. Made-up values only.

| Part | Does | Question |
|---|---|---|
| `kit/`, `VaultKit` | The wrap of R-314 with CryptoKit, the host key, the parser for test papers. `swift test` | |
| `kit/`, `keys` | `make`, `run`, `again`, `keychain` from a shell. The key's sealed form is a file; no keychain is written unless asked | Q1, Q3 |
| `kit/`, `reader` | macOS's on-device model: is it there, and its answers to `asks.jsonl` | Q4 |
| `sets.ts` | Writes `asks.jsonl` from the three sets; works out every figure from the answers. `node --test sets.test.ts` | Q4, Q5 |
| `local.ts` | The same questions to a small model through `llama-server` | Q5 |
| `environment.py` | Counts whose environment this account can read. Prints no name and no value | Q8 |
| `app/` | One app for iPhone and Mac with one screen for each question. `xcodegen generate` | Q1, Q2, Q3, Q4, Q6, Q7, Q9 |

    node sets.ts asks > asks.jsonl
    swift build -c release --package-path kit
    kit/.build/release/reader < asks.jsonl > answers.jsonl
    DETAIL=1 node sets.ts score answers.jsonl

The app takes `--screen q1` to open one screen, `--auto` to press its buttons that need nobody, and `--print` to write
the results to standard output.
