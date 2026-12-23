# E13. A second installation on one host

| | |
|---|---|
| Phase | 2 (before L70a; not part of a phase gate) |
| Size | M |
| Needs | L08, L09b, and the rows E3 and E6 gained for an account that is not at the screen |
| Unblocks | L70a, L70b, L71 |
| Branch, code, result | `spike/E13-second-account`, `spikes/E13/`, `docs/plan/spike-results/E13.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Measure, on the real host, what a second installation in a second standard account costs and what it can reach, before
any lane is built on the answer. The result replaces the estimates in R-246 and D81 and either confirms the account as
the boundary or sends the first hosted person to a Mac of their own.

## What needs the owner

- An hour as administrator of the host: two standard test accounts, two test volumes, and their removal at the end.
- Two test private networks: the operator's own test one and a second one that receives the share.
- A second Apple account on a spare phone, as the external tester.
- The developer account for one push key limited to the app's topic.
- No real account, no real data and no real model key. Every value is synthetic.

## Questions

| # | Question | Decides |
|---|---|---|
| 1 | How much memory does one more signed-in standard account with a running installation use: idle, with the browser at its tab limit, on a calm and on a busy host? Count every process of that account and the change in the host's compressed memory and swap. | The budgets of R-246; the revisit line of D81 (over 3 GB idle fails) |
| 2 | With two installation accounts signed in, a third account at the screen and the screen locked: do helper, Keychain read, browser snapshots, live frames and push all work in both? | Whether an account is enough (D81) |
| 3 | Can the helper of a standard account unlock and mount its own encrypted volume at sign-in with no administrator? Does the size limit hold when the volume is filled, with the system disk and the neighbour's volume untouched? Is the volume left out of the system's search index and backups? | SEC-271, SEC-275; the default of 40 GB |
| 4 | With the host shared to the second test network under a rule for one port: which ports answer from the recipient's phone, what names does the recipient see, can the host start a connection to the recipient, and does a published port other than 443 answer with a valid certificate? | R-244, ST-169 |
| 5 | As account B: which files, folders, sockets and temporary files of A open; what does A's port answer; what do the process list and the system log show of A; how many loopback listeners of the host answer B at all? | R-243, accepted risk 30, the list `add` prints |
| 6 | When the app holds the screen and input permissions through account A, what does the same app hold in account B's session? | R-250 |
| 7 | With the host under its heavy other load, how long does each installation take to its first token, at equal priority and with the hosted one lowered? | The priority row of R-246, ST-164's factor of 1.5 |
| 8 | After a restart: how many steps and minutes until both installations run, done from another Mac over screen sharing? | R-249 rule 1, the notice the phones show |
| 9 | Does a push key limited to the app's topic deliver to the app, beside a team-wide key in the other installation? | R-245, SEC-278 |
| 10 | What did the first external build's review ask for, and how long did it take? | D83, the join steps of R-249 |

## Read first

- `08-rulings.md` R-240 to R-251. `03-decisions.md` D81 to D83.
- `04-security.md` SEC-271 to SEC-275, SEC-278; accepted risks 12 and 30.
- `07-contracts.md` section 13.
- `spike-results/E3.md` and `spike-results/E6.md`, the rows for an account that is not at the screen.
- "Interfaces" of `lanes/L08-mac-app-shell.md` and of `lanes/L09-phone-app-v1.md`, slice b.

## In scope

Scripts that create and remove the two test accounts and volumes, a load script, a port scan from the recipient's
phone or laptop, the measurements above and the one-page result.

## Out of scope

| Not here | Where |
|---|---|
| `xinu-install`, the slot and anything that ships | L70 |
| The isolation suite with marked data | L71 |
| A virtual Mac as a home for an installation | Rejected in D81; the bot's own computer is decided under R-220 onward |
| Any change to the host's other workloads, accounts or listeners | Never. They are counted, not touched |

## Interfaces

None that ships. The result file has one table: question, figure or yes and no, the load on the host at the time
(calm or busy), and the default it sets. It holds no account, address, host name, listener name or path.

## Behaviour

| # | Rule |
|---|---|
| 1 | Synthetic data only. No real account, key or message enters either test installation. |
| 2 | Every figure is taken three times on a calm host and three times on a busy one, and the result gives the median and the worst. |
| 3 | A heavy step starts only while the host's memory pressure is normal and is stopped at once when it is not. |
| 4 | The two test accounts are standard accounts with homes of 0700. Nothing is installed for the whole machine beyond the signed app that is already there. |
| 5 | The scan of question 4 is run from the recipient's device against the host alone. No other machine is scanned. |
| 6 | Question 5 opens nothing: it records whether an open would succeed, and counts. No content of another account is read. |
| 7 | At the end both accounts, both volumes, the share, the rule, the published ports and the push key are removed, and the result says how that was checked. |

## Files

`spikes/E13/` (scripts, deleted when the result is recorded), `docs/plan/spike-results/E13.md`.

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `e13.accounts_clean` | script | After the run no test account, volume, share, rule or port is left |
| `e13.memory` | script | Question 1, with the load stated beside every figure |
| `e13.scan` | script | Question 4: one port answers, 65,534 do not |

## Gate

| Command | Where | Passes when |
|---|---|---|
| `spikes/E13/run.sh` | The host, by hand, with the owner | Every question has an answer with its load |
| Result file | Pull request | Question 1 idle is at or under 3 GB; questions 2, 3 and 4 are yes; the scan shows one open port. A no on 2, 3 or 4, or more than 3 GB, is a result too: the designer then rules that the first hosted person gets a Mac of their own, and L70a is built for that case only |

## Security requirements

| Id | How |
|---|---|
| SEC-142 | The public result holds figures and yes or no only |
| SEC-150 | No real account is connected |
| SEC-134 | Nothing here registers the host as a runner |

## Audit notes

Check first that the figures state their load, that question 5 opened nothing, and that the clean-up was proven and
not assumed.

## Defaults for open points

| Point | Default |
|---|---|
| Load script | The scripted trace of L10 on the fake model, with the browser fixture pages |
| What counts as busy | The host's other workloads at their usual peak, not a load made for the test |
| A question that cannot be answered in the hour with the owner | Recorded as open, with what is missing; L70a's brief then treats its figure as the estimate of R-246 |
