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
| The pipeline fills itself (CHANGES 1227, R-635): the step that reads an item, its gate, `last_contact` from mails, meetings and people linked later, the card that asks, the list on Friday, `journey.S3` | `daemon/src/trackers/{items,extract,reading,participant,pipeline-rows,contact-times,friday}.ts`, `daemon/src/trackers/extractors/`, `daemon/src/tools/tracker/extract.ts` | Whatever else reads mails takes the same step: an `Extractor`, a gate, and rows through `RecordStore` |
| Trips fill themselves (CHANGES 1228, R-636): booking mails, their card and its gaps, the domains, the draft to a rental desk, the reminders, "Deadlines" of the morning card, `journey.S4` and `security/corpus/booking/` | `daemon/src/trackers/{booking-gate,listed,trip-rows,segments,gaps,trip-card,domains,rental,desks,deadlines,reminders}.ts`, `daemon/src/trackers/extractors/booking.ts`, `daemon/src/memory/days-said.ts` | `days-said.ts` reads days in several languages, and the pipeline could take it for its due days |
| A booking that stands only in a file of its mail (CHANGES 1294): a PDF, a text, a page or a picture, read by code, whose words go to the same question and the same check as the mail | `daemon/src/connectors/shared/booking-files.ts`, `daemon/src/trackers/enclosed.ts`, `daemon.trips_in_a_file`, `trips.pictures` | |
| Rows that fit, at set times (CHANGES 1294): the job `tracker.list`, a query and a table with no model, and no word when no row fits | `daemon/src/trackers/list-job.ts` | |
| A change in a tracker starts work (CHANGES 1293): one firing for a whole change, however many rows it has | `daemon/src/trackers/trigger.ts`, `daemon.tracker_trigger` | |
| "Last month" beside a figure and the `question` card for a figure that has no approved row | `metrics.relative`, `metrics.question` | |
| What an audit found in bookings (CHANGES 1389): the zone of a time is held against its place, a cancellation counts by the mail's own words or the title or status of a file, two legs without a number are two rows, and every file that was not read is named | `daemon/src/trackers/{towns,called-off,enclosed,segments,trip-rows}.ts`; `trips.clock`, `trips.off`, `trips.asked`, `trips.legs`, `trips.unread`, `trips.many_files` | A place that the table of towns does not have is asked about when the mail does not speak for its zone. The model is told how many files were not read, and the card their names |
| A booking in a calendar file, a pass or a Word file, and one town in two languages (CHANGES 1388) | `daemon/src/documents/pass.ts`, `daemon/src/trackers/{enclosed,told-times,places,towns,segments,gaps}.ts`; `trips.calendar_file`, `trips.told_times`, `trips.pass`, `daemon.trips_in_packed_files`, `trips.languages`, `trips.maybe` | A time that a file tells with a zone is turned to the clock of its place. Two towns that only may be one stay two trips, with one line on the card |
| What trackers cost (CHANGES 1388) | `evals/test/cost/trackers.test.ts`, `evals/test/idle/trackers.test.ts` | `cost.day.trackers` and `idle.tracker_calls` are gates |
| K24, K29 and K30 | `evals/src/tasks/{overdue,answers,arrives,arrival}.ts` | Proven on the scripted model; a run with a real one is the owner's |

## What is left after CHANGES 1228

1. A town that the table does not have, written in two languages without a code: two trips and one line.
2. "Draft a reply" on the card of rule 19: it needs `startReplyDraft` of L13b.
3. `last_contact` from "I sent it": nothing writes such a handover yet (L13b).
4. Figures from a mail as draft rows from outside, and a newer mail that makes an approved figure old (`metrics.approved`,
   "stale with a newer mail").
5. Rule 32: the card on which a figure is approved, in both apps. Until then the owner approves it in the list of rows.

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
