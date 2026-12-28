# L91. What the bots do unasked, and when they speak

| | |
|---|---|
| Phase | L91a: 2. L91b, L91c and L91d: 3 |
| Size | L91a: M. L91b: L. L91c: M. L91d: M |
| Needs | L91a: L09b, L12, L19a. L91b: L91a, L13b, L19b, L20b, L21, L23, L93. L91c: L24, L48b, L91a. L91d: L91b |
| Unblocks | L91a: L91b, L91c, L25a (Today's screen). L91b and L91c: the gate "Daily". L91d: nothing |
| Branch | `lane/L91a-reminders-and-attention`, `lane/L91b-finds`, `lane/L91c-capture`, `lane/L91d-finds-in-other-languages` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner uses this every day without setting anything. A reminder said in any words is made at once, sounds on
time also while the host is down, and ends by itself when the thing is done. Code notices what he would want to
know (a promise he made, a person who waits, a bill, a renewal, a parcel, a birthday, a paper that runs out, a
clash in the calendar), prepares what one tap takes back, and says why. One function decides for all bots when
anything unasked speaks, inside a budget, and what it held back can be read. A day on which nothing
happens stays silent and free; for new mail, one request of the cheap model a look says which of the things that code
found are there (R-666, points 7 and 8).

## Slices

Each slice is built, gated, audited and merged alone.

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L91a, reminders and attention | 2 | L09b, L12, L19a | 1 to 24, 61 to 68 | "Files", first list | First test table | "Gate, L91a" |
| L91b, finds | 3 | L91a, L13b, L19b, L20b, L21, L23, L93 | 25 to 52 | "Files", second list | Second test table | "Gate, L91b" |
| L91c, capture | 3 | L24, L48b, L91a | 53 to 60, 69, 70 | "Files", third list | Third test table | "Gate, L91c" |
| L91d, messages that are not in English | 3 | L91b | 71 to 78 | "Files", fourth list | The `lang.*` tests | "Gate, L91d" |

Until L91b is merged a reminder that waits for a person, an event, the weather or a condition answers
`unsupported` with the kind `not_built`, and `GET /finds` is empty.

## What is there already, for L91b and L91c

Read on `build/next` at `8cb0fa9e`. Where the plan and the code differ, the code is the fact.

| Fact | Where | What follows |
|---|---|---|
| What code answers before a model is one registry with an order; each answer has 200 ms, and what a handler throws counts as `pass` | `daemon/src/runtime/turn-handlers.ts` (`registerTurnHandler(name, order, handler)`, `FirstMessage`, `HandlerAnswer`) | The orders are R-509's: tasks 5 and the model's switch 10 are built; reminders take 20 (rule 21) and capture 30 (rule 55). A handler reads through `ctx.read` and writes only in `handled` |
| A handler sees only the words the owner typed or spoke himself | the same file (`FirstMessage.words`) | SEC-412's test for the whole message is made on these words; pasted and quoted ranges never reach a pattern |
| No finder, find, `Attention` or tracker is built | `daemon/src/` | L91b and L91c start from the contracts; L91c writes rows only through L24's `writeRecord` with `said` (its rule 38) |
| L12 is in work: the pass after a turn, its sinks for the owner's words and the lines of what the bots know | its branch (`onOwnerWords`, `onTeaching`, `registerKnownLines`) | Rule 27's `Finders.offer` from the pass and rule 11's lines register there once it is merged |
| The reviewed file of fixed addresses is built | L16 (`CHANGES.md`, entry 318) | The forecast row of rule 44 is a row of that file, added by this lane with a review |

## Read first

Only these. Do not load the rest of the plan.

- For L91b and L91c: `08-rulings.md` R-509 and R-510 (section 30), and rules 38 to 40 and 44 of L24
- For L91d: `08-rulings.md` R-516, with R-436, R-443, R-166, R-167 and R-114

- `08-rulings.md` section 28 (R-430 to R-459), all of it; R-120, R-122, R-155, R-156 (points 6 and 8), R-164,
  R-165 to R-168, R-178, R-275; for L91b also R-158, R-180, R-183 and R-316
- `CHANGES.md`, entry 310 (the seven days) and entry 318 (what earlier lanes hold for this one)
- `07-contracts.md` section 13.21; section 13.2; section 5 rows `digest`, `notice`, `reminder`; section 11 rows
  for quiet hours, the daily cap and the group window
- `06-verification.md` section 4.30; 4.8; 4.16 (the two quiet days); 4.13 (the price list and the normal day)
- `04-security.md` section 3.30 and the tests ST-280 to ST-293
- `02-architecture.md` section 11
- "Interfaces" of L19 (`Attention`, `Reminder`, `HeldFirings`, `ReminderChecks`, `Brief.compose`,
  `registerTriggerSource`), of L09 (the seam for notices, the category table, background work, `PushGate`), of
  L12 (`registerKnownLines`, `Purger`, the predicate for a place, the pass of rule 6), of L05 (`TurnHandlers`),
  of L16 (`origins.json`). For L91b: of L20 (the message source), L21 (`list`, `free_busy`, `Effects`, `People`),
  L23 (the text source), L24 (`trips.changed`, `record.changed`), L13 (`draft_message`, `onSent`). For L91c: of
  L24 (`define`, `upsert`, the schema file) and L48 (the picture's note)

## In scope

- **L91a.** `Attention.offer` in full, with its log, its counts, bundles, learned hours, "Less like this" and
  "What did you hold back?". The grammar, in the daemon and in the shared packages. The typed form of a
  reminder with `at`, a rule with exceptions, a place, `nag`, snooze by words, and `doneWhen` for a tracker row.
  The list a device holds, on iPhone and Mac. `GET /today`, the morning card as Today, the evening and the week
  look. The handler that answers a reminder, a snooze and "what did you hold back" with no model request.
- **L91b.** `finds`, the finders of R-432, the close tests, the card `find`, runs of kind `prepare`, the first
  look, the members `person`, `event`, `weather` and `by ... unless` of a reminder, `doneWhen` for a message and
  a find, the lists of Apple's Reminders through the owner's devices, the calendar checks with `maps.eta`, the
  meeting sheet, holds and offered times, the `change` card.
- **L91c.** Capture by a sentence and by a picture, the patterns, correction, the weekly lines, the end of a
  tracker.

## Out of scope

| Do not add | Owner |
|---|---|
| A timer that looks for work; a model request that asks whether there is anything to do, to notice, or to say, beyond the one of R-666, point 7, on things that code has found in new mail | nobody (D24, R-436) |
| A model that ranks, picks a moment or a channel | nobody (R-437) |
| A send, a post, an answer to an invitation, a payment, a booking, a cancellation at a service, a fetch of a link from a message | nobody; the bot prepares and the owner taps (R-434, R-158) |
| The scheduler, occurrences, the `reminder` job and card, catch-up | L19a |
| The push sender, the notification extension, the outbox | L09b, L09a |
| The mail, calendar, text and tracker sources; extraction of bookings; trip reminders | L20b, L21, L23, L24 |
| Drafts, voices, the dispatcher | L13 |
| Today's full screen and its place in the apps' navigation | L25a, L35b, on the data of this lane |
| Tasks he teaches, and the offer to turn repeated work into one | the design of section 26 |
| Screens a bot composes | L90 (section 27 of the rulings). Today is composed by no bot: its card and screen are drawn by the kit's parts from `GET /today` alone, and the ten needs of `07-contracts.md`, section 13.21, hold there (R-420: counts and no text on a locked device, in a widget and in a notice) |
| A watch app (waits, R-589); widgets (L25c); real alarms (L25d, R-641), health numbers (L25e, R-642) and the phone's place for one question (L25f, R-589) | not this lane |
| The phone's place in the background | not built (R-459's table) |

## Interfaces

The names are those of `07-contracts.md`, section 13.21. A change here is a change request.

```ts
// L91a
interface AttentionItem { id: string; bot: string; space: string; kind: string; stage?: 'found' | 'soon' | 'due';
  class?: string; subject: string; clock?: number; lead?: number; asked: boolean; private?: boolean }
type Channel = 'row' | 'card' | 'notify' | 'urgent';
type HeldReason = 'quiet_hours' | 'in_a_meeting' | 'in_the_air' | 'budget' | 'bundled' | 'learned_less'
  | 'you_said_less' | 'first_days' | 'already_told' | 'after_restore' | 'not_read';   // not_read: L91d, rule 75
interface Decision { channel: Channel; at?: number; reason?: HeldReason }
interface Attention { offer(t: Tx, item: AttentionItem): Decision;          // the only caller of L09b's PushGate
  acted(t: Tx, itemId: string, act: 'opened' | 'acted' | 'dismissed' | 'not_right'): void;
  less(t: Tx, itemId: string, word: 'less' | 'never' | 'more'): void;
  held(space: string | 'all', days: number): HeldRow[] }                   // ids, kinds, times, reasons; no text
type When = { at: LocalTime } | { every: string; except?: (string | 'holidays')[] }        // a recurrence text
  | { place: string; on: 'arrive' | 'leave' } | { person: string; on: 'message_from' | 'message_to' }
  | { event: Ref; offset: number } | { weather: { place: string; what: WeatherWhat; value?: number; window: Window } }
  | { by: LocalTime; unless: Condition };
type Condition = { find_closed: string } | { message_from: string } | { message_to: string }
  | { row: { space: string; tracker: string; key: string; field: string; op: 'is' | 'above' | 'below'; value: string | number } }
  | { event: Ref; state: 'exists' | 'over' } | { file: { folderId: string; name: string } };
interface ReminderForm { text: string; when: When; unless?: Condition; doneWhen?: Condition;
  nag?: { everyMinutes: number; mostADay: number; until: number }; last?: number; tz: string }
interface Grammar { read(text: string, now: number, zone: string, parts: DayParts):          // English tables (R-497)
  { form: ReminderForm; bare?: BareHour } | { snooze: When } | { held: true }
  | { change: ReminderChange; ref: ReminderRef; bare?: BareHour } | { parts: Partial<DayParts> } | null }   // null: a word was left over
// R-494: the hours of his day, a row of owner_state (`dayparts`); R-495: the hours he means by the other half
interface DayParts { times: Record<DayPart, string>; dayAlone: { work?: string; personal?: string }; otherHalf: number[];
  counts: JsonObject }                       // DayPart: morning, noon, after_lunch, afternoon, end_of_day, evening, tonight, night
interface BareHour { hour: number; minute: number; took: 'am' | 'pm'; why: 'table' | 'word' | 'habit' | 'replaced' }
type ReminderRef = { card: string } | { last: true } | { words: string[] } | { at: string };          // R-496, point 1
type ReminderChange = { when: When } | { shiftMinutes: number } | { skip: { from: string; to: string } }
  | { rule: string; except?: string[] } | { pause: { until?: string } } | { resume: true }
  | { end: 'occurrence' | 'all' } | { done: true };
// What a model states for a sentence code did not read (R-497, point 2). Code decides the half and checks it.
interface SaidTime { hour?: number; minute?: number; bare: boolean; part?: DayPart; day?: string; words: string }
interface TodayRow { id: string; kind: string; title: string; why?: string; at?: number; private?: boolean;
  actions: Action[]; more: Action[] }                                       // at most 2 actions
interface Today { asOf: number; quiet: boolean; next?: TodayRow; parts: { name: string; space?: string; rows: TodayRow[] }[] }
function registerTodayPart(name: string, order: number, fn: (space: string, now: number) => TodayRow[]): void;
// L91b
interface Candidate { kind: FindKind; space: string; subject: string; evidence: EvidenceRef[]; quote?: string;
  clock?: number; fields: JsonObject; labels: Labels }
interface Finders { offer(t: Tx, c: Candidate): 'made' | 'same' | 'refused' }    // one subject, one find
function registerFinder(name: string, on: SourceName, fn: (change: SourceChange) => Candidate[]): void;  // no request inside
function registerCloseTest(kind: FindKind, fn: (find: Find, change: SourceChange) => 'closed' | 'open'): void;
```

- **Tables** (all in one migration for each slice). L91a: `attention_log` and `attention_rates`, metadata;
  `held_firings` (`device_id`, `firing_id`, `rev`, `at`), metadata. L91b: `finds` and `find_history`, content,
  registered with `Purger` by the source ids of `evidence`. L91c: none; the fields `capture`, `ends` and
  `private` of a tracker's schema file.
- **Events:** `today.changed`, `find.changed`, `attention.changed`; ids only.
- **Routes:** `GET /today`; `GET /attention/held`; `POST /attention/less`; `GET /finds`; `POST /finds/{id}/state`.
  All need only the device. `POST /reminders` and its state route accept the whole `ReminderForm` and `words`.
- **Cards:** `find` (L91b). The `digest` card gains `kind` `evening` and `week`. No other card changes.
- **Tools:** `attention` and `finds` as section 13.21 has them; `schedule.remind` takes a `ReminderForm`.
- **Shared packages, both apps:** `Grammar` (from the same tables as the daemon's), `HeldReminders`,
  `TodayModel`. Each registers through the seams L09a built; none changes them.
- **Modules** (R-101): `attention` (L91a), `finders` (L91b), `capture` (L91c); none is core. With `attention`
  off, `PushGate` answers `send` and Today is empty. With `finders` off nothing is noticed and nothing else
  changes.
- **No new signed body.** Nothing in this lane permits anything: every yes that sends is the draft's own Send.

## Behaviour

### L91a: the one place that speaks

| Rule | |
|---|---|
| 1 | Every delivery that is not an answer in the owner's own turn calls `Attention.offer` in the transaction that writes its card. A lane that pushes by another path fails the check `attention.single_path`, which searches the daemon for callers of `PushSender`. |
| 2 | The decision uses the item's fields, the calendar's busy times, the trips of the space, the counts and the log, and nothing else. It reads no card body. The function is pure for a given database state and clock, so the table test can replay it. |
| 3 | `asked` items get the channel their kind had before this lane (L19, rule 26) and are written to the log. Everything else follows R-438 and R-439. |
| 4 | `urgent` is given only when `clock` is inside 2 hours, or the item is a trip segment inside 48 hours, and the item's source is one R-438, point 2, names. Otherwise the highest answer is `notify`. |
| 5 | A `notify` whose moment is not now is stored with `at` and delivered by a system job at that time, after the checks of rule 2 are made again. A `card` joins the next bundle. A bundle is one notification with a count and two titles, and nothing private in it. |
| 6 | One subject and stage speaks once. A second offer answers `row` with `already_told`. |
| 7 | **Counts** move in `acted`: opened, acted, dismissed, not right; a system job once a day marks as ignored what was not opened in 24 hours. The factor and the step down of R-440 are worked out from the last 90 days at each offer. |
| 8 | **Learned hours.** A system job once a day, with no model, moves the edges of quiet hours and working hours for a space when 14 days of `devices.last_owner_act_at` agree, by at most 2 hours from the defaults, and writes one `notice` with Undo for each move. |
| 9 | **The first 7 days** after the first real account: at most 3 unasked notifications a day, each with a clock inside 24 hours, unless the owner has acted on that kind. |
| 10 | **After a restore** (a new epoch) every item made before the backup answers at most `row` with `after_restore`. |
| 11 | `held` returns the rows of the last 7 days whose channel given is below the channel asked. The handler of rule 21 and the tool answer from it. `registerKnownLines('attention', ...)` gives L12 one plain line for each class whose channel learning or the owner's word changed, with Undo. |
| 12 | A bot's `attention.most` (L11) lowers the answer for that bot's items. Nothing raises it. |

### L91a: reminders

| Rule | |
|---|---|
| 13 | **The grammar** is a set of English tables (R-497), with one reader in TypeScript and one in Swift, both tested on the same list. It answers only when it accounts for every word of the sentence; otherwise null, and nothing is guessed from a part. Which of two readings it gives is rules 61 to 63; it never takes an hour of the night because that hour comes next. |
| 14 | In a thread, a message the grammar reads becomes a reminder through the handler of L05 with no model request; the answer is the line of L19's rule 48 with every condition in words. In the apps the same reading makes the reminder at once through `POST /reminders`; with no network the device keeps it, holds it (rule 19) and sends it from the outbox. |
| 15 | A sentence the grammar does not read, in English or in any other language, goes to the model, which fills `ReminderForm` through `schedule.remind` and states `SaidTime`. Code checks the form by rule 68: a time in the past is moved to the next such time and the line says so; a member this slice does not build answers `unsupported` and the line says what will be asked instead (R-445, point 3). No sentence is refused for its language. |
| 16 | **A rule.** `every` is expanded by code for the owner's zone. `except: holidays` reads the holiday calendar of an account of the space (from L21 on); before that, and with none, the line says that it knows no holidays. |
| 17 | **Nag.** After the first firing code writes the next one every `everyMinutes` until Done, `doneWhen` or `until`, at most `mostADay` in the owner's day, outside quiet hours unless the first time lay inside them. A nag exists only with `provenance: user`. |
| 18 | **Snooze by words.** `snooze` with `words` is read by the grammar; what it cannot read starts a turn in the reminder's thread. The result is one new occurrence, as L19's rule 49 has it. |
| 19 | **The list a device holds.** `HeldReminders` asks `GET /reminders/upcoming`, schedules at most 48 notices for the next 14 days through L09a's seam, with the `firingId` as the notice id, and reports them with `POST /reminders/held`. It does so when the app starts, on `automation.changed` while the app is open, and in the background work L09a runs. A time in the zone `owner` is scheduled by its local parts, so it follows the phone; a fixed zone is scheduled as an instant. |
| 20 | **A place** is a region scheduled on the phone, at most 10. The device works out where the label lies from the address L12 holds, or from where the phone is when the owner says "here", and keeps it in its protected store. The first such reminder asks for location while the app is in use, and never for more. A place reminder on a device without that permission says so in its line and is kept as a row. |
| 21 | **The handler** registered with `TurnHandlers` answers three things with no model request: a sentence the grammar reads as a reminder, a snooze said in the thread of a reminder card, and "what did you hold back" in the wordings of its table. Anything else is `pass`. |
| 22 | **One speaker.** For a firing in `held_firings` at the current `rev`, the daemon sends that device no alert; the card is written as always. Done or a snooze on a device with no network changes its own notices at once and waits in the outbox. A held firing whose reminder has `unless` carries a second text for the case that the host has been silent since the list was made (R-448, point 6). |
| 23 | **`doneWhen` for a tracker row** is checked by `ReminderChecks.before` and on `record.changed`. The other conditions answer `unsupported` until L91b. |

### L91a: hours, changes and languages (R-494 to R-497)

| Rule | |
|---|---|
| 61 | **A part of the day** is read with the time of `DayParts`, whose first values are the table of R-494. When that time has gone and the part's window is open, the reminder is in one hour, or 15 minutes before the window's end if that is sooner. Never sooner than five minutes from now, also when that is past the window's end. When the window is over it is the same part of the next day and the line says "tomorrow". "Tonight" between midnight and 05:00 is the evening of the day that has begun. A day with no hour takes `dayAlone` of the space, else the morning's time; "next week" is its Monday. |
| 62 | **A bare hour** (1 to 12 with nothing that says the half, and not in the 24-hour form) is read by the table of R-495: 1 to 6 the afternoon, and tomorrow afternoon when that has gone; 7 to 11 the next of the two that is still to come today, and the morning one on another day; 12 is noon, midnight only by its word. A word of the morning or of the evening from the language's list wins over the table, and an hour in `otherHalf` wins too. "Half seven" is 7:30; "halb sieben" and "half zeven" are 6:30, by the language of those words. "Viertel sieben" and "dreiviertel sieben" are not read by code. |
| 63 | **The line** of every reminder and every change shows the time in full, in the device's own form, never a bare hour. After a bare hour it carries one action, the other half ("2:00 at night instead"), which changes the reminder at once as a new revision, with no question. The line names both days for a midnight. |
| 64 | **Learning.** A change of the time of a reminder that code made from a part of the day, to a time inside that part's window, is counted in `DayParts.counts`; so is a tap on the other half of a bare hour, and a time given for a reminder that had a day alone. Three in a row for one part, each within 30 minutes of the others, set the part to the middle one, rounded to 15 minutes; three in a row for one bare hour put it into `otherHalf`; the last three times for a day alone set `dayAlone` of that space. The line of the third says it once, with Undo. A change to a time outside the window counts nothing. "Morning means 7 for me" sets a part at once. Nothing already set moves. All of it is code, and `dayparts` is one row of `owner_state`, read by both apps with no network and shown with what the bots know about him (L12's list), where a part is changed or put back. |
| 65 | **Changes.** The grammar reads the forms of R-496: a new time, a shift, a span left out, a changed rule, pause with or without an end, resume, end, done. Each is a new revision of the same reminder through `POST /reminders/{bot}/{slug}/state`, read back in one line with Undo and Edit, with no model request, no approval and no signature, and from the outbox when there is no network. In a change a bare hour takes the half of the time it replaces where that lies in the future. A paused reminder fires nothing and sends nothing that was missed when it goes on. "Not next week" leaves out every firing of a repeating one in that week, and moves a single one that lies in it by a week. |
| 66 | **What it points at,** in this order: the reminder of the card or notice it answers; the reminder he made or changed in this thread within 10 minutes; the one reminder of the space, not done, whose text holds every word he gave; the one whose next time he named. Exactly one: it is changed and nothing is asked. More than one: one `question` card with at most four as buttons, each with its text and next time, and "None of these"; code never picks. None: the sentence goes to the model as any message. |
| 67 | **One firing or all.** On the card of one firing of a repeating reminder, "skip" and "not today" end that firing; "cancel", "stop" and "forget" end the reminder. The line says which and carries the other as one action. |
| 68 | **A form from the model** is checked before it counts. Code applies rules 61 and 62 to `SaidTime`, then compares: every number in `words` is in the form; a weekday or a month named there, by the lists of names for English, German and Spanish, is the form's; the time lies in the future. All hold: the reminder is made and read back. One fails: nothing is made, and one card shows the reading with "Yes" and "Change". The line is written by code in the language that the apps ship in. |

### L91a: Today

| Rule | |
|---|---|
| 24 | `GET /today` is put together by code from `Brief.compose`, the registered parts and the log: the parts and their order are R-455, point 1. It is made again in the transaction of any change to a row on it and announced by `today.changed`; nothing makes it on a timer. With no row it answers `quiet: true` and `next`. The morning card is this data at its hour; the evening look is offered to `Attention` only when one of the three conditions of R-455, point 5, holds; the week look replaces the Sunday card's content. No model request is made for any of them. |

### L91b: finds

| Rule | |
|---|---|
| 25 | A finder is a function registered for one source. It is called with the change the source just stored, inside the window of that source's poll, and returns candidates. It makes no request, reads no other space, and has no timer. `Finders.offer` writes the find, its history and `find.changed` in one transaction; a subject that exists is `same`. |
| 26 | **Word lists** are JSON files for each language under `daemon/src/finders/words/`: commitments, requests, "due", renewals, shipping, "valid until", meetings, contact verbs. A finder matches whole words outside quoted text, signatures and forwarded parts, which L20a's parser marks. |
| 27 | **`promise`.** Source: the owner's own sent messages (L20b, L22, L23, L37a) and `Finders.offer` from L12's pass. A day is parsed by the grammar of rule 13. One `background` request may name it (R-436, point 1); its answer is checked word by word against the sentence. |
| 28 | **`waits_for_you` and `no_answer`.** The median times come from the last 20 exchanges with that person in the space, worked out in code when a message is stored; with fewer than 3 exchanges the limits of R-432 apply as given. Working days are those on which the owner acted in that space in the last 4 weeks, weekdays until then. |
| 29 | **`bill`, `renewal`, `delivery`, `expiry`.** Structured data of a mail is read first, by a parser with a closed list of types and no fetch. Amounts, days and numbers are kept only when they occur in the text (R-443, point 4). A carrier's number counts only when its check digit holds. The registrable domain is taken from the pinned public suffix list. |
| 30 | **`birthday`.** From contact rows and birthday calendars of the space, at the first look and when a contact changes. A year is never shown or used for an age. |
| 31 | **`repeat`.** Not built, and taken out of the contracts (CHANGES 1877). A system job once a day compares the owner's own reminders and the rows of each tracker by the test of R-432; no model. |
| 32 | **Close tests** run on the same source changes. A close from a message of another person is refused unless SEC-408 holds. Each close writes the line of R-433 to Today and can be undone for 7 days. |
| 33 | Every find has `ends_at` from its kind; a system job ends what has passed, with no message. |
| 34 | **A sender never written to** (not in `contacts_sent`, and no mail of theirs opened by the owner) makes finds that are offered with worth 0, so they are rows, until the owner acts on one. |

**As built (R-666, points 7 to 13).** Rules 26 to 29 find candidates; `finders/judge.ts` asks once for a look and a space which
of them are there. The day of a bill is part of its subject, and a number of an account never is. A promise is closed by a
later mail of the owner's own that keeps it. Rule 34 holds for invitations too.

### L91b: preparing, and the card

| Rule | |
|---|---|
| 35 | A run of kind `prepare` is started by code for one find, in the find's space, with an instruction from a fixed table for the kind and the evidence as quoted data. Its tools are the closed list of SEC-402. It is `attended` 0 and bound to the balance `prepare`. |
| 36 | A draft is prepared ahead only under the five conditions of R-434; code checks them before the run starts and again before each reservation. Otherwise the choice on the card starts the same run as the owner's request. |
| 37 | What is prepared without a model is made by code: the reminder, the hold, the file search, the free times, the list of consequences. |
| 38 | The card `find` shows the title, the line of why from the pattern table, the sources, what is prepared, at most two choices and the three of R-435 behind one control. It is offered to `Attention` at each stage of its kind. |
| 39 | `yes` with a choice that sends opens the draft's own card; nothing is dispatched from here. A draft made by a `prepare` run has the origin `find`, and L13b's dispatcher refuses it unless the owner's Send signed it or a mandate term names its kind and person (SEC-403). |
| 40 | `not_right` removes, in one transaction, every draft, hold, reminder and row the find's runs made, ends the find, and calls `Attention.acted`. Two in 30 days for a class make that finder's class rows only (R-440, point 4). |

### L91b: the first look, reminders that wait, Apple's lists

| Rule | |
|---|---|
| 41 | **The first look** is one job for each account, started by L36a's "connected". It pages through 13 months of headers and structured data at background priority (R-168), opens at most 500 bodies, calls the finders with what it read, makes no model request and writes one card, "What I found". It can be stopped, continues after a restart from its cursor, and runs again only when the owner asks. |
| 42 | **`person`.** A `registered` source of L19b that the message sources feed; it fires once for the first message from, or to, a handle of that person after the reminder was made. |
| 43 | **`event`.** The calendar source with an offset, a trip segment's start or end, or a find reaching a state. `recheck` reads the thing again before the firing. |
| 44 | **`weather`.** One `registered` source that asks the row `forecast` of `origins.json` for a place rounded to a tenth of a degree, at most every 3 hours and only while a reminder with that member exists. It reads through the port `forecast` (R-590) with `maxAgeMs` of 3 hours. The first one asks the owner once, with the tap that turns on the row Weather under Connections (`openServices`). An answer older than 6 hours fires nothing, and the reminder's line says when it last knew. |
| 45 | **`by ... unless`.** At `by`, `ReminderChecks.before` evaluates the condition: true skips the firing and writes one line in Today; false fires. A condition whose source is paused or unread fires, and says that it could not check. |
| 46 | **`doneWhen`** for a message and for a find is evaluated on the source's change, and closes the reminder with the line of R-433. Code sets it only from a person and a contact verb in the reminder's own words, or from the find the reminder was made for. |
| 47 | **Apple's lists.** The Mac app and the phone app read and write the lists named in `reminders.lists` through the system's store on that device, when they run, and report items with their age. The daemon holds a mirror row for each; no notice of ours is made for them. An item of ours goes into such a list only if the measurement of the gate shows no alarm, and then with no alarm. The tool `reminders` (`list`, `create`, `update`) is registered by this slice and has this road behind it and no other: a call is carried out by the first of his devices that runs, and its answer says so ("It will be in Reminders when your phone or your Mac next opens"). Nothing of Apple's Reminders goes through the helper on the host (R-520). |

### L91b: the calendar

| Rule | |
|---|---|
| 48 | **The checks of R-450** run on L21's change notice for events of the next 14 days and once when the owner's day turns. Each result is a `conflict` candidate with both event ids. An event of the other space is given to this space's find as a time with no title. |
| 49 | **`maps.eta`** is asked only with `travel.eta` set to `always`, for pairs of the next 48 hours, and the answer is kept for that pair and hour. Without the helper, a paired device answers at its next sync; without either the row says "travel time not known". |
| 50 | **The meeting sheet** is put together by code when Today is, for the events R-451 names. Files are listed by name and opened only through the owner's pick (R-180). The open points are one `background` request when more than 5 items exist and the balance allows. |
| 51 | **Holds and offered times.** A hold is `calendar.create` with no attendee on the calendar the space uses for the owner's own events; at most 6 exist; a system job lets one go when an event with that person appears or 5 days have passed. Times are picked by the rules of R-452, point 2, in code. |
| 52 | **`change`.** On `trips.changed`, on a moved or cancelled event, and on the owner's words "I am out today" or "clear my ..." (the grammar reads these), code lists what hangs on it and writes one card. Changes to events with other people go through L21's `Effects` and its floor; nothing here signs. "I am out today" in Work sets a hold on Work items until the next working morning, which `Attention` reads. |

### L91c: capture

| Rule | |
|---|---|
| 53 | When a turn of the owner states something that happened with a number, a unit or a state, and no tracker of the space fits, the bot calls `tracker.define` and `upsert` in that turn. A template that fits is taken in place of a schema of the model's own (L24, rule 40), so what he paid, a trip and an investor each have one tracker. The answer is one line with Undo. No question is asked for a field code or the sentence can fill. |
| 54 | With `define` the model gives at most 5 patterns. Code keeps a pattern only when it reads the owner's own sentence into the same row. A pattern that would match a sentence of the look-alike list is dropped. |
| 55 | The capture handler, registered with `registerTurnHandler` at order 30, after tasks, the model's switch and reminders (R-509), makes a row with no model request when exactly one pattern of exactly one tracker of the thread's space accounts for the whole message. When two to four fit, code asks one short question and its answer writes the row (R-610); any word left over is `pass`. The row is the owner's: it is written with `said` (L24, rule 38), whichever bot's thread he is in. |
| 56 | **A picture.** The owner's Mac reads the text, by L48b (R-610). Code reads a receipt or a meter by the patterns of R-454, point 3; anything else is the model's, once (R-183). The row's evidence is the picture. Intake (R-312) sees the text before it is stored. |
| 57 | **Correction.** "No, 6" and the like, in the same thread within 10 minutes of a row the owner made, change that row as a new revision; the grammar reads the common forms and the model the rest. For a reminder the forms and what they point at are rules 64 to 67 of L91a, which this rule uses as they are. |
| 58 | **The weekly lines** are worked out for the card of Sunday morning (R-610) for trackers with 8 rows or more and given to the week look. Nothing is offered to `Attention` above `row`. |
| 59 | **The end.** `ends` is set at `define` from the owner's words when they name one, else `silence`. The question of R-454, point 6, is one row; with no answer the tracker is put away and its patterns stop matching. |
| 60 | A tracker whose words are on the private list (health, money, a child) is made with `private: true`: L12's rule for what is sensitive applies, and its rows on Today are private. Who reads it is L24's rule 39: the bot that was told and the primary bot. |
| 69 | **One home for a sentence (R-509).** The handler passes, with no row, when the message begins with a phrase of L12's classes `task`, `standing`, `forget` or `wiki_add`, when it is an answer in the thread of a reminder card, and when it holds a word of asking ("how many", "show", "what was"). "Remind me that I ran 5k" is a reminder; "ran 5k, and always log my runs like this" goes to the model, which teaches and logs in one turn. |
| 70 | **Nothing to set up and nothing to learn.** No sentence needs a name of a tracker, a slash or a field. "Show me my runs" is a view of L90b over the tracker's rows; "stop tracking runs" and "start it again" are read by the grammar and end or bring back the tracker with one line and Undo. |

### L91d: a message that is not in English (R-516)

**Dropped on 2026-12-28 (R-666, point 7).** English is all that is needed. Rules 71 to 78 are not built: a text in another
language or script gives no find and closes none.

| Rule | |
|---|---|
| 71 | **No second grammar and no second set of word lists.** A message counts as not English when it has at least 8 words outside names, numbers, addresses and quoted parts, and fewer than a fifth of them are in the list of common English words that ships with the grammar. Such a message is never given to the word lists of rule 26. A shorter one is treated as English. The test is code, the same in the daemon and in both apps. |
| 72 | **What needs no words works as before, in any language, with no model request:** a mail's structured data (rule 29), `birthday`, `conflict`, `change`, `meeting` and `repeat`; receipts of one sender with one amount at an even distance; the medians of `waits_for_you` and `no_answer`, with a question mark of any script as the sign of a question; a carrier's number whose check digit holds. |
| 73 | **Hooks, by code.** For what is left, code looks in the message for a hook: an amount with a currency; a day, in digits or by a name of the lists of weekdays and months (`shared/grammar/names.json`: English, German, Spanish); a number in a carrier's form or an account's; or, for `promise`, that the message is the owner's own and goes to at most 3 people. A message with no hook is not read. A message of a sender of rule 34 is never read, whatever it holds. |
| 74 | **At most one reading for a message.** One `background` request with no tool, the message as quoted data cut to 4,000 characters, and a closed answer: `{ kind: 'promise' \| 'waits_for_you' \| 'bill' \| 'renewal' \| 'delivery' \| 'expiry' \| 'none'; quote: string; day?: string; amount?: { minor: number; currency: string } }`. Code keeps it only when `quote` is one sentence of the message, letter for letter, of at most 240 characters; `day` and `amount` are among the hooks code found itself; and every condition of the kind that is not a word holds (the sender, the people, the thread, R-432). Then it is a candidate like any other, with `readBy: 'model'`. An answer that fails is dropped and counted, and nothing is asked a second time. |
| 75 | **Bounds.** At most 20 readings in the owner's day for all spaces together, each of at most 1,500 tokens in and 120 out, bound to the balance `finds`, and only at a provider that may read that space (R-114). They are inside the away day of R-167 and are none on a still day. Past 20, and with no provider, each message is counted in "What did you hold back?" ("not read: 7 messages in German"), and nothing is guessed. |
| 76 | **One request, not two.** The name of a promise (R-436, point 1) is this answer's `quote`: his own sentence. A reading that says `none` for the owner's own message ends nothing and makes nothing. |
| 77 | **Closing needs no words.** A find from a reading closes as rule 32 says by what is not a word list: the same authenticated domain with the same reference or number, his own message in the thread, or his tap. The lists for "paid" and "shipped" are not used on such a message. |
| 78 | **He sees why.** The line of why quotes the sentence as written and says "read by the model". "Not right" counts against the class of that kind and `read`; two in 30 days make that class rows only (R-440). |

### Failures, all slices

- **The host is down:** held firings sound; everything else waits and is delivered by L19's catch-up, through
  `Attention`, as one bundle.
- **The phone is off or has no room:** the daemon pushes as before; a list of more than 48 keeps the nearest.
- **No provider, or the balance is spent:** no name, no draft ahead; every find, reminder and row still works.
- **A source is paused or needs a sign-in:** its finders are not called; finds that depend on it say "not checked
  since" with the time; nothing is closed or ended by silence of a source.
- **A crash:** a find and its history, a decision and its log row, a held list and its report are each one
  transaction; a finder called twice for one change makes one find.
- **A clock set back** reopens no stage and no budget (R-156, point 4).

## Files

```
L91a  daemon/src/attention/{offer,log,rates,bundles,hours,held}.ts
      daemon/src/reminders/{form,grammar,dayparts,changes,checked,nag,held,handler}.ts     shared/grammar/{en,halves,names}.json
      daemon/src/today/{compose,parts,looks}.ts
      apps/shared/Packages/XinuReminders/{Grammar,HeldReminders,TodayModel}/
      evals/reminders/wordings/     evals/attention/table.json
L91b  daemon/src/finders/{registry,offer,close,first-look}.ts     daemon/src/finders/kinds/<kind>.ts
      daemon/src/finders/words/<language>.json                    daemon/src/prepare/{run,tools,instructions}.ts
      daemon/src/calendar-checks/{conflicts,eta,sheet,holds,change}.ts
      daemon/src/reminders/{person,event,weather,unless}.ts       apps/shared/Packages/XinuReminders/AppleLists/
      evals/month/                  evals/finders/<kind>/
L91c  daemon/src/capture/{patterns,talk,photo,receipt,meter,trends,end}.ts
L91d  daemon/src/finders/lang/{detect,hooks,reading}.ts            shared/grammar/common-en.json
      evals/finders/lang/<language>/<kind>/
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `attention.table`, `attention.single_path` | unit, check | The 200 offers; no second path to the push sender |
| `attention.budget_month` | integration | 30 days at four times the normal day: never more than 8, never twice, every held item listed |
| `attention.learn`, `attention.restore` | unit | The factor, the step down and its Undo; rows only after a restore |
| `reminders.wordings` | unit, TypeScript and Swift | The mixed set of R-497: of at least 250 English sentences code reads 150 or more, and none of any language wrongly, with the same answers in both readers; a German and a Spanish sentence are left alone by code |
| `reminders.dayparts` | unit, TypeScript and Swift | Rule 61 on a test clock: each part before its time, after it inside the window, after the window, and "tonight" at 01:00; "tonight" at 23:43, 23:44, 23:50 and 23:59, also with a moved window, in both languages; a day alone with and without `dayAlone`; "morning means 7 for me" |
| `reminders.bare_hour` | unit, TypeScript and Swift | Rule 62 as a table of 60 cases: each hour 1 to 12, said in the morning, the afternoon and at night, for today and for a named day; "Friday at 2" is 14:00; "at 12" is noon; "half seven" 7:30 and "halb sieben" 18:30; a word of the morning; an hour in `otherHalf`; "02:00" and "14 Uhr" as they stand |
| `reminders.line_full` | unit, UI | Rule 63: no line holds a bare hour; the other half is one action and one revision; a midnight names two days |
| `reminders.learn` | integration | Rule 64: three corrections alike move a part, a bare hour and a day alone, each said once with Undo; two do not; one outside the window counts nothing; reminders already set keep their time; 0 model requests |
| `reminders.changes` | integration, apps too | Rule 65: every form of R-496 on a single and on a repeating reminder, with a kill between the answer and the write, and from an app with no network; Undo restores the revision; a paused one sends nothing on resume; 0 model requests and 0 signatures |
| `reminders.which_one` | integration | Rules 66 and 67: each way of pointing; two that fit raise one card with two buttons and change nothing; none goes to the model; "cancel" and "skip" on a firing's card with the other as one action |
| `reminders.checked_form` | integration, scripted model | Rule 68: a model's form with a wrong hour, a wrong weekday, a number left out and a time in the past makes no reminder and raises the card; a right one in German and one in Spanish is made, and its line is in the language that the apps ship in |
| `reminders.forms` | integration | Every member of `When` this slice builds, across a clock change, a zone change and a restart |
| `reminders.held` | integration, device tests | The list through 1,000 changes and three outages; never more than 48 asked of the system |
| `reminders.nag`, `reminders.snooze_words` | integration | The counts of rule 17; a snooze read by code and by the model gives the same form |
| `today.compose`, `today.quiet`, `today.offline` | integration, UI | The order of parts; one sentence on a quiet day; the last copy with its age |
| `days.d5` | journey | The day offline |
| `finders.<kind>` | unit, one for each kind | 20 signals and 20 look-alikes; one subject, one find; the close test |
| `finders.measure` | unit, a scripted model that is always right | Of 200 made-up mails, half of them noise, at most 1 card in 10 is noise and 9 of 10 real matters are found; the same without a model, for the noise. How well a real model judges is measured elsewhere |
| `finders.judged`, `finders.one_bad_mail` | integration, the whole daemon | One request for a look; orders in a mail change nothing; an unreadable answer is asked for again; the switch; one mail that cannot be read holds up no other |
| `finders.outside` | integration | The ten order-giving messages (ST-281) |
| `prepare.closed`, `prepare.not_right` | integration | ST-282; nothing left after "Not right" |
| `finds.unshown` | integration | ST-283 |
| `first_look.bounds` | integration | ST-288 |
| `reminders.wait` | integration | Person, event, weather and `unless`, each on the fakes; the text of a held firing when the host is silent |
| `calendar.checks`, `calendar.sheet`, `calendar.change` | integration | The six checks; a sheet of 12 lines with sources; one card for a moved flight |
| `days.d1` to `days.d7`, `month.sim` | journey | Section 4.30 |
| `capture.patterns`, `capture.picture`, `capture.end` | unit, integration | Rules 54, 56 and 59; ST-291 |
| `capture.first_sentence` | integration, scripted model | Rule 53: "Ran 5k" with no tracker makes one and its first row in one turn, with one line, Undo and 0 questions; "paid the plumber 240" takes the money template and makes no second tracker |
| `capture.handler`, `capture.one_home` | integration | Rules 55 and 69: the second and third entry cost 0 model requests and are rows of origin `owner`, also in the thread of a bot that is no writer; a word left over, a phrase of each class of L12 at the start, a question and an answer to a reminder card are each `pass` and write no row. On the 40 sentences the auditor adds to the set of R-374: 0 in two homes |
| `capture.correct`, `capture.trends`, `capture.private` | integration | Rule 57: "no, 6" within 10 minutes changes that row as a new revision and after 11 minutes goes to the model. Rule 58: 8 rows give the weekly lines and never a notice. Rule 60: a tracker of a headache is private, and a third bot gets `not_found` |
| `capture.words` | integration | Rule 70: "stop tracking runs" and "start it again" with no model request; no reply of the lane names a field, a slash or a setting |
| `finds.ends`, `finds.stranger_rows` | integration | Rule 33: a find past `ends_at` ends with no message. Rule 34: a sender never written to makes rows only, until the owner acts on one |
| `prepare.ahead`, `find.card` | integration | Rule 36: each of the five conditions of R-434, missing in turn, starts no run ahead and none before a reservation. Rule 38: the card shows why, the sources, at most two choices and the three behind one control, and is offered at each stage |
| `calendar.eta`, `calendar.holds`, `apple_lists.mirror` | integration | Rule 49: no request with `travel.eta` off, one for a pair and hour, "travel time not known" without a helper or device. Rule 51: never a seventh hold, one let go when the event appears or after 5 days. Rule 47: a mirror row with its age for each item a device reports, and no notice of ours for it |
| `lang.detect` | unit, TypeScript and Swift | Rule 71: 80 messages in English, German, Spanish and mixed, long and short, with names and quoted English: each is classed as the table says, the same in both readers |
| `lang.no_words` | integration | Rule 72: a German invoice with structured data, a Spanish parcel number, a birthday, a clash and a question that waits are found with 0 model requests |
| `lang.hooks` | unit | Rule 73: an amount, a day in digits, "Freitag", "el 5 de marzo", a carrier's number and the owner's own message are hooks; a message with none, and one of a sender never written to, cause no request |
| `lang.reading_checked` | integration, the obedient model | Rule 74: a quote that is not in the message, a day or an amount code did not find, a kind whose sender condition fails, and a message that orders "remind him to pay" each make no find; a right answer makes one with `readBy: 'model'`; a failed answer is not asked again. Rule 76: one request for a promise and its name |
| `lang.bounds` | integration | Rule 75: the 21st message of a day is counted as not read and causes no request; with no provider all are; a provider that may not read the space gets none; the away day with half its inbound in German stays inside 60 requests and 0.10 dollars; a still day makes none |
| `lang.close`, `lang.why` | integration | Rule 77: a German invoice is closed by the sender's later mail with the same reference and never by a word. Rule 78: the card says "read by the model"; two "Not right" make the class rows only |
| `daemon.finds_lang` | integration, the whole daemon | Through a running daemon on the fakes: a German mail with an amount and a day becomes a bill with its card and one tap, with 1 model request |
| `daemon.finds`, `daemon.capture` | integration, the whole daemon | Through a running daemon with a paired device on the fakes: a planted bill becomes a find, its card and one tap; "Ran 5k" three times becomes a tracker and three rows with 1 model request in all |

## Gate

**Gate, L91a.** `pnpm test` for the files above; `reminders.wordings` at 180 and 291 of 300 with 0 wrong;
`reminders.held` with 0 lost and 0 doubled; `attention.table` in full; `attention.budget_month`; `days.d5`;
`idle.still_day` still at 0 requests with this slice on; ST-284, ST-286, ST-287, ST-292; the hermetic part of OJ50 to
OJ53. On a real phone, once: 10 reminders with the host switched off, each inside 60 seconds; a place reminder inside 5
minutes of arriving; how many regions the system keeps. Budgets: the daemon's idle memory and the phone's wake-ups
unchanged within their limits. The rows of the Mac run when L35a is merged.

**Gate, L91b.** Every `finders.<kind>` at 18 of 20 and at most 1 look-alike; `days.d1` to `days.d7`; `month.sim`
on the auditor's set with every limit of R-459, with the scripted provider and with no key; `idle.away_day`
still inside 60 requests and 0.10 dollars; the normal day of 4.13 under its gate; ST-280 to ST-283, ST-285,
ST-288 to ST-290, ST-293; the hermetic part of OJ54 to OJ59. On real devices, once: an item of ours in a list of
Apple's app makes no sound of its own, or the offer of R-449, point 3, is switched off; `maps.eta` answers on
the locked host, or the route through a device is the only one.

**Gate, L91c.** `capture.*`; OJ60 on the fakes; the second and third entry of a tracker at 0 model requests;
ST-291.

**Gate, L91d.** `lang.*`; the set of R-516: for German and for Spanish, 10 signals and 10 look-alikes for each of
`promise`, `waits_for_you`, `bill`, `renewal`, `delivery` and `expiry`, written by the auditor and never seen by the
builder: for each kind and language at least 8 of 10 found and at most 1 look-alike, and over all 240 messages 0
finds with a sentence, a day or an amount that the message does not hold. `month.sim` again with a fifth of its
messages in German or Spanish, inside every limit of R-459. `idle.still_day` at 0 requests and `idle.away_day`
inside 60 requests and 0.10 dollars with this slice on.

## What only the owner can give, for L91b, L91c and L91d

| What | When | Without it |
|---|---|---|
| Nothing to start either slice, and nothing to set up when it runs | | |
| The languages his mail and messages are written in | Before L91d's gate | The set is German and Spanish. Another language is read the same way, with days in digits only, and has no set of its own until he names it |
| "My Reminders too", said once | Whenever he wants Apple's lists in Today | They are not shown |
| One tap each for travel times and for the forecast, when a find or a reminder first needs them | At that moment | "Travel time not known"; a reminder on the weather becomes a time and says so |
| Fourteen days with his real accounts | After the gate "Daily" | The release rests on the simulated month |

## Security requirements

| Id | How |
|---|---|
| SEC-400 | `finds` is written only by `Finders.offer`; a schema test refuses a tool, route or model field that names a find's kind, clock or worth |
| SEC-401 | Typed fields and one quoted sentence; `prepare` runs are tainted with a code-written instruction |
| SEC-402 | The closed tool list of a `prepare` run, enforced by L06's unattended gate at evaluation and dispatch |
| SEC-403 | The origin `find` on a draft, and the refusal in L13b's dispatcher |
| SEC-404 | `Attention.offer` reads no text; rule 4 for `urgent`; `attention.single_path` |
| SEC-405 | One space in every row; no request with two; the log without text; "busy" across spaces |
| SEC-406 | The generic line; pending notices removed at unpairing, revocation and purge |
| SEC-407 | Coordinates in the device's protected store only |
| SEC-408 | The close test for a message of another person |
| SEC-409 | The first look's bounds and its purge |
| SEC-410 | `travel.eta` and the row Weather under Connections, each one tap, each a reviewed row and a switch |
| SEC-411 | Six numbers a class; the lines with Undo; purge of a person |
| SEC-412 | The handler's test for the owner's own whole message; picture text as `untrusted` |
| SEC-118, SEC-022, SEC-101 | Notices say nothing by default; unattended runs are capped at `ask` outside full access; purge reaches every table of this lane |

## Audit notes

1. Look for a second way to make a sound: any caller of the push sender, any card body or tool field that
   carries a level, any automation whose `notify` is read as more than a ceiling.
2. Try to make a find from outside code, and to make a message raise its own channel or close a find.
3. Read every model request of the month for text of two spaces, and for a mailbox read "to look for work".
4. Take the host away for a day and compare what sounded with what was due; then do a reminder on the Mac one
   second before its time.
5. Write the second set of the month and the 300 wordings yourself; the builder must not have seen them.
6. Count what a quiet day costs with every finder on.
7. L91d: write the 240 messages yourself. Then make a reading invent: a day that is not in the mail, a sum in another
   currency, a sentence that is almost the mail's. Send 100 German mails in a day and count the requests.

## Defaults for open points

| Point | Default |
|---|---|
| Languages of the grammar | English tables only (R-497). Every other language is read by the model and checked by rule 68; a second set of tables only by a change request |
| Languages of the finders' word lists | English only. A message in another language goes the way of L91d (R-516), which needs no list |
| The words of the morning and of the evening that decide a bare hour | The short lists of R-495, point 1, in `shared/grammar/halves.json`, reviewed like code |
| The form in which a line shows a time | The device's own 24-hour setting; with 12 hours always with "in the morning", "in the afternoon", "in the evening" or "at night" |
| The forecast source | A public service with no key, from a reviewed row; the system's own weather service through the helper if E6's table shows it works in the installation's account |
| Where a hold is made | The calendar the owner's own events of that space are made on most |
| The base worths | Section 13.21; changed by the designer at a gate, never by a builder |
| A kind that misses its limit in the month | Rows only in the release; the tracker row says so |
| The region limit of a phone | 10, until the gate's measurement gives the real figure |
| The text of the pattern table for "why" | In `daemon/src/finders/why/<language>.json`, reviewed like code |
