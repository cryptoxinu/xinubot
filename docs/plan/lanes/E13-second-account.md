# E13. A hosted installation beside the operator's own

| | |
|---|---|
| Phase | 2 (before L70a; not part of a phase gate) |
| Size | M |
| Needs | E6 and E14, with their results recorded |
| Unblocks | L70a, the host part of L71, the figures of R-246 |
| Branch, code, result | `spike/E13-second-account`, `spikes/E13/`, `docs/plan/spike-results/E13.md` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

Find out, with invented data and before any lane is built on it, whether a second installation can run in a second
standard account of one Mac the way R-240 to R-256 need it: its own copy of the app, its own volume and paths, a
connection the app can check, a warden that can measure and stop it, and a host that still has room. Every question
names the answer the design needs. A question left open counts as no.

E14 asks whether one installation can keep everything on its own encrypted volume. This spike takes that answer as
given and asks only what a second account adds.

## What needs the owner

- An administrator at the host for about an hour, in one sitting, plus one restart that is shared with E3, E6 and E14
  where their timing allows. The spike records which steps needed the administrator.
- One test account left signed in for a day with nothing of ours in it, for the first figure of Q6. It needs no
  one at the host in between.
- A second test private network that receives the share, and a spare phone and a Mac on it.
- No real account, no real data, no real model key, no key of the developer account. Every value is invented.
- Not in this hour: a live push with a key of its own and the review of an external test build. Each has its own
  lead time and runs with disposable test credentials in L09b's gate.

## Questions

"Needs" is the answer the design is built on. "If not" is what follows.

| # | Question | Needs | If not |
|---|---|---|---|
| Q1 | Do two copies of the signed app, each in its own folder that root owns, start side by side, one in each account, each with its own helper, start item and Keychain items? Does replacing one copy leave the other running? | Yes to both | Nobody is hosted until it is solved (R-254). One shared copy is not the fallback |
| Q2 | With `HOME`, the temporary folder and the cache folder set to the volume: how many places outside the volume, the status folder and the account's Keychain does the hosted copy write in an hour of the scripted trace, its children included? | 0 | Each place is named; the helper closes it or the feature is off for a hosted installation (R-243) |
| Q3 | A test daemon ends TLS with its own key behind a plain TCP forward. From a real iPhone and a real Mac: do a request, the stream, an upload and a background transfer each fail in the handshake when the key is not the pinned one, and work when it is, also after a reconnect and a change of network? How many request bytes reach a daemon with the wrong key? | Yes; 0 bytes | The sealed channel inside the connection, as D86 names it, and its cost is measured here |
| Q4 | Does the private-network client forward exactly one TCP port to one loopback port, and can its state be read as data: by an administrator, and by a standard account? From a device that holds only the share, how many of the host's ports answer? | One port; readable by an administrator | If a standard account cannot read it, the warden reads it and the helper takes the digest from the level file. If more than one port answers, no invitation is printed until the rule is right |
| Q5 | Can a root service read the footprint of every process of one account every 5 seconds, and what does that cost? Can it end every process of that account, children that fork included, within 30 seconds, and leave every other account's processes alone? | Yes; under 1 percent of one core; 0 others ended | No hosted installation: without the warden the operator's own cannot be kept from harm (R-246) |
| Q6 | **Taken first.** What does the signed-in session of the hosted account cost with nothing of ours in it, after one hour and after one day? Then: with an idle installation, and with every part at its limit and the browser at three tabs. On a calm and on a busy host. Count every process of the account and the change in compressed memory and swap. | The session alone at or under 2.5 GB; with it the budget of R-246 holds: 1.7 GB at rest, 3.5 GB at the limits | Above 2.5 GB the whole budget is worked out again before anybody is invited. The first hosted installation then gets smaller limits, down to chat without a browser; under that, nobody is hosted on this host |
| Q7 | With the hosted account signed in but not at the screen, and the screen locked: do its helper, its Keychain reads, its open volume and its daemon go on? Does a browser start there? | Yes for the first four | No hosted installation. A browser that does not start only switches the browser off for it |
| Q8 | After a restart with nobody signed in: does anything of either installation run? Which steps, and how many minutes, until the hosted one runs, done from another Mac? | Nothing runs; the steps are written down | The steps are what the notice and the page of R-276 say. More than the operator will do means the notice says how long a restart keeps the bot away |
| Q9 | As the hosted account: how many files, folders, sockets and temporary files of the other installation open? What does the process list show of it? How many loopback listeners of the host answer at all? | 0 opens; no argument that holds content | A place that opens is closed before L70a. What the process list shows is in the notice (accepted risk 30) |
| Q10 | With the screen, input and disk permissions given to the app in the operator's account: what does the hosted copy hold without being asked? | Any answer | It settles whether the helper's own refusal is the only barrier (R-250). The refusal is built either way |
| Q11 | With a size limit on the hosted volume: when it is full, do the start disk and the other installation's volume keep their free space, and does the other installation write on? | Yes | No hosted installation: the fallback without a volume has no limit (R-256) |
| Q12 | The host's lock for heavy jobs, an empty file of root with mode 0444, between the two accounts: is a second holder refused, can either account write a byte to it, and is it free at once when its holder is killed? What can one account learn from it beyond taken or free? | Refused; no byte; free at once; nothing more | No lock. One heavy job at a time is then kept by each installation alone, and the reserve gains a second heavy job (R-246) |

## Read first

- `08-rulings.md` R-240 to R-256, R-260. `03-decisions.md` D81, D82, D86, D88, D89, D90.
- `04-security.md` SEC-271 to SEC-275, SEC-283; accepted risks 12 and 30.
- `07-contracts.md` section 13.
- `spike-results/E3.md`, `spike-results/E6.md` and `spike-results/E14.md`.
- The current documentation of the private-network client for forwarding a TCP port and reading its state, and
  Apple's for start items of an app in two places. Do not work from memory.

## In scope

A small signed app with the helper's entitlements in two copies, a test daemon that ends TLS and plays the scripted
trace, a test client for iPhone and Mac that pins a key, a root script that plays the warden, a port scan from the
second network, the measurements, and the one-page result.

## Out of scope

| Not here | Where |
|---|---|
| `xinu-install`, `xinu-warden`, the registry and anything that ships | L70 |
| The isolation suite with marked data | L71 |
| The volume for one installation | E14 |
| A live push, an external test build | L09b's gate, with disposable test credentials |
| A virtual Mac as a home for an installation | Rejected in D81 |
| Any change to the host's other workloads, accounts or listeners, and anything of the operator's real installation | Never. They are counted from outside, not touched |

## Interfaces

None that ships. The result file has one table: question, the answer as yes, no or a figure, the load on the host at
the time (calm or busy), and what it sets. It holds no account, address, host name, listener name or path.

## Behaviour

| # | Rule |
|---|---|
| 1 | Invented data only. No real account, key or message enters either test installation. |
| 2 | Each question is answered yes, no or with a figure. A question that could not be finished, or a run cut short, is recorded as no with what was missing. |
| 3 | Every figure of Q5 and Q6 is taken three times on a calm host and three times on a busy one, and the result gives the median and the worst. "Busy" is the host's other work at its usual peak, not a load made for the test. |
| 4 | A heavy step starts only while the host's memory pressure is normal and is stopped at once when it is not. That run then counts as no. |
| 5 | The two test accounts are standard accounts with homes of 0700. Nothing is installed for the whole machine beyond the two test copies and the root script, and both are removed. |
| 6 | The scan of Q4 is run from the second network's device against the host alone. No other machine is scanned. |
| 7 | Q9 reads nothing: it records whether an open would succeed, and counts. No content of another account is read. |
| 8 | The pin test of Q3 runs on real devices. A simulator's answer does not count. |
| 9 | At the end both accounts, both volumes, both copies, the root script, the forward, the share and the rule are removed, and the result says how each was checked. |

## Files

`spikes/E13/` (scripts and the two small apps, deleted when the result is recorded), `docs/plan/spike-results/E13.md`.

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `e13.clean` | script | After the run no test account, volume, copy, root script, forward, share or rule is left |
| `e13.two_copies` | script | Q1 |
| `e13.writes` | script | Q2: the list of places written, from the system's file events for the account |
| `e13.pin` | device | Q3: bytes received by the wrong-key daemon after the handshake |
| `e13.scan` | script | Q4: one port answers |
| `e13.warden` | script | Q5 |
| `e13.memory` | script | Q6, with the load stated beside every figure |
| `e13.lock` | script | Q12, with one process in each account |

## Gate

| Command | Where | Passes when |
|---|---|---|
| `spikes/E13/run.sh` | The host, by hand, with the owner | Every question has its answer with its load, or is recorded as no |
| Result file | Pull request | Q6 was taken first and the session is at or under 2.5 GB, or the budget was worked out again and ruled on; Q1, Q5, Q7, Q11 and Q12 are yes; Q2 and Q9 are 0, or every place found has its closing named; Q3 is yes, or the sealed channel was measured and works; Q4 shows one port; Q6's other figures keep the budget of R-246. Anything else is a result too: the designer then rules what is off for a hosted installation, or that nobody is hosted on this host, and L70a is not started on a guess |

## Security requirements

| Id | How |
|---|---|
| SEC-142 | The public result holds answers and figures only, and no detail of the host |
| SEC-150 | No real account is connected |
| SEC-134 | Nothing here registers the host as a runner |

## Audit notes

Check first that every figure states its load, that no open question was written up as a yes, that Q3 ran on real
devices, that Q9 opened nothing, and that the clean-up was proven and not assumed.

## Defaults for open points

| Point | Default |
|---|---|
| Load script | The scripted trace of L10 on the fake model, with the browser fixture pages |
| Tab limit for Q6 | Three pages at picture scale 1, the limit of R-246 |
| Priority of the test daemons | Ordinary, never the system's background class; the load script with a lower `nice` |
| A step that needs more than the hour | Stops there; the questions left are no until a second sitting |
