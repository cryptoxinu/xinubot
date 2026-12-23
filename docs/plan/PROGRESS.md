# Progress

The public state of the build, and the starting copy of the live tracker. **During the build the live tracker is
`docs/build/PROGRESS.md`**, which git ignores; if it does not exist, copy this file there first. This file then changes
only through a lane's pull request or at a phase gate, and leaves session, resume commit and blocking reason empty. The
rules are in `05-build-plan.md`, sections 1.2 and 1.3. In short: only the session that holds a lane edits its live row,
at the start, at every status change and before it ends. The auditor writes to `docs/build/audits/<id>.md`, not here.
The designer fills in the phase gates.

**A cold session** takes a row that is `changes_requested` or `open` with no session label and continues from its "next
step". If there is none, it takes the first `todo` row whose "Needs" (`05-build-plan.md`, section 6) are all `done`,
once the gate of the phase before is signed off. Rows are in build order. At most three lanes or slices are open at
once.

Statuses: `todo`, `open`, `in_audit`, `changes_requested`, `done`, `blocked`, `dropped`.

| Field | Holds |
|---|---|
| Session | A short label for the session that holds the row, such as `build-03`. Cleared when the session ends. No names. |
| Resume commit | The last commit on the branch that builds and passes its own tests so far |
| Blocking reason | What it waits for and who can release it. Empty when nothing blocks. |
| Gate evidence | Command, commit, pass or fail. For a spike, its file in `docs/plan/spike-results/`. Aggregates only: no owner data. |
| Audit | Verdict and round. Findings stay in `docs/build/audits/`. Spikes are not audited. |

**Current phase:** 0 (L00 first, then E1, E3, E5, E6, E7). **Plan version:** 4 (2026-12-23), rules R-001 to R-146.
**Build authorised by the owner:** yes, 2026-12-23.
**E5 condition:** not known yet.
**Added by the design of documents, errands, tasks, finding and pictures:** rules R-170 to R-183, lanes L45 to L49
(`CHANGES.md`, entries 20 to 22).

## Phase 0: scaffold and spikes

L00 first. The five spikes gate this phase. The other two spikes, E4 and E2, are in Phase 6.

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| L00 | Scaffold and CI | in_audit | | lane/L00-scaffold-and-ci | | | Local gate passed on a clean clone, 2026-12-23 | | | The four stub workflows and the check from a fork are due before the Phase 1 gate |
| E1 | Provider contract | todo | | | | | | n/a | | Needs model API keys and a spending ceiling |
| E3 | Browser on the locked host | todo | | | | | | n/a | | Needs the owner's go-ahead for the host |
| E5 | Connector sign-in | todo | | | | | | n/a | | Needs test accounts, the owner's accounts (read-only) and the list of critical ones; decides whether L17 moves to Phase 3 and how often the Google set-up is done |
| E6 | Packaging and Apple capability table | todo | | | | | | n/a | | Needs the signing identity and the host; ends with one sentence on what texting will be on this host |
| E7 | Phone path and both distribution routes | todo | | | | | | n/a | | Needs the developer account and push key |

## Phase 1: core

Trial data only. No real account is connected.

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| L01 | Protocol and store | todo | | | | | | | | |
| L02 | Gateway and CLI | todo | | | | | | | | |
| L03 | Run engine | todo | | | | | | | | |
| L04 | Model layer | todo | | | | | | | | |
| L05 | Native agent loop | todo | | | | | | | | |
| L06 | Policy engine | todo | | | | | | | | |
| L07 | Core tools | todo | | | | | | | | |
| L08 | Mac app shell | todo | | | | | | | | |
| L09a | Phone app, first version: chat and approvals | todo | | | | | | | | |
| L09b | Phone app, first version: inbox, push and delivery | todo | | | | | | | | Holds the screen "Set up" |
| L10 | Evals and metrics | todo | | | | | | | | Owns the Phase 1 composition suite |

## Phase 2: bots that remember and sound right

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| L35a | Mac app: the app | todo | | | | | | | | Needs a Mac with Touch ID for the live check |
| L11 | Bots and spaces | todo | | | | | | | | |
| L12 | Memory | todo | | | | | | | | |
| L13a | Voices | todo | | | | | | | | The owner's 30-draft review is at the phase gate, not here |
| L14 | Bots working together | todo | | | | | | | | |
| L34 | Backup, restore and the revocation ledger | todo | | | | | | | | Its gate holds one full restore on a clean account before any real data |
| L36a | Connections: registry and sign-in | todo | | | | | | | | Both suites, Google and Microsoft 365 (R-146) |
| L20a | Mail: read and draft | todo | | | | | | | | Opens after L34. The first real account needs a backup set that passed the light test and a retyped part of the recovery key; the owner's full drill is due within 7 days. Runs S11 |
| L15 | Importer | todo | | | | | | | | After L20a |
| L48a | Files and pictures: in the apps | todo | | | | | | | | After L35a; needs the two seams of CHANGES entry 22 in L09a |
| L48b | Files and pictures: reading | todo | | | | | | | | After L48a |
| L49a | The task suite: frame and first tasks | todo | | | | | | | | Last in the phase; its live run is part of the Phase 2 gate |

## Phase 3: channels and schedule

Ends with the milestone "Daily". If the E5 condition holds, the designer moves the L17 row here, above L22.

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| L16 | Search and fetch | todo | | | | | | | | |
| L13b | The outbound path | todo | | | | | | | | The first code that can send anything |
| L19a | Scheduler | todo | | | | | | | | |
| L19b | Triggers | todo | | | | | | | | |
| L20b | Mail: send and watch | todo | | | | | | | | |
| L21 | Calendar and contacts | todo | | | | | | | | |
| L22 | Slack | todo | | | | | | | | Built against the fake and a test workspace; a real one is connected when the owner has access (R-146) |
| L23 | Texting and Apple data | todo | | | | | | | | |
| L24 | Trackers | todo | | | | | | | | |
| L28a | Connectors (MCP) | todo | | | | | | | | |
| L36b | Connections: directory | todo | | | | | | | | |
| L37a | Telegram: the connected bot | todo | | | | | | | | |
| L45a | Workbooks and documents: read | todo | | | | | | | | Can start as soon as the phase opens |
| L45b | Workbooks and documents: edit | todo | | | | | | | | The owner opens the edited fixtures in Excel and Numbers |
| L45c | Workbooks and documents: online sheets | todo | | | | | | | | Needs the owner's switch "Edit sheets" for the live check |
| L45d | Workbooks and documents: linked trackers | todo | | | | | | | | After L24 |
| L46a | Web errands: the owner's answers | todo | | | | | | | | After L24 |
| L47a | Find a document: host and services | todo | | | | | | | | After L45c |
| L47b | Find a document: the owner's Mac | todo | | | | | | | | Starts with the check of a Spotlight query from the sandboxed app |
| L49b | The task suite: Phase 3 tasks | todo | | | | | | | | Its live run is part of the Phase 3 gate |
| L38a | The wiki: pages from mail | todo | | | | | | | | The auditor reads the revised brief before the first test is written |
| L38b | The wiki: the owner's part | todo | | | | | | | | Last in the phase. Starts when L38a has passed its audit |

## Phase 4: browser and sign-in

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| L17 | Browser service | todo | | | | | | | | Moves to Phase 3 if the E5 condition holds |
| L18a | Credential broker: stored credentials | todo | | | | | | | | Tier 1 stays off until its audit passes and accepted risk 14 is accepted |
| L18b | Credential broker: standing grants and codes | todo | | | | | | | | Off until its own audit passes and the owner signs its own policy item |
| L46b | Web errands | todo | | | | | | | | After L17; the owner sends one real form and does one real puzzle from the phone |
| L49c | The task suite: later tasks | todo | | | | | | | | Its live run is part of the gates of Phases 4, 5 and 6 |

## Phase 5: phone polish and extension

Ends with the milestone "Extended".

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| L25a | Phone app, full: inbox and editors | todo | | | | | | | | |
| L25b | Phone app, full: work views | todo | | | | | | | | |
| L26 | Voice | todo | | | | | | | | |
| L35b | Mac app: what a Mac does better | todo | | | | | | | | |
| L27 | Skills and self-improvement | todo | | | | | | | | The scheduled learn loop is built last in the lane |
| L28b | Plug-ins | todo | | | | | | | | Executable parts stay off until L31 turns them on |
| L25c | Phone app, full: optional surfaces | todo | | | | | | | | Last in the phase. Built only if the owner asks; otherwise `dropped` |

## Phase 6: reach

E4 must be `done` before L29. L31, E2 and L32 are on demand: each stays `todo` until the owner names a real task that
failed without it, and becomes `dropped` at the phase gate if none was named.

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| E4 | Desktop engine | todo | | | | | | n/a | | Phase 6 prerequisite: must be `done` before L29 |
| L29 | Desktop control | todo | | | | | | | | |
| L30 | Nodes | todo | | | | | | | | |
| L33 | Hardening and release | todo | | | | | | | | Needs every lane that is not `dropped` or waiting on demand |
| L31 | The agent's own computer | todo | | | | | | | | On demand: opened when a real task has failed without it. Turns on L28b's executable parts. The macOS guest tier also waits for the licence question |
| E2 | Runtime lane | todo | | | | | | n/a | | On demand, with L32 |
| L32 | Runtime lane build | todo | | | | | | | | On demand; `dropped` if no vendor passes E2 |

## Phase gates

The checks are in `06-verification.md`, section 6. The designer records the results; the owner signs off.

| Phase | Name | Milestone | Automated checks | Owner's live checks | Signed off |
|---|---|---|---|---|---|
| 0 | Scaffold and spikes | none | | | |
| 1 | Core | none | | | |
| 2 | Bots that remember and sound right | none | | | |
| 3 | Channels and schedule | Daily | | | |
| 4 | Browser and sign-in | none | | | |
| 5 | Phone polish and extension | Extended | | | |
| 6 | Reach | none | | | |

## Waiting on the owner

| # | Item | Needed for |
|---|---|---|
| 1 | Go-ahead to start the build | Everything |
| 2 | Approval of each push to the public repository, one lane, slice or spike at a time. Before the first one, the outgoing history is scanned, author names and addresses included | Every pull request |
| 3 | Apple Developer Program membership (the owner has one), for both distribution routes (TestFlight, and a build signed for registered devices); signing identities; push key; registering the phone | E6, E7, L08, L09b |
| 4 | Model API keys and a spending ceiling | E1 |
| 5 | Presence to authorise the real work and personal mail and calendar accounts at Google and Microsoft, read-only and revoked at the end; test accounts at both, and a Slack test workspace, for sending and metadata checks | E5, L36a |
| 6 | Which accounts are critical, that is, which ones daily use cannot do without. The list itself stays private; only the count is recorded | E5, and whether L17 moves into Phase 3 |
| 7 | Go-ahead to run the browser and packaging spikes on the host | E3, E6 |
| 8 | A backup destination, a place off the host for the recovery key, and the full drill within 7 days of the first real account | L34, the Phase 2 gate |
| 9 | Signed acceptance of accepted risk 14 (`04-security.md`, section 6): a password passes through the daemon while it is typed into a page. Signed once, before any Tier 1 use | Tier 1 (L18a) |
| 10 | For each of the container tier, the macOS guest and the vendor runtimes: a real task that failed without it. For the guest also whether Apple's licence terms allow this use on this Mac | L31, E2, L32 |
| 11 | A person's reading of each vendor's current terms, with the date | E2, L32 |
| 12 | A separate signed policy item that turns on standing credential grants and code reading, after the L18b audit | Tier 2 and codes (L18b) |
| 13 | A review of 30 drafts on the phone, five for each of six audiences, once at each of two gates. For channels not connected yet, pasted samples are needed first | The Phase 2 gate and the Phase 3 gate |
| 14 | Which outside services come first in the directory, and a real sign-in to each | L36b |
| 15 | The first evening, done once with a watch | The Phase 2 gate |
| 16 | The other Mac that desktop control runs on, and one real task for it | E4, L29, L30 |
| 20 | One real workbook of the owner's own choosing, opened in Excel and in Numbers after an edit; one sheet at each service, open in the owner's browser during an edit | L45b, L45c |
| 21 | One real form with a test entry the owner chose, sent from the phone, and one real puzzle done with one thumb | L46b, the Phase 4 gate |
| 22 | The live run of the task suite, started by the owner at each gate from Phase 2 on, with a cap of 5 dollars | L49, the gates of Phases 2 to 6 |
| 23 | Which folders of the owner's own Mac the bots may search, chosen once in the Mac app, and five real requests to judge it | L47b |
| 24 | Ten photos sent from the phone on mobile data, and a look at what a bot sends back on both apps | L48a |

## Notes for the next session

None yet.
