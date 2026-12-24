# L93. Trackers that fill themselves

| | |
|---|---|
| Phase | 3 |
| Size | M |
| Needs | L24, L13b, L19b, L20b, L21 |
| Unblocks | L91b, L25b |
| Branch | `lane/L93-trackers-that-fill` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Three trackers keep themselves current: an investor pipeline from Work mail and ended meetings, which says when an
investor asks for something; trips from booking mail, with reminders for the rental car; and the company's figures,
which a bot quotes only when the owner approved them. The owner sets none of it up and fills in nothing.

## One design, two lanes

The design of trackers is one text, `lanes/L24-trackers.md`, so that a rule for a trip stands beside the rule for the
row it writes. R-508 cut the building in two: L24 builds the rows, and this lane builds what fills them. This file
names this lane's share; the rules themselves are read there, by their numbers, and are not repeated here.

| Of the brief of L24 | This lane's share |
|---|---|
| "Read first" | All of it, and R-508 |
| "Interfaces" | `Extractor`, `SourceItem`, `Claim`, `MetricClaims`; the templates `pipeline`, `trips` and `company-metrics`; "Registered with L19"; the card `trip` |
| Behaviour rules | 13 to 28, 31 and 32 |
| Files | `daemon/src/trackers/{extract,contact,claims,domains,trips,reminders}.ts`, `daemon/src/trackers/extractors/`, `recipes/automations/`, the three template files under `recipes/trackers/`, the approval of a figure in `apps/shared/Packages/XinuFeatures/Sources/Trackers/`, `evals/test/{journey-s3,journey-s4}/`, `security/corpus/booking/` |
| Tests | `metrics.*`, `contact.*`, `pipeline.*`, `extract.*`, `trips.*`, `reminders.*`, `journey.S3`, `journey.S4`, K24, K29 and K30 |
| Gate | Every row but those the brief of L24 gives to L24 |
| Security requirements, audit notes, defaults | Those that name rules 13 to 28, 31 and 32 |

## What is there already

| Fact | Where | What follows |
|---|---|---|
| Nothing of trackers is built | `daemon/src/` | This lane opens when L24 is merged, and writes rows only through its `writeRecord` |
| L13b, L19b, L20b and L21 are not built | `PROGRESS.md` | `onSent`, the triggers, the mail source and `People` are taken from their "Interfaces" |

## Out of scope

Everything the brief of L24 lists, and the share of L24: tables, the tool, routes, Undo, rights, evidence,
proposals, the owner's answers, a row from his own sentence, a private tracker, a template taken when it fits, and
rows from a file.

## Tests to write first

The tests named above, as the brief of L24 describes them, and one through the whole daemon:

| Test | Level | Proves |
|---|---|---|
| `daemon.trackers_fill` | integration, the whole daemon | Through a running daemon on the fakes: a booking mail becomes a trip with its card; a mail from an investor becomes a row and one card that says what is asked; a draft with a figure that is not approved is not sent |

## Gate

The rows of the gate of L24 that are this lane's, among them `journey-s3`, `journey-s4`, `journey-s1`, `cost.day`
and the idle hour with all automations on.

## What only the owner can give

| What | When | Without it |
|---|---|---|
| The list of investors he keeps today, as any sheet or pasted list | When he wants the pipeline; at the latest at the live gate | The pipeline starts empty and grows from mail and meetings. The list is taken by `tracker.fill` of L24 |
| One real booking mail in his own account | The live gate | The gate stays on invented mail |
| His approval of each company figure a bot may quote | When a bot first wants to quote one | The bot sends a question card and quotes none |
