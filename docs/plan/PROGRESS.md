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

**Current phase:** 0 (L00 first, then E1, E3, E5, E6, E7). **Plan version:** 4 (2026-12-23), rules R-001 to R-146 and R-190 to R-199.
**Build authorised by the owner:** yes, 2026-12-23.
**E5 condition:** not known yet.

## Phase 0: scaffold and spikes

L00 first. The five spikes gate this phase. The other spikes are in later phases: E10 and E12 in Phase 4, E4 in
Phase 5, E2 in Phase 6.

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
| L53 | Everything on: the list and the "Permissions" guide | todo | | | | | |  | | Every later lane adds its rows to `everything.json` and its probe to the guide. The choice "Full access" itself is L06's (R-163) |
| L11 | Bots and spaces | todo | | | | | | | | |
| L12 | Memory | todo | | | | | | | | |
| L13a | Voices | todo | | | | | | | | The owner's 30-draft review is at the phase gate, not here |
| L14 | Bots working together | todo | | | | | | | | |
| L34 | Backup, restore and the revocation ledger | todo | | | | | | | | Its gate holds one full restore on a clean account before any real data |
| L36a | Connections: registry and sign-in | todo | | | | | | | | Both suites, Google and Microsoft 365 (R-146) |
| L20a | Mail: read and draft | todo | | | | | | | | Opens after L34. The first real account needs a backup set that passed the light test and a retyped part of the recovery key; the owner's full drill is due within 7 days. Runs S11 |
| L15 | Importer | todo | | | | | | | | After L20a |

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
| L38a | The wiki: pages from mail | todo | | | | | | | | The auditor reads the revised brief before the first test is written |
| L38b | The wiki: the owner's part | todo | | | | | | | | Last in the phase. Starts when L38a has passed its audit |

## Phase 4: browser, sign-in, apps and documents

L54a is built first, against a scripted source; L17 then registers the browser. E10 must be `done` before L50a, and
E12 before L52. Neither spike is part of the Phase 0 gate.

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| L54a | The view of a bot's computer: watch and take over | todo | | | | | |  | | First in the phase. Moves to Phase 3 with L17 if the E5 condition holds |
| L17 | Browser service | todo | | | | | | | | Moves to Phase 3 if the E5 condition holds. Registers the browser as the first source of the view; builds no view of its own |
| L18a | Credential broker: stored credentials | todo | | | | | | | | "Ask me" (R-195). Ships only after its audit; accepted risk 14 is one sentence on the first save sheet |
| L18b | Credential broker: "By itself" and codes | todo | | | | | | | | Ships only after its own audit; no signed switch stands before it (R-195) |
| E12 | The system's doors to Apple Passwords | todo | | | | | | n/a | | Phase 4 prerequisite: must be `done` before L52. Needs the owner for 30 minutes with the iPhone and the Mac, and two logins made for the test |
| L52 | The owner's passwords | todo | | | | | |  | | Builds the transfer of selected entries only if E12 passed for it; otherwise "Add logins". No file is ever read |
| L30a | Nodes: the owner's other Mac takes part | todo | | | | | |  | | Pairing, trust feed and typed calls, without the screen |
| E10 | App routes and the capability table for a locked Mac | todo | | | | | | n/a | | Phase 4 prerequisite: must be `done` before L50a. Fixture files only. The owner reads Adobe's and Microsoft's terms first, and installs and signs in to Acrobat once in the installation's account if the host is to be its home |
| L50a | App jobs: the router, PDF by library, Acrobat by its interface | todo | | | | | |  | | Needs L45a for the format readers |
| L50b | App jobs: Office, iWork and enrolled Shortcuts | todo | | | | | |  | |  |
| L51a | Documents: make, look, edit, versions | todo | | | | | |  | | Needs L45b, which provides `Formats` |

## Phase 5: phone polish, extension and the screen

Ends with the milestone "Extended". E4 must be `done` before L29. If E4 picks no engine, E4, L29, L30b and L50c return
to Phase 6 and this gate does not wait for them.

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| L25a | Phone app, full: inbox and editors | todo | | | | | | | | |
| L25b | Phone app, full: work views | todo | | | | | | | | |
| L26 | Voice | todo | | | | | | | | |
| L35b | Mac app: what a Mac does better | todo | | | | | | | | |
| L27 | Skills and self-improvement | todo | | | | | | | | The scheduled learn loop is built last in the lane |
| L28b | Plug-ins | todo | | | | | | | | Executable parts stay off until L31 turns them on |
| L25c | Phone app, full: optional surfaces | todo | | | | | | | | Built only if the owner asks; otherwise `dropped` |
| L51b | Documents: templates with fixed text, forms and the place to sign | todo | | | | | |  | |  |
| L54b | The view: polish | todo | | | | | |  | | Picture in picture, H.264, "Record", tabs |
| E4 | Desktop engine | todo | | | | | | n/a | | Phase 5 prerequisite: must be `done` before L29 |
| L29 | Desktop control | todo | | | | | |  | | The last route of an app job (R-190). Registers the Mac's screen as a source of the view |
| L30b | Nodes: the screen of the owner's Mac | todo | | | | | |  | |  |
| L50c | App jobs: the screen route | todo | | | | | |  | |  |

## Phase 6: reach

L31, E2 and L32 are on demand: each stays `todo` until the owner names a real task that
failed without it, and becomes `dropped` at the phase gate if none was named.

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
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
| 4 | Browser, sign-in, apps and documents | none | | | |
| 5 | Phone polish, extension and the screen | Extended | | | |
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
| 9 | Nothing to sign apart: accepted risk 14 (`04-security.md`, section 6), that a password passes through the daemon while it is typed into a page, is one sentence on the first sheet that saves a login (R-195) | L18a, L52 |
| 10 | For each of the container tier, the macOS guest and the vendor runtimes: a real task that failed without it. For the guest also whether Apple's licence terms allow this use on this Mac | L31, E2, L32 |
| 11 | A person's reading of each vendor's current terms, with the date | E2, L32 |
| 12 | For each login the owner wants a bot to keep: the tick "Keep it" and one signature, with "Ask me" or "By itself" (R-195). A mailbox or chat as the source of an account's codes is named on its own sheet | L18b, L52 |
| 13 | A review of 30 drafts on the phone, five for each of six audiences, once at each of two gates. For channels not connected yet, pasted samples are needed first | The Phase 2 gate and the Phase 3 gate |
| 14 | Which outside services come first in the directory, and a real sign-in to each | L36b |
| 15 | The first evening, done once with a watch | The Phase 2 gate |
| 16 | The other Mac that takes part, and one real task for its screen | L30a; E4, L29, L30b |
| 17 | A reading of Adobe's and Microsoft's current terms for a personal plan, with the date, recorded on "Apps"; and, if the host is to be Acrobat's home, Acrobat installed there by an administrator and signed in to once inside the installation's own account | E10, L50a, L50b |
| 18 | 30 minutes with the iPhone and the Mac, and two logins made for the test in Passwords | E12 |
| 19 | The pass through "Permissions" on the host and on the other Mac, once with a watch | L53, the Phase 2 gate |
| 20 | Whether Acrobat's window may be shown in the view: the mark "window not shown" stays until the owner removes it, after reading the terms or with Adobe's written answer | L29, L54b |

## Notes for the next session

None yet.
