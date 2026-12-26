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

**Current phase:** 0 (L00 first, then E1, E3, E5, E6, E7). **Plan version:** 5 (2026-12-23), rules R-001 to R-146, R-153 to R-169, R-190 to R-199 and R-280 to R-284. Other designs hold the numbers between. R-147 to R-152 are kept for a lane that is
designed apart.
**Build authorised by the owner:** yes, 2026-12-23.
**E5 condition:** not known yet.

## Phase 0: scaffold and spikes

L00 first. The five spikes gate this phase. The other two spikes, E4 and E2, are in Phase 6.

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| L00 | Scaffold and CI | in_audit | | lane/L00-scaffold-and-ci | | | Local gate passed on a clean clone, 2026-12-23 | | | The check from a fork was rehearsed on 2026-12-24 by reading and with 22 hostile changes (entry 584). Due before the Phase 1 gate, by the owner: the three environments with approval and their sentinel, then one run of each of the four stub workflows, and one real pull request from a fork |
| L85a | The host stays up and comes back: measured on the host | todo | | | | | | n/a | | On the host, with the owner's go-ahead for each step, beside E3 and E6. Its result fixes the rows and the door of R-332 |
| E1 | Provider contract | todo | | | | | | n/a | | Needs model API keys and a spending ceiling |
| E3 | Browser on the locked host | done | | | | | `spike-results/E3.md`, 2026-12-24 | n/a | | D14 stands; the rulings are CHANGES 210 to 212. Open, and who takes it: packet capture and Q11 (L71, on the host); a reboot (L08's host test); a signed-in mail page, and locked with the lid open (L17's gate); the view on a phone (E16); days of churn (the soak, L33) |
| E5 | Connector sign-in | todo | | | | | | n/a | | Needs test accounts, the owner's accounts (read-only) and the list of critical ones; decides whether L17 moves to Phase 3 and how often the Google set-up is done |
| E6 | Packaging and Apple capability table | todo | | | | | | n/a | | Needs the signing identity and the host; ends with one sentence on what texting will be on this host |
| E7 | Phone path and both distribution routes | todo | | | | | | n/a | | Needs the developer account and push key |

## Phase 1: core

Trial data only. No real account is connected.

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| L01 | Protocol and store | done | | | | | | | | |
| L02 | Gateway and CLI | done | | | | | | | | |
| L03 | Run engine | done | | | | | | | | |
| L04 | Model layer | done | | | | | | | | |
| L05 | Native agent loop | done | | | | | | | | |
| L06 | Policy engine | done | | | | | | | | |
| L39 | Claude on the owner's subscription | changes_requested | | | | | Needs L03-L06; terms read 2026-12-23; CLI spike informs the design but proves no parity row (L39-A11); Part-2 rewrite wires the real loop/executor/budget/store/session, so rows 2-9 and L1-L2 now met at the adapter boundary (tested), rows 1/3-parity/10 stay end-to-end/owner-present | | | Attended owner turns only on the plan; unattended stays native-only as a Xinu rule; drives unmodified Claude Code via the Agent SDK behind AgentRuntime; round-A fixes landed, round-B trace + owner-present eval pending |
| L07 | Core tools | done | | | | | | | | |
| L08 | Mac app shell | done | | | | | | | | |
| L09a | Phone app, first version: chat and approvals | done | | | | | The new look: full suite on GitHub's Linux, Swift tests of the look, cards and screens on Mac and iOS, 2026-12-25 | | | The iPhone app has the owner's new look (chats like a messenger, one black act per card); the Mac app follows. Very long pictures of tests are drawn in strips |
| E22 | The connection without a VPN | done | | | | | | n/a | | Built and measured (`lanes/E22-connection-without-vpn.md`). What a real phone and the host must still show is in E7 and L88a's gate |
| L88a | The link | open | | t3/the-link | | | Part 1: full suite on GitHub's Linux, Swift tests of the link and the sync on Mac and iOS, the connection screens on iOS, 2026-12-25 | first look: LK-1 to LK-13; second look: accepted | | Part 1 is in: keys of the link, sockets instead of ports, pairing and requests over it, the switch of ways, `xinu-link` under Xinu Host, all on loopback. Part 2 takes the library in, which is seven days old on 2026-12-28, with the eight measurements. The whole chain with files of 25 and 50 MB runs in the Mac job `daemon` |
| L88b | Our relay and the switch | todo | | | | | | | | After L88a. The relay's folder exists; the owner puts it on Railway at this gate (row 90) |
| L09b | Phone app, first version: inbox, push and delivery | todo | | | | | | | | Holds the screen "Set up" |
| L10 | Evals and metrics | done | | t3/evals-metrics | | | Full suite on GitHub's Linux, 2026-12-24; EV-1 to EV-18 are closed, each with a test | first and second look: EV-1 to EV-18 | | Owns the Phase 1 composition suite. No task has run with a real model yet, and the check for false claims misses about a third of unseen ones, so its number is a lower bound. Owed: `retention.clock`, memory after use on the host |
| E14 | The separate encrypted volume | todo | | | | | | n/a | | Must have a result before any real data; needs the signing identity, an administrator once and the owner's go-ahead for the host (R-260) |
| E24 | What the host sees at home | done | | | | | | n/a | | Run on 2026-12-24 with the owner's word that the host is on his home Wi-Fi: 900 seconds of listening, nothing opened, nothing written, counts only (`spike-results/E24.md`). Five Matter devices in other home apps, four Thread border routers, one bridge of Apple Home, no Hue, Shelly or Home Assistant: `matter` alone is the driver of L92a |
| E25 | The house process on the host | todo | | | | | | n/a | | May run now: needs only L08. A development Mac, and the host with the owner's go-ahead. No real device is paired. Must be `done` before L92j; L92a and L92i do not wait for it |

## Phase 2: bots that remember and sound right

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| L35a | Mac app: the app | todo | | | | | | | | Needs a Mac with Touch ID for the live check |
| L11 | Bots and spaces | done | | | | | | | | |
| L40 | Model control | done | | | | | Tests of the lane through the whole daemon, 2026-12-24 | | | Choice for a message, talk, bot, space and everyone, in the talk and by the routes; one line when another model answers; use by sign-in and bot. Open: the caller of `askForWriting` (L14), a choice for an automation (L19), the screens (L25a) |
| L12 | Memory | done | | | | | Full suite on GitHub's Linux, Swift tests of the protocol, sync and screens, 2026-12-24 | | | Audited four times. On 92 cases of the last look, 70 right (24 before) and 8 harmful (64 before), 7 of these known. The round after it closed what was still owed after "I now owe", a wrong row beside a debt, what the health buttons say, and words left unread by a long stop. Owed: figures with a real model |
| L16 | Search and fetch | done | | | | | | | | In Phase 2 since R-387 and R-458, before L19a: it needs only L07. Holds the reviewed file of fixed addresses (`CHANGES.md`, entry 318) |
| L27a | Skills: the loader | done | | | | | | | | Needs only L07 and L11 (R-387). Registers the name `skill.teach`, which L89a fills |
| L89a | Tasks: teach and save | todo | | | | | | | | After L27a and L12. Its gate uses a set of 200 sentences that the auditor writes and the builder never sees (R-374) |
| L13a | Voices | todo | | | | | | | | The owner's 30-draft review is at the phase gate, not here |
| L14 | Bots working together | todo | | | | | | | | |
| L34 | Backup, restore and the revocation ledger | open | | t3/backup-restore | | | Parts 1 to 3: full suite on GitHub's Linux, Swift tests of the protocol, cards, sync and screens, 2026-12-24; 200,000 messages and 1 GB of files: longest pause 111 ms | parts 1 to 3: BR-1 to BR-15 closed, each with a test | | Parts 1 to 3 are in: the backup, the restore and the ledger in the daemon. Next: part 4, the windows of Xinu Host, then the service copy. Its gate holds one full restore on a clean account before any real data |
| L36a | Connections: registry and sign-in | todo | | | | | | | | Both suites, Google and Microsoft 365 (R-146) |
| L36d | Connections: from a sentence | todo | | | | | | | | After L36a. A sentence offers a service on a card (R-521) |
| L20a | Mail: read and draft | todo | | | | | | | | Opens after L34. The first real account needs a backup set that passed the light test and a retyped part of the recovery key; the owner's full drill is due within 7 days. Runs S11 |
| L15 | Importer | todo | | | | | | | | After L20a. Needs the owner's folder or zip of the earlier assistant; the adapter also one export. No form, one list to tick (R-514) |
| L15b | Importer: old conversations as history | todo | | | | | | | | After L15. The field names are written from the owner's real folder (R-518) |
| L42a | Freedom inside a balance: the free list | done | | | | | Full suite on GitHub, Swift tests of the host, cards and screens, 2026-12-24 | | | Two looks of an auditor, closed. Open: points 2, 3 and 6 under "Later" in its lane file; the sheet of a folder (L28); an address without `https:` |
| L53 | Everything on: the manifest and the "Permissions" guide | todo | | | | | |  | | Before L42b: the choice "Full access" is offered only once this lane is merged |
| L42b | Freedom inside a balance: full access | todo | | | | | | | | |
| L42c | Freedom inside a balance: mandates | todo | | | | | | | | Before L19a |
| L42e | Freedom inside a balance: does as told | todo | | | | | | | | After L40. The harness already says it (R-547); this lane notices a refusal, goes on with the next model and measures it |
| L19a | Scheduler | todo | | | | | | | | In Phase 2 since R-458, after L42c. Takes the six things of `CHANGES.md`, entry 318, before it is built |
| L91a | Reminders that hold, and the one place that speaks | todo | | | | | | | | After L19a. Part of the Phase 2 gate (R-458). The auditor writes the 300 wordings. Reminders: hours for the parts of a day, a bare hour, changes by words and one mixed set of wordings (R-494 to R-497) |
| L90a | Screens that bots compose: the kit | open | | | | | Part 1 (the format, the check, the examples): full suite on GitHub, Swift tests of the kit, cards and screens, 2026-12-24 | | | Part 1 is in: three looks of an auditor, closed. Part 2 (the drawing in the apps) follows. After L07, L09b and L35a. Part of the Phase 2 gate (R-427). The auditor writes the 200 wishes; a person lays each built view beside its drawing |
| L92a | The house in the daemon | done | | t3/house | | | Full suite on GitHub's Linux, Swift tests of the protocol, cards, sync and screens, 2026-12-24; ten minutes at rest with 40 devices: `xinu-house` 130 to 133 MB, 0.18% of a core, the store unchanged; 40 parts that tell for a day: under 5 MB. HS-1 to HS-20 are closed, each with a test | first look: HS-1 to HS-16; second look: HS-17 to HS-20 | | Everything runs against simulated devices on loopback. On 200 unseen sentences 157 right, 0 wrong. One driver, `matter`. Not part of the Phase 2 gate. Repaired on 2026-12-25 (changes 693 to 695): the house ends whatever step failed, a port in use no longer fails a pairing, a time-out is not called a wrong code |
| L92i | The house: Rooms on the iPhone and the Mac | in_audit | | t3/house-screens | | | Full suite on GitHub's Linux; the packages of the apps on a Mac and in the simulator; 15 screen tests with rule 99 measured; one lamp added, switched and told through the whole daemon, and a lock that locks, sticks and says nothing, 2026-12-24; a lock behind a bridge that does not reach it, and a valve that does not know, 2026-12-25 | | | Against the simulated house. Open of the gate: a tap from a real phone, and on the Mac the mark at the foot of the sidebar that opens Rooms, which waits for the new shell of the Mac app |
| L92j | The house: his own house | todo | | | | | | | | After L92a, E24 and E25. Changes the merged L08 in its own pull request. Its gate holds OJ62 and OJ64 in his house |
| L45a | Workbooks and documents: read | todo | | | | | | | |  |
| L48a | Files and pictures: in the apps | todo | | | | | | | |  |
| L48b | Files and pictures: reading | todo | | | | | | | |  |
| L87 | Long work, and "not yet" | todo | | | | | | | | After L03, L05, L07 and L14 (R-338, R-339). The engine already holds the leg; this lane turns its end into a boundary, on both ways of running (R-506) |
| L89b | Tasks: run by the plan | todo | | | | | | | | After L89a, L14 and L87. The rule block is the field `task` that L05 holds for it (R-388) |
| L85b | The host stays up and comes back: the build | todo | | | | | | | | Needs L85a. Part of the Phase 2 gate: no real account on a host that does not come back |
| E21 | Spotlight from the sandboxed Mac app | todo | | | | | | n/a | | Half a day, when L35a exists; decides whether L47b is built |
| E13 | A hosted installation beside the operator's own | todo | | | | | | n/a | | Needs the owner as administrator of the host for about an hour and one restart, and real test devices on another network. Invented data. An open question is a no |
| L70a | Hosted installation: the host side | todo | | | | | | | | Never before a ready lane of the owner's own phase (R-251). Invented data and a fake model |
| L70b | Hosted installation: join, recover and leave | todo | | | | | | | | Runs S30 on invented data. Real data waits for R-256 |
| L71 | The isolation suite | open | | | | | | | | The harness is merged (35 cases, 29 wait for their lane and are skipped, never passed). It comes before L70a; cases land with each slice; the host rows run before any hosted person's real data |
| E15 | The vault's keys and its reader | open | | | | | Server part done, owner part open: `spike-results/E15.md` | n/a | | L80a may open on Q1, to be confirmed after a restart; L81 waits for the owner's part (`CHANGES.md`, entry 350): about 40 minutes with the host and an iPhone, `spikes/E15/OWNER-STEPS.md`. Made-up values only |
| L80a | The vault: the item, the envelope, intake by code, the chip | done | | | | | | | | Audited four times; the last round (V30 to V33) was read by the orchestrator. Its hidden set: 4.6 of 100 secrets missed, 7 of those 8 handed on to the reader; 0.7 of 100 clean messages wrong. Owed to L11, L80b, L81 and L90b: `lanes/L80-vault-and-intake.md`, "Owed". No real value goes in before L80b and L81a have passed too. The sets and the trial recogniser are in `evals/vault-intake/` |
| L80b | The vault: the reader and the late catch | todo | | | | | | | | Must pass its audit before the first real account. Its gate is a set the auditor writes and the builder never sees |
| L81a | The vault: keys, list, item, showing, the choice | todo | | | | | | | | Must pass its audit before the first real account; R-275's rehearsal runs here with one made-up item |
| L81b | The vault: backup, restore, a lost device | todo | | | | | | | | Adds one item to L34's drill |

## Phase 3: channels and schedule

Ends with the milestone "Daily". If the E5 condition holds, the designer moves the L17 row here, above L22.

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| L13b | The outbound path | todo | | | | | | | | The first code that can send anything |
| L27b | Skills: proposals from elsewhere, the designer, the learn loop | todo | | | | | | | | After L27a and L19a (R-341, R-387). The scheduled learn loop is built last in the slice and is offered, not hidden (R-513) |
| L19b | Triggers | todo | | | | | | | | |
| L20b | Mail: send and watch | todo | | | | | | | | |
| L21 | Calendar and contacts | todo | | | | | | | | The Mac's own store is not built; its eight helper methods leave the schema in the first commit (R-520) |
| L21b | Calendars and address books over DAV | todo | | | | | | | | After L21 and E5's question Q18. His iCloud calendar and people (R-520) |
| L22 | Slack | todo | | | | | | | | Built against the fake and a test workspace; a real one is connected when it is there (R-146) |
| L23 | Texting and Apple data | todo | | | | | | | | |
| L24 | Trackers: rows | todo | | | | | | | | First in the phase, after L12 and L45a (R-508). L91c, L43a, L41a, L46a, L51a, L90b and L25c need only this lane |
| L93 | Trackers: the three that fill themselves | todo | | | | | | | | After L24, L13b, L19b, L20b and L21 |
| L94 | A tracker in step with a sheet | todo | | | | | | | | After L24, L19b and L45a. Second gate after L45c; both ways after L45b (R-517) |
| L91b | What is noticed | todo | | | | | | | | After L93. Its gate is the simulated month on a set the auditor writes and the builder never sees (R-459) |
| L91c | Tracking by talking | todo | | | | | | | | After L24 and L91a. Capture answers at order 30 and its rows are the owner's (R-509, R-510) |
| L91d | What is noticed: messages that are not in English | todo | | | | | | | | After L91b. The auditor writes the 240 messages and the builder never sees them (R-516) |
| L92b | The house: rules | todo | | | | | | | | After L92a, L92i, L19b and L91a. No second engine: a rule of the house is an automation of L19. Part of the gate "Daily" |
| L92c | The house: guarded things | todo | | | | | | | | After L92a, L92i and L81a. Until it is merged a lock is shown and locked, not unlocked. Its gate holds ST-318: text from outside gets a refusal and no card |
| L92d | The house: the helped way | todo | | | | | | | | After L92a, L92i, L16 and L36a: makers' accounts, the secure form, and the drivers `hue`, `shelly` and `hass`, each only when a house needs it |
| E10 | File jobs by library on the locked host | todo | | | | | | n/a | | Phase 3 prerequisite: must be `done` before L50a. Fixture files only; no app of a vendor is started or probed |
| L50a | File jobs: the frame and a checked new PDF | todo | | | | | |  | | After L45b, which is designed apart |
| L50b | File jobs: blacking out, drafts and the hand-off | todo | | | | | |  | | The rows for vendor apps stay switched off (R-192) |
| L41a | Systems a bot builds | todo | | | | | | | | After L19a, L42c and L87. The auditor reads the brief first. A paper book alone needs no sheet; the two sentences of the owner are its journeys OJ74 and OJ75 (R-504, R-505) |
| L90b | Screens that bots compose: kept and live | todo | | | | | | | | After L90a, L19a and L24. Part of the gate "Daily". The model's look ships only if its measure passes (R-408) |
| L41b | Pages and small apps of a system | todo | | | | | | | | In Phase 3 since R-427, after L41a and L90b. Its page is a view of the kit |
| L89c | Tasks: routines, a tool, sharing | todo | | | | | | | | After L89b, L19a and L41a. When a routine speaks is section 28 of the rulings |
| L28a | Connectors (MCP) | todo | | | | | | | | |
| L36b | Connections: directory | todo | | | | | | | | |
| L37a | Telegram: the connected bot | todo | | | | | | | | |
| L38a | The wiki: pages from mail | todo | | | | | | | | The auditor reads the revised brief before the first test is written. Offered once, no form, no page for a trip (R-512) |
| L38b | The wiki: the owner's part | todo | | | | | | | | Last in the phase. Starts when L38a has passed its audit |
| L38c | The wiki: further sources | todo | | | | | | | | After L38b, L21, L22 and L23; the Telegram file when L37a is merged (R-515) |
| L42d | Freedom inside a balance: replies inside their thread | todo | | | | | | | | After L13b and L20b |
| L36c | Connections: cloud files, read | todo | | | | | | | |  |
| E20 | Editing a workbook without losing anything | done | | | | | | n/a | | Our own patch (`spike-results/E20.md`). By hand: Excel and Numbers, one workbook of the owner's, before an edit ships |
| L45b | Workbooks and documents: edit | todo | | | | | | | | May start; no edit of an existing workbook ships before E20's check by hand |
| L47a | Find a document: host and services | todo | | | | | | | |  |
| L47b | Find a document: the owner's Mac | todo | | | | | | | | Built only when E21 says yes |
| L45c | Workbooks and documents: online sheets | todo | | | | | | | | Last in the phase |
| L86 | Updates from elsewhere, with a way back | todo | | | | | | | | Before the gate "Daily" (R-334). L33 runs its tests again |
| L95a | Keep growing: the act and the proof | open | | | | | | | | L95a-1, what a release leaves behind and the proof on it, before the first release that is offered to the owner's Mac (R-566): it cannot be made later. Then L95a-2, the act and the guide |
| L95b | Keep growing: the bots get what is new | todo | | | | | | | | After L95a, L13a and L19a. Needs a migration number of its own: 0040 went to L95a |
| L95c | Keep growing: tonight, dates, upkeep | todo | | | | | | | | After L95b and L91a |

## Phase 4: browser, the view, sign-in and documents

E16 must be `done` before L54, and E12 before L52a. L54 and L17 are built and gated together.

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| E16 | The view, measured on real Chrome | todo | | | | | | n/a | | Phase 4 prerequisite: must be `done` before L54. May run as soon as E3 is done. Needs the host, an iPhone and a Mac for about an hour |
| L54 | The view of a bot's computer | todo | | | | | |  | | First in the phase, built and gated together with L17. Moves to Phase 3 with it if the E5 condition holds. Its signed body is whole from the first build, with `scope` and `record` (R-500, R-501) |
| L17 | Browser service | todo | | | | | | | | Moves to Phase 3 if the E5 condition holds. The browser is the first computer of the view; this lane builds no view of its own |
| L89d | Tasks: sites | todo | | | | | | | | After L17 and L90a. Built on the fake sites. A site the owner names is used whatever its terms say (R-547). Proves its part of S26 with the cars at their open rate (R-503) |
| L18a | Credential broker: the stage, a signed fill, keeping | todo | | | | | | | | Brief revised as a whole (R-490 to R-493). Opens with a pull request of its own for `runs.origin`. Gives out a stage only; what is kept is released by L82a |
| E12 | The system's doors to Apple Passwords | todo | | | | | | n/a | | Phase 4 prerequisite: must be `done` before L52a. Needs the owner for 30 minutes with an iPhone and a Mac, and logins made for the test |
| L52a | The owner's passwords: fill, keep, repair | todo | | | | | | | | No file is ever read. Keeping needs the vault's lane that takes an item in |
| L18b | Credential broker: codes read for a sign-in | todo | | | | | | | | After L82a. No sheet in Settings: the source is offered once on the card of a sign-in (R-492) |
| L52b | The owner's passwords: bring several over | todo | | | | | |  | | Built only if E12 showed that only the chosen entries arrive; otherwise `dropped` |
| L51a | Documents: compose to PDF | todo | | | | | |  | | After L45b and L50a. Starts with one contract taken through every step |
| E28 | A provider that only reads, for money | todo | | | | | | n/a | | Needs the owner's word on which broker and banks he uses. Before the connections of L43a, and again before L43b |
| L43a | Money: views | todo | | | | | | | | After L24 and L45a. Rows from his words and from export files and the view need no spike; only the connections wait for E28 (R-507) |
| L46a | Web errands: a prepared form | todo | | | | | | | | Needs L42c |
| L46b | Web errands: long forms | todo | | | | | | | | Days B and D of 06, section 4.16, pass here. A sign-in goes the one way of R-499; "Book this" on a row of a comparison starts here (R-502) |
| L82a | The vault: the release, the card, a page, the log | todo | | | | | | | | Built against L18a as amended; ST-207 runs on a signed build |
| L89e | Tasks: accounts and codes | todo | | | | | | | | After L89d, L18a and L82a. ST-247 runs here. S26 passes here but for its step 6, which is L89f's (R-503) |
| L89f | Tasks: learned steps | todo | | | | | | | | After L89d |
| L82b | The vault: a service, a command, a person, a file; scrubbing | todo | | | | | | | | |
| L83 | Paying with a card | todo | | | | | | | | Replaces L43c. One real purchase with the owner at its gate |
| E11 | A Mac of its own on the host | todo | | | | | | n/a | | On the host, with the owner's go-ahead for each step. Part of no gate; must be `done` before L60a |
| E23 | Is the frame of a free page closed | todo | | | | | | n/a | | On a real iPhone and a real Mac, after L90a; decides whether L90c is built (R-426) |
| L92h | The house: a built connector | todo | | | | | | | | After L92d, L41a and L82a |
| E26 | The phone as the one that pairs | todo | | | | | | n/a | | On a real iPhone with two Matter test devices and a border router, after L92j; decides whether L92f is built |

## Phase 5: phone polish and extension

Ends with the milestone "Extended".

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| L25a | Phone app, full: inbox and editors | todo | | | | | | | | |
| L25b | Phone app, full: work views | todo | | | | | | | | |
| L26 | Voice | todo | | | | | | | | |
| L35b | Mac app: what a Mac does better | todo | | | | | | | | |
| L28b | Plug-ins | todo | | | | | | | | Executable parts stay off until L31 turns them on |
| L25c | Phone app, full: optional surfaces | todo | | | | | | | | Built as every other slice (R-523). L84a waits for its share extension |
| L51b | Documents: Word templates, decks, forms, the returned signed file | todo | | | | | |  | |  |
| L84a | The vault: camera, pictures and files, share sheet, import | todo | | | | | | | | |
| L84b | The vault: "Keep" for a received secret, a bot that may read, dates | todo | | | | | | | | |
| L89g | Tasks: show me once | todo | | | | | | | | After L89f and L54 (R-385) |
| L90c | Screens that bots compose: the free page | todo | | | | | | | | Needs a yes of E23; otherwise `dropped`. Waits for the owner's word on `CHANGES.md`, entry 298 |
| L92e | The house: outside the app | todo | | | | | | | | After L92i and L25a: widget, Control Centre, Siri and Shortcuts |
| L92f | The house: the phone pairs | todo | | | | | | | | Needs a yes of E26; otherwise `dropped` |
| L95d | Keep growing: the try-out on the host | todo | | | | | | | | After L95a and L88a. Last of the lane, for the reasons of R-569, point 4 |
| L43b | Money: orders | todo | | | | | | | | A provider spike, a second audit of the brief and the owner's go come first |
| L60a | The bot's Mac: the machine | todo | | | | | | | | Needs E11. Not on demand (R-226). If E11 fails: `blocked`, and a second Mac is the way |

## Phase 6: reach

E4 must be `done` before L29. L31, E2 and L32 are on demand: each stays `todo` until the owner names a real task that
failed without it, and becomes `dropped` at the phase gate if none was named.

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| E4 | Desktop engine | todo | | | | | | n/a | | Phase 6 prerequisite: must be `done` before L29 |
| L29 | Desktop control | todo | | | | | | | | |
| L30 | Nodes | todo | | | | | | | | |
| L60b | The bot's Mac: its screen and hands | todo | | | | | | | | After L60a, L29, L30 and L54 |
| L92g | The house: a house elsewhere | todo | | | | | | | | After L92j and L30: the house process on a node at home, for a host that stands elsewhere |
| L33 | Hardening and release | todo | | | | | | | | Needs every lane that is not `dropped` or waiting on demand |
| L43c | Money: purchases | dropped | | | | | | | | Replaced by L83 (R-325, CHANGES 174) |
| L70c | Hosted installation: the release lane's part | todo | | | | | | | | After L33 |
| L31 | The container for untrusted code | todo | | | | | | | | On demand: opened when a real task has failed without it. Turns on L28b's executable parts. The bot's Mac is L60 |
| E2 | Runtime lane | todo | | | | | | n/a | | On demand, with L32 |
| E27 | Apple Home through a helper on the host | todo | | | | | | n/a | | Only on the owner's word, after he has read what it costs: his Apple Account signed in at the host. Not before L92j |
| L32 | Runtime lane build | todo | | | | | | | | On demand; `dropped` if no vendor passes E2 |

## Phase gates

The checks are in `06-verification.md`, section 6. The designer records the results; the owner signs off.

| Phase | Name | Milestone | Automated checks | Owner's live checks | Signed off |
|---|---|---|---|---|---|
| 0 | Scaffold and spikes | none | | | |
| 1 | Core | none | | | |
| 2 | Bots that remember and sound right | none | | | |
| 3 | Channels and schedule | Daily | | | |
| 4 | Browser, the view, sign-in and documents | none | | | |
| 5 | Phone polish and extension | Extended | | | |
| 6 | Reach | none | | | |

## Waiting on the owner

| # | Item | Needed for |
|---|---|---|
| 1 | Go-ahead to start the build | Everything |
| 2 | Approval of each push to the public repository, one lane, slice or spike at a time. Before the first one, the outgoing history is scanned, author names and addresses included | Every pull request |
| 3 | Apple Developer Program membership, for both distribution routes (TestFlight, and a build signed for registered devices); signing identities; push key; registering the phone | E6, E7, L08, L09b |
| 4 | Model API keys and a spending ceiling | E1 |
| 5 | Presence to authorise the real work and personal mail and calendar accounts at Google and Microsoft, read-only and revoked at the end; test accounts at both, and a Slack test workspace, for sending and metadata checks | E5, L36a |
| 6 | Which accounts are critical, that is, which ones daily use cannot do without. The list itself stays private; only the count is recorded | E5, and whether L17 moves into Phase 3 |
| 7 | Go-ahead to run the browser and packaging spikes on the host | E3, E6 |
| 8 | A backup destination, a place off the host for the recovery key, and the full drill within 7 days of the first real account | L34, the Phase 2 gate |
| 9 | Nothing to sign apart: accepted risk 14 (`04-security.md`, section 6), that a password passes through the daemon while it is typed into a page, is one sentence on the first sheet that fills or keeps a login (R-194) | L18a, L52a |
| 10 | For each of the container tier and the vendor runtimes: a real task that failed without it | L31, E2, L32 |
| 11 | A person's reading of each vendor's current terms, with the date | E2, L32 |
| 12 | For each kept login the owner wants used without asking: the choice "Always", set in passing on the card that asks (R-195, R-316). For an account's codes: one Face ID on the line "Next time, read the code from ...", which the card of a sign-in shows once (R-492). No sheet to fill in | L82a, L18b |
| 13 | A review of 30 drafts on the phone, five for each of six audiences, once at each of two gates. For channels not connected yet, pasted samples are needed first | The Phase 2 gate and the Phase 3 gate |
| 14 | Which outside services come first in the directory, and a real sign-in to each | L36b |
| 15 | The first evening, done once with a watch | The Phase 2 gate |
| 16 | The other Mac that desktop control runs on, and one real task for it | E4, L29, L30 |
| 17 | The choice on the screen "Set up": "Full access" (recommended for a single owner) or "Ask first", and for each of six kinds of recipient "show me first" or "send". One signature | L42b, in Phase 2; every later lane is judged through it |
| 18 | For real money, when the owner wants it: a broker account with a test environment and a key limited to trading, a payment instrument with its own limit, and the numbers of a money sheet. For trading, not before a system has run on its paper book for 14 days | L43 |
| 19 | Whether the owner's X account is connected for posting, and on which access of the service | L44 |
| 20 | Whether a vendor's terms for the owner's plan clearly allow another program to drive its app (Acrobat, Office). A question for the owner and the vendor; until there is a clear yes those rows stay switched off and the owner uses the app by hand | L50b (R-192) |
| 21 | 30 minutes with an iPhone and a Mac, and logins made for the test in Passwords | E12 |
| 22 | An hour with the host, an iPhone and a Mac for the measurement of the view; half an hour with the host for the file jobs | E16, E10 |
| 23 | The pass through "Permissions" on the host, once with a watch; and one template of the owner's, confirmed once | L53; L51a |
| 30 | For a hosted person: about an hour and one restart as administrator of the host for E13; signing in to the hosted account after each restart; the friend added as a tester and the first beta review; a test build uploaded at least every 60 days; placing the builds the person agreed to. Decided: hosted on the owner's host, paid by the owner in the friend's own name. Open: how the friend keeps the app after the beta (`01-product.md`, question 42) | E13, L70a, L70b |
| 31 | The hosted person's own part: a plan, seat or key in their own name, their own registrations, the recovery key written down from their phone, a place for the backup copy that is not only on the phone, and the signed notice | L70b, journey S30 |
| 60 | Go-ahead for spike E11 on the host, one step at a time; one download of Apple's restore image and 90 GB of free disk while it runs; ten minutes at the host's own screen; the picture opened once on the phone | E11 |
| 61 | Confirmation of Apple's licence sentence for a macOS guest, shown in Xinu Host before the first guest is made: personal, non-commercial use on a Mac the owner owns | L60a |
| 62 | Only if E11 fails, or the host's memory allows no guest: whether to give the bot a second Mac of its own. The owner has none for it now, and no Apple Account for the bot | L60 |
| 85 | Go-ahead for L85a on the host, one step at a time: about an hour at the Mac, two restarts, the lid closed for a day, and a second network to sign in from | L85a |
| 86 | The choice of R-332, point 7: keep disk encryption with no automatic login (recommended; a restart then needs the sign-ins, from elsewhere only through the door L85a finds), or let the Mac sign in by itself. And whether a second device at home can be reached, for the unlock after a power cut with an empty battery | L85b, the Phase 2 gate |
| 87 | A second device that can approve, before the first real account: the Mac app with Touch ID, or a second phone (R-333) | L35a, the Phase 2 gate |
| 88 | For a hosted person: where their sealed backup sets go (the operator's own destination is offered first), and their one word "Keep my bot current" (R-342) | L70b |
| 89 | The owner's journeys of `06-verification.md`, section 4.27, run at each gate; those marked "away" with the phone on mobile data and the Mac on another network | Every phase gate from 1 on |
| 63 | About 40 minutes with the host and the iPhone for spike E15; one small real purchase at L83's gate (questions 50 to 54 of `01-product.md` are decided) | E15, L80, L81, L83 |
| 90 | Our relay on Railway by the steps of `relay/README.md`, on the plan the owner has: one project, one domain, the host's public key as its setting, an e-mail alert for its usage and no hard limit; the day of its bill. Until then the free relay carries what cannot go directly | L88b |
| 92 | Answered on 2026-12-25: a site the owner names is used whatever its terms say (R-547). Still open: the names of the sites of the first tasks | L89d |
| 93 | The answer to question 57: whether to pay for an award-search interface, and its key kept in the vault; ten minutes on the real sites of his travel task before the gates of L89d and L89e, counts only | L89c, L89d, L89e |
| 91 | An hour with the phone on mobile data and once on a guest Wi-Fi with a sign-in page; the yes to "Local Network" on the phone and the Mac; the answer on encryption in App Store Connect ("standard encryption outside the system's own") | E7, L88a |
| 94 | For the house: his word that the host stands in his home network (given on 2026-12-24, and E24 has run); still needed: the yes to "Local Network" for Xinu Host at the host, once; which bridges and hubs he has, as a count by kind | E25, L92j |
| 95 | The answers to questions 60 to 65 of `01-product.md`, section 7: the default for a lock, his Apple Account at the host (E27), unofficial routes, an always-on Mac at home if the host moves, and who else lives there | L92a, L92c, L92d, L92g |
| 96 | Two Matter test devices (one on Wi-Fi, one on Thread) and a border router for an afternoon; an hour of his own house at the gates of L92j and L92b (journeys OJ62, OJ64 and OJ72) | E26, L92j, L92b |

## Notes for the next session

Section 29 of the rulings (R-460 to R-489) adds the house: the devices of his home found by the host, tiles in
Rooms on the iPhone and the Mac, switching by a tap and a sentence, automations made by talking that run as code,
and help for a device with no direct route. Lane L92 builds it in ten slices. In Phase 2: L92a, the house in
the daemon against simulated devices, as soon as L07 and L11 are merged; L92i, Rooms on the iPhone and the Mac,
after L92a, L09a and the new look; L92j, his own network, after L92a and the spikes. Then L92b to L92d in
Phase 3, L92h in Phase 4, L92e and L92f in Phase 5, L92g in Phase 6. Spikes E24 and E25 need only what is
merged and can run now; only L92j waits for them. A run that holds text from outside cannot ask for a guarded
act at all (R-477, SEC-437, ST-318). The lanes in work and the next ones each hold
something for it now; the exact words are in `CHANGES.md`, entry 406. The screens are drawn in
`docs/design/smart-home.html`.

Section 28 of the rulings (R-430 to R-459) says what the bots do unasked and when they speak. L16 and L19a are
built in Phase 2 after L42c, and lane L91 follows them: L91a in Phase 2, L91b and L91c in Phase 3 (R-458). The
lanes in work and the next ones each hold something for it now; the exact words are in `CHANGES.md`, entry 318.

Plan version 5 adds freedom inside a balance (R-153 to R-169, D45, D46). No lane of Phase 1 changes for it: lane L42
builds it after they are merged, and lane L43 holds everything about money. The names they add wait in
`07-contracts.md`, section 13. L41 builds the systems a bot makes. L44 is named in `05-build-plan.md`, section 6, and gets its row here with its
brief.

The plan was then judged as one product (R-330 to R-343, D107 to D111): thirty journeys of the owner are the
acceptance table of `06-verification.md`, section 4.27, and six more for taught tasks are section 4.28. L85 to L87 are new, L27 is in Phase 3 and L41b in Phase 4 (in Phase 3 since R-427, with lane L90 and spike E23 for the screens that bots compose).
What the lanes in work take in now is `CHANGES.md`, entry 181. and entry 191. The way to the host is built into the apps and the host, as the owner chose (R-350 to R-362, D22): spike
E22 measured it, L88 builds it in Phase 1, and the journeys OJ5 to OJ10 run at its gate.

Tasks the owner teaches (R-370 to R-389): lane L89 in seven slices, L27 cut into L27a (Phase 2) and L27b (Phase 3),
L16 in Phase 2. What L02, L05, L07, L09a, L11, L12, L16 and L17 take in now is R-388 and `CHANGES.md`, entry 224.
Section 27 of the rulings (screens that bots make) owns how the run card and the comparison are drawn; section 28
(proactive days) owns when a routine or a watch speaks.
