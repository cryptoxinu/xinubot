# Xinu Bot build plan

Xinu Bot is a personal assistant that one person runs on their own always-on Mac and uses from their iPhone. It has
named bots with their own identity, memory and way of writing, it can use the web, a real browser, mail, calendar,
Slack, texts and the desktop, it works with any model, and it asks before it acts. One installation serves one owner.
A second person gets an installation of their own, which may be hosted on the same Mac (R-240).

This folder is the complete plan. It was written to be built by one model, audited by another, and picked up cold by
either after losing all context.

## Start here

| If you are | Read |
|---|---|
| The owner | This file, then `01-product.md` sections 1 to 3 and 7 |
| A builder starting or resuming | This file, `PROGRESS.md` or the live copy of it, then the one lane brief you are on and only what it lists. If the lane has slices, only your slice |
| An auditor | `06-verification.md` section 7, the lane brief, `04-security.md` and `08-rulings.md` for the ids the brief lists |
| Anyone changing the design | `02-architecture.md`, `03-decisions.md`, `08-rulings.md`, then `CHANGES.md` |

Where any document or brief disagrees with `08-rulings.md`, the ruling wins.

## The documents

| File | What it holds |
|---|---|
| `01-product.md` | Who it is for, what is asked of it traced to the design, the scenarios with their acceptance checks, the feature matrix, starter bots, defaults |
| `02-architecture.md` | The design: components, data, how a turn runs, models, bots, spaces, voices, memory, trackers, rules, credentials, the web ladder, proactivity, extensions, budgets, operations. Authoritative. |
| `03-decisions.md` | Numbered decisions (D01 onward) with reasons, the alternatives rejected, and when to revisit |
| `08-rulings.md` | Numbered rules (R-001 onward; R-240 to R-256 are those for a second person on the same host) that settle every finding against the plan. Read after `03-decisions.md`. It wins over the other files. |
| `does-as-told.md` | What every text says to an order of the owner, where words of others come in, what brings something in, and how it is measured (R-699, R-700) |
| `04-security.md` | Assets, threats, numbered requirements (`SEC-nn`), security tests (`ST-nn`), failure states, accepted risks, and a table of what is kept, where, and when it goes |
| `05-build-plan.md` | Roles, the loop for one lane, repository layout, CI, phases, spikes, lanes and slices with dependencies and gates, who owns what |
| `06-verification.md` | Test rules, fakes, budgets, suites, journeys, the owner's thirty-eight journeys that accept the product as one thing (sections 4.27 and 4.28), the seven days and the month that judge what the bots do unasked (section 4.30, OJ50 to OJ61), phase gates, the audit checklist, the optimisation loop |
| `07-contracts.md` | The shared names: tables, events, routes, cards, tools, interfaces, helper operations, files, defaults |
| `lanes/` | One brief per spike (E1 to E7, E10, E12 to E16) and per lane (L00 to L38, and those added since), each complete on its own. The slices of a lane share its brief |
| `PROGRESS.md` | The public state of the build. The live copy is kept on the build machine; it is the file a cold session needs to find its place. |
| `CHANGES.md` | Change requests against the plan and their rulings |

## The shape of it

- **One daemon** (`xinud`, TypeScript) owns the log, the agent loop, tools, rules, memory and schedule.
- **Xinu Host**, a signed app on the always-on Mac, holds the macOS permissions and does what only a signed app may do.
- **A real Chrome**, with one profile of its own per space, starts when a task needs it and closes after.
- **One owner for each installation.** Another person gets a whole installation in an account of its own: own bot,
  memory, keys, browser and backups. Nothing in one names the other. The operator of the machine sees its state and never its content in normal
  use; as administrator they could look in, and the person reads that before they join (`02-architecture.md`,
  section 16).
- **Xinu Bot for iPhone and for Mac** are two native apps from the same code, kept in step within a second, from
  any network, sealed end to end, with no VPN app (R-350). Approvals are signed with Face ID or Touch ID.
- **Any model** through an API key in the daemon's own loop. Turns the owner starts may run on their Claude plan, through
  the vendor's own program (L39); the same for their ChatGPT plan is in work (L32).
- **Connecting a service is one sign-in** on one screen, as with the plug-ins of the big assistants (R-098).
- **One evening to set up.** One screen in both apps leads from pairing to the first answer, and then to backup and
  accounts (R-118).
- **Real mail and voices before the browser.** The first purpose is messages that sound right, so the browser and stored
  sign-ins follow the daily channels.
- **A scaffold phase, then six phases**, each ending in something the owner can use:

| Phase | Name | At the end |
|---|---|---|
| 0 | Scaffold and spikes | Five experiments have fixed the open choices |
| 1 | Core | Chat, files, shell, approvals and cost, on trial data only |
| 2 | Bots that remember and sound right | The Mac app, memory, voices, backup; the "Set up" and Connections screens; one real mail account read, with drafts to review; search, reminders that a device still fires when the host is down, and the first work nobody asked for (R-458); the devices of the home as tiles that a tap switches or a sentence (section 29 of the rulings, lanes L92a, L92i and L92j) |
| 3 | Channels and schedule | Mail, calendar, Slack, Telegram, texts, a directory of outside services, trackers, jobs that react to what happens, the rest of what the bots do unasked (section 28 of the rulings), automations of the house made by talking, with locks behind his signature (section 29), and a wiki the bots keep. Milestone "Daily": it can stand in for the reference product for accounts reachable by API |
| 4 | Browser, the view, sign-in and documents | Watching a bot work in its browser and taking over from either app; challenge hand-off; sign-in by hand, with a login picked from Apple Passwords, or with a kept login; documents from templates |
| 5 | Phone polish and extension | The full apps, voice, skills and plug-ins. Milestone "Extended" |
| 6 | Reach | Desktop control on a second Mac paired as a node, hardening, the soak. Containers only when a real task has failed without them. The bot's Mac gets its screen and hands here; its machine is built in Phase 5, and the browser is the bot's computer from Phase 4 (D70) |

## Rules that never bend

1. Clean room. Builders work only from this folder. No proprietary code, prompts or assets, and no reconstruction of
   any, is opened or copied.
2. No secrets in the repository, and no owner data in it or in hosted CI. The repository is public, and nothing is
   pushed to it without the owner's explicit approval.
3. Every external effect passes the policy engine. Text in a prompt is never a control. Where a rule says the owner must
   sign, no mode and no standing grant stands in for the signature.
4. The model is given no password and never holds authority. A password is kept only by the owner's own tick and
   signature, and nothing reads Apple Passwords.
5. Tests first, hermetic by default, a gate and an audit for every lane and slice.
6. The owner's host Mac is never a CI runner for this repository, and nothing is installed on it without the owner.

## Starting the build

The builder's first message is: "Read `docs/plan/README.md` and the live tracker (a copy of
`docs/plan/PROGRESS.md` if there is none), then carry out the next row that is ready, following
`docs/plan/05-build-plan.md` section 1." The auditor's is: "Audit lane or slice Lxx against `docs/plan/lanes/Lxx-*.md`
using `docs/plan/06-verification.md` section 7, and write your findings to a file outside the repository."

The build is under way: `PROGRESS.md` says what is merged and what is open. E1, E5, E7 and parts of E6 need the owner.
E10 is due before L50a, E16 before L54, E12 before L52a and E4 before L29.

## How this plan was made

Two independent research tracks studied the reference product, the leading open assistants, desktop and browser
control, model access, memory systems and Apple's platform rules, and a third pass checked current facts on the web.
Their agreements and disagreements are settled in `03-decisions.md`. A security review of the first design found 30 gaps
and the product pass found 21; all are closed in the documents above. The whole plan was then audited by the second
track and by the sessions that wrote the lane briefs, and every finding has a ruling in `08-rulings.md`. The rulings
themselves were then stress-tested, and corrected where they conflicted or asked too much of the owner. Last, two
independent audits and a walk through the owner's days looked at the finished plan; their results are rules R-101 to
R-144. R-145 and R-146 follow from the owner's answers to the first open questions and came after those audits. The
research notes are not part of the repository. Two security reviews, of the host and of privacy, followed
during the build; their results are rules R-260 to R-276, and the steps they leave to the owner are in
`docs/operations/`. Spike E8 then measured how memory is searched and what stands in front of a model
over half a year; rules R-290 to R-305 and decisions D09, D39 and D95 to D97 hold what was taken from it and what was not.
