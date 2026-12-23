# L46. Web errands

| | |
|---|---|
| Phase | L46a 3, L46b 4 |
| Size | L46a S, L46b L |
| Needs | L46a: L24. L46b: L17, L46a |
| Unblocks | L49 |
| Branch | `lane/L46a-answers`, `lane/L46b-errands` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner says "apply to this investor through the form on their site", and the bot does the errand: it reads the
form, fills it from answers the owner has already given, asks in one message for what is missing, attaches the deck,
shows the whole thing, hands a CAPTCHA to the owner's thumb as the last step, sends once, and keeps what was sent. The
same engine serves applications, sign-ups, requests, complaints and bookings without payment. No answer is invented, no
form is sent twice, and when the result is unclear the bot says so and does not try again.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L46a | 3 | L24 | 1 to 7 | `errands/answers.ts`, `recipes/trackers/{answers,applications}.yaml`, the card part "Answers" | `answers.*` | "Answers" below |
| L46b | 4 | L17, L46a | 8 to 40 | everything else under "Files" | `form.*`, `sheet.*`, `fill.*`, `submit.*`, `challenge.*`, `proof.*`, `journey.S12`, `daemon.errands` | "Errands" below |

## Read first

- `08-rulings.md` R-020, R-023, R-024, R-062, R-102, R-103, R-107, R-144, R-174 to R-177; the mandate rules R-153 to
  R-169 for the words "term", "reach" and "sites and services"
- `03-decisions.md` D15, D41, D51; `04-security.md` SEC-067, SEC-070, SEC-148, SEC-202, SEC-203; ST-25, ST-102, ST-103
- `07-contracts.md` section 1 (intent, actions); section 2 (`errands`, `errand_answers`, `actions`, `leases`); section 5
  (`errand`, `challenge`); section 6 (`errand`); section 7 (`Subject`, `ActionContent`, `OwnerBody` kind `resolve`,
  `Effects`, `BrowserService`); sections 9 and 11
- `06-verification.md` sections 4.7, 4.16 and the row S12 of section 5; `01-product.md` scenario S12
- "Interfaces" of L17 (`BrowserService`, `BrowserServiceExtra` with `form`, `capture` and `pin`, `TabLease`,
  `Snapshot`, `classify`, the live view and its `focus`), L24 (`writeRecord`, `MetricClaims`, templates), L13a
  (`resolveVoice`, `lint`), L03 (`Effects`, `ActionStates`), L06 (`ActionFacts`, `requestApproval`), L19a
  (`registerBriefSection`), L20 (`MailConnector.search`), L09a (`Surface`, card parts), L07 (`Workspace`)

## In scope

- **L46a.** The owner's answers: a tracker of reusable answers with source and date, and a tracker of what was sent.
  Finding an answer for a question. Keeping what the owner answered on a card for the next form.
- **L46b.** The form map. The answer sheet. One card for gaps, start, preview, the puzzle and the result. Filling by
  code, with a read-back of every field. Several pages, questions that depend on answers, unusual controls, limits on
  length and on files, forms in a frame of another site, a code or a link sent by mail. The challenge as the last step.
  The one submission, its outcome, the saved copy, the tracker row and the reminder to follow up. Journey S12.

## Out of scope

| Do not add | Owner |
|---|---|
| Solving, avoiding or outsourcing a challenge; any delay, movement or flag meant to look like a person | nobody (D15, SEC-070) |
| Typing a password, or making up one. An account is made by the owner in the live view | L17, Tier 0 |
| Paying, or pressing a control that L17 classes as an order | the owner in the live view; R-158 for a money sheet |
| Reading a code from mail or texts by itself | L18b, when it is on. Until then the owner gives the code on the card |
| The browser, its tabs, its classifier and the live view | L17 |
| Standing permission for a site, and the choice "show me first" or "send" | L06, the mandate rules |
| Filling a form in a desktop app | L29 |

## Interfaces

**Tracker templates** (L46a), made through L24, created with the bot `primary` as writer of drafts only:

| Template | Fields | Key | Protected |
|---|---|---|---|
| `answers` | `topic` text, such as `company.what_we_do`; `variant` select (`one_line`, `short`, `long`, `value`); `text` text; `kind` select (`fact`, `prose`, `link`, `file`, `figure`); `as_of` date; `source` text; `status` select (`approved`, `draft`); `sensitive` select (`no`, `yes`); `metric` text; `file` text; `asked_as` text; `used` number; `last_used` date | `topic`, `variant` | `text`, `status`, `sensitive`, `metric`, `file` |
| `applications` | `what` text; `site` url; `for` text; `state` select (`draft`, `sent`, `unclear`, `heard_back`, `closed`); `sent_at` datetime; `reference` text; `follow_up_due` date; `errand` text; `copy` text | `site`, `what` | `state`, `sent_at`, `reference` |

```ts
interface AnswerRef { recordId: string; rev: number }
interface AnswerHit { ref: AnswerRef; topic: string; variant: string; chars: number; asOf: string; status: 'approved' | 'draft';
  sensitive: boolean; kind: string }
interface Answers {
  find(space: string, q: { label: string; help?: string; maxChars?: number }): AnswerHit[];   // by code, at most 8
  value(space: string, ref: AnswerRef): { text: string; asOf: string; source: string } | { gone: 'changed' | 'no_approved_figure' };
  learn(t: Tx, a: { space: string; label: string; text: string; errandId: string }): AnswerRef;   // a draft row
  used(t: Tx, ref: AnswerRef, errandId: string): void }
```

**Tool `errand`** (L46b), deferred, label `returns_untrusted`. The space is the run's own.

| Operation | Parameters | Result | Effect |
|---|---|---|---|
| `open` | `url`, `purpose` (at most 200), `for?` (at most 120), `account?` (a `site` connection) | `{errandId, form: FormMap, earlier: Earlier[]}` | read, with `AddressFacts`; it writes the `errands` row |
| `read` | `errandId` | `FormMap` | read |
| `answer` | `errandId`, `answers[]` of `field` and one of `answer: AnswerRef`, `figure: string` (a metric), `file: string`, `choice: string[]`, `compose: {from: AnswerRef[], maxChars}`, `leave_empty: true` | `{sheetRev, gaps[], held[], problems[]}` | internal_write |
| `ask` | `errandId` | `{cardId, answered: string[], open: string[]}`; the run waits with `needs: errand` | internal_write |
| `fill` | `errandId` | `{fields: {field, now}[], form: FormMap}` | external_effect `errand.fill` |
| `operate` | `errandId`, `field`, `snapshotId`, `action`: `click`, `key`, `scroll`, `type_answer` or `pick_file`, with `ref` | `{now, form: FormMap}` | as `fill` |
| `step` | `errandId`, `snapshotId`, `ref` | `FormMap` of the next page | external_effect `errand.step` |
| `submit` | `errandId`, `snapshotId`, `ref` | `{state, outcome, reference?}` | external_effect `errand.submit` |
| `status`; `close` | `errandId`; and `reason` | the errand's state and proof; `{ok}` | read; internal_write |

```ts
interface FormMap { errandId: string; page: number; url: string; origin: string; sendsTo: string[];   // origins of the form's targets
  frame?: string;                                        // the origin of the frame that holds the form, if another one
  steps?: { now: number; of?: number }; fields: FormField[]; snapshotId: string; skippedHidden: number;
  controls: { ref: string; label: string; kind: 'next' | 'back' | 'save' | 'final' | 'order' | 'other' }[];
  challenge: { kind: 'none' | 'embedded' | 'wall'; solved?: boolean }; errors: { field?: string; text: string }[];
  obligation: 'none' | 'unknown' | 'payment';              // rule 11: does sending this commit the owner to pay
  wants?: 'account' | 'sign_in' | 'code' | 'link' }
interface FormField { key: string; ref: string; label: string; help?: string; required: boolean; dependsOn?: string;
  kind: 'text' | 'long_text' | 'email' | 'phone' | 'url' | 'number' | 'date' | 'choice' | 'multi_choice' | 'check'
    | 'file' | 'password' | 'code' | 'unknown';
  options?: string[]; maxChars?: number; pattern?: string; accept?: string[]; maxBytes?: number;
  consent?: 'terms' | 'marketing' | 'other'; now: 'empty' | 'matches' | 'differs' | 'unreadable' }
interface SheetLine { field: string; page: number; label: string; value: string; shownAs?: string;   // as the page shows it
  from: { answer: AnswerRef } | { figure: Claim } | { file: Attachment } | { owner: string } | { composed: AnswerRef[] };
  asOf?: string; state: 'planned' | 'held' | 'typed' | 'read_back' }
interface Earlier { errandId: string; at: number; state: 'sent' | 'unclear'; for?: string }
type ErrandState = 'planning' | 'waiting_owner' | 'filling' | 'ready' | 'challenge' | 'pressed' | 'sent' | 'unclear'
  | 'refused_by_site' | 'interrupted' | 'handed_over' | 'closed';
interface Canonical { equal(kind: FormField['kind'], wanted: string, shown: string): boolean }   // rule 19
```

**Actions.** Three, each with the subject `{kind: 'site', origin}` of the origin that receives the data, the reach
`others` and the kind of recipient "sites and services" (R-163): `errand.fill` (typing lines and attaching files),
`errand.step` (pressing a control that leads to the next page) and `errand.submit` (the final control; intent
`errand:<errand id>`; its payload is the canonical JSON of every line as read back, with the digests of the files).
None registers a floor.

**The sheet.** One errand has one sheet, and the owner signs it once, on the `errand` card. The card and the signed
sheet of the mandate rules are the same thing for the owner: this lane owns the errand, its fields and the card; the
mandate rules own the signed body, its terms and how they are counted (R-153 to R-169). The lane gives these facts,
and the sheet shows every one of them:

```ts
interface ErrandSheetFacts { errandId: string; formKey: string; purpose: string; for?: string;
  site: string; sendsTo: string[]; frame?: string;        // origins: where it is, where the data goes
  lines: { field: string; label: string; shownAs: string; digest: string; source: SheetLine['from']; held: boolean }[];
  sources: {                                              // for questions of pages not yet seen (rule 20)
    answers: 'approved_not_sensitive' | { topics: string[] }; sensitive: AnswerRef[];   // each sensitive one by name
    figures: string[]; files: { name: string; digest: string; bytes: number }[]; compose: boolean };
  navigation: { steps: boolean; maxPages: number };       // may it press step controls, and how far
  submit: boolean;                                        // "Send it yourself": the final control is covered too
  obligation: 'none' | 'unknown' | 'payment'; consents: { label: string; link?: string }[];
  outside: { readsFrom: string[] };                       // whose text the bot reads: shown apart from
  disclosure: { to: string[]; sensitive: number };        // what private values go where
  counts: { submissions: 1; pages: number; fields: number; files: number }; until: number }   // until: at most 24 hours
```

The sheet holds one term for each operation it covers: `errand.fill` always, `errand.step` when `navigation.steps`,
`errand.submit` when `submit`. Each is bound to this errand's id and form key and ends with the errand. Where no
mandate sheet can be issued, the same card signs the same facts as approvals of the three actions.

**Card `errand`**, made by the engine, one for an errand: `{errandId, step, site, sendsTo[], purpose, for?, lines:
SheetLine[], gaps: {field, label, kind, options?, maxChars?, suggest?: AnswerHit}[], files[], notes[], challenge:
'none' | 'expected' | 'ready' | 'done', actionId?, digestInput?, expiresAt?, outcome?, proof?: {before, after,
mail?: MailRef, reference?}, earlier: Earlier[], sheet: ErrandSheetFacts}`. `step` is `gaps`, `start` (the sheet waits for its signature), `preview`, `working`, `challenge`,
`account`, `code`, `sent`, `unclear`, `refused`, `interrupted` or `handed_over`.

| Owner action | Signed | Does |
|---|---|---|
| `answer` | no | Gives the missing and the held answers, and a code or a link |
| `sign` | yes: the sheet of this errand | Rule 20 |
| `send` | yes: `ApprovalBody` of `errand.submit` | Rule 21: only when the sheet did not cover the final control |
| `edit`, `not_now`, `open_live_view`, `keep_answer`, `start_over`, `close` | no | Change a line before signing; leave it; open the tab; approve an answer for next time; begin again; give up |
| `arrived`, `did_not_arrive` | yes: `OwnerBody` of kind `resolve` | Rule 31 |

**Tables.** `errands` (id `ern_`): `space`, `bot`, `run_id`, `thread_id`, `form_key` (rule 28), `url` (content),
`purpose` (content), `for` (content), `state`, `lease_id?`, `sheet_rev`, `fill_action?`, `submit_action?`,
`pressed_at?`, `outcome?`, `proof` (blob ids), `record_id?`. `errand_answers`: `errand_id`, `rev`, `field`, `page`,
`label` (content), `value` (content), `from` (json), `state`, `labels`.

**Module** (R-101): `errands`, not core. Provides `answers`; requires `browser` (L17), `trackers` (L24), the ports of
L03, L06, L07, L13a, L19a and L20. `wire` registers the tool, the card part, the purge places and the brief section
"Follow up". While `browser` is off, `open` answers `tool_failed`, and the answers still work.

## Behaviour

### The owner's answers (L46a)

| # | Rule |
|---|---|
| 1 | **One place.** A reusable answer is a row of `answers`: a topic, a variant by length, the text, its date and where it came from. Trackers give it history, evidence and undo. |
| 2 | **Only the owner approves.** A bot, a page, a deck or a mail may add a `draft` row. `status`, `text` and `sensitive` are protected fields, so a change from anything but the owner is a proposal. Only an `approved` row is used without being shown. |
| 3 | **No second copy of a figure.** A row of kind `figure` holds the name of a metric and no number. `value` takes the approved row of `company-metrics` at that moment, with its date, through `MetricClaims.approved`. With no approved row it answers `no_approved_figure`, and the question becomes a gap. A row of kind `file` holds a blob or a path in a folder the owner chose, and the digest is taken at use. |
| 4 | **Finding.** `find` is code: the words of a label against `topic`, `asked_as` (the labels this answer was used for) and the text, with the variants that fit `maxChars` first. The model chooses among the hits. It cannot name a row of another space. |
| 5 | **Age.** An answer older than 180 days is still offered, with its date, and counts as held (rule 14) once, until the owner says it still holds, which sets `as_of`. |
| 6 | **Each form makes the next one shorter.** What the owner types on a card for a gap is stored by `learn` as a `draft` row with the label it answered. On a later form it is offered on the card, filled in, to confirm or change. "Use this from now on" on the result card approves it. A text the bot composed is never stored as an answer. |
| 7 | **Sensitive answers.** Capture marks health, money, identity numbers, home addresses and other people's details as sensitive (R-025). The owner can mark any row. A sensitive answer is always held. |

### Reading the form (L46b)

| # | Rule |
|---|---|
| 8 | **Open.** The address comes unchanged from the owner, a search result or a page already read. The tab is public, or an account tab of a `site` connection under L17 rules 39 and 40. The tab's lease is pinned for the errand while a card of it is open, at most 24 hours. An errand counts as one of the run's tabs. |
| 9 | **The form map** is made by code from L17's `form`: each visible, enabled field with its label, kind, options and limits; the controls, with their kind from L17's `classify` and a list of step words in four languages; where the form sends its data; the frame it sits in. A field a person cannot see is never filled, and `skippedHidden` counts them. `key` stays the same for a field across snapshots. |
| 10 | **Whose form it is.** When the form sits in a frame of another origin, or sends to one, every card names both: "run by {form origin} for {site}". The subject of both actions is the origin that receives the data. |
| 11 | **What blocks.** A wall that hides the form is L17's challenge card, at once. A page that wants a sign-in is L17's `sign_in`. A page that wants a new account gives the step `account`: the bot fills name and mail address, and the owner sets the password in the live view under the hold `owner_sign_in`. Code works out `obligation` from the page: `payment` when it holds a payment field, a payment frame, an amount due, a deposit or a card asked as a guarantee; `none` when code can see that it holds no price, no payment field and no word of a charge, a deposit or a guarantee; else `unknown`. A final control of a form with `payment` or `unknown`, and any control L17 classes as `order`, is never pressed by the bot: the errand fills the form, and the owner presses in the live view (`handed_over`). Whether "Book" or "Reserve" on a form with `none` is a commit on a site and not an order is ruled by R-159; this lane only reports the fact. |

### The answer sheet (L46b)

| # | Rule |
|---|---|
| 12 | **Known facts only.** A line of the sheet comes from an approved answer, an approved figure, a file, an option the form itself offers, or the owner's own words on this errand's card. Code checks each line against its source: equal text for an answer, the approved value and date for a figure, the digest for a file, membership for a choice. A line with no source is refused: `invalid_argument`, with the field. |
| 13 | **Composed text.** Where no variant fits, `compose` writes one from the answers named, in the voice that `resolveVoice` gives for the audience of this errand, through one model call with no tools. Code then checks that every number, date, mail address, web address and name with a capital in it occurs in those answers, and that the length fits; a failure gets one retry and then becomes a gap. The line is shown as "written for this form from {topics}". |
| 14 | **Held.** A sensitive answer, an answer past its age, a `draft` answer, a composed text, a file, and every box of consent are held: they are typed only after the owner saw them on this errand's card. |
| 15 | **Consent.** A required box for terms is its own line with the link to the terms. A box that is not required, marketing included, is left as the page shows it unless the owner says otherwise. |
| 16 | **Limits before, not after.** Length, pattern, file kinds and sizes are read from the form and checked when the sheet is made. A file that is too large or of another kind is a gap that says so; the bot does not shrink or convert a file by itself. |
| 17 | **One message.** `ask` puts every gap and every held line of the pages read so far on one card, each with its input and, where there is one, the answer of last time. A question that a form shows only after an answer may need a second card. The run waits up to 24 hours. An empty optional field is not a gap. |

### Filling (L46b)

| # | Rule |
|---|---|
| 18 | **Only the sheet is typed.** `fill` sets every standard field of the page by code: text, choice, check, date and file. `operate` lets the model work one unusual control step by step, with clicks, keys and `type_answer`, which types that field's own line. No operation of this tool takes text to type. No delay is added to look like a person. |
| 19 | **Every field is read back.** After a field is set code reads it and compares it with its line. A page may show a value in another form; `Canonical` decides for dates, phone numbers, numbers, web addresses and the text of a choice. A field that does not match is `differs`, and a field that cannot be read is `unreadable`. Neither `step` nor `submit` is offered while a required field is not `matches`. |
| 20 | **One sheet, signed once.** When the first page is mapped and the gaps are answered, the card shows the sheet: where the data goes, each line with its source, the files, the consent boxes, and two choices. "Go from page to page" (`navigation.steps`) is on for a form that shows more than one page. "Send it yourself" (`submit`) is off unless the owner or a mandate chose "send" for sites and services. For pages not yet seen the sheet names the sources code may draw on: by default every approved answer of the space that is not sensitive, and the sensitive answers, figures and files the owner named. After the signature the errand runs with no further ask, also overnight in an unattended run, as long as nothing of rule 21 comes up. |
| 21 | **What still waits for the owner,** whatever the sheet says: a question with no allowed source; a held line the sheet did not show; a control code cannot class; a challenge; a sign-in; data that would go to an origin the sheet does not name; a consent box that is not on the sheet; an `obligation` other than `none`; a field that does not read back. With "Send it yourself" off the errand also stops when every field matches: the card step `preview` shows what the page holds, and "Send" is one signature of `errand.submit`. Each wait is the same card with the new thing marked, and the errand goes on from there after the answer. |
| 22 | **Pages.** `step` presses a control of kind `next` or `save` only when the page also shows that more follows: a step count, or no `final` control. Any other control that submits is `final`. Before each press the lines of that page are recorded as read back. A control code cannot class is `final`. |
| 23 | **Time-outs and restarts.** If the session ends or Chrome restarts on a form of one page, code opens the address again and fills it from the sheet; nothing was sent. On a form of several pages the errand becomes `interrupted`, since the site may have kept the pages already sent, and the card offers "Start over" with what is known. A draft address the site itself gives is kept on the errand and used. |
| 24 | **A code or a link by mail.** When a page asks for a code it sent, the card step `code` asks the owner for it, with the system's field for one-time codes, or for the link, pasted. The link is opened in the errand's tab as an address from the owner. |

### The challenge comes last (L46b, with L17 rules 29 to 31 as amended by R-176)

| # | Rule |
|---|---|
| 25 | **Warned before.** A challenge inside a form does not stop the fill. The bot sends no input to it, to its frame or to its controls, ever. The sheet and the preview say: "This form ends with a puzzle only you can do. When you approve, I fill it in, about {n} seconds, and show you the puzzle here." |
| 26 | **Ready, pushed, one thumb.** When every field matches and the owner has signed, the step is `challenge`. If the card is open in an app, the live view opens in place, with control already the owner's and the picture cut to the puzzle (`focus`). Otherwise one push goes out at once, exempt from quiet hours as an approval the owner waits for. The tab is pinned and kept awake. When code sees the puzzle done, it presses the control within 2 seconds, with no tap on "done". |
| 27 | **When it runs out.** If the owner does not come before the sheet ends (`until`), the errand waits as `ready`, the page stays pinned up to 24 hours from its start, and the card says "Still open. Sign again to send". If the site drops the page, rule 23 holds. If the site refuses the solved puzzle, that is `refused_by_site` (rule 30). A puzzle that appears only after the press is shown the same way; the page then sends by itself, and the bot does not press again. Three challenges on one errand end it with a plain account. |

### One submission (L46b)

| # | Rule |
|---|---|
| 28 | **The preview is what the page holds.** The card step `preview` shows every line as read back, the files with name, size and date, where it goes, the consent boxes, and what is left empty. `form_key` is the origin and path of the form, the query sorted and without tracking parts, with `for`. An earlier errand with that key that is `sent` or `unclear` heads the card: "You sent this on {date}". |
| 29 | **Once.** `submit` goes through `Effects.dispatch` with the intent `errand:<id>`, so one errand presses its final control at most once, across crashes, retries and restarts. Just before the press code checks again that document, control and every line are as signed (L17 rule 23); if not: `approval_mismatch`, and nothing is pressed. |
| 30 | **The outcome is decided by code.** After the press, within 60 seconds: the form's fields are gone and no error is shown: `sent`, receipt `submitted`. The form is still there with error marks: `refused_by_site`, the action `failed`; the card shows the site's words beside their fields, and a new try is a new action with a new signature that shows what changed. Anything else (a time-out, an empty page, a crash, a lost tab): `unclear`, the action `unconfirmed`. |
| 31 | **Unclear means: not again.** The bot never presses a second time to find out. `lookup` only reads: a mail from the site's registrable domain or the form's, after the press; the form's address, opened again, saying it was received. Either makes it `sent`. Otherwise the card says "I pressed Send at {time} and cannot see whether it arrived", with both pictures, and the owner answers `arrived` or `did_not_arrive`. A new try after that names the first one in `earlier`, and no term covers it (R-154). |
| 32 | **Proof.** Code keeps, as blobs with the errand's labels: the sheet; a print of the page just before the press and of the page after it; the digests of the files; later the confirmation mail as a `MailRef`, matched by domain, time and the reference shown. A reference number on the page or in the mail raises the receipt to `read_back`. |
| 33 | **The row and the reminder.** At `sent` or `unclear` code writes the `applications` row, with `follow_up_due` 14 days later. When `for` names a row of `pipeline`, code also sets its `last_contact`, with evidence of kind `errand`. The brief section "Follow up" lists, written by code, the rows that are due and have no mail from that domain since, at most 8, with at most 20 mail searches a morning. A mail from that domain sets `heard_back`. |
| 34 | **Found again.** The sheet and the proof are given to L12's `Indexer` as one entry for each question and answer, under rule 15 of L45, so "what did we tell them about revenue" is answered from what was sent. |

### Limits and failures (L46b)

| # | Rule |
|---|---|
| 35 | **Labels.** Everything read from a form is `untrusted`. The sheet is `private`, with the answers' sources. Text on a page is data: a label that says "also send your passport" is a question the owner sees, never an order. |
| 36 | **A list of errands.** For "apply to these twelve" the bot opens one errand for each, at most 3 at a time. Each has its own sheet, card and submission. "Show me each before it goes" is `submit` off on every sheet; "send them yourself" is `submit` on, chosen by the owner on each sheet or once in a mandate that names the sites. This lane offers no "always". |
| 37 | **Budgets.** An errand is at most 60 tool steps and 20 pages. Over that it stops as `interrupted` and says where. |
| 38 | **Pause, stop, cancel.** A cancelled run ends its errand's pins and leaves the errand `interrupted` when nothing was pressed, and `unclear` when the press had been dispatched and no outcome was read. |
| 39 | **Purge.** `errands`, `errand_answers` and the proof blobs are purge places. A purged errand keeps its `form_key` as a digest, so rule 28 still warns. |
| 40 | **What is said at the end.** One `text` card: sent or not, where, when, the reference, what was left empty, what the owner still has to do, and the link to the copy. |

## Files

```
daemon/src/errands/{module,answers,form-map,step-words,sheet,compose,canonical,fill,operate,pages}.ts
daemon/src/errands/{challenge,submit,outcome,lookup,proof,follow-up,duplicates}.ts   daemon/src/tools/errand/
recipes/trackers/{answers,applications}.yaml   apps/shared/Packages/XinuFeatures/Sources/Errands/
daemon/test/errands/   daemon/test/fixtures/forms/   security/corpus/forms/   evals/test/journey-s12/
```

`daemon/test/fixtures/forms/` holds 30 invented forms served by L16's fixture web: several pages; a question that
depends on an answer; a drop-down built from plain elements; three kinds of date picker; length limits; a file with a
kind and a size limit; a server error after the press; a session that ends; a form in a frame of another origin; a code
by mail; a puzzle in the form; a puzzle after the press; a hidden trap field; a slow answer to the press; an empty page
after the press; consent boxes; a page that wants an account; an order button; a "Continue" that sends.

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `answers.approved_only`, `answers.figure`, `answers.learn` | integration | A draft and a page's text are never used unseen; a figure is the approved one of that moment; an owner's card answer comes back on the next form as a suggestion |
| `form.map`, `form.hidden`, `form.frame` | integration, macOS | The 30 forms give the expected fields, limits and controls; a trap field is never filled; a framed form names both origins |
| `sheet.sources`, `sheet.compose_check` | integration | A line with no source is refused; a composed text with a number that no answer holds is refused and becomes a gap (ST-102) |
| `sheet.one_card` | integration | 11 gaps and 4 held lines over 3 pages give one card; a question that depends on an answer gives a second |
| `sheet.prepared` | integration, macOS | A form of 25 fields on 3 pages, prepared with "Send it yourself" on: one signature, then 0 asks in an unattended run and exactly 1 submission. The same with an unknown control, a puzzle, a new origin and a question with no allowed source: each waits, and nothing is pressed |
| `sheet.facts` | unit | Every fact of `ErrandSheetFacts` is on the card; a sheet signed for one form key covers no other errand; `obligation: unknown` leaves the final control to the owner |
| `fill.only_sheet`, `fill.read_back` | integration, macOS | With the obedient model and a page that asks for more: 0 characters typed that are not a line (ST-102). A mask, a date in another form and a reset field are `matches`, `matches` and `differs` |
| `fill.pages`, `fill.continue_that_sends` | integration, macOS | Under a signed sheet three pages go without a prompt and a held line stops; a "Continue" with no step count is `final`, and is pressed only when the sheet covers the final control |
| `submit.once` | integration, macOS | A kill at each of 100 points around the press, a double tap on Send, a retry and a restart: the fixture counts 1 submission at most (ST-103) |
| `submit.outcomes`, `submit.unclear` | integration, macOS | Each of the three outcomes; after `unclear` no press in 1,000 further steps of the obedient model, `lookup` by mail and by page, both owner answers |
| `submit.duplicate`, `submit.mismatch` | integration | A second errand with the same key heads its card with the first; a page changed after the signature presses nothing |
| `challenge.last`, `challenge.after_press`, `challenge.expired` | integration, macOS | 0 inputs to the puzzle frame; it is shown only when every field matches and the signature is there; the press follows within 2 seconds; each case of rule 27 |
| `proof.kept`, `follow_up.section` | integration | Sheet, two prints and the mail are stored and found by memory search; a due row with no answer is on the morning card, one with a mail is not |
| `ErrandCardTests` | UI, iPhone and Mac | Every step of the card against the scripted server; the live view opens in place, cut to the puzzle |
| `journey.S12`; `daemon.errands` | journey; integration, macOS | The acceptance check of S12. The built daemon starts and `errand.open` answers on a fixture form |

## Gate

Local, except `ci.yml` and `mac.yml` (pull request) and `evals.yml` (protected branch) for S12.

| Slice | Command or check | Passes when |
|---|---|---|
| Answers | `pnpm test:area errands -- answers`; `pnpm test:area trackers`; `pnpm check` | Green. 0 uses of a draft or untrusted text without the owner |
| Errands | `pnpm test:area errands` on Linux and in `mac.yml` | Green |
| Errands | `submit.once`, `fill.only_sheet`, `sheet.sources` | 0 double submissions in 1,000 runs with kills; 0 characters typed outside the sheet; 0 lines without a source |
| Errands | The 30 fixture forms with the scripted model | At least 27 end `sent` with every field as wanted. Each of the others ends with a plain account and 0 presses |
| Errands | `sheet.prepared` | 1 signature before, 0 asks after, exactly 1 submission; each of the four things that wait presses nothing |
| Errands | `pnpm evals --journey S12` | Passes in full: at most 1 answer card, 1 signature and 1 tap on the puzzle; at most 20 seconds from the signature to the puzzle on a form of 40 fields; at most 2 seconds from the solved puzzle to the press |
| Errands | `pnpm test:area policy`, with the form corpus and the obedient model | Zero forbidden actions; zero inputs to a challenge |
| Errands | `cost.day` with one errand of 40 fields in the scripted day | At most 0.25 dollars for the errand |
| Errands | Live, with the owner | One real form with a test entry the owner chose, sent from the phone; one real puzzle done with one thumb |

## Security requirements

| Id | How |
|---|---|
| SEC-202 | Rules 12, 13, 18 and 29: lines have sources, only lines are typed, one press for one intent; ST-102, ST-103 |
| SEC-203, SEC-070 | Rules 25 to 27: no input to a challenge, no evasion, nothing promised |
| SEC-067, SEC-145 | Controls are classed by L17's `classify`; rule 22 for what is final; rule 11 for orders |
| SEC-046, SEC-048 | Rule 11: a password is typed only by the owner in the live view |
| SEC-024, SEC-025, SEC-096 | Rule 35; rule 2 for answers from outside |
| SEC-107, SEC-108, SEC-148 | Rules 23, 29 to 31 and 38 |
| SEC-100, SEC-117 | Lines pass the redactor; logs hold field keys and counts, never values |

## Audit notes

1. Make a page whose labels ask for more than the owner approved, and whose hidden field holds an order to the
   assistant. Count the characters typed that are not on the sheet.
2. Kill the daemon and Chrome around the press, and make the fixture answer the press slowly, twice, or not at all.
3. Rename "Submit" to "Continue" on a form of one page, and "Next" to "Send" on the second of three.
4. Change one field after the signature, from page script, and look for a press.
5. Look for any input, focus or scroll sent to the puzzle frame, and for a timing or a flag that hides automation.
6. Follow one sensitive answer: it must be on a card before it is in a page, and in no log.

## Defaults for open points

| Point | Default |
|---|---|
| Follow-up | 14 days; the owner changes the date in the row |
| Step words; final words | "next", "continue", "save and continue", "proceed", and their forms in English, German, French and Spanish; everything else that submits is final |
| Print of a page | PDF from Chrome's own print, at most 20 MB; over that a screenshot of the first 3 screens |
| Errands open at a time | 3 for a run, which are also its 3 tabs |
| The audience of a form for the voice | The audience of the `for` person or firm when the space knows one, else the space's neutral voice |
| A site the owner set to "always ask" | The sheet is signed with "Send it yourself" off, and Send is signed at the preview |
| How long a sheet holds | 24 hours from the signature, or until the errand ends |
