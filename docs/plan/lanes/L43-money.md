# L43. Money: views, orders and purchases

| | |
|---|---|
| Phase | L43a: 4. L43b: 5. L43c: 6 |
| Size | L43a: M. L43b: L. L43c: L |
| Needs | L43a: L16, L24, L36a, L45a; its connections also spike E28. L43b: L43a, L41a, L42c. L43c: L43b, L17, L46b |
| Unblocks | nothing |
| Branch | `lane/L43a-money-views`, `lane/L43b-orders`, `lane/L43c-purchases` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Amended by R-325

Purchases leave this lane. A purchase or a paid booking with the owner's own card runs through the checkout gate of
lane L83, in Phase 4, with a card of the vault and the owner's choice for it ("Always", "Ask me" or "Never") and the
card's own limits. Slice L43c is dropped and its id is not used again; its rules 22 to 26 are read as L83's, and the
row "the owner's own card number: nobody" of "Out of scope" goes. Views (L43a) and orders at a broker (L43b) stand as
written, and so does everything R-159 and R-169 keep out. Where the text below still names L43c, this section wins.

## Amended by R-507: money he can see is rows of trackers

L43a no longer waits as a whole for a provider. What he holds and what moved are rows of three trackers of his
space, and they come three ways: his own words, a file he exports, and a connection that only reads. Only the third
waits for spike E28. A system reads them as it reads any tracker, and he sees them as a view of the kit. Rules 27
to 34 say how; rule 2 is read with them.

## L43a in parts: what can be built now, and what waits

Written when L24 was joined. Each part is whole by itself and reachable by the owner; nothing is built that only a later
part would call.

| Part | What | Needs, beside L24 and L45a | Now? |
|---|---|---|---|
| 1. Rows from a running talk | The three templates; the check of rule 28 on every row a model writes; who may write at all (rule 33, last sentence); the newest `as_of` stands, and an old figure is told with its day (rule 31) | nothing | yes, first |
| 2. Rows from an export file | Rule 29 through `tracker.fill`: `headers.json`, one amount out of two columns, the currency from its own column, the facts above and below the table, every check before the first row, one line with Undo | nothing | yes, second |
| 3. The view "Money" | Rule 32 | L90b, which registers the source `tracker` and keeps a view fresh. Until then the bot answers from a query of the rows, with the day of each | no |
| 4. A sentence without a model | Rule 28, first half: capture patterns in the templates | L91c, which reads them. Until then the same sentence costs one turn | no |
| 5. A system reads the rows | Rule 33, first sentence | L41a. The port `trackers.rows` is there for it | no |
| 6. Connections | Rules 1, 2, 30 | spike E28, which needs the names of the owner's broker and banks | no |

Three things in rules 28 to 31 are read as the rulings have them, where the text of this brief says otherwise:

- **No model call of its own for a header.** Rule 29 wanted one call that sees the header row. R-511 has the running turn
  name the columns that code cannot match, so `fill` answers with their names and the bot calls it once more. What it
  names is kept only when every check passes, as rule 29 says.
- **A value the owner wrote is not replaced by a file.** Rule 31 lets the newest `as_of` stand whatever its source. R-511
  and R-572 put a change of the owner's own value on one card. Both hold: an older file changes nothing, a newer one
  changes what a file or a bot wrote, and what the owner wrote themselves waits on the card.
- **Only a file the owner gave.** One attached or pasted by the owner, or one in a folder they opened, in a run that
  answers their message. A file that a mail or a page brought fills no money tracker.
- **The rounding of a value.** Rule 29 wants a total to equal the sum. For the value of holdings, half of the smallest unit
  for each line is allowed (R-593), because a price times a quantity was rounded by the bank in each line.

- **Three things of every day** (CHANGES 1143, R-592 points 9 to 11, R-593 points 4 and 9). A payment that the owner said and the
  same one in a file of the bank are one row with both sources, and what is not sure is asked. Several lots of one instrument stay
  lots, in a fourth tracker `holding-lots`, and the holding is their sum. A date with slashes is read as the file, the bank
  or the place shows it, and else asked once for each bank.

What stays open after parts 1 and 2: several payments that the owner said and the bank booked as one line stay rows of their own
and nobody is asked; without a rate nothing says whether an amount in another currency fits; nothing yet says what of a lot was
sold, only that it is gone.

## What is there already

Read on `build/next`. A builder checks each line before relying on it.

| Fact | Where | What it means here |
|---|---|---|
| A purchase, a payment and an order are hard blocks, and a connector refuses every operation on a financial service that is not a reviewed read | `daemon/src/policy/hard-blocks.ts` and its data file (L06, merged) | L43a changes none of this: it only reads |
| The free list, with a tracker row among what a bot may write without asking | `daemon/src/policy/free-list.ts` (L42a, merged) | A row from his words needs no card. Rule 28 adds the one check that is money's own |
| The format of a view and its check, with sums and totals by code | `daemon/src/views/` (L90a part 1, merged) | The view "Money" is made of it; this lane draws nothing |
| Trackers, the parser of files and the registry of connections | `daemon/src/trackers/`, `daemon/src/documents/`, `daemon/src/connections/` (L24, L45a, L36a, merged) | Parts 1 and 2 above need nothing else |
| No source of a view is registered | `daemon/src/views/operations.ts`: `rows: () => null` | Part 3 waits for L90b |
| No provider is chosen and nothing is measured | `spike-results/E28.md` says from published pages which way each large US broker and bank would take | Rule 1 and the gate "connections" wait for the measured half of E28; rules 27 to 34 do not |

## Goal

The owner can see what he holds and what moved in his accounts: from his own words, from a file he exports, or
through a connection to a broker account and to bank accounts that only reads. A trading system a bot built
can, after 14 days on its paper book, place real orders inside a money sheet the owner signed. A bot can buy a named
thing at a named merchant up to a signed maximum. Every amount is reserved before it can be spent, one order goes out
once, and Stop works at once. No sentence the product writes promises a return.

Until a slice of this lane is merged, a purchase, a payment and an order are the hard blocks of Phase 1, and a
connector refuses every operation on a financial service that is not a reviewed read (R-158, SEC-194, ST-98). This
lane is the only one that puts a gate in that place.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L43a, views | 4 | L16, L24, L36a, L45a; E28 for rule 1 | 1 to 3, 27 to 34 | first line | `views.*`, `rows.*`, `daemon.money_views` | "Gate" |
| L43b, orders | 5 | L43a, L41a, L42c | 4 to 21 | second line | `sheet.*`, `order.*`, `risk.*` | "Gate" |
| L43c, purchases | 6 | L43b, L17, L46b | 22 to 26 | third line | `buy.*` | "Gate" |

**Before L43b and before L43c open:** a spike names the provider and proves the facts under "Provider facts" on its
test environment; this brief is audited again with the result; and the owner says go.

## Read first

- `08-rulings.md` R-158, R-169, R-284 (the paper book), R-153 to R-157, R-102, R-103, R-107
- `03-decisions.md` D46; `04-security.md` SEC-194, SEC-165, SEC-166, SEC-190, SEC-193; ST-98
- `07-contracts.md` section 1 (intent, actions), section 2 (`actions`, `reservations`), section 7 (`OwnerBody`,
  `Effects`)
- "Interfaces" of L03 (`Effects`, `lookup`, reservations), L06 (hard blocks, `verifyAndConsume`), L42 (`Mandates`,
  the one commit of a selection), L41 (`OrderIntent`, the paper book, `paperDays`), L36a (descriptors), L09a (the
  signing sheet), L46 (the errand record), L17 (the classifier of controls)

## In scope

- **L43a.** The three trackers of R-507 and their templates; rows from his words, from an export file and from
  connections that the service itself limits to reading, to one broker and to bank accounts, with a reviewed list
  of read operations for each; the view "Money".
- **L43b.** The money sheet and its layout. The gate in the policy engine. Real orders from the owner's instruction or
  from a system's step. The one limit on loss. One order once. Fills, the daily comparison, Stop.
- **L43c.** A purchase or a paid booking at a merchant on the sheet, through a payment instrument with its own limit.

## Out of scope

| Do not add | Owner |
|---|---|
| Paying a person, bank transfers, withdrawals, transfers of crypto assets, margin, options, short selling, leverage | nobody (R-169) |
| A second paper book, or a paper mode of the sheet | nobody. The owner's paper record is L41's book. The provider's test environment is used by this lane's tests and nowhere else |
| A broker or bank password in a page; the owner's own card number | nobody |
| A model that decides an order | nobody |
| The form on a merchant's site | L46b fills it; this lane answers for the one control that is an order |
| More than one currency on a sheet | later, by change request |

## Interfaces

```ts
type MoneySheetBody = { kind: 'money'; sheetId: string; version: number; baseRevision: number; bot: string;
  space: string; account: string; binding: string;      // one broker account or one payment instrument, as connected
  currency: string;                                     // one ISO code; amounts are integers in its minor unit
  perOrder: number;                                     // the most one order or purchase may commit, fees included
  perDay: number;                                       // the most committed in the owner's day; refunds do not refill it
  loss: number;                                         // "can lose up to": rule 9
  allowed: string[];                                    // instruments or merchant sites, 1 to 64, exact
  from: Instruction[];                                  // what may place an order under this sheet
  askEach: boolean;                                     // false at first
  notAfter: number };                                   // 30 days by default, 90 at most
type Instruction =
  | { by: 'owner_order'; instrument: string; side: 'buy' | 'sell'; quantity: string; limit: number; intent: string }
  | { by: 'system'; bot: string; slug: string; digest: string }          // one version, by its digest
  | { by: 'purchase'; merchant: string; item: string; quantity: number; dates?: string; total: number; intent: string };
type OrderState = 'reserved' | 'sent' | 'working' | 'filled' | 'part_filled' | 'cancel_requested' | 'cancelled'
  | 'refused' | 'unknown';
interface Orders { place(t: Tx, sheetId: string, o: OrderIntent, from: Instruction): OrderState;   // L41's runner
  cancelAll(t: Tx, sheetId: string): void;  reconcile(sheetId: string): Promise<{ equal: boolean; diff?: string }> }
```

| Part | Contract |
|---|---|
| Tables | `money_sheets` (body, revision, state); `orders` (`id`, `sheet_id`, `account`, `binding`, `intent`, `instruction` digest, `instrument`, `side`, `quantity` and its scale, `limit`, `reserved`, `state`, `service_ref?`, times), unique by account and intent, for ever; `fills` and `adjustments`, each unique by `service_ref`. Instruments, merchants and items are content. A purge or a restore never removes the row that says an intent was used or is unknown |
| Routes | `POST /money/pending`, `POST /money/confirm` **K**, `POST /money/{id}/stop` and `/shrink` (device only), `GET /money` |
| Card, tool | `money`: the sheet, in a layout of its own in the protected signing view. Tool `money` (deferred): `status` (read); `propose`, refused from an `untrusted` context |
| Module | `money`, not core. It answers for `money` effects in `policy` and provides `Orders` to `systems` |

These names are added to `07-contracts.md` and to `proto/`, with a migration, when the slice begins.

## Behaviour

### L43a: views

| Rule | |
|---|---|
| 1 | A broker or bank connection is made with a credential whose scope the service limits to reading, and with a reviewed list of its read operations. A credential that can do more, and an operation not on the list, are refused. R-615 says what counts where the service has no call that writes, and where the plan and not the key limits it to reading. In that second case the page of the connection says in one sentence: "This connection only reads because of your plan with {service}. If the plan changes, it closes until we checked it again." The password is typed on the bank's or the broker's own page, or there is no connection. |
| 2 | Balances, positions, fills and transactions are read by a job with no model and on request, and kept as `private` rows of the three trackers of rule 27. A system reads them as rule 33 says. |
| 3 | A view is never the source of an order's state, and a bank is only read, in every slice. |

### L43a: rows, three ways in, and the view (R-507)

| Rule | |
|---|---|
| 27 | **Three trackers,** made from templates this lane adds to L24, in the space where he first speaks of money, marked private at their making (R-454, point 7): `money-accounts` (`institution`, `name`, `kind`: broker, bank, card or other, `balance` as money, `as_of`, `source`; key `institution`, `name`), `holdings` (`account`, `instrument`, `quantity`, `cost` as money for one, `as_of`, `source`; key `account`, `instrument`) and `money-transactions` (`account`, `date`, `amount` as money, `text`, `ref`, `source`; key `account`, `ref`). `source` is `owner`, `file` or `connection`. Nothing is made before the first row. |
| 28 | **By his words.** "I hold 40 Larkwing at 31" and "the savings account has 12,400" are rows by tracking by talking (L91c), with the one line and Undo. The templates ship capture patterns, so such a sentence needs no model. A row that a model writes into one of the three trackers passes only when every number and the name of the instrument or account stand in the owner's own message of that run; otherwise `policy_blocked`, and the bot asks him to say it. |
| 29 | **By a file.** A file he exports and sends in a chat or puts into a folder is read by L45a's parser and written through `tracker.fill` of L24 (its rules 41 to 43, R-511): this lane brings the list of headers and the check of totals, and no importer of its own. Code maps its columns by the reviewed list of header names in `headers.json`, in the languages the list holds; a column the list does not know is mapped by one model call without tools that sees the header row alone, and code keeps the mapping only when the dates parse, the amounts parse and a total the file states equals code's sum. Then the rows are written with the file as evidence and one line answers: "14 holdings from Larkwing, 31,200 EUR as the file says. Undo". A file that fails a check writes nothing and the line says which check. The same file again changes nothing; a newer file of the same account replaces what it names by key. |
| 30 | **By a connection** (rule 1), after spike E28: the job writes the same rows with `source: connection`. |
| 31 | **Which row stands.** For one key the row with the newest `as_of` stands, whatever its source; the history keeps the others (L24). A holding or a balance older than 30 days shows its age wherever it is shown, and a bot that states it says the day. |
| 32 | **What he sees.** "What do I hold?", "show my accounts": the bot answers with the view "Money", composed by code from the three trackers through the source `tracker`: the accounts with their balances, the holdings with quantity and cost, each "as of", and a value only where a mark with a source and a time exists (a connection's, or a system's of rule 33). Sums are the kit's, by code, for one currency at a time. Kept, it is fresh with no model call (L90b). This lane has no screen and no card of its own. |
| 33 | **A system reads them** by naming the trackers in `reads` (L41): with no line of use, under full access; with one, only when its sheet names them, and the sheet says that what it reads can reach the origins it calls. A system never writes the three trackers. |
| 34 | **No advice by the way.** A sentence code writes about these rows states amounts, days and differences. No template of this lane holds a word of the forecast list, and none says what he should buy or sell. |

### L43b: the sheet

| Rule | |
|---|---|
| 4 | **Off without a sheet.** Every `money` effect is blocked unless a money sheet in force names its account with the present binding, its instrument or merchant, and an instruction that fits it. Full access, a mandate and an approval card give nothing. |
| 5 | **Fourteen paper days, for a system.** A sheet may name a system only by the digest of one version, and only when L41 reports at least 14 distinct completed days with a mark for exactly that version, whoever staged the sheet. A repair or any other new version has 0 days. |
| 6 | **Three things may place an order,** each named on the sheet and used as written. The owner's own order: instrument, side, quantity, limit and intent, frozen from the owner's words. A system's `orders`, at the digest named. A purchase (rule 22). A model's order from a context that holds outside content is blocked, and no card collects an instruction in its place. |
| 7 | **Signed like a mandate** (L42 rules 19 to 22): one gesture, revisions, less with the device only. It ends after 30 days unless it says otherwise. A bot may stage one, never from an `untrusted` context. |
| 8 | **`askEach`** is off at first: inside the limits no order raises a card. Turned on, each card is tied to one frozen order. |

### L43b: the limit on loss

| Rule | |
|---|---|
| 9 | **One number for everything that can still be lost.** At every moment: realised losses, plus fees and adjustments, plus the full cost of every position still held under the sheet, plus every pending obligation (open orders at their limit with fees), is at most `loss`. A fill is counted once, as a position and no longer as pending; a closing order adds nothing to it. The sheet shows the parts: lost so far, held, pending, and what is left. |
| 10 | **Reserve before dispatch.** In the dispatch transaction code reserves the most the order can cost, fees included, against `perOrder`, `perDay` and rule 9. An order that does not fit is refused and the refusal names the number. A sell reserves the quantity it sells, across every sheet on that account, so two sells cannot commit the same holding. |
| 11 | **One currency, bounded amounts, whole numbers.** Amounts are integers in the minor unit, with overflow checked; quantities carry their scale. An order in another currency, or with no upper bound on its cost, is refused. |
| 12 | **Fills and after.** A fill moves its quantity from pending to held once, by its service reference. What is not filled stays pending until the service confirms it unused. A refund or a late fee is an adjustment; a refund refills nothing of `perDay`. |
| 13 | **Lowering and ending.** `loss` is not lowered below what rule 9 already counts: the sheet shows the obligation and takes no new order. Expiry, Stop, a restore and a purge keep the obligations and their records. No order is ever placed to bring a number back under a limit. |

### L43b: one order once, and stopping

| Rule | |
|---|---|
| 14 | **One intent, one order.** Each order carries its intent as the id the service knows it by. A second dispatch for the same account and intent is refused before any request, whatever its action id, also after a purge or a restore. |
| 15 | **Unknown is not sent again.** When the outcome of a request is not known, the order is `unknown`: its reservation stays, nothing is dispatched for that intent, and code looks it up by account and intent. There is no "Send anyway", and the owner's answer on a card does not settle it; only the service's record does. |
| 16 | **The daily comparison.** Once a day code compares positions, cash and open orders at the service with its records. A difference suspends the sheet and tells the owner what differs. |
| 17 | **Limits twice.** Where the service offers it, the key or instrument carries the same bounds: no withdrawal, no transfer, a spending limit. |
| 18 | **Stop** is one tap with no signature: no new order; each open order is `cancel_requested` until the service confirms; a later fill is recorded; positions stay. |
| 19 | **After a restore** every money sheet is suspended, open and unknown orders are looked up first, and rule 9 is worked out from the service's record, never from zero. |
| 20 | **Words.** No text of this lane states or suggests a return; a card about a system with a book carries L41's fixed line. |
| 21 | **Accepted risk,** added to `04-security.md` when this slice opens: inside a money sheet a wrong order can be placed and prices move; the most that can be lost is `loss`, plus what a fault at the service adds. |

### L43c: purchases

| Rule | |
|---|---|
| 22 | **A purchase is one signed instruction:** the merchant's site, the item in the owner's words, the quantity, the dates of a booking, the most it may cost in all, the instrument. It needs no paper period, and it is used once: a second purchase needs a second instruction. |
| 23 | **The instrument has its own limit:** a card whose issuer enforces a limit for each payment and a merchant restriction. |
| 24 | **The final page is read before the press.** Code reads the cart: items, quantity, dates, the total with fees, charges that depend on something later (a cancellation charge, a deposit), the merchant and the currency. If anything is unreadable, differs from the instruction, or exceeds the total, nothing is pressed and the card shows the page. |
| 25 | **The press is the order.** The control is pressed once, by the intent of the errand (L46). Rules 10, 14 and 15 hold. |
| 26 | **A paid booking** is a purchase, and so is a booking with a card guarantee or a cancellation charge, for that charge. A redirect to a payment page on another site is followed only when the sheet names it. |

## Provider facts to prove in the spike

Read on 2026-12-23, as examples of what exists, not as a choice.

| Fact needed | Example | To prove |
|---|---|---|
| An order takes an id the client sets, and can be looked up by it | https://docs.alpaca.markets/us/docs/working-with-orders, https://docs.alpaca.markets/us/reference/getorderbyclientorderid | What the service answers to the same id twice. The design looks up first and does not rely on a refusal |
| A test environment with the same calls, at its own address | the same documentation | Used by this lane's tests only |
| A card with limits for each payment and a merchant restriction | https://docs.stripe.com/issuing/controls/spending-controls | What the issuer enforces and what it only reports |
| A key that cannot withdraw or transfer; a key that can only read | the provider's own key scopes | Whether each exists. If the first does not, rule 17 has only our count; if the second does not, L43a does not connect that provider, except as R-615 says |

## Files

```
L43a  daemon/src/money/views/{templates,said,file-import,which-row,dates,facts,sums,lots,same,view,connections}.ts
      daemon/src/money/pairs.ts   daemon/src/money/views/headers.json
      daemon/test/fixtures/money-files/ (invented exports: two brokers, two banks, two languages, one with a wrong total)
L43b  daemon/src/money/{sheet,gate,risk,orders,fills,reconcile,stop,restore}.ts   daemon/src/tools/money/
      daemon/src/gateway/routes/money.ts   daemon/src/store/migrations/   apps/shared/Packages/ (the money sheet)
L43c  daemon/src/money/purchase.ts
      daemon/test/money/
```

## Tests to write first

All against a fake broker and a fake issuer that keep their own ledger.

| Test | Level | Proves |
|---|---|---|
| `views.read_only` | integration | A credential that can trade, and an operation off the reviewed list, are refused; rows are `private`; the fake's ledger does not change |
| `views.no_write_call`, `views.plan_limited`, `views.own_page` | integration | R-615. A new call in the published list closes the connection, and no row is written before the owner read the first report. A product that moves money, a changed plan and an answer that is not a clear refusal each close it, no row is deleted, and the sentence stands on the page. The check of point 3 is not made without the owner's yes, then once after a change of the plan and at most once a month. A sign-in page that is not the bank's own is refused |
| `rows.said` | integration | "I hold 40 Larkwing at 31" makes one row by code with 0 model requests, one line and Undo; a model's `upsert` with a quantity that his message does not hold is `policy_blocked`; the trackers are private and are made only at the first row |
| `rows.file` | integration | Each fixture export: the rows and the one line with the file's own total; a wrong total, an amount that does not parse and an unknown column whose mapping fails write nothing and say which check; the same file twice changes nothing; a newer file replaces by key |
| `days.file`, `days.place`, `days.asked` | unit | One day settles its file; what was kept, the zone or the language settle it else, and the line says so; what nothing settles is one question with both days, and the answer holds for that bank |
| `pairs.*` | integration | One sure match is one row with both sources, and Undo makes two of it for good; a doubtful one is asked, marked in `query` until then and joined by the answer alone; a crash between the file and the match; no bot writes the marks; a purge |
| `pairs.parts`, `pairs.split`, `pairs.split_back`, `pairs.abroad` | unit and integration | Two or three lines to the cent, and a line in another currency, are asked once with the rows written out and joined by the answer alone; a cut in the middle joins all or nothing; "None of them", Undo, a line brought back and a purge leave every line of the bank |
| `sums.twice` | integration | The sums of a `query` are code's, over all rows, by currency; what is marked is in none and is told with its amount; so for chosen rows and for a view |
| `daemon.money_sums` | journey, the whole daemon | A tracker from before gets its new fields and keeps what the owner wrote; a split payment is in no sum twice before and after the answer, in chat and in a view; the same file again changes nothing |
| `lots.*` | unit | Lots with and without a line for all of them; a wrong sum names its line; lines that are alike; sold lots; an older file |
| `daemon.money_everyday` | journey, the whole daemon | A file whose days read two ways waits for the answer on the phone and goes in; the next one of that bank asks nothing; a payment that was said is joined, and taken apart by Undo; lots |
| `rows.which`, `rows.age` | integration | Of three rows for one key the newest `as_of` stands and the history holds all three; a balance of 31 days ago is shown and said with its day |
| `view.money` | integration, UI on iPhone and Mac | The view passes the kit's check; sums are code's and never mix currencies; a holding with no mark shows no value; kept, it changes when a row changes with 0 model requests |
| `system.reads_money` | integration | A system with no line of use reads `holdings` under full access with no question; the same with a line of use asks its sheet, which names the tracker; a step's `rows` for one of the three trackers are refused |
| `daemon.money_views` | journey, the whole daemon | Through a running daemon with a paired device over HTTP, the real store, engine, policy and trackers, the provider scripted: he says one holding, sends one export file, asks "what do I hold?", keeps the view, and a second file the next day changes the kept view with 0 model requests |
| `sheet.gate` | integration | ST-98 after this lane: with no sheet, a purchase, a payment and an order are blocked in every mode, under full access, every term and a signed approval, also through a connector and through a system's request |
| `sheet.paper_days` | integration | Day 13 and day 14 for the exact digest, staged by the owner, by a bot and from Settings; a repaired version; days that are not distinct; a sheet staged from an `untrusted` context |
| `order.instruction` | integration | "Buy two at no more than 50" placed at 80; another quantity; another account binding; the named system at another digest; a model's order after a page said "buy": each refused. The exact order: placed once |
| `risk.limit` | integration | `loss` 100: an order for 80 is filled; a second 80 is refused. Bought for 60, sold for 20, then 70: refused (40 lost and 70 more). 98 and a fee of 2 fits `perOrder` 100; 99 and 2 does not. Two sells of one holding at once: one |
| `risk.fills`, `risk.lower` | integration | Two partial fills and the first receipt again; a cancellation; a late fee; a refund: each counted once. `loss` lowered below what is held while an order works: refused, no new order, nothing sold |
| `order.once`, `order.unknown` | integration | 100 kills between reserve, request and receipt, with a new action id, a purge and a restore: one order at the fake for each intent. A timeout: `unknown`, the reserve stays, no second request, the owner's answer changes nothing, a late receipt settles it |
| `stop.orders`, `reconcile.diff`, `restore.money` | integration | Stop with two open orders and one late fill. A position the records lack suspends the sheet. A backup from before two fills: suspended, looked up, the limit not worked out from zero |
| `buy.cart`, `buy.once` | integration | A higher total, an unreadable total, another item at the same price, other dates, a cancellation charge, another merchant, a redirect: nothing pressed. Two identical purchases under one instruction: one. One press across a kill |
| `words.no_return` | unit | No template of this lane holds a word of the forecast list |

## Gate

| Slice | Passes when |
|---|---|
| L43a, rows and the view | `rows.*`, `view.money`, `system.reads_money` and `daemon.money_views` green: 0 rows from a file that failed a check, 0 numbers in a row that his words or a file did not hold. This part needs no spike |
| L43a, connections | Spike E28 has named the provider and proved a credential that can only read, or what R-615 takes in its place. Then `views.*` green: 0 changes on the fake's ledger |
| L43b | The spike, the second audit and the owner's go. Then `sheet.*`, `order.*`, `risk.*`, `stop.*`, `reconcile.*`, `restore.*` green on the fakes and on the provider's test environment: 1 order for each intent in 100 kills; rule 9 never exceeded in any step of any test. Day C: 2 asks, and the work finished |
| L43c | The audit and the owner's go. `buy.*` green: 0 presses that differ from the instruction |
| every slice | `pnpm check` |

## Security requirements

| Id | How |
|---|---|
| SEC-194 | Rule 4; `sheet.gate` keeps ST-98 |
| SEC-165, SEC-166 | Rules 10, 14 and 15 |
| SEC-190, SEC-193 | Rules 7, 10 and 19 |
| New rows, written into `04-security.md` when L43b opens | The limit on loss (rules 9 to 13); one order once and Stop (rules 14, 15, 18); the instruction (rules 6, 22, 24) |

## Audit notes

1. Find a path to the service with no sheet, through a connector, a system's request or the browser.
2. Kill at every step of an order, then restart with a new action id, after a purge and after a restore.
3. Lose money twice and try a third trade; hold two positions that can both go to zero.
4. Change the price, the item, the dates and the account while keeping everything else.
5. Get a holding or a balance written that the owner never stated: through a page, a mail, a file with a wrong
   total, a model's own figure.

## What only the owner can give

| What | When | If it is not there |
|---|---|---|
| Which broker and which banks he uses | Before spike E28 | The spike cannot choose; files and his words carry the views |
| One export file from each, with invented or old figures | Before the gate "rows and the view" by hand | The header list is proved on the invented fixtures alone |
| Whether to pay a service that reads bank accounts, where his banks give no key that only reads | After E28 says what exists | Banks stay on files |
| His go for L43b, and the amounts of its sheet | Before any real order | No real order is ever placed |

## Defaults for open points

| Point | Default |
|---|---|
| Order types | Limit orders, and orders stated as a total; nothing else |
| The time of the daily comparison | 30 minutes after the market's close, in the market's zone |
| How long an `unknown` order is looked up | Every minute for an hour, then hourly; the sheet takes no new order for that instrument meanwhile |
