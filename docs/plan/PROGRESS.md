# Progress

The public state of the build, and the starting copy of the live tracker. **During the build the live tracker is
a copy outside the repository**; if there is none, it begins as a copy of this file. This file then changes
only through a lane's pull request or at a phase gate, and leaves session, resume commit and blocking reason empty. The
rules are in `05-build-plan.md`, sections 1.2 and 1.3. In short: only the session that holds a lane edits its live row,
at the start, at every status change and before it ends. The auditor writes to a file of its own, not here.
The designer fills in the phase gates.

**A cold session** takes a row that is `changes_requested` or `open` with no session label and continues from its "next
step". If there is none, it takes the first `todo` row whose "Needs" (`05-build-plan.md`, section 6) are all `done`,
whatever the phase. Rows are in build order. Many lanes are open at once (`05-build-plan.md`, section 1.2).

Statuses: `todo`, `open`, `in_audit`, `changes_requested`, `done`, `blocked`, `dropped`.

| Field | Holds |
|---|---|
| Session | A short label for the session that holds the row, such as `build-03`. Cleared when the session ends. No names. |
| Resume commit | The last commit on the branch that builds and passes its own tests so far |
| Blocking reason | What it waits for and who can release it. Empty when nothing blocks. |
| Gate evidence | Command, commit, pass or fail. For a spike, its file in `docs/plan/spike-results/`. Aggregates only: no owner data. |
| Audit | Verdict and round. Findings stay outside the repository. Spikes are not audited. |

**Where it stands, 2026-12-25:** phases 0 to 3 are built side by side, with first lanes of phases 4 to 6. No phase gate is signed off. A
row that is `done` is merged and audited; nothing has run yet on a real phone, as a signed app, or with a real model of a provider.
**Plan version:** 5, rules R-001 to R-547. Numbers missing in between belong to designs in work or were never given.
**Build authorised by the owner:** yes, 2026-12-23.
**E5 condition:** not known yet.

## Phase 0: scaffold and spikes

L00 first. The five spikes gate this phase. The other two spikes, E4 and E2, are in Phase 6.

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| L00 | Scaffold and CI | in_audit | | lane/L00-scaffold-and-ci | | | Local gate passed on a clean clone, 2026-12-23 | | | The check from a fork was rehearsed on 2026-12-24 by reading and with 22 hostile changes (entry 584). Due before the Phase 1 gate, by the owner: the three environments with approval and their sentinel, then one run of each workflow that needs them, and one real pull request from a fork |
| L85a | The host stays up and comes back: measured on the host | todo | | | | | | n/a | | On the host, with the owner's go-ahead for each step, beside E3 and E6. Its result fixes the rows and the door of R-332 |
| E1 | Provider contract | todo | | | | | | n/a | | Needs model API keys and a spending ceiling |
| E3 | Browser on the locked host | done | | | | | `spike-results/E3.md`, 2026-12-24 | n/a | | D14 stands; the rulings are CHANGES 210 to 212. Open, and who takes it: packet capture and Q11 (L71, on the host); a reboot (L08's host test); a signed-in mail page, and locked with the lid open (L17's gate); the view on a phone (E16); days of churn (the soak, L33) |
| E5 | Connector sign-in | todo | | | | | | n/a | | Needs test accounts, the owner's accounts (read-only) and the list of critical ones; decides whether L17 moves to Phase 3 and how often the Google set-up is done |
| E6 | Packaging and Apple capability table | open | | | | | Partial: `spike-results/E6.md` | n/a | | Start-up and the helper's channel are measured on a development Mac. Open: notarisation, the prompts, the locked screen and the Keychain group; needs the signing identity and the host. Ends with one sentence on what texting will be on this host |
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
| L39 | Claude on the owner's subscription | done | | t3/subscription-and-models | | | Full suite on GitHub's Linux, 2026-12-25 | closed | | Attended turns on the owner's plan. Nobody can sign in before the choice of models in the apps is merged. Open: a turn with a real sign-in, with the owner present |
| L39b | A leave for a plan: unattended work | open | | | | | | | | R-637; brief in `lanes/W18-plans-to-calls.md`, section 1. Gate: `plan.entry` on the built daemon |
| L07 | Core tools | done | | | | | | | | |
| L08 | Mac app shell | done | | | | | | | | |
| L09a | Phone app, first version: chat and approvals | done | | | | | The new look: full suite on GitHub's Linux, Swift tests of the look, cards and screens on Mac and iOS, 2026-12-25 | | | The iPhone app has the owner's new look (chats like a messenger, one black act per card); the Mac app follows. Very long pictures of tests are drawn in strips |
| E22 | The connection without a VPN | done | | | | | | n/a | | Built and measured (`lanes/E22-connection-without-vpn.md`). What a real phone and the host must still show is in E7 and L88a's gate |
| L88a | The link | open | | t3/pair-again-b | | | Part 1: full suite on GitHub's Linux, Swift tests of the link and the sync on Mac and iOS, the connection screens on iOS, 2026-12-25 | first look: LK-1 to LK-13; second look: accepted | | Part 1 and pairing again after a restore are in. In work: the second half of pairing (`t3/pair-again-b`) and a further Mac that the host dials (`t3/offered-mac`). Then the library, which is seven days old on 2026-12-28, with the eight measurements. The whole chain with files of 25 and 50 MB runs in the Mac job `daemon` |
| L88b | Our relay and the switch | open | | t3/two-relays | | | | | | Our relay runs with a throw-away host key and serves nobody yet. Built: both relays side by side, going over and back, the limits of cost, the switch in the apps and the menu, the list of keys, the image in `ci.yml`. Waits for the library (2026-12-28): the measurements on real relays (ST-234, ST-235) and the host's real key |
| L09b | Phone app, first version: inbox, push and delivery | in_audit | | t3/phone-inbox-push | | | Full suite on GitHub's Linux, 2026-12-25 | | | Merged. Holds the screen "Set up". Open: the tests on a Mac for the joined state, and push and both ways of installing on a real phone (E7) |
| L10 | Evals and metrics | done | | t3/evals-metrics | | | Full suite on GitHub's Linux, 2026-12-24; EV-1 to EV-18 are closed, each with a test | first and second look: EV-1 to EV-18 | | Owns the Phase 1 composition suite. No task has run with a real model yet, and the check for false claims misses about a third of unseen ones, so its number is a lower bound. Owed: `retention.clock`, memory after use on the host |
| E14 | The separate encrypted volume | todo | | | | | | n/a | | Must have a result before any real data; needs the signing identity, an administrator once and the owner's go-ahead for the host (R-260) |
| E24 | What the host sees at home | done | | | | | | n/a | | Run on 2026-12-24 by listening only (`spike-results/E24.md`): `matter` alone is the driver of L92a |
| E25 | The house process on the host | todo | | | | | | n/a | | May run now: needs only L08. A development Mac, and the host with the owner's go-ahead. No real device is paired. Must be `done` before L92j; L92a and L92i do not wait for it |

## Phase 2: bots that remember and sound right

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| L35a | Mac app: the app | open | | t3/new-look-mac | | | | | | Only the look is in work; the app itself is not begun. Needs a Mac with Touch ID for the live check |
| L11 | Bots and spaces | done | | | | | | | | |
| L40 | Model control | done | | | | | Tests of the lane through the whole daemon, 2026-12-24 | | | Choice for a message, talk, bot, space and everyone, in the talk and by the routes; one line when another model answers; use by sign-in and bot. Open: the caller of `askForWriting` (L14), a choice for an automation (L19), the screens (L25a) |
| L12 | Memory | done | | | | | Full suite on GitHub's Linux, Swift tests of the protocol, sync and screens, 2026-12-24 | | | Audited four times. On 92 cases of the last look, 70 right (24 before) and 8 harmful (64 before), 7 of these known. The round after it closed what was still owed after "I now owe", a wrong row beside a debt, what the health buttons say, and words left unread by a long stop. Owed: figures with a real model |
| L16 | Search and fetch | done | | | | | | | | In Phase 2 since R-387 and R-458, before L19a: it needs only L07. Holds the reviewed file of fixed addresses (`CHANGES.md`, entry 318) |
| L27a | Skills: the loader | done | | | | | | | | Needs only L07 and L11 (R-387). Registers the name `skill.teach`, which L89a fills |
| L89a | Tasks: teach and save | done | | t3/teach-tasks | | | Full suite on GitHub's Linux, 2026-12-25 | closed | | Its gate uses a set of 200 sentences that the auditor writes and the builder never sees (R-374). Open: its pages tried by hand on a phone |
| L13a | Voices | in_audit | | t3/voices | | | Tests of the lane through the whole daemon, 2026-12-24 | | | Voice files, the resolver, exemplars, the lint, the writing call, drafts and their cards, corrections that count from the next draft on, samples by pasting. Open: the samplers and people of mail, Slack and texts (L20a, L22, L23), the screens `voices-start` and drafts (L09b, L25a), anything that sends (L13b). The owner's 30-draft review runs with `pnpm --filter @xinu/evals review:style`, today with the scripted model; with a real one it is at the phase gate |
| L14 | Bots working together | done | | t3/bots-together | | | Full suite on GitHub's Linux, 2026-12-25 | closed | | |
| L34 | Backup, restore and the revocation ledger | open | | t3/restore-ack-2 | | | Parts 1 to 4: full suite on GitHub's Linux, 2026-12-25; 200,000 messages and 1 GB of files: longest pause 111 ms | parts 1 to 4: closed | | Parts 1 to 4 are in: the backup, the restore, the ledger and the windows of Xinu Host. In work: the owner's word after a restore. Not begun: part 5, the export. Its gate holds one full restore on a clean account before any real data |
| L36a | Connections: registry and sign-in | done | | t3/connections | | | Full suite on GitHub's Linux, 2026-12-25 | closed | | Both suites, Google and Microsoft 365 (R-146). Open: a real account (E5) |
| L36d | Connections: from a sentence | open | | t3/offer-connection | | | Full suite on GitHub's Linux at 71232f862, 2026-12-25: green but for one new test, whose expectation was wrong; that test, lint and types green at f4398c977, with nothing but tests and docs between. Swift not compiled yet | | | The tool, the card, the sheet with the space chosen, and the whole way on a running daemon (R-521, R-575, R-576; entries 848 to 850). The app's part is tried by the Mac suite of the train. Not audited yet. The services of L36b join through the registry |
| L20a | Mail: read and draft | open | | helmline/l20a-mail-read-draft | | | | | | In work against a fake mail server. The first real account needs a backup set that passed the light test and a retyped part of the recovery key; the owner's full drill is due within 7 days. Runs S11 |
| L15 | Importer | todo | | | | | | | | After L20a. Needs the owner's folder or zip of the earlier assistant; the adapter also one export. No form, one list to tick (R-514) |
| L15b | Importer: old conversations as history | todo | | | | | | | | After L15. The field names are written from the owner's real folder (R-518) |
| L42a | Freedom inside a balance: the free list | done | | | | | Full suite on GitHub, Swift tests of the host, cards and screens, 2026-12-24 | | | Two looks of an auditor, closed. Open: points 2, 3 and 6 under "Later" in its lane file; the sheet of a folder (L28); an address without `https:` |
| L53 | Everything on: the manifest and the "Permissions" guide | in_audit | | t3/permissions-full-access | | | | | | Before L42b: the choice "Full access" is offered only once this lane is merged |
| L42b | Freedom inside a balance: full access | in_audit | | t3/permissions-full-access | | | | | | On one branch with L53 |
| L42c | Freedom inside a balance: mandates | in_audit | | t3/mandates-scheduler | | | | | | On one branch with L19a |
| L42e | Freedom inside a balance: does as told | in_audit | | t3/as-told | | | | | | The gate is written and unmeasured |
| L19a | Scheduler | in_audit | | t3/mandates-scheduler | | | | | | In Phase 2 since R-458, after L42c. Takes the six things of `CHANGES.md`, entry 318, before it is built |
| L91a | Reminders that hold, and the one place that speaks | todo | | | | | | | | After L19a. Part of the Phase 2 gate (R-458). The auditor writes the 300 wordings. Reminders: hours for the parts of a day, a bare hour, changes by words and one mixed set of wordings (R-494 to R-497) |
| L90a | Screens that bots compose: the kit | open | | t3/kit-drawing | | | Part 1 (the format, the check, the examples): full suite on GitHub, Swift tests of the kit, cards and screens, 2026-12-24 | | | Part 1 is in: three looks of an auditor, closed. Part 2, the drawing in the apps, is in audit. Part of the Phase 2 gate (R-427). The auditor writes the 200 wishes; a person lays each built view beside its drawing |
| L92a | The house in the daemon | done | | t3/house | | | Full suite on GitHub's Linux, Swift tests of the protocol, cards, sync and screens, 2026-12-24; ten minutes at rest with 40 devices: `xinu-house` 130 to 133 MB, 0.18% of a core, the store unchanged; 40 parts that tell for a day: under 5 MB. HS-1 to HS-20 are closed, each with a test | first look: HS-1 to HS-16; second look: HS-17 to HS-20 | | Everything runs against simulated devices on loopback. On 200 unseen sentences 157 right, 0 wrong. One driver, `matter`. Not part of the Phase 2 gate. Repaired on 2026-12-25 (changes 693 to 695): the house ends whatever step failed, a port in use no longer fails a pairing, a time-out is not called a wrong code |
| L92i | The house: Rooms on the iPhone and the Mac | done | | t3/house-hold | | | Full suite on GitHub's Linux; the packages of the apps on a Mac and in the simulator; 15 screen tests with rule 99 measured; one lamp added, switched and told through the whole daemon, and a lock that locks, sticks and says nothing, 2026-12-24; a lock behind a bridge that does not reach it, and a valve that does not know, 2026-12-25 | closed | | Against the simulated house. Open of the gate: a tap from a real phone, and on the Mac the mark at the foot of the sidebar that opens Rooms, which waits for the new shell of the Mac app |
| L92j | The house: his own house | todo | | | | | | | | After L92a, E24 and E25. Changes the merged L08 in its own pull request. Its gate holds OJ62 and OJ64 in his house. The question whether this is home is built (CHANGES 2174); what is left stands in `lanes/L92j-real-home.md` |
| L45a | Workbooks and documents: read | done | | t3/documents-read | | | Full suite on GitHub's Linux, 2026-12-25 | closed | | More forms of bank files and merged cells follow with L45b |
| L48a | Files and pictures: in the apps | in_audit | | t3/files-two | | | | | | On one branch with L48b |
| L48b | Files and pictures: reading | in_audit | | t3/files-two | | | | | | On one branch with L48a |
| L87 | Long work, and "not yet" | open | | helmline/long-work-not-yet | | | | | | After L03, L05, L07 and L14 (R-338, R-339). The engine already holds the leg; this lane turns its end into a boundary, on both ways of running (R-506) |
| L89b | Tasks: run by the plan | todo | | | | | | | | After L89a, L14 and L87. The rule block is the field `task` that L05 holds for it (R-388) |
| L85b | The host stays up and comes back: the build | todo | | | | | | | | Needs L85a. Part of the Phase 2 gate: no real account on a host that does not come back |
| E21 | Spotlight from the sandboxed Mac app | todo | | | | | | n/a | | Half a day, when L35a exists; decides whether L47b is built |
| E13 | A hosted installation beside the operator's own | todo | | | | | | n/a | | Needs the owner as administrator of the host for about an hour and one restart, and real test devices on another network. Invented data. An open question is a no |
| L70a | Hosted installation: the host side | todo | | | | | | | | Never before a ready lane of the owner's own phase (R-251). Invented data and a fake model |
| L70b | Hosted installation: join, recover and leave | todo | | | | | | | | Runs S30 on invented data. Real data waits for R-256 |
| L71 | The isolation suite | open | | | | | | | | The harness is merged (35 cases, 29 wait for their lane and are skipped, never passed). It comes before L70a; cases land with each slice; the host rows run before any hosted person's real data |
| E15 | The vault's keys and its reader | open | | | | | Server part done, owner part open: `spike-results/E15.md` | n/a | | L80a may open on Q1, to be confirmed after a restart; L81 waits for the owner's part (`CHANGES.md`, entry 350): about 40 minutes with the host and an iPhone, `spikes/E15/OWNER-STEPS.md`. Made-up values only |
| L80a | The vault: the item, the envelope, intake by code, the chip | done | | | | | | | | Audited four times; the last round (V30 to V33) was read by the orchestrator. Its hidden set: 4.6 of 100 secrets missed, 7 of those 8 handed on to the reader; 0.7 of 100 clean messages wrong. Owed to L11, L80b, L81 and L90b: `lanes/L80-vault-and-intake.md`, "Owed". No real value goes in before L80b and L81a have passed too. The sets and the trial recogniser are in `evals/vault-intake/` |
| L80b | The vault: the reader and the late catch | in_audit | | | | | | | | Must pass its audit before the first real account. Its gate is a set the auditor writes and the builder never sees |
| L81a | The vault: keys, list, item, showing, the choice | in_audit | | t3/vault-restore | | | | | | Must pass its audit before the first real account; R-275's rehearsal runs here with one made-up item |
| L81b | The vault: backup, restore, a lost device | in_audit | | t3/vault-restore | | | | | | Adds one item to L34's drill |

## Phase 3: channels and schedule

Ends with the milestone "Daily". If the E5 condition holds, the designer moves the L17 row here, above L22.

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| L13b | The outbound path | open | | t3/really-send | | | Tests of the port through the whole daemon, 2026-12-25 | | | The first code that can send anything. Done: "Send" on a draft card, the signature on exactly its text and people, undo, "Send now", the look-up of a send whose outcome is unknown, and the registry in which a connector puts its channel. Tried against a made-up service only. Open: the hand-off to Messages, `send_if_allowed`, a reply from a digest item, the shared Send part of the apps |
| L27b | Skills: proposals from elsewhere, the designer, the learn loop | in_audit | | t3/learned-skills | | | | | | Entries 1121 to 1126, R-613: proposals with their card, packages by digest, the learn loop, the designer, seven more starter skills, K46 and K47. Open: the pages of the apps tried by hand, and what a real model does with them |
| L19b | Triggers | todo | | | | | | | | |
| L20b | Mail: send and watch | todo | | | | | | | | |
| L21 | Calendar and contacts | open | | t3/calendar-contacts | | | | | | In work against stand-ins of Google and Microsoft. Calendars, people, the morning card, the trigger and task K23 are written (R-608, R-609, R-633; entries 1099 to 1104 and 1211). Open: the owner's real accounts (E5) |
| L21b | Calendars and address books over DAV | open | | t3/calendar-contacts | | | | | | In work on one branch with L21, against a stand-in server (R-520; entry 1102). Open: whether iCloud lets the app password in (E5, Q18) |
| L22 | Slack | todo | | | | | | | | Built against the fake and a test workspace; a real one is connected when it is there (R-146) |
| L23 | Texting and Apple data | todo | | | | | | | | |
| L24 | Trackers: rows | in_audit | | t3/trackers | | | | | | First in the phase, after L12 and L45a (R-508). Rows, history, undo, the tool with `fill`, routes, `Answers`, the list of changes in both apps. L91c, L43a, L41a, L46a, L51a, L90b and L25c need only this lane |
| L93 | Trackers: the three that fill themselves | todo | | | | | | | | After L24, L13b, L19b, L20b and L21. Templates `pipeline` and `company-metrics`, figures in drafts and `last_contact` from confirmed sends are built ahead (CHANGES 1195); the brief lists what is left |
| L94 | A tracker in step with a sheet | in_audit | | t3/sheet-links | | | | | | The step and the link (parts 1 and 2 of its brief) are built. Each link has an automation of its own, which starts its steps and stands in the list (CHANGES 1188). A sheet online is followed while nobody else can open it (CHANGES 1197, R-629). Both ways after L45b and E20; a sheet that is shared on purpose is owed (R-517, R-594) |
| L91b | What is noticed | todo | | | | | | | | After L93. Its gate is the simulated month on a set the auditor writes and the builder never sees (R-459) |
| L91c | Tracking by talking | in_audit | | t3/track-by-talking | | | | | | After L24 and L91a. Capture answers at order 30 and its rows are the owner's (R-509, R-510); pictures at 31 with the reader of L48b (R-610) |
| L91d | What is noticed: messages that are not in English | todo | | | | | | | | After L91b. The auditor writes the 240 messages and the builder never sees them (R-516) |
| L92b | The house: rules | todo | | | | | | | | After L92a, L92i, L19b and L91a. No second engine: a rule of the house is an automation of L19. Part of the gate "Daily" |
| L92c | The house: guarded things | todo | | | | | | | | After L92a, L92i and L81a. Until it is merged a lock is shown and locked, not unlocked. Its gate holds ST-318: text from outside gets a refusal and no card |
| L92d | The house: the helped way | todo | | | | | | | | After L92a, L92i, L16 and L36a: makers' accounts, the secure form, and the drivers `hue`, `shelly` and `hass`, each only when a house needs it |
| E10 | File jobs by library on the locked host | open | | | | | Partial: `spike-results/E10.md` | n/a | | Measured unlocked and locked on a virtual Mac. Open: the locked run on the host itself (`spikes/E10/locked.sh`), which also settles the careful reading of scans. Until then no job runs while the host is locked |
| L50a | File jobs: the frame and a checked new PDF | in_audit | | t3/file-jobs | | | | | | Four kinds: pages, words behind a scan, pictures, compare. They work unlocked; one constant opens them for the locked host after E10 |
| L50b | File jobs: blacking out, drafts and the hand-off | todo | | | | | |  | | The rows for vendor apps stay switched off (R-192) |
| L41a | Systems a bot builds | todo | | | | | | | | After L19a, L42c and L87. The auditor reads the brief first. A paper book alone needs no sheet; the two sentences of the owner are its journeys OJ74 and OJ75 (R-504, R-505) |
| L90b | Screens that bots compose: kept and live | todo | | | | | | | | After L90a, L19a and L24. Part of the gate "Daily". The model's look ships only if its measure passes (R-408) |
| L41b | Pages and small apps of a system | todo | | | | | | | | In Phase 3 since R-427, after L41a and L90b. Its page is a view of the kit |
| L89c | Tasks: routines, a tool, sharing | todo | | | | | | | | After L89b, L19a and L41a. When a routine speaks is section 28 of the rulings |
| L28a | Connectors (MCP) | done | | t3/mcp-connectors | | | Full suite on GitHub's Linux, 2026-12-25; its tests on a Mac, 2026-12-25 | closed | | Open: a real service, and its pages tried on a phone |
| L36b | Connections: directory | open | | helmline/connections-directory-cloud-files | | | | | | On one branch with L36c |
| L37a | Telegram: the connected bot | todo | | | | | | | | |
| L38a | The wiki: pages from mail | todo | | | | | | | | The auditor reads the revised brief before the first test is written. Offered once, no form, no page for a trip (R-512) |
| L38b | The wiki: the owner's part | todo | | | | | | | | Last in the phase. Starts when L38a has passed its audit |
| L38c | The wiki: further sources | todo | | | | | | | | After L38b, L21, L22 and L23; the Telegram file when L37a is merged (R-515) |
| L42d | Freedom inside a balance: replies inside their thread | todo | | | | | | | | After L13b and L20b |
| L36c | Connections: cloud files, read | open | | helmline/connections-directory-cloud-files | | | | | | On one branch with L36b |
| E20 | Editing a workbook without losing anything | done | | | | | | n/a | | Our own patch (`spike-results/E20.md`). By hand: Excel and Numbers, one workbook of the owner's, before an edit ships |
| L45b | Workbooks and documents: edit | in_audit | | t3/workbooks-documents-edit | | | | | | No edit of an existing workbook ships before E20's check by hand |
| L47a | Find a document: host and services | todo | | | | | | | |  |
| L47b | Find a document: the owner's Mac | todo | | | | | | | | Built only when E21 says yes |
| L45c | Workbooks and documents: online sheets | todo | | | | | | | | Last in the phase |
| L86 | Updates from elsewhere, with a way back | done | | t3/updates | | | Full suite on GitHub's Linux, 2026-12-25 | closed | | Part of the gate "Daily" (R-334). L33 runs its tests again. Open: a first update of an installed Mac |
| L95a | Keep growing: the act and the proof | in_audit | | lane/L95a-guide | | | | | | L95a-1, what a release leaves behind and the proof on it, before the first release that is offered to the owner's Mac (R-566): it cannot be made later. Then L95a-2, the act and the guide |
| L95b | Keep growing: the bots get what is new | in_audit | | lane/L95b-bots-get-new | | | | | | After L95a, L13a and L19a. Migration 0067: 0040 went to L95a |
| L95c | Keep growing: tonight, dates, upkeep | in_audit | | lane/L95c-quiet-and-ages | | | | | | After L95b and L91a |

## Phase 4: browser, the view, sign-in and documents

E16 must be `done` before L54, and E12 before L52a. L54 follows L17.

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| E16 | The view, measured on real Chrome | todo | | | | | | n/a | | Phase 4 prerequisite: must be `done` before L54. May run as soon as E3 is done. Needs the host, an iPhone and a Mac for about an hour |
| L54 | The view of a bot's computer | todo | | | | | |  | | After L17. Moves to Phase 3 with it if the E5 condition holds. Its signed body is whole from the first build, with `scope` and `record` (R-500, R-501) |
| L17 | Browser service | in_audit | | t3/browser-errand | | | | | | Moves to Phase 3 if the E5 condition holds. The browser is the first computer of the view; this lane builds no view of its own |
| L89d | Tasks: sites | todo | | | | | | | | After L17 and L90a. Built on the fake sites. Which sites are used is the owner's decision (R-547). Proves its part of S26 with the cars at their open rate (R-503) |
| L18a | Credential broker: the stage, a signed fill, keeping | todo | | | | | | | | Brief revised as a whole (R-490 to R-493). Opens with a pull request of its own for `runs.origin`. Gives out a stage only; what is kept is released by L82a |
| E12 | The system's doors to Apple Passwords | todo | | | | | | n/a | | Phase 4 prerequisite: must be `done` before L52a. Needs the owner for 30 minutes with an iPhone and a Mac, and logins made for the test |
| L52a | The owner's passwords: fill, keep, repair | todo | | | | | | | | No file is ever read. Keeping needs the vault's lane that takes an item in |
| L18b | Credential broker: codes read for a sign-in | todo | | | | | | | | After L82a. No sheet in Settings: the source is offered once on the card of a sign-in (R-492) |
| L52b | The owner's passwords: bring several over | todo | | | | | |  | | Built only if E12 showed that only the chosen entries arrive; otherwise `dropped` |
| L51a | Documents: compose to PDF | todo | | | | | |  | | After L45b and L50a. Starts with one contract taken through every step |
| E28 | A provider that only reads, for money | open | | | | | Part from published pages done, nothing measured: `spike-results/E28.md` | n/a | | The measured part needs the owner's word on which broker and banks he uses. Before the connections of L43a, and again before L43b |
| L43a | Money: views | open | | t3/money-rows | | | | | | Rows from the owner's words and from export files (parts 1 and 2 of its brief) are built, with one row for a payment that was said and exported, lots, and dates that read two ways (CHANGES 1143); sums by code, split payments and other currencies (CHANGES 1160), and sentences without a model with L91c; the view waits for L90b, systems for L41a. After L24 and L45a. Rows from his words and from export files and the view need no spike; only the connections wait for E28 (R-507) |
| L46a | Web errands: a prepared form | todo | | | | | | | | Needs L42c |
| L46b | Web errands: long forms | todo | | | | | | | | Days B and D of 06, section 4.16, pass here. A sign-in goes the one way of R-499; "Book this" on a row of a comparison starts here (R-502) |
| L82a | The vault: the release, the card, a page, the log; scrubbing | todo | | | | | | | | Built against L18a as amended; ST-207 runs on a signed build |
| L89e | Tasks: accounts and codes | todo | | | | | | | | After L89d, L18a and L82a. ST-247 runs here. S26 passes here but for its step 6, which is L89f's (R-503) |
| L89f | Tasks: learned steps | todo | | | | | | | | After L89d |
| L82b | The vault: a service, a command, a person, a file | todo | | | | | | | | |
| L83 | Paying with a card | todo | | | | | | | | Replaces L43c. One real purchase with the owner at its gate |
| E11 | A Mac of its own on the host | open | | t3/own-mac-host-e11-l60a | | | | n/a | | Size, memory and the locked screen are measured on the host; the rate of the picture is open. Part of no gate; must be `done` before L60a |
| E23 | Is the frame of a free page closed | todo | | | | | | n/a | | Measured on a rented Mac and in the simulator: yes for the form of R-625. Left: the owner's ten minutes with a real iPhone (`spikes/E23/OWNER-STEPS.md`) |
| L92h | The house: a built connector | todo | | | | | | | | After L92d, L41a and L82a |
| L92k | The house: the owner's look at a camera | todo | | | | | | | | The fake camera, and the cameras of a Home Assistant for the owner and for a bot (2150). A real one is still to be looked through. R-639, R-726 |
| E26 | The phone as the one that pairs | open | | | | | Read on paper, not measured: `spike-results/E26.md` | n/a | | On paper no reason to drop L92f. The sitting of 45 minutes on a real iPhone, with two Matter test devices and a border router, after L92j, decides whether it is built: `spikes/E26/README.md` |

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
| L25d | Phone app: a real alarm | in_audit | | | | | | | | The Swift part is not compiled yet, and one alarm in silent mode on a phone is still to be tried. R-641; brief in `lanes/W18-plans-to-calls.md`, section 3. Joined after L25e or before it, not beside it: both add to the settings of the app |
| L25e | Phone app: four health numbers | open | | | | | | | | R-642; brief in `lanes/W18-plans-to-calls.md`, section 4. Gate: no cloud model and no backup holds one |
| L25f | Phone app: the phone's place for one question | open | | | | | | | | R-589; brief in `lanes/W18-plans-to-calls.md`, section 2 |
| L51b | Documents: Word templates, decks, forms, the returned signed file | todo | | | | | |  | |  |
| L84a | The vault: camera, pictures and files, share sheet, import | todo | | | | | | | | |
| L84b | The vault: "Keep" for a received secret, a bot that may read, dates | todo | | | | | | | | |
| L89g | Tasks: show me once | todo | | | | | | | | After L89f and L54 (R-385) |
| L90c | Screens that bots compose: the free page | todo | | | | | | | | E23 said yes to the form of R-625; off on the iPhone until ST-270 passed on a real one. Waits for the owner's word on `CHANGES.md`, entry 298 |
| L92e | The house: outside the app | todo | | | | | | | | After L92i and L25a: widget, Control Centre, Siri and Shortcuts |
| L92f | The house: the phone pairs | todo | | | | | | | | Needs a yes of E26; otherwise `dropped` |
| L95d | Keep growing: the try-out on the host | in_audit | | lane/L95d-build | | | | | | After L95a and L88a. Last of the lane, for the reasons of R-569, point 4 |
| L43b | Money: orders | todo | | | | | | | | A provider spike, a second audit of the brief and the owner's go come first |
| L44 | The owner's X account | todo | | | | | | | | After L13b, L36a and L42c. Posts and replies as sends to the public (R-159). The auditor reads the brief before the first test is written. Whether the account is connected is question 25 of `01-product.md` |
| L97 | Calls to businesses | todo | | | | | | | | After L26. R-643; brief `lanes/L97-calls-to-businesses.md`. Its first half, on a fake line, can come before L26. A lawyer looks before the first real call |
| L60a | The bot's Mac: the machine | open | | t3/own-mac-host-e11-l60a | | | | | | Begun beside E11. Not on demand (R-226). If E11 fails: `blocked`, and a second Mac is the way |

## Phase 6: reach

E4 must be `done` before L29. L31 is on demand, and so are E2 and L32 for every vendor but Codex and Antigravity: each
stays `todo` until the owner names a real task that failed without it, and becomes `dropped` at the phase gate if none was
named. The Codex part of E2 and L32 was opened on 2026-12-25 at the owner's request (R-565), the Antigravity part on
2026-12-27 (R-638).

| Id | Name | Status | Session | Branch | Resume commit | Blocking reason | Gate evidence | Audit | Pull request | Next step or note |
|---|---|---|---|---|---|---|---|---|---|---|
| E4 | Desktop engine | todo | | | | | | n/a | | Phase 6 prerequisite: must be `done` before L29 |
| L29 | Desktop control | todo | | | | | | | | |
| L30 | Nodes | todo | | | | | | | | |
| L60b | The bot's Mac: its screen and hands | todo | | | | | | | | The view after L60a and L54; the hands after E4 and the guest's part of L29, not L30 (R-586) |
| L60c | The bot's Mac: a shell and foreign code | todo | | | | | | | | After L60a. Takes the place of L31 where a guest is always ready (R-586) |
| L92g | The house: a house elsewhere | todo | | | | | | | | After L92j and L30: the house process on a node at home, for a host that stands elsewhere |
| L33 | Hardening and release | open | | t3/owner-setup | | | First half: full suite on GitHub's Linux, 2026-12-25 | | | First half is in: an app with everything in it. In work: the owner's set-up at Apple and GitHub. The rest, the drills and the soak, needs every lane that is not `dropped`, `blocked`, waiting on demand or on the owner's word; L70c comes after it |
| L43c | Money: purchases | dropped | | | | | | | | Replaced by L83 (R-325, CHANGES 174) |
| L70c | Hosted installation: the release lane's part | todo | | | | | | | | After L33 |
| L31 | The container for untrusted code | todo | | | | | | | | On demand: opened when a real task has failed without it. Turns on L28b's executable parts. The bot's Mac is L60 |
| E2 | Runtime lane | open | | t3/openai-plan | | | `spike-results/E2.md` | n/a | | Codex only, opened 2026-12-25 at the owner's request (R-565); without a login. Antigravity opened 2026-12-27 (R-638), not begun: a look without a sign-in, the decision, then the first sign-in with the owner present. Other vendors on demand |
| E27 | Apple Home through a helper on the host | todo | | | | | | n/a | | Only on the owner's word, after he has read what it costs: his Apple Account signed in at the host. Not before L92j |
| L32 | Runtime lane build | open | | t3/openai-plan | | | | | | Codex only (R-565): built on L39's parts, tested with a stand-in and the real program without a login. Open: the first real sign-in and talk with the owner present. Antigravity opened 2026-12-27 (R-638), after its part of E2. Other vendors on demand |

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

What waits for a decision, a sign-in or a person's hand at a device is listed outside the repository. A lane that needs
one names it in its brief.

## Notes for the next session

Section 29 of the rulings (R-460 to R-489) adds the house: the devices of his home found by the host, tiles in
Rooms on the iPhone and the Mac, switching by a tap and a sentence, automations made by talking that run as code,
and help for a device with no direct route. Lane L92 builds it in ten slices. In Phase 2: L92a, the house in
the daemon against simulated devices, as soon as L07 and L11 are merged; L92i, Rooms on the iPhone and the Mac,
after L92a, L09a and the new look; L92j, his own network, after L92a and the spikes. Then L92b to L92d in
Phase 3, L92h in Phase 4, L92e and L92f in Phase 5, L92g in Phase 6. Spike E24 has run; E25 needs only what is
merged and can run now, and only L92j waits for it. A run that holds text from outside cannot ask for a guarded
act at all (R-477, SEC-437, ST-318). The lanes in work and the next ones each hold
something for it now; the exact words are in `CHANGES.md`, entry 406. The screens are drawn in
`docs/design/smart-home.html`.

Section 28 of the rulings (R-430 to R-459) says what the bots do unasked and when they speak. L16 and L19a are
built in Phase 2 after L42c, and lane L91 follows them: L91a in Phase 2, L91b and L91c in Phase 3 (R-458). The
lanes in work and the next ones each hold something for it now; the exact words are in `CHANGES.md`, entry 318.

Plan version 5 adds freedom inside a balance (R-153 to R-169, D45, D46). No lane of Phase 1 changes for it: lane L42
builds it after they are merged, and lane L43 holds everything about money. The names they add wait in
`07-contracts.md`, section 13. L41 builds the systems a bot makes. L44, the owner's X account, has its brief and its row in
Phase 5. L95, updates that keep what the owner changed, is in work on `t3/keep-growing`; its rows come with its brief.
The slice "L02b" that some notes name needs no row: what was left of entry 82 is built (entry 581).

The plan was then judged as one product (R-330 to R-343, D107 to D111): thirty journeys of the owner are the
acceptance table of `06-verification.md`, section 4.27, and six more for taught tasks are section 4.28. L85 to L87 are new, L27 is in Phase 3 and L41b in Phase 4 (in Phase 3 since R-427, with lane L90 and spike E23 for the screens that bots compose).
What the lanes in work take in now is `CHANGES.md`, entries 181 and 191. The way to the host is built into the apps and the host, as the owner chose (R-350 to R-362, D22): spike
E22 measured it, L88 builds it in Phase 1, and the journeys OJ5 to OJ10 run at its gate.

Tasks the owner teaches (R-370 to R-389): lane L89 in seven slices, L27 cut into L27a (Phase 2) and L27b (Phase 3),
L16 in Phase 2. What L02, L05, L07, L09a, L11, L12, L16 and L17 take in now is R-388 and `CHANGES.md`, entry 224.
Section 27 of the rulings (screens that bots make) owns how the run card and the comparison are drawn; section 28
(proactive days) owns when a routine or a watch speaks.
