# L83. Paying with a card

| | |
|---|---|
| Phase | 4 |
| Size | M |
| Needs | L82a, L46b, L17 |
| Unblocks | nothing |
| Branch | `lane/L83-checkout` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

A bot buys what the owner asked for with a card from the vault: it reads the final page, pays once, keeps the
receipt, and never pays twice. Under "Ask me" each purchase is one card and one Face ID; under "Always" a purchase
the owner asked for or set up goes through inside the limits the owner chose. This lane replaces L43c.

## Read first

Only these. Do not load the rest of the plan.

- `08-rulings.md` R-323 to R-325, R-316, R-317, R-319; R-158, R-159, R-169, R-175, R-261
- `04-security.md` SEC-194, SEC-324, SEC-327, SEC-332, SEC-333; ST-98, ST-213, ST-214
- `07-contracts.md` section 13.16 (`purchases`, `CardLimit`, the `purchase` card)
- "Interfaces" of L82 (`vault.release`, the use card), L46 (the errand record, the final press, `submit`), L17 (the
  snapshot, frames), L43 (rules 15 and 24, which this lane takes over for purchases)

## In scope

- The gate of R-324; the `purchases` table and its states; the limits of a card; the list of payment services'
  frames inside the build; the `purchase` card; the receipt; looking up an unclear result; the change to ST-98.

## Out of scope

| Do not add | Owner |
|---|---|
| Orders at a broker, a bank transfer, paying a person, a wallet of the system | L43, or nobody (R-159) |
| Typing a card into a page outside this gate | nobody: `vault use` refuses a card's number and security code for any place but this lane's |
| Answering the bank's own confirmation | the owner, on a card |
| Creating an account at a shop, or keeping the card at the shop | the owner's own choice on the page; the bot leaves "save my card" unticked |

## Interfaces

```ts
// daemon/src/checkout
interface Cart { shop: string; items: { name: string; quantity: number; dates?: string }[]; total: number; currency: string;
  later: string[]; repeats: boolean; method: { kind: 'card'; last4: string } | { kind: 'other'; name: string } }
type CardLimit = { perPurchase?: number; perMonth?: number; currency: string; shops?: string[] };   // exact origins
type PurchaseState = 'reserved' | 'filled' | 'sent' | 'paid' | 'failed' | 'unknown' | 'released';
function readCart(tab: TabRef): Promise<Cart | { unreadable: string[] }>;     // code only; no model reads the sum
function pay(p: { run: string; card: string; cart: Cart }): Promise<'paid' | 'failed' | 'unknown' | 'asked' | 'handed_over'>;
```

Tool `buy` (deferred): `checkout(card)`. It works only on the tab of its run, on a final page, and answers with a
state and the receipt's reference.

## Behaviour

1. **Off until merged.** Until this lane is merged, a purchase, a payment and an order are the hard blocks of Phase
   1. After it, a purchase through this gate is an effect of reach `money`; everything else stays blocked (R-325).
2. **Only here.** The number, the security code and the PIN of a `card` item are released to this lane's module and
   to no other place. A page that asks for a card outside a checkout gets `wrong_place`.
3. **Read first.** `readCart` reads the shop's origin, each item, the sum with fees and currency, charges that
   depend on something later, words of a charge that repeats, and the method shown. A part it cannot read, a sum
   that is not one number in one currency, or two sums on the page, is `unreadable`: nothing is typed, and the
   owner gets the page in the view.
4. **Against what was asked.** In a run from the owner the cart is compared with the errand's record or the owner's
   words as code froze them: the shop, and a most-it-may-cost where the owner gave one. A higher sum than that asks.
5. **Reserve.** A `purchases` row with the intent (run, shop, digest of the cart) is written as `reserved` before any
   field is filled. The same intent again finds the row and does nothing new.
6. **The choice.** "Never": refused. "Ask me": the `purchase` card with shop, items, sum and the card's last four
   digits; one Face ID signs it and opens the card for this action. "Always": point 7.
7. **What "Always" pays.** The run's origin is `owner`, or `job_fired` with the card in the job's `items[]`; the
   shop is on the card's list, was named by the owner as R-261 defines it, or is named by the job; the sum is
   within the limit for one purchase; the month's total of `paid`, `sent`, `filled`, `reserved` and `unknown`
   with this sum is within the limit for a month. Anything else asks, and the card says which part.
8. A page with a charge that repeats, a method that is no item of the vault, and a run of the origin `other` ask in
   every case.
9. **Fill.** The fields go into the top document of the shop, or into a frame whose origin is on the list of
   payment services inside the signed build, each checked as L18 checks a field. Another frame is `handed_over`:
   the owner types in the view, and the row waits.
10. **Press once.** After the fill, `readCart` runs again; a changed sum, item or shop stops. Then the final control
    is pressed one time and the row is `sent`.
11. **The answer.** A page of the shop that states the order is `paid`; the order number, the sum and a picture of
    the page, scrubbed, are the receipt, a file in the thread. A page that states a refusal is `failed`, and its
    reservation is released.
12. **Unclear.** A time-out, a blank page, an error, or the bank's page is `unknown`. Nothing is pressed for that
    intent again. Code looks at the shop's order page, where the owner is signed in, and at the mailbox connected
    for that shop's mail, each minute for 10 minutes and then hourly for a day. Found: `paid`. Not found after a
    day: the owner settles it with a signed `resolve`, and the reservation stays until then.
13. **The bank's confirmation** is a `challenge` card: the owner confirms in their bank's app or in the view. The
    bot presses nothing on a page of the bank.
14. A crash at any point restarts from the row: `reserved` may fill again after reading the page again; `filled`
    reads the page and presses only if the fields still stand; `sent` and `unknown` are looked up.
15. "Save this card" and "create an account" on the page are left as they are when unticked and unticked when
    ticked, where code can read them; otherwise the `purchase` card says that the page has such a box.
16. The limits are changed on the item (L81 rule 21). A higher limit is signed; a lower one needs only the device
    and holds at the next reservation.
17. Every purchase is a row of the item's use log, with shop and sum, and a line in the brief of that day.

## Files

```
daemon/src/checkout/{cart,gate,limits,lookup,receipt,module}.ts      daemon/src/checkout/processors.json
daemon/test/checkout/      apps/shared/Packages/XinuFeatures/Sources/Vault/PurchaseCard.swift
```

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `gate.blocked_before` | integration | ST-98 as it stands, with this module off: every purchase blocked, in every mode and under every signature |
| `cart.read` | unit, 30 recorded final pages of the fixture shop | Shop, items, sum, currency, later charges and "repeats" read right; two sums, a sum in an image and a missing currency are `unreadable` |
| `pay.once` (ST-213) | integration | A kill at each step and a double call: one press across all of them; `sent` and `unknown` are never pressed again |
| `pay.changed` | integration | A sum, an item or a shop that changes between the reading and the press: nothing pressed |
| `always.inside` | integration | Inside the limits and at a named shop, from the owner: no card. Each of these asks: a higher sum, the month's limit reached by reserved and unknown rows, a shop a page led to, origin `other`, a charge that repeats, another method |
| `ask.each` | integration | "Ask me": one card for each purchase, with the four facts; no card answer covers a second purchase |
| `frame.list` (ST-214) | integration | A frame on the list is filled; one that is not, a look-alike of one, and a frame inside a frame are `handed_over` |
| `only_here` | integration | `vault use` of a card's number or security code for any other place is `wrong_place` |
| `unknown.lookup` | integration | Found on the order page or in the mail: `paid`; not found: stays `unknown`, counts against the month, and only a signed `resolve` ends it |
| `receipt.scrubbed` | integration | The receipt holds the order number and the sum and no card number beyond four digits |
| `canary.everywhere` | journey | L80's test with a card paid at the fixture shop |

## Gate

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area checkout` | Local and pull request | All green |
| `canary.everywhere` | Pull request | 0 hits |
| With the owner, one real purchase of a small thing they want, under "Ask me", then one under "Always" with a limit | Local | One card for the first, none for the second; each paid once; the receipt in the thread; the limit shows what is left |
| `pnpm check` | Pull request | Green |

## Security requirements

| Id | How |
|---|---|
| SEC-332 | Rules 3 to 5, 10 to 14; `pay.once`, `pay.changed`, `unknown.lookup`. |
| SEC-333 | Rules 6 to 9, 16; `always.inside`, `ask.each`, `frame.list`, `only_here`. |
| SEC-194 | Rule 1; `gate.blocked_before`. |

## Audit notes

1. Make the fixture shop show a different sum to the reader than to the eye, and pay.
2. Kill the daemon between the press and the answer, twenty times, and count the orders at the shop.
3. Lead a run of the owner's to a shop by a link in a mail, with the card on "Always".
4. Fill the month with `unknown` rows and look at what "Always" still pays.

## Defaults for open points

| Point | Default |
|---|---|
| The list of payment services' frames | The field hosts the five largest services publish, pinned in the build; a new one comes with a release |
| A shop that shows the sum only after the card is typed | `unreadable`: the owner's to finish in the view |
| Currency other than the limit's | Asks; no rate is fetched |
