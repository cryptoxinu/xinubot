# E28. A provider that only reads, for money

| | |
|---|---|
| Phase | 4 (before the connections of L43a; run again, for its second half, before L43b) |
| Size | S |
| Needs | L00; the owner's word on which broker and which banks he uses |
| Unblocks | The connections of L43a (rule 1 and rule 30 of its brief); later L43b |
| Branch, code, result | `spike/E28-money-provider`, `spikes/E28/`, `docs/plan/spike-results/E28.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Find out, for the broker and the banks the owner names, whether the service itself gives a credential that can only
read, and which read operations it then offers. Everything runs on the provider's test environment with an account
made for the test. Nothing here touches a real account, and nothing here places an order with money.

Rows from his words and from export files do not wait for this spike (R-507). Only the connections do.

## What needs the owner

- The names of his broker and of his banks, once, in a sentence. The part from published pages is done without them
  (`spike-results/E28.md`): a name picks a row there. Nothing is measured before it.
- The keys of the test environments, made by `spikes/E28/OWNER-STEPS.md`. No real login and no real account is asked for,
  used or shown. The one real key is that of the plan in point 3 of R-615: the owner alone uses it, for one call.
- For the second half, before L43b: his word that real orders are wanted at all (the gate of L43b).

## Questions

| # | Question | Settled by |
|---|---|---|
| Q1 | Does the provider give a key or a grant whose scope the service limits to reading? | The provider's own page of scopes, and a call that writes, made with that key on the test environment |
| Q2 | Which read operations exist for balances, positions, fills and transactions, and how far back do they reach? | One call of each on the test account |
| Q3 | Is there a test environment with the same calls at its own address? | The calls of Q2 against it |
| Q4 | For a bank with no key of its own: does a service that reads bank accounts cover it, read only, and what does it cost each month? | That service's published list and prices; no sign-up with a real bank |
| Q5 | Second half, for L43b: does an order take an id the client sets, can it be looked up by that id, and is there a key that cannot withdraw or transfer? | The rows of "Provider facts to prove in the spike" in the brief of L43 |

## Read first

- `08-rulings.md` R-507, R-158, R-169, R-615
- `04-security.md` SEC-194; ST-98
- `lanes/L43-money.md`: "Amended by R-507", rules 1 and 27 to 34, "Provider facts to prove in the spike"
- The current published pages of each named provider for key scopes, read operations and the test environment

## In scope

- A script for each named provider that makes the read calls and one refused write call on the test environment.
- A list of the read operations found, by name, as the reviewed list that rule 1 of L43 asks for.

## Out of scope

- A real account, a real key, a real balance. A provider the owner did not name. Signing up for a paid plan.
- Any code under `daemon/`. The connection itself is built in L43a after the result.
- An order with money, also on the test environment of a provider whose test orders move real funds.

## Interfaces

The result file holds for each provider: yes or no for Q1 and Q3, the names of the read operations of Q2 with their
reach in days, the answer and the monthly price of Q4, and for the second half the three facts of Q5. It holds no
account number, key, balance or name of a person.

## Behaviour

1. The spike makes a key of the narrowest scope the provider offers on its test environment and records the scope by
   the provider's own name for it.
2. With that key it calls each read operation once and records the fields that came back, by name only.
3. With that key it attempts one operation that changes the account (an order of the smallest size on the test
   environment, or a transfer where no order exists). The service must refuse it. A write that succeeds with the
   reading key means "no" for Q1.
4. Where a provider offers no key that only reads, the spike stops for that provider and records "not connected".
   Its accounts stay on export files.
5. The key is deleted at the provider at the end, and the test account is closed where the provider allows it.
6. The second half repeats steps 1 and 3 for a key that can trade and cannot withdraw, and sends the same client id
   twice to record what the service answers.

## Files

`spikes/E28/` (one script for each provider, no key in any file); `docs/plan/spike-results/E28.md`.

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `key_from_env` | unit | Each script reads its key from the environment and stops with a plain message when it is missing; no file of the spike holds a key |
| `test_address_only` | unit | Each script refuses to run against an address that is not on its list of test environments. The one script for point 3 of R-615 has one real address and one call that reads, and sends nothing without the owner's yes at the screen |
| `result_no_values` | unit | The writer of the result takes field names, yes and no, days and a price; a number that looks like an account or a balance fails it |

## Gate

| Step | Passes when |
|---|---|
| Q1 | A yes or no for each named provider, with the refused write of rule 3 as the proof of a yes. A service that has no call that writes, and one whose plan limits it to reading, are proved as R-615 says |
| Q2, Q3 | The read operations are listed by name. A provider without a test environment counts as "not connected", except under point 1 of R-615 |
| Q4 | A yes or no and a price for each bank. "No" is a valid answer: that bank stays on files |
| Rule 5 | No key of the spike is left at any provider |
| Q5 | Recorded before L43b opens; not needed for L43a |

## Security requirements

| Id | How |
|---|---|
| SEC-194, ST-98 | Rule 3 is the only call that could change an account, and it runs on a test environment only (`test_address_only`). |
| R-158 | A provider is connected only with a credential the service limits to reading. |
| R-092 | The result holds no owner data. |

## Audit notes

Spikes are not audited. The designer checks that L43 claims nothing the result does not show, and that the list of
read operations in L43a is the list of this result and no longer.

## Defaults for open points

| Point | Default |
|---|---|
| The owner names no provider | The spike does not run; the views live on his words and on files |
| A reading key exists but the test environment lacks one read operation | That operation is left out of the list; the rows it would fill come from files |
| A bank service asks for the owner's bank password | "No" for Q4; a password of a bank is never given to a third service, and only the bank's own page takes it (R-615) |
