# L43. Money: views, orders and purchases

| | |
|---|---|
| Phase | L43a: 4. L43b: 5. L43c: 6 |
| Size | L43a: M. L43b: L. L43c: L |
| Needs | L43a: L16, L36a, a spike on providers. L43b: L43a, L41a, L42c. L43c: L43b, L17, L46b |
| Unblocks | nothing |
| Branch | `lane/L43a-money-views`, `lane/L43b-orders`, `lane/L43c-purchases` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Amended by R-325

Purchases leave this lane. A purchase or a paid booking with the owner's own card runs through the checkout gate of
lane L83, in Phase 4, with a card of the vault and the owner's choice for it ("Always", "Ask me" or "Never") and the
card's own limits. Slice L43c is dropped and its id is not used again; its rules 22 to 26 are read as L83's, and the
row "the owner's own card number: nobody" of "Out of scope" goes. Views (L43a) and orders at a broker (L43b) stand as
written, and so does everything R-159 and R-169 keep out. Where the text below still names L43c, this section wins.

## Goal

The owner can see a broker account and bank accounts through connections that only read. A trading system a bot built
can, after 14 days on its paper book, place real orders inside a money sheet the owner signed. A bot can buy a named
thing at a named merchant up to a signed maximum. Every amount is reserved before it can be spent, one order goes out
once, and Stop works at once. No sentence the product writes promises a return.

Until a slice of this lane is merged, a purchase, a payment and an order are the hard blocks of Phase 1, and a
connector refuses every operation on a financial service that is not a reviewed read (R-158, SEC-194, ST-98). This
lane is the only one that puts a gate in that place.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L43a, views | 4 | L16, L36a | 1 to 3 | first line | `views.*` | "Gate" |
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

- **L43a.** Connections that the service itself limits to reading, to one broker and to bank accounts, with a
  reviewed list of read operations for each. Balances, positions, fills and transactions as private rows.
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
| 1 | A broker or bank connection is made with a credential whose scope the service limits to reading, and with a reviewed list of its read operations. A credential that can do more, and an operation not on the list, are refused. |
| 2 | Balances, positions, fills and transactions are read by a job with no model and on request, kept as `private` rows of their space, and handed to a system only when its sheet names them. |
| 3 | A view is never the source of an order's state, and a bank is only read, in every slice. |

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
| A key that cannot withdraw or transfer; a key that can only read | the provider's own key scopes | Whether each exists. If the first does not, rule 17 has only our count; if the second does not, L43a does not connect that provider |

## Files

```
L43a  daemon/src/money/views/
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
| L43a | `views.*` green: 0 changes on the fake's ledger |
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

## Defaults for open points

| Point | Default |
|---|---|
| Order types | Limit orders, and orders stated as a total; nothing else |
| The time of the daily comparison | 30 minutes after the market's close, in the market's zone |
| How long an `unknown` order is looked up | Every minute for an hour, then hourly; the sheet takes no new order for that instrument meanwhile |
