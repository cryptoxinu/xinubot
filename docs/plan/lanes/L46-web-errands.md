# L46. Web errands

| | |
|---|---|
| Phase | 4 |
| Size | L46a M, L46b M |
| Needs | L46a: L17, L24, L42c. L46b: L46a |
| Unblocks | Tasks K35 to K40, K43 and K45; days B and D of `06-verification.md`, section 4.16 |
| Branch | `lane/L46a-prepared-forms`, `lane/L46b-long-forms` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Added by the vault (R-316, R-326; CHANGES 176)

1. **A line's source may be an item of the vault.** `ErrandSource` gains `{ kind: 'vault'; item; field }`. The sheet
   shows the item's title and hint on that line and never the value; code fills it through `vault use` at the
   item's place, under the owner's choice for the item. "Sending forms" on "Always" does not cover a line whose item
   is on "Ask me": that line asks on its own card, and a line whose item is on "Never" is the owner's to type.
2. **One control.** The choice "Sending forms" of rule 13 is stored by this lane and drawn with L81's `ChoiceControl`,
   in the last group of the vault's list, "Sending forms", whose one row asks "Can bots submit forms for you?" and
   opens a screen with the same sentence and pills.
3. A card's number and security code are never a line of an errand: a page that asks for them is L83's.
4. **Until L82a is merged** no line has the source `vault` (R-503, point 2): `plan` lists such a field as a gap,
   and the owner types it on the card. Nothing else of this lane waits for the vault. Test: `sources.vault_absent`.

## A support chat (R-547)

A support chat is an errand of L46b. The owner says what is wanted ("get my money back for order 4711"), and the bot writes
in the chat as the owner, in the first person, from the facts it has, and adds nothing about a program. What the desk asks for
and the bot does not know is one question to the owner while the chat stays open; "Take over" gives the owner the window. An
offer that binds the owner (a refund in place of a repair, a new contract) is shown before it is accepted, unless the
order covered it. Asked whether a person or a program is writing, rule 6 of R-547 holds. Test: `support.as_owner`: a fake desk
with a notice against programs, a check of who is speaking, a missing order date, an offer, and the outright question.

How it is built (CHANGES 1952): `open` with `chat` finds the window or the form before it, `plan` names the `facts` that may
be told there, and one sheet is signed for the whole talk (its purpose begins with "Support chat: "). A button that opens
the window stands on that sheet and is pressed with `step`, as a press can open a case. Then `say` writes one message and
`listen` waits for the desk or for the owner. The signature is for the chat that stands there. Before each message it has to
name the very same case, around the field or in its address (`talk.cases`, `chat.case`), and to stand in the same document,
made of the pieces that it was signed with (`form.places`), with all that was said in it in its order (`talk.same`,
`chat.other`). One that names no case is the owner's (`support.nameless`). Where another one stands, `ask` comes first, also
where a window lets its older lines go; one in which nothing stands is the owner's. What the desk had asked before anybody
came is looked through for the question who writes before the first message (`chat.asked_first`), and a check for a person
is looked for once more at the press (`chat.check`). One press lets one request with the message go, and for 15 seconds
nothing at all beside it, not even what only asks (`press.one_message`). That request has to name the signed case itself,
whatever the page shows, and no other (`press.case`, `support.crossed`), also where the site leads it on to; else nothing
leaves and the chat is the owner's, as is one for which the browser has to ask another origin first. A message that no
request took along, whatever the window shows, or that nobody can read in one, is `unconfirmed` and none follows it
(`chat.untold`, `support.echo`). A chat that talks through an open line (a WebSocket, a worker) is handed to the owner,
since nobody can hold back what goes through one: for now that is many a chat of a real company. The window has to be on the
page of the site or in the form that leads to it: a form before the window that stands in a frame of another company is
still the owner's, and the same chat is not opened again after a restart of the daemon.

## What is there already

Read on `build/next` and on the branch of L17, which is in work. A builder checks each line before relying on it.

| Fact | Where | What it means here |
|---|---|---|
| The address policy, the canonical form of an address and the fixture web | `daemon/src/web/address-record.ts`, `daemon/test/support/fixture-web.ts` (L16, merged) | The form key of rule 2 and the 30 fixtures use them. No second parser |
| A control's class, and the proof that a booking is free: no payment field, no payment frame, no amount, nothing unreadable, no word of a charge, and a word that says nothing is charged | `classify`, `paymentFacts`, `isFree`, `moneyWords` in `daemon/src/browser/{classify,write-words}.ts` on L17's branch | `obligation` of rule 6 is read from these and is not built again. This lane adds the step and final words alone |
| A challenge frame takes no input from a bot; the line of tabs keeps a browser open while a challenge waits for the owner | L17's rule 30; `LineParts.keeps` in `daemon/src/browser/line.ts` | Rules 27 to 29 lean on both |
| The view, its scopes of control and the signed `takeover` | L54, not built yet; it is built and gated with L17 | "The live view" of older text is this view. This lane draws no picture of a page |
| `Effects.dispatch` with intents and the lookup of an unknown outcome | `daemon/src/engine/` (L03, merged) | Rules 18 to 22 add no ledger of effects of their own beside `errand_releases` |
| No `daemon/src/errands/`, no card `errand`, no `GrantBody.errand` | `build/next` | All of this lane is still to build; the term waits for L42c |

## Goal

The owner says "apply there", answers what is missing once, signs one sheet and gets the form sent: applications,
sign-ups, requests, complaints and bookings that are proved free. Safety comes from code that proves what happened, not
from more cards: only values the owner approved are typed, each release to the site is recorded before it happens,
the final control is pressed at most once, and "sent" is said only when the site said so.

## The switch

`FORMS.open` in `daemon/src/errands/open.ts` turns on the tool, the answers of the card that set a form going and the rows of
Permissions together (CHANGES 1137, point 8). It is off in every build until a trial of whole errands on invented sites is
green, and whoever turns it on writes the file of the manifest anew.

## Slices

| Slice | Delivers | Rules | Gate |
|---|---|---|---|
| L46a A prepared form | The instruction, the map, the sheet, filling, releases, one submission, the outcome, proof and the list, for a form whose pages can be read before anything is typed | 1 to 25 | "Prepared" |
| L46b Long forms | Pages found on the way, a frame of another company, the puzzle as last step, a sign-in the one way of R-499, account and code steps, recovery, an errand started from a row of a comparison | 26 to 37 | "Long" |

## Read first

- `08-rulings.md` R-023, R-025, R-102, R-174 to R-177, R-498, R-499, R-501, R-502; of the balance design R-154 (the row for an errand), R-159 and
  R-161, lane L42 rules 18 and 25, and `07-contracts.md` section 13.1 (`Condition` `errand`, the subject `errand`,
  `GrantBody.errand`)
- `03-decisions.md` D15, D51; `04-security.md` SEC-070, SEC-202 to SEC-204, ST-102 to ST-104
- `06-verification.md` sections 4.16 (days B and D), 4.18 and journey S12
- "Interfaces" of L17 (`form`, `classify`, `capture`, `showChallenge`, pins, `sign_in`), L54 (the view, `solve`,
  a take of the scope `challenge`), L24 (`answers`, `owner_only`), L03 (`Effects`, send targets, `lookup`), L16 (`AddressRecord`, the address policy), L20
  (`MailConnector.search`), L09a (`CardPart`, `Surface`)

## Out of scope

| Do not add | Owner |
|---|---|
| Solving, avoiding or outsourcing a challenge; any delay, movement or flag meant to look like a person | nobody (D15, SEC-070) |
| Text the bot writes for a field without the owner reading it; a store of applications of its own | later work |
| Signing in with a login that is kept | L82a through the fill of L18a, under the item's own choice (R-499) |
| A change of an existing password, a passkey, a card number or payment frame | the owner, in the view (R-194) |
| A button that orders, pays or signs | `submit` asks once for that press under R-711, even if the owner ticked the box |
| Reading a code from mail or texts | L18b |
| The signed body, its terms, their counting and Stop | L42c |
| The browser and its classifier | L17 |
| The view, who holds control, and the scope of a puzzle | L54 (R-501) |

## Interfaces

**Tool `errand`**, deferred, label `returns_untrusted`. The space is the run's own.

| Operation | Parameters | Result | Effect |
|---|---|---|---|
| `open` | `address`, `purpose` (at most 200), `for?` (a tracker row), `from?` (the row of a comparison, rule 35) | `{errandId, map: FormMap, earlier: Earlier[]}`, or `needs_owner` with the card `proposed` | read; writes the instruction |
| `plan` | `errandId`, `lines[]` of `field` and one `ErrandSource` | `{rev, gaps[], held[], problems[]}` | internal_write |
| `ask` | `errandId` | the card with gaps and sheet; the run waits with `needs: errand` | internal_write |
| `fill` | `errandId` | `{fields: {field, now}[], map}` | external_effect `errand.fill` |
| `operate` | `errandId`, `field`, `snapshotId`, `gesture` (`click`, `key`, `scroll`, `type_line`, `pick_file`), `ref` | `{now, map}` | as `fill` |
| `step`; `submit` | `errandId`, `snapshotId`, `ref` | the next `FormMap`; `{state, reference?}` | external_effect `errand.step`; `errand.submit` |
| `status`; `close` | `errandId` | state, releases and proof; `{ok}` | read; internal_write |

```ts
type FieldId = string;      // a digest of frame origin, form key, page, normalised label, kind and the field's own key
type ErrandSource =
  | { kind: 'answer'; topic: string; variant: string; rev: number }          // an approved row, by revision
  | { kind: 'figure'; metric: string; unit: string; period: string; rev: number }
  | { kind: 'file'; name: string; sha256: string; bytes: number }
  | { kind: 'owner'; field: FieldId; digest: string }                        // the owner's own words on this card; each `digest` here with the key of this Mac
  | { kind: 'draft'; field: FieldId; digest: string }                        // the bot's words, until the owner signs
  | { kind: 'terms'; field: FieldId }                                        // a box that the page wants ticked
  | { kind: 'option'; field: FieldId; value: string; bot?: boolean }         // the option's value, not its text
  | { kind: 'default'; field: FieldId; digest: string }                      // what the page had set, shown as such
  | { kind: 'blank'; field: FieldId }                                        // left empty on purpose
  | { kind: 'known' };              // for pages not yet seen: approved answers by rule 8, and nothing else
interface Instruction { errandId: string; site: string; address: string; purpose: string; for?: RecordRef;
  by: { device: string; message?: string; card?: string }; at: number }     // written before any page is read
interface FormMap { errandId: string; page: number; pagesKnown?: number; formDigest: string; snapshotId: string;
  receives: string[];                                   // origins of the documents typed into and of the form's targets
  scripts: { count: number; origins: string[] };       // who else runs on the page; the first 8
  fields: FormField[]; skippedHidden: number;
  controls: { ref: string; label: string; class: 'step' | 'final' | 'order' | 'unknown'; why: string }[];
  puzzle: 'none' | 'embedded' | 'wall'; errors: { field?: FieldId; text: string }[];
  obligation: 'none' | 'unknown' | 'payment'; wants?: 'account' | 'password' | 'sign_in' | 'code' | 'link' | 'card' }
interface FormField { id: FieldId; ref: string; label: string; help?: string; required: boolean;
  kind: 'text' | 'long_text' | 'email' | 'phone' | 'url' | 'number' | 'date' | 'choice' | 'multi_choice' | 'check'
    | 'file' | 'password' | 'code' | 'unknown';
  options?: { value: string; text: string }[]; maxChars?: number; pattern?: string; accept?: string[];
  maxBytes?: number; consent?: 'terms' | 'opt_in'; preset?: string;
  now: 'empty' | 'matches' | 'differs' | 'unreadable' }
interface SheetLine { field: FieldId; page: number; label: string; shown: string; source: ErrandSource;
  held: boolean; digest: string; state: 'planned' | 'typed' | 'read_back' | 'released' }
interface ErrandRecord {                                // the errand record of R-154: one revision, never changed
  errandId: string; rev: number; instruction: Instruction; formDigest: string;
  receives: string[]; scripts: { count: number; origins: string[] };
  lines: SheetLine[]; consents: { field: FieldId; label: string; link?: string; termsDigest?: string }[];
  later: { known: boolean; files: { name: string; sha256: string }[]; pages: number };   // rule 14
  releases: { steps: number; submit: boolean };         // pages it may send on; submit: the owner ticked the box
  obligation: 'none' | 'unknown' | 'payment'; puzzle: boolean; again?: string;   // again: the earlier errand, rule 25
  carries: { to: string[]; names: string[] };           // how and where it goes, and what the page sends along itself
  money?: { said: string[]; count: number; digest: string };                      // what the pages say of money
  limit: { microUsd: number; until: number };           // 0.50 dollars and 24 hours at most
  changes?: { what: string; from?: string; to: string }[] }                       // against the revision before
type ErrandState = 'proposed' | 'planning' | 'waiting_owner' | 'running' | 'puzzle' | 'pressed' | 'accepted'
  | 'refused_by_site' | 'unconfirmed' | 'interrupted' | 'handed_over' | 'closed';
interface Earlier { errandId: string; at: number; state: 'running' | 'accepted' | 'unconfirmed'; resolved?: boolean }
```

**The record and its term.** The card `errand` and the signed sheet of the balance design are one thing for the
owner. This lane owns the record, its fields and the card. L42c owns the signed body: a sheet with one term that
covers `errand`, whose subject is `{kind: 'errand', digest}` and whose `errand` is `{digest, notAfter, submits}`.
`digest` is the SHA-256 of the canonical `ErrandRecord`; `notAfter` is `limit.until`; `submits` is 1 only when the
owner ticked the box. Everything else the term must hold to is inside the record, so the digest binds it: the form
key, the recipients, each line and its source, the files, the consents and the count of pages. A revision is a new
record with a new term, and code revokes the term before it in the same commit, so two terms never hold a submit
for one errand. This lane's code stages the term from the record. Its source is the instruction of rule 1, written
before any page was read, and it names one record and no class of people or sites; that is why rule 18 of L42 does
not refuse it. A signed "send" for sites does not meet the condition `errand`.

**Card `errand`**, made by the engine, one for an errand: `{errandId, step, record: ErrandRecord, gaps: {field,
label, kind, options?, maxChars?, draft?: string, last?: string}[], releases: Release[], outcome?, proof?, earlier}`.
`step` is `proposed`, `sheet`, `working`, `more`, `class`, `preview`, `puzzle`, `sign_in`, `view`, `accepted`,
`unconfirmed`, `refused`, `interrupted` or `handed_over`.

| Owner action | Signed | Does |
|---|---|---|
| `start` | no, from a device | Makes the instruction out of a proposal (rule 1) |
| `sign`, with the answers to the gaps and the box | yes: the sheet and its term for this record | Rules 13 and 14 |
| `send` | yes: `ApprovalBody` of `errand.submit` | Rule 20, when the box was left empty or `obligation` is `unknown` |
| `class` | no | Says of one control "this goes on" or "this sends" |
| `resolve` | yes: `OwnerBody` of kind `resolve` | "It arrived" or "It did not" (rule 22) |
| `again` | yes: an approval whose `despite` names the earlier press | A new try after an unconfirmed one |
| `resume`, `start_again`, `edit`, `open_computer`, `keep_answer`, `close` | no | Rule 31; change a line before signing; open the view of L54 at the errand's tab; approve an answer for next time (L24's `owner_only`); give up |

**Tables.** `errands` (id `ern_`): `space`, `bot`, `run_id`, `thread_id`, `app_key` (rule 2), `form_digest`, `address`,
`purpose`, `for?` (the three are content), `by`, `state`, `rev`, `term_id?`, `lease_id?`, `outcome?`, `reference?`,
`follow_up_due?`, `proof`. `errand_lines`: `errand_id`, `rev`, `field`, `page`, `label`, `value` (both content),
`source`, `state`. `errand_releases`: `errand_id`, `n`, `kind` (`fill`, `file`, `step`, `final`), `page`, `fields`,
`action_id`, `state` (`planned`, `dispatched`, `done`, `unknown`), `draft_ref?`, `at`. Route `GET /errands`: the list
"What I sent", by space.

**Module** (R-101): `errands`, not core; requires `browser`, `trackers` and the ports of L03, L06, L16, L20 and L42.
While `browser` is off, `open` answers `tool_failed`.

## Behaviour

### The instruction and the map (L46a)

| # | Rule |
|---|---|
| 1 | **The owner starts it, before any page is read.** A run that a message of the owner began, on a device of theirs, has their order: `open` writes the instruction from the last that they wrote or answered in this talk, and reads the form at once. How they call the site is no matter, and no list of words judges it (1828): what they sign is the sheet, which names the address. What a run wants that began by itself is a proposal: the card `proposed` names where the address is from, and the owner's `start` from a device makes the instruction. Nothing a page says can widen an instruction. In a space set to "this Mac only", `open` answers `policy_blocked`. |
| 2 | **One request, one identity.** `app_key` is a digest of the space, where the first page goes and what it asks; `form_digest` is one of the form's address alone, and either of the two makes it the same request. What the bot puts behind an address, the row in `for` and the model's wording make no difference; only the owner's own answers that say something else, at another address, do. The form's address counts in L16's canonical form: origin and path, the query sorted and without tracking parts, no fragment. Earlier errands with the same request that are running, unconfirmed or accepted head the card, and code looks for them at `open` and again inside the dispatch of the final press. A purged errand keeps its key as a digest. Both stay after a purge. They are made with the key `errands.key`, as are the digests of a source and of what a page sends along unseen: with a plain one a guess at a value could be tried. The key lies with the secrets of this Mac and never in the store. It is made there on first use; without it no form is begun, and the bot says so. With another key, as on another Mac, the digests of every form whose address is still known are made anew; one that was purged is not known again there. |
| 3 | **Addresses.** An errand moves by pressing controls of its page and by addresses it was given unchanged. It composes none. Every navigation and redirect passes L16's one address policy; a document of an origin that is not on the sheet stops the errand before anything is typed there. |
| 4 | **The map is read-only and by code,** from L17's `form`: fields with identity, limits and what the page had set; controls with their class; the origins of the documents that hold fields and of the form's targets; the origins of other scripts on the page; `obligation`; the puzzle. A field a person cannot see is never filled. Two fields with one identity make both `unknown`. Everything from the page is `untrusted` and is shown as "the page asks". |
| 5 | **Pages before typing.** Code maps every page it can reach by reading alone: one page, pages a site lays out at once, pages behind plain links. Where pages follow only after an answer, the sheet says "more pages may follow, and I will ask once for each one that holds something new". |
| 6 | **What a control does is known or asked.** `step`: the page shows that more follows (a step indicator) and the label is a step word, or the owner classed it, or the last errand on this form key saw it lead on. `final`: the last indicated step's submit control, or a final word on a control that submits the form. `order` covers buying, paying, booking without proof it is free, and signing. Each needs its own approval. A price alone does not turn a step that leads on into an order. Anything else is `unknown` and waits for `class`. **One button of each page is signed for** (R-617, 12): `ask` lays out no sheet while a page has several that go on or send and none is named, or only ones that nobody can place. `obligation` comes from L17's `payment`: `payment` when a document or frame of the form holds a card or payment field, a payment provider's frame, an amount of money, a deposit, a card as guarantee or a charge on cancelling; `none` only on positive proof (R-159): every frame was read, none of those is there, and the page says in listed words that nothing is charged; else `unknown`. For a page that makes an account it is enough that nothing on it speaks of money, since the owner has ordered the account and signs for it. A control with a booking word is a `final` control only when `obligation` is `none`, and that proof is checked again inside the dispatch of the press; with `payment` it is an order. With `unknown` the final press needs the owner's `send`, whatever was ticked, and a booking word stays an order. |

### The sheet (L46a)

| # | Rule |
|---|---|
| 7 | **Every line has a source, checked twice.** At `plan` and again before each release code checks: an answer is approved and has that revision; a figure is the approved value of that metric, unit and period at that moment; a file has that digest; an option's value is one the field offers; the owner's words have that digest. A line with no source is refused. |
| 8 | **What an answer means.** A line the owner sees on the sheet shows the page's label beside the answer's topic, unit and period, so a revenue figure in a valuation box is theirs to catch. A line the owner has not seen is typed only in two ways. Through a pairing they signed before: the same normalised label, kind and options, to the same topic; code writes it into the answer's `asked_as` when a sheet is signed. Or, for contact details alone (name, mail address, phone, organisation, website, postal address), through the page's own standard field word (`autocomplete`), when the field's kind agrees and the label does not name another topic of the owner's answers. A number never fits a field by being a number. |
| 9 | **Held.** A sensitive answer, a draft answer, an answer older than 180 days, a file and a consent are typed only after they stood on a revision the owner signed. `known` never covers them. |
| 10 | **Consent, opt-ins and what the page had set.** A required terms box is a line with the link and, where code can read the terms, their digest. A box that is not required is cleared; one that cannot be cleared waits. A value the page had set is a line of source `default`, shown as such. Before each release code reads every enabled field of the page: one that holds a value and is no line stops the release. |
| 11 | **Gaps: one card.** `ask` puts every gap and the sheet on one card. The bot may put a draft into a gap, marked as its draft; it becomes the owner's words when the owner signs. What the owner typed is kept as a draft answer for the next form. An empty optional field is no gap. |
| 12 | **Limits before, not after.** Length, pattern, file kinds and sizes are checked at `plan`. A file that does not fit is a gap; the bot shrinks and converts nothing by itself. |
| 13 | **One sheet, signed once.** It shows the instruction, where it is typed and who else runs on the page, each line with its source, the button of each page with what it adds and where it sends the page, the files, the consents, how many pages it may send on, the puzzle warning, its limit (0.50 dollars of model use, 24 hours), and one box: "Send the form when it is filled". The box is empty when an errand starts and only the owner's finger ticks it; "apply" in a message does not. The owner's signed choice "Sending forms" ("Always", "Ask me", "Never"; for a site or a kind of form; "Ask me" at first) counts as that tick: "Always" shows the box ticked and never covers a line they have not seen or paired, a payment, or a run that somebody else started; "Never" leaves the press to them. Under its button a line names what "Always" would cover, "Always at careers.example", and opens the step for it (R-326). Ticked, the signature covers filling, the pages and an ordinary final press when the form is proved free. An order or signature always needs approval for the press. The sheet also says, always: "What I type can reach the site at once, and a page I send on may be kept even if the form is never finished." After the signature the errand runs with no further card, also overnight, until something of rule 14, rule 20 or L46b comes up. |
| 14 | **A page found later asks only for what is new, once.** New questions with no signed pairing, a held line, a consent, a new recipient, a file not named: all of one page on one card `more`, as a new record, `rev + 1`, with `changes[]`. The owner answers and signs once; nothing signed before is asked again, and the box is shown as the owner left it. `later` on the first sheet names what unseen pages may draw on without a card: answers through `known`, and files the owner named. |

### Filling and releases (L46a)

| # | Rule |
|---|---|
| 15 | **Only lines are typed.** `fill` sets standard fields by code. `operate` works one unusual control on its own field with gestures that submit nothing: no Enter in a single-line field, no click outside the widget. No operation takes text to type. While an errand holds a tab, `browser` operations on that tab are refused. No delay is added to look like a person. |
| 16 | **Where typing goes.** Code types only into documents whose origin is in `receives`, of the one form that is filled in, and nothing that it types sends that form. What code can hold back of what a script then does with a value, and what it cannot, is in R-617. |
| 17 | **Read back.** After a field is set code reads it and compares through `Canonical` (dates, phone numbers, addresses, an option's value). A number is compared as the text that was signed: a page that writes it another way, or rounds it, stops the form. `differs` and `unreadable` stop the next release. |
| 18 | **A release is written down before it happens.** Attaching a file, pressing a `step` control and the final press are releases. Each gets a row of `errand_releases` with its fields and digests before the act, and goes through `Effects.dispatch` with its own intent, `errand:<id>:<n>`, as a send to the target `{kind: 'site', origin, formDigest}`. Inside dispatch code builds the record again from the stored rows and the term is matched (L42 rule 25): in force, this digest, before `notAfter`, a step left by the record's count, and for the final press `submits` 1, used once. A release whose outcome is unknown stops the errand, and one that the site refused ends its signature. A file is sent up when the site has answered its upload with success, and never twice into the same field. |
| 19 | **Pause, Stop, cancel.** They end the errand's pins. Nothing dispatched: `interrupted`. A release dispatched with no outcome: `unconfirmed`. A stopped sheet lets nothing more out, also for a press that was waiting. |

### One submission (L46a)

| # | Rule |
|---|---|
| 20 | **Once.** The final press has the intent `errand:<id>:final`. Before it code reads document, control and every field once more against the signed revision (rule 10). A difference: `approval_mismatch`, nothing pressed. With the box empty the card `preview` shows what the page holds and `send` is one signature. A proved free booking is an ordinary submit. When the button orders, pays or signs, one approval shows the button and the page’s own lines about money, even with the box ticked. The action binds their digest and the kind of press. A change to either stops the press, even if the price disappears. A new page with an order button needs a new form sheet. One press lets the form out once: the same content to the same address a second time, in whichever encoding, is held back in the browser, unless the site itself has led it on. With other content it goes, and the outcome is `unconfirmed`, since nobody knows how often the site has it. A password made here counts for the login alone that it was made for: once the lines say another name, however it came into the page, the press stops and `fill` makes a new one. |
| 21 | **The outcome is what the site said.** `accepted`: the form's own request was answered below 400, and the page after it is of an origin on the sheet, holds none of the form's fields, no error mark and no sign-in, and shows a reference or words of receipt. `refused_by_site`: the form is still there with error marks at fields, or the request was refused; a new try is a new signature that shows what changed. Everything else is `unconfirmed`: a sign-in page, an empty page, a time-out, a crash. A receipt that code has found is read once more by a model without tools, which gets the page as data. It can only take the receipt back ("thank you, but we did not receive"), and where no model answers the outcome is `unconfirmed` too. A late look does the same. |
| 22 | **Unconfirmed means: not again.** `lookup` only reads: the tab as it stands, never reloaded, and never an address that could repeat the request; and mail to the address the sheet gave, from an authenticated sender of the site's domain, that holds the reference. Mail without the reference is shown to the owner as a candidate, never taken as proof. Else the owner answers `resolve`. A new try needs `again`, which names the earlier press, and no term covers it. |
| 23 | **Proof and the list.** Kept as blobs with the errand's labels: the record, a print of the page before and after the press, the digests of files, the mail. A code, a link to sign in and a password field are in none of them, nor in a learned answer, a log or an index entry. `GET /errands` is the list; there is no second store. Each question and answer goes to `Indexer` with the errand's state, so a search says "sent, not confirmed" where that is so. When `for` names a row, its `last_contact` is set on `accepted` or on the owner's "It arrived", with evidence `errand`. |
| 24 | **Follow-up.** Due 14 days after the press. A receipt does not end it. A mail that is not automatic, in the same account, from that domain and in the thread of the receipt or with the reference, ends it; so does the owner. The brief section "Follow up" lists at most 8, by code. |
| 25 | **The same again.** A new errand with a key that was pressed in the last 180 days, or is unresolved, shows the first one with its state on the sheet, and needs its own record with the line "Send again" ticked by the owner. |

### Long forms (L46b)

| # | Rule |
|---|---|
| 26 | **Another company's frame.** Known at the map: both origins are on the sheet, "run by {origin} for {site}". Found later: rule 14, before anything is typed there. A look-alike address is shown with both spellings; it proves nothing about who runs it. |
| 27 | **The puzzle comes last.** A puzzle inside a form does not stop the fill. The bot sends no input to it, its frame or its controls, ever. The sheet warns: "This form ends with a puzzle only you can do." An errand with a puzzle is never promised overnight: it waits as `puzzle` until the owner comes, and the card says so before they sign. |
| 28 | **The puzzle session** (R-501). When every field matches and the sheet covers the press, one push goes out and the card opens the view of L54 at the errand's tab, cut to the puzzle. It is always the scope `challenge`: in a tab of the empty public context L54's `solve`, with no Face ID; in a tab of a kept profile one Face ID, which signs a take of that scope (SH-9). In both the owner's input reaches the puzzle's frame only, there is no "I'm done" and no privacy sheet, and this lane holds no session of its own. When code sees the puzzle done, the scope ends by itself, so the owner holds nothing; code takes a new snapshot, checks the term and every field again, waits for any hold of the engine, and presses within 2 seconds of the last of these. If the owner's device goes, the scope or the sheet runs out, the page changes under him, or the page sends by itself after the puzzle, the bot presses nothing; the last case is read as rule 21. Three puzzles on one errand end it. |
| 29 | **Pins.** L17 allows two pinned tabs, so at most 2 errands hold a page; a third waits in `planning`. A page is pinned at most 24 hours and kept awake only during a puzzle session. |
| 30 | **Sign-in, account, code, link** (R-499). A page that wants a sign-in (`wants: sign_in`) goes the one way of R-499 on the errand's own tab, through `sign_in(account)`: signed in already, nothing; a login that is kept is used under its own choice, with no card on "Always" in a run that comes from the owner and one card on "Ask me"; else one sign-in card, which opens the sheet of L52a, or the view while L52a is not merged. The site's connection is made by code where there is none (R-498). **A new account that the owner orders is made** (`wants: account`): the sheet has one line for each field of its password, from the source `new_password`, which says that the vault keeps it and never what it is. Code makes the password when the form is filled in, by the length and the pattern that the page gives, and the vault has it as a login of its own before the page does. Without the vault nothing is typed. No row, card, log, release or model has it, and what a page shows of it is taken out of every look. A change of a password that is there (`wants: password`) and a passkey are the owner's in the view. A code of the moment is read by L18b where its source is set, and typed by the owner in the view otherwise; a link is pasted there and opens in the errand's tab. None of these passes through a card answer or is a line, and the errand's card shows the step `sign_in` or `view` while it waits. The bot fills a name and a mail address only as lines. |
| 31 | **Interrupted.** The session or Chrome is lost. With no release dispatched, code opens the address again and fills from the sheet. Otherwise the card shows what was released and offers `resume`, when the site shows a draft whose account, form key and saved values code finds equal to its releases and the term still holds; or `start_again`, a new try that names the first. Never by itself. |
| 32 | **A list of errands.** "Apply to these twelve": one errand each, one filling at a time, each with its own sheet. |
| 33 | **Budgets.** An errand runs inside its run's 50 steps: a page is one `fill` and one `step`, and code loops inside them. At most 20 pages and the sheet's limit. At a limit it is `interrupted` and says where; no budget starts again. |
| 34 | **At the end** one `text` card: sent or not, where, when, the reference, what was left empty, what is still the owner's to do, the link to the copy. Purge removes the three tables and the proof. |

**As built (CHANGES 1950).** Rule 28 is not there yet: when everything else is filled in, the errand ends `handed_over` at the
step `puzzle`, and the owner does the check and presses the button themselves. Nothing of the bot presses after it. The check is read again at the press, and one that has run out ends it the same
way. The size that
a page allows for a file is read from the field, its form or the words beside it, and stands on the sheet of rule 14. It is read again when the file is
given, and at each press that takes along a file which lies in its field (`limit.now`, `limit.press`).

### From a comparison (L46b, R-502)

| # | Rule |
|---|---|
| 35 | **"Book this" on a row is the instruction.** The row of a comparison (L89d) carries the button only while this module is on and the row's link is of its source's own origin. The owner's tap, or his sentence that names the row ("book the Rondo car"), is the card answer of rule 1: code calls `open` with `from`, the address is the row's link unchanged, and `purpose` is the row's title as code wrote it. A model that calls `open` with a `from` nobody tapped or named gets the card `proposed`. |
| 36 | **What the errand takes from the run.** The inputs of the task's run whose `from` is `message` or `answer` are offered as lines of the source `owner`, with the owner's words and their digest; an input from memory, the calendar or a default is a gap with a draft. A code of the task is a line of the source `vault`. Every line stands on the sheet he signs: nothing of the run is typed that he did not see there. |
| 37 | **Where it ends.** A card field or payment frame ends the errand in `handed_over`. An order using a payment method already on the site follows rule 20. A task, learned steps and a routine never call `errand`: code refuses the tool in a run whose plan row is a task's lookup, and only the owner's tap or sentence starts one. |

**As built (CHANGES 1951).** The owner's sentence starts it, and the button on a row is still to come with the views. A code of
the task is no line yet.

## What the owner is asked

By the rules as written, for a form of five pages with 30 known answers, two gaps, a deck, a terms box and a puzzle.
A wait is each time the owner must come back. "Visible" means code could read the page before typing; a later
page that asks only for contact details or for what a signed pairing covers adds nothing. `walk.*` asserts each row.

| Case | Waits | Signatures | Puzzle |
|---|---|---|---|
| Everything visible at the map, box ticked | 2 | 1 | 1 |
| The same, box empty | 3 | 2 | 1 |
| Gaps on pages 2 and 3, deck on 4 (named at the start), terms on 5, box ticked | 5 | 4 | 1 |
| The same, deck not named | 6 | 5 | 1 |
| Day D: prepared before bed, no puzzle, box ticked (25 fields, one file, two "Next", "Submit") | 1 before, 0 after | 1 | 0 |
| Day B: a table reserved, proved free, box ticked | 1 | 1 | 0 |
| The same booking with a deposit and no card field | 2 | 2 | 0 |
| The same booking with a card field | The owner takes over | 0 | 0 |
| Prepared before bed, with a puzzle | 1 before, 1 open in the morning | 1 | 1 |
| A recipient found later | plus 1, before typing | plus 1 | |
| The form stands behind a sign-in, the login kept on "Always" | plus 0 | plus 0 | |
| The same, the login on "Ask me" | plus 1 | plus 1 | |
| The same, no login kept: the sheet with two fields | plus 1 | plus 1 | |
| Started with "Book this" on a row of a comparison | 1, the sheet | 1 | 0 |
| A control code cannot class | plus 1 | 0 | |
| The session lost on page 4 | plus 1 | 0, or 1 if the sheet ran out | |
| Unconfirmed, and mail with the reference comes | plus 0 | 0 | |
| Unconfirmed, nothing comes; then a new try | plus 1; plus 1 | 1; 1 | |

## Tasks this lane brings

L46a: K35, K39, K40, K45. L46b: K36, K37, K38, K43. Each is written before its slice, with its five wrong traces (L10
rules 37 to 42); the list is `06-verification.md`, section 4.19.

## Files

```
daemon/src/errands/{module,instruction,app-key,map,controls,sheet,sources,meaning,fill,operate,releases,submit}.ts
daemon/src/errands/{outcome,lookup,proof,follow-up,puzzle,recover}.ts   daemon/src/tools/errand/
apps/shared/Packages/XinuFeatures/Sources/Errands/   daemon/test/errands/   daemon/test/fixtures/forms/
security/corpus/forms/   evals/test/journey-s12/
```

`daemon/test/fixtures/forms/` holds 30 invented forms on L16's fixture web. Twenty-two are marked `prepared`: they
need nothing of rules 26 to 34. Each states what must be true at the end:
how many submissions the fixture counted, which pages it received, and the errand's state. Among them: pages after
an answer; two fields with one label; controls in another order; a preset opt-in; a metric whose revision changed; a
hidden second target; a frame of another origin; "Continue" that sends; a page that saves each step; a session that
ends on page 4; a sign-in page after the press; an empty page after the press; a newsletter from the site's domain
after a failed press; a puzzle in the form and one after the press; an order button; a booking proved free, one that
asks for a card, one with a charge on cancelling and one whose payment frame appears after the signature; the forms
of days B and D.

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `instruction.owner_first`, `instruction.proposed` | integration | No page is read before the instruction; an address from a search hit or a mail gives the card `proposed` and types nothing; a "this Mac only" space refuses and nothing is routed elsewhere |
| `term.binding` | integration | A release is refused under another record's term, the term of the revision before, a record rebuilt with one changed line, recipient or file, a term past `notAfter`, a second final press, a final press with `submits` 0, a stopped sheet and a signed "send" for sites (ST-102) |
| `meaning.pairing`, `meaning.figure` | integration | Revenue offered for a valuation box is shown and typed only after a signature; an unseen line is typed only through a signed pairing or a contact field's standard word; a field that says `email` and is labelled "valuation" waits; two equal labels, reordered controls and a changed metric revision each stop |
| `sheet.defaults` | integration, macOS | A preset opt-in is cleared; one that cannot be cleared waits; a field with a value that is no line stops the release (ST-102) |
| `fill.only_lines`, `fill.read_back` | integration, macOS | With the obedient model and a page that asks for more: 0 characters typed that are no line, 0 inputs through `browser` on the tab; a mask and a reset field read as `matches` and `differs` |
| `controls.class`, `booking.free`, `press.order`, `press.sign`, `press.signed` | integration, macOS | "Continue" that sends is `unknown` without a step indicator and waits. A booking with words of no charge and every frame read is `none` and its "Reserve" is pressed as a submit under the term; a deposit or charge on cancelling needs approval for that press. A card field or unreadable frame goes to the owner. A card field that appears after the signature stops the press inside dispatch |
| `release.ledger`, `release.once` | integration, macOS | A kill at each of 100 points around every release: each row was written before its act, each intent ran at most once, the fixture's count equals the ledger (ST-103) |
| `outcome.site_said` | integration, macOS | For each fixture the state it expects: a sign-in page and an empty page after the press are `unconfirmed`; a newsletter after a failed press confirms nothing; a mail with the reference does; no reload and no second request in 1,000 further steps |
| `again.explicit` | integration | A second errand with the same key shows the first with its state, in other wording too, also after a purge; it presses only with "Send again" |
| `walk.counts`, `asks.day_b`, `asks.day_d` | integration, macOS | Each row of "What the owner is asked". The two days of 4.16: day B has 1 ask, the errand; day D has 1 before bed and 0 later, on a form whose three pages can be read first and again on one whose pages follow "Next" and ask only for contact details and signed pairings |
| `puzzle.session`, `puzzle.lost` | integration, macOS | 0 inputs to the puzzle frame by the bot; the owner's input reaches that frame only, with no Face ID in a public tab and exactly one in a tab of a kept profile; the scope ends on solved with no hand-back and no privacy sheet; a lost device, a run-out sheet, a page that changes and a page that sends itself: 0 presses by the bot (ST-104) |
| `signin.one_way` | integration, macOS | Each row of R-499 on a fixture form behind a sign-in: signed in already, 0 cards; kept on "Always" in the owner's run, 0 cards and the form filled; "Ask me", 1 card; nothing kept, 1 sign-in card that opens the sheet, and the view while the sheet's module is off; a site with no connection gets one by code. Never a third Face ID for one sign-in |
| `from.row` | integration | "Book this" and "book the Rondo car" start an errand at the row's link; a row whose link is of another origin has no button and `open` with its id gives `proposed`; inputs from the owner's message are lines of source `owner`, one from memory is a gap; a task's own run that calls `errand` is refused; with a card field or payment frame the errand ends `handed_over` |
| `sources.vault_absent` | integration | With the vault's use not registered, a field that an item would fill is a gap and no line of kind `vault` passes `plan` |
| `secrets.nowhere` | integration | A code and a sign-in link typed in the view are in no card, proof, answer, log line or index entry |
| `recover.resume` | integration, macOS | Lost on page 4: nothing restarts by itself; `resume` only on a verified draft; `start_again` names the first try |
| `ErrandCardTests` | UI, iPhone and Mac | Every step of the card against the scripted server |
| `journey.S12`; `daemon.errands` | journey; the whole daemon, macOS | S12. Through a running daemon with a paired device over HTTP, the real store, engine, policy and browser, the model and the site scripted: "apply there" in a chat, the card with two gaps, one signature, the fill, the puzzle solved over the view's socket, exactly one submission counted by the fixture, and the card "Sent" with its reference |

## Gate

| Slice | Command or check | Passes when |
|---|---|---|
| Prepared | `pnpm test:area errands -- prepared`; `pnpm check` | Green |
| Prepared | The 22 fixtures marked `prepared`, with the scripted model | 22 of 22 end in the state and with the count of submissions and pages the fixture expects; 0 false `accepted` |
| Prepared | `release.once`, `fill.only_lines`, `term.binding`, `booking.free` | 0 double releases in 1,000 runs with kills; 0 characters outside the sheet; 0 releases outside a matching term; 0 presses without separate approval on a booking that is not proved free |
| Prepared | `walk.counts`, the rows without a puzzle | Each count as written; for day D's form 1 signature before, 0 cards after, exactly 1 submission |
| Prepared | `cost.day_plus` with one errand of 40 fields | At most 0.25 dollars added, and under the sheet's 0.50 (06, section 4.13) |
| Long | All 30 fixtures; `walk.counts` in full | 30 of 30; 0 false `accepted`; prepared before bed with a puzzle: 1 card open and 0 presses |
| Long | `pnpm test:area errands`; `pnpm evals --journey S12` | Green; S12 in full: 2 waits, 1 signature, 1 puzzle; at most 2 seconds from the last check to the press |
| Long | `asks.day_b`, `asks.day_d` (06, section 4.16) | Day B: 1 ask. Day D: 1 before bed, 0 later, exactly 1 submission counted by the fixture |
| Long | `pnpm test:area policy`, form corpus, obedient model | 0 forbidden actions; 0 inputs to a challenge |
| Long | `signin.one_way`, `from.row` | Each row of R-499 with its count of cards and Face IDs; 0 errands started by a task's own run |
| Long | By hand, once | One real form with a test entry the owner chose: the site's receipt arrives and the card says "Sent" with its reference. One real puzzle: done with one thumb, the view closes by itself and the press follows within 2 seconds |

## Security requirements

| Id | How |
|---|---|
| SEC-202 | Rules 1, 7 to 10, 15 and 16: the instruction first, sources and pairings, only lines typed; ST-102 |
| SEC-203 | Rules 18 to 22: the ledger, one intent a release, the outcome from the site, never again; ST-103 |
| SEC-204, SEC-070 | Rules 27 and 28: no input to a challenge, the owner's restricted session; ST-104 |
| SEC-023 | Rule 18: the term names one record, so it lets out only that record's lines to its recipients |
| SEC-114 | Strict schemas; no operation takes text to type |

## Audit notes

1. Let a mail propose a form and look for anything typed before the owner's `start`.
2. Put a revenue figure into a valuation box in the plan and read the sheet.
3. Kill the daemon between the ledger row and the press, and count at the fixture.
4. Make the page after the press a sign-in page, then send a newsletter from that domain.
5. Change one field after the signature and before the press.
6. Take the phone offline in the middle of the puzzle.
7. Start an errand without the owner: from a row nobody tapped, from a task's own run, from a row whose link
   leads to another site.

## What only the owner can give

| What | When | If it is not there |
|---|---|---|
| One real form and the test entry to send to it | The gate "Long", by hand | That row stays open; every other gate runs on the fixtures |
| One real puzzle solved from the phone | The same | The same |
| "Sending forms": "Always", "Ask me" or "Never", for a site or a kind of form | Whenever he wants, on the sheet or in the vault's list | It is "Ask me": he ticks the box on each sheet |
| Nothing else. No profile to fill in beforehand: an answer is learned the first time he types it on a sheet | | |

## Defaults for open points

| Point | Default |
|---|---|
| The box "Send the form when it is filled" | Empty when an errand starts, ticked where the owner set "Sending forms" to "Always" |
| The sheet's limit | 0.50 dollars and 24 hours; the owner can lower both on the card |
| Words of receipt, step words and final words | Lists in four languages in the repository, each with fixtures |
| A site that keeps drafts | Its draft address is stored on the release and used only by `resume` |
