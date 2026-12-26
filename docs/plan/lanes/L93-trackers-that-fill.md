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
| The rows of L24 are built | `daemon/src/trackers/` | This lane writes rows only through its `writeRecord` |
| A first part of this lane is built (CHANGES 1195): the templates `pipeline` and `company-metrics`, `MetricClaims` with its check at drafting, at an edit and at dispatch, `quote` in `query`, and `last_contact` from confirmed sends | `recipes/trackers/`, `daemon/src/trackers/{claims,times,contact}.ts`, `daemon/src/voices/figures.ts` | What is left is listed below |
| L13b, L19b, L20b and L21 are not built | `PROGRESS.md` | `onSent`, the triggers, the mail source and `People` are taken from their "Interfaces" |

## What is left after CHANGES 1195

1. `Extractor`, `SourceItem` and the extractors: pipeline rows from Work mail and ended meetings, the card that says what
   an investor asks for, figures as draft rows from outside.
2. The template `trips`, its booking mails, its card, the domains and the car reminders (rules 21 to 28).
3. `last_contact` from a mail, an ended meeting and "I sent it" (rule 20). Today only a send counts that the service, a
   look-up or the owner's "It went" has confirmed.
4. Joining a contact to a person by L21's `onJoined`. Today `contact` is a text: the address or the phone number in it counts, or the one
   known person of the space with that name. Two of one name are nobody.
5. Rule 32: the card on which a figure is approved, in both apps. Until then the owner approves it in the list of rows.
6. A `question` card when a bot needs a figure that has no approved row. Today the draft says that it is open.
7. A newer mail that makes an approved figure old (`metrics.approved`, "stale with a newer mail").
8. A time such as "last month" beside a figure counts as open; only days, months, quarters, halves and years are read.
9. The automations of `recipes/automations/`, `journey.S3`, `journey.S4`, K24, K29, K30, `daemon.trackers_fill`,
   `security/corpus/booking/` and the gates `cost.day` and idle hour.
10. The meeting of Tuesday in `journey.S1`: it needs the calendar of L21, and S1 is not whole before that.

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
