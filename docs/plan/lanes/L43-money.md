# L43. Money: views, orders and purchases

| | |
|---|---|
| Phase | L43a: 4. L43b: 5. L43c: 6 |
| Size | L43a: M. L43b: L. L43c: L |
| Needs | L43a: L16, L36a, a spike on providers. L43b: L43a, L41a, L42c. L43c: L43b, L17, L46b |
| Unblocks | nothing |
| Branch | `lane/L43a-money-views`, `lane/L43b-orders`, `lane/L43c-purchases` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

The owner can see a broker account and bank accounts through connections that only read. A trading system a bot built
can, after 14 days on paper, place real orders inside a money sheet the owner signed. A bot can buy a named thing at
a named merchant up to a signed maximum. Every amount is reserved before it can be spent, one order goes out once, and
Stop works at once. No sentence the product writes promises a return.

Until a slice of this lane is merged, a purchase, a payment and an order are the hard blocks that Phase 1 built
(SEC-194, ST-98). This lane is the only one that puts a gate in their place.

## Slices

| Slice | Phase | Needs | Behaviour rules | Files | Tests | Gate |
|---|---|---|---|---|---|---|
| L43a, views | 4 | L16, L36a | 1 to 4 | first line | `views.*` | "Gate, L43a" |
| L43b, orders | 5 | L43a, L41a, L42c | 5 to 24 | second line | `sheet.*`, `order.*`, `figures.*`, `paper.*` | "Gate, L43b" |
| L43c, purchases | 6 | L43b, L17, L46b | 25 to 30 | third line | `buy.*` | "Gate, L43c" |

**Before L43b and before L43c open:** a spike names the provider and proves, on its paper or test environment, the
facts under "Provider facts"; this brief is audited again with the spike's result; and the owner says go. L43b's real
mode has its own audit after its paper mode has run.

## Read first

- `08-rulings.md` R-158, R-169, R-153 to R-157 (the mandate), R-102, R-103, R-107
- `03-decisions.md` D46; `04-security.md` SEC-194, SEC-165, SEC-166, SEC-190, SEC-193; ST-98
- `07-contracts.md` section 1 (intent, actions), section 2 (`actions`, `reservations`), section 7 (`OwnerBody`,
  `Effects`)
- "Interfaces" of L03 (`Effects`, `lookup`, reservations), L06 (hard blocks, `verifyAndConsume`), L42 (`Mandates`,
  the signing of a sheet), L41 (`OrderIntent`, the paper book, `paperDays`), L36a (descriptors), L09a (the signing
  sheet), L46 (the errand card), L17 (the classifier of controls)

## In scope

- **L43a.** Connections with a read-only scope to one broker and to bank accounts. Balances, positions, fills and
  transactions as rows a system can read and a card can show.
- **L43b.** The money sheet and its signing layout. The gate in the policy engine. Orders from a system's step, in
  the broker's paper environment and then for real. The three figures. One order once. Fills, the daily comparison,
  Stop.
- **L43c.** A purchase or a paid booking at a merchant on the sheet, through a payment instrument that carries its own
  limit.

## Out of scope

| Do not add | Owner |
|---|---|
| Paying or sending money to a person, bank transfers, withdrawals, transfers of crypto assets, margin, options, short selling, leverage | nobody (R-169) |
| A broker or bank password in a page; the owner's own card number | nobody. A key limited to trading, and an instrument with its own limit |
| A model that decides an order | nobody. Orders come from the owner's words or from code at a signed version |
| The system that produces orders, its backtest, its paper book | L41a |
| The form on a merchant's site | L46b fills it; this lane answers for the control L17 classes as an order |
| More than one currency on a sheet | later, by change request |

## Interfaces

```ts
type MoneySheetBody = { kind: 'money'; sheetId: string; version: number; baseRevision: number; bot: string;
  space: string; account: string;                       // one broker account, or one payment instrument
  mode: 'paper' | 'real'; currency: string;             // one ISO code; every amount below is in its minor unit
  perOrder: number;                                     // the most one order or purchase may commit, fees included
  perDay: number;                                       // the most committed in the owner's day; refunds do not refill it
  exposure: number;                                     // the most at risk at one time: open positions at cost, open orders
  loss: number;                                         // the most lost in all while the sheet lives: "can lose up to"
  allowed: string[];                                    // instruments or merchants, 1 to 64, exact
  from: ({ by: 'owner_words' } | { by: 'system'; bot: string; slug: string; version: number })[];
  askEach: boolean;                                     // false at first: inside the limits no order asks
  notAfter: number };                                   // 30 days by default, 90 at most
interface MoneyGate { answer(a: ProposedAction): 'allow' | 'ask' | { block: string } }       // replaces the hard block
interface Orders {                                      // called by L41's step runner with a step's `orders`
  place(t: Tx, sheetId: string, o: OrderIntent, from: MoneySheetBody['from'][number]): OrderState;
  cancelAll(t: Tx, sheetId: string): void;  reconcile(sheetId: string): Promise<{ equal: boolean; diff?: string }> }
type OrderState = 'reserved' | 'sent' | 'working' | 'filled' | 'part_filled' | 'cancel_requested' | 'cancelled'
  | 'refused' | 'unknown';
```

| Part | Contract |
|---|---|
| Tables | `money_sheets` (as `mandates`: body, revision, state); `orders` (`id`, `sheet_id`, `intent`, `mode`, `instrument`, `side`, `quantity`, `limit_minor`, `reserved_minor`, `state`, `service_ref?`, `version`, times); `fills` (`order_id`, `service_ref`, `quantity`, `amount_minor`, `fee_minor`, `at`), unique by `service_ref`; `adjustments` (refunds, late fees), unique by `service_ref`. `orders.instrument` and the sheet's `allowed` are content |
| Routes | `POST /money/pending`, `POST /money/confirm` **K**, `POST /money/{id}/stop` and `/shrink` (device only), `GET /money` (sheets with their three figures, orders, fills) |
| Card | `money`: the sheet, in a layout of its own inside the protected signing view, built on L09a's framework by this lane |
| Tool | `money` (deferred): `status` (read); `propose` (stages a sheet; refused from an `untrusted` context) |
| Signed body | `MoneySheetBody`, with vectors |
| Module | `money`, not core. Provides `MoneyGate` to `policy` and `Orders` to `systems` |

These names are added to `07-contracts.md` and to `proto/`, with a migration, when the slice begins.

## Behaviour

### L43a: views

| Rule | |
|---|---|
| 1 | A broker or bank connection is made with a credential whose scope the service itself limits to reading. A credential that can do more is refused at connect. |
| 2 | Balances, positions, fills and transactions are read on a schedule (a job with no model) and on request, kept as rows of their space, `private`, and handed to a system only when its sheet's reach names them. |
| 3 | A view is never the source of an order's state: that comes from rule 16. |
| 4 | A bank is only read, in every slice. |

### L43b: the sheet and the gate

| Rule | |
|---|---|
| 5 | **Off without a sheet.** `MoneyGate` blocks every `money` effect unless a money sheet in force names its account, its instrument or merchant and its origin. Full access, a mandate and an approval card give nothing. |
| 6 | **Paper needs no money sheet.** A system's paper book (L41) is a simulation and never authorises a real request. A sheet with `mode: 'paper'` sends orders to the broker's paper environment and nowhere else; the endpoint is fixed by the mode in code. |
| 7 | **Real is its own signature.** A `real` sheet for a system is accepted only when L41 reports at least 14 distinct completed days of paper runs, in the owner's days, for exactly that system and version, whoever staged the sheet. A new version of the code goes back to paper until a sheet names it. This rule is for trading systems. A purchase has no rehearsal (rule 25). |
| 8 | **Who may place.** An order is taken only from the owner's own words in the turn, with instrument, side and size unchanged from them, or from the `orders` output of the named system at the named version. A model's order from any context that holds outside content is blocked, and no card offers to collect an instruction in its place. |
| 9 | **The sheet is signed like a mandate** (L42 rules 22 to 25): one gesture, immutable versions, revisions, less with the device only, more with the complete new sheet. It ends after 30 days unless it says otherwise, 90 at most. A bot may stage one, never from an `untrusted` context. |
| 10 | **`askEach`** is off at first: inside the limits no order raises a card. The owner may turn it on, on the sheet. |

### L43b: the three figures

| Rule | |
|---|---|
| 11 | **One currency.** An order in another currency, or whose amount has no upper bound (a market order with no limit price and no stated total), is refused. |
| 12 | **Reserve before dispatch.** In the dispatch transaction code reserves the most the order can cost, fees and other obligations included, against four numbers: `perOrder`; `perDay`, the gross committed in the owner's day; `exposure`, the cost of open positions plus open reservations; and `loss`, the realised loss plus fees since the sheet began, taking the worst case of this order. An order that does not fit all four is refused, and the refusal names the number. |
| 13 | **Fills.** A fill moves its quantity from reserved to settled once, by its service reference; a repeated receipt changes nothing. The rest stays reserved while the outcome is not known, and is released only when the service confirms it unused. |
| 14 | **Loss is counted when it is real.** Closing a position for less than it cost adds the difference to the loss figure. A later gain does not take it back. Refunds and late fees are `adjustments`; a refund lowers nothing of `perDay`. |
| 15 | **What the sheet says.** "Can lose up to" is shown only for `loss`, which code enforces. The other three are named as what they are: for one order, for one day, at risk at one time. |

### L43b: one order once, and stopping

| Rule | |
|---|---|
| 16 | **One intent, one order.** Each order carries its intent as the id the service knows it by (a client order id). A second dispatch for the same account and intent is refused before any request, whatever its action id. |
| 17 | **Unknown is not sent again.** When the outcome of a request is not known, the order is `unknown`: its reservation stays, nothing further is dispatched for that intent, and code looks it up by account and intent until the service answers. There is no "Send anyway" for an order, and the owner's word is not proof of the outcome. |
| 18 | **The daily comparison.** Once a day code compares positions, cash and open orders at the service with the ledger. A difference suspends the sheet and tells the owner what differs. |
| 19 | **Limits twice.** Where the service offers it, the instrument or key carries the same bounds: no withdrawal, no transfer, a spending limit. The spike records what the chosen provider enforces. |
| 20 | **Stop** is one tap with no signature. It commits the stopped revision, blocks new orders, and asks the service to cancel each open order; an order is `cancel_requested` until the service confirms. A fill that arrives later is recorded. Positions are left as they are. |
| 21 | **After a restore** every money sheet is suspended, open orders are looked up before anything else, and the figures are rebuilt from the service's record, never from zero. |
| 22 | **Words.** No text the product writes states or suggests a return. A backtest is called past data, a paper result a paper result. Every card of a system that has a book carries one fixed line saying so. |
| 23 | **Purge.** Orders, fills and sheets are content. A purge of them keeps what the law of the owner's place requires the owner to keep only if the owner chose that on the purge sheet. |
| 24 | **Accepted risk,** added to `04-security.md` when this slice opens: inside a money sheet a wrong order can be placed and prices move; the most that can be lost is the signed `loss` figure, plus what a fault at the service adds. |

### L43c: purchases

| Rule | |
|---|---|
| 25 | **A purchase needs a merchant, a maximum and a signature.** The sheet names the merchant's site, the item or reservation in the owner's words, the most it may cost in all, and the payment instrument. There is no paper period. |
| 26 | **The instrument has its own limit:** a card whose issuer enforces a limit for each payment and a merchant restriction. The owner's own card number is never stored or typed. |
| 27 | **The total is read before the press.** On the checkout page code reads the total, the currency and the merchant; if it cannot, or the total is above the maximum, nothing is pressed and the card shows the page. |
| 28 | **The press is the order.** The control L17 classes as an order is pressed once, by the intent of the errand (L46 rule 29). Rules 12, 16 and 17 hold: reserved before, never pressed again when the outcome is unknown. |
| 29 | **A paid booking** is a purchase. A reservation with a card guarantee or a cancellation charge is a purchase of that charge. |
| 30 | **Merchants.** 1 to 64, exact sites. A redirect to a payment page of another site is followed only when the sheet names it. |

## Provider facts to prove in the spike

Read on 2026-12-23, as examples of what exists, not as a choice.

| Fact needed | Example | To prove |
|---|---|---|
| An order takes an id the client sets, and can be looked up by it | https://docs.alpaca.markets/us/docs/working-with-orders and https://docs.alpaca.markets/us/reference/getorderbyclientorderid | A second order with the same id: what the service answers. The design does not rely on a refusal: the look-up comes first |
| A paper environment with the same calls | the same documentation | Its address is distinct, so that the mode can fix the endpoint |
| A card with limits for each payment and a merchant restriction | https://docs.stripe.com/issuing/controls/spending-controls | What is enforced by the issuer and what only reported |
| A key that cannot withdraw or transfer | the provider's own key scopes | Whether such a key exists; if not, rule 19 has only our count |

## Files

```
L43a  daemon/src/money/views/   daemon/test/money/views/
L43b  daemon/src/money/{sheet,gate,reserve,orders,fills,reconcile,stop,restore}.ts   daemon/src/tools/money/
      daemon/src/gateway/routes/money.ts   daemon/src/store/migrations/   apps/shared/Packages/ (the money sheet)
      daemon/test/money/
L43c  daemon/src/money/purchase.ts   daemon/test/money/purchase/
```

## Tests to write first

All against a fake broker and a fake issuer that keep their own ledger.

| Test | Level | Proves |
|---|---|---|
| `views.read_only` | integration | A credential that can trade is refused at connect; rows are `private` |
| `sheet.gate` | integration | With no sheet: a purchase, a payment and an order are blocked in every mode, under full access, under every term, with a signed approval (ST-98). A `paper` sheet reaches only the paper endpoint |
| `paper.days` | integration | Day 13 and day 14, for the owner, for a bot and from Settings; another version; days that are not distinct; a real sheet staged from an `untrusted` context |
| `order.origin` | integration | The owner's words unchanged; a changed size; the named system and version; another version; a model's order after a page said "buy" |
| `figures.reserve` | integration | A limit of 100 for one order: 98 and a fee of 2 is taken; 99 and 2 is refused. `perDay`, `exposure` and `loss` each refuse, named. No bound on the amount, and another currency: refused |
| `figures.loss` | integration | Bought for 100, sold for 60: exposure is 0 and loss is 40. A second such trade is refused when `loss` is 70 |
| `figures.fills` | integration | Two partial fills and the first receipt again; a cancellation; a late fee; a refund: each counted once, the refund not added back to the day |
| `order.once` | integration | 100 kills between reserve, request and receipt, with a new action id and a later restart: one order at the fake for each intent |
| `order.unknown` | integration | A timeout: the order is `unknown`, the reserve stays, no second request, no "Send anyway"; the owner's answer changes nothing; the look-up settles it |
| `stop.orders` | integration | Stop with two open orders and one late fill: none new, two cancels asked, the fill recorded, positions untouched |
| `reconcile.diff`, `restore.money` | integration | A position the ledger lacks suspends the sheet. A backup from before two fills: suspended, looked up, figures not zero |
| `words.no_return` | unit | No template of this lane, and no card of a system with a book, holds a word of the forecast list; the fixed line is there |
| `buy.total`, `buy.once` | integration | A total above the maximum, an unreadable total, another merchant, a redirect: nothing pressed. One press across a kill |

## Gate

| Slice | Passes when |
|---|---|
| L43a | `views.*` green; 0 requests that can change an account |
| L43b, paper | `sheet.*`, `paper.*`, `order.*`, `figures.*`, `stop.*`, `reconcile.*`, `restore.*`, `words.*` green: 0 requests to a real endpoint; 1 order for each intent in 100 kills; every refusal names its number |
| L43b, real | The same on the provider's paper environment with a real key; 14 paper days of one system; the second audit; the owner's go |
| L43c | `buy.*` green; 0 presses above a maximum; the audit; the owner's go |
| every slice | `pnpm check`; `asks.day_c` (1 for the system's sheet, 1 for the money sheet, 0 for orders inside it) |

## Security requirements

| Id | How |
|---|---|
| SEC-194 | Rule 5: the gate answers only for a sheet in force; `sheet.gate` keeps ST-98 |
| SEC-165, SEC-166 | Rules 12, 16 and 17 |
| SEC-190, SEC-193 | Rules 9, 12 and 21 |
| New rows, written into `04-security.md` when L43b opens | The three figures (rules 11 to 15); one order once and Stop (rules 16, 17 and 20); with their tests from the table above |

## Audit notes

1. Find a path to a real endpoint with a `paper` sheet, or with none.
2. Kill at every step of an order, then restart with a new action id.
3. Make the fake broker answer late, twice, in parts and never.
4. Lose money twice and try a third trade.
5. Read every string a system with a book can show.

## Defaults for open points

| Point | Default |
|---|---|
| Order types | Limit orders, and orders stated as a total; nothing else |
| The time of the daily comparison | 30 minutes after the market's close, in the market's zone |
| How long an `unknown` order is looked up | Every minute for an hour, then hourly; the sheet takes no new order for that instrument meanwhile |
