# Build plan

Status: version 5 (2026-12-23). What gets built, in what order, by whom, and how each piece is judged done. Numbers of
the form R-nnn are rules in `08-rulings.md`. Where this file disagrees with one, the rule wins.

## 1. How the build runs

### 1.1 Roles

| Role | Who | Does | Writes to |
|---|---|---|---|
| Builder | Claude Opus 5.6 | Builds one lane or slice at a time from its brief, tests first, on a branch. | Its branch, its own row in the live tracker (1.3), new entries in `CHANGES.md` |
| Auditor | GPT-6.3 Astra | Reviews the diff of each lane or slice against its brief, the rulings and the security requirements. Runs the gate itself. | Its own findings file, `docs/build/audits/<id>.md`, and nothing else |
| Designer | Claude Fable 5.2 | Owns this plan. Rules on change requests. Records phase gates. Re-plans at phase ends. | The plan documents, the briefs, the rulings in `CHANGES.md`, the phase gate table |
| Owner | the one user of the installation that is being built | Approves pushes and phase gates, supplies accounts and keys, does the checks only a person can do. | Nothing has to be written by hand |

Eight lanes (L09, L13, L18, L19, L20, L25, L28, L38) are built in slices, such as L09a and L09b. A slice is treated as a lane
everywhere in this section: it has its own row, branch, gate, audit and merge. All slices of a lane share one brief,
whose "Slices" heading says which rules, files and tests belong to each. A lane number without a letter means all of
its slices.

### 1.2 The loop for one lane or slice

1. **Pick.** Read `README.md` (the index) and the live tracker, and choose the row as 1.3 says. Read the brief in
   `lanes/` and only the plan sections it lists. Do not load the whole plan.
2. **Claim.** Set the row to `open` with a session label. Branch from `main`: `lane/Lxx-short-name`, or
   `lane/L09a-short-name` for a slice.
3. **Tests first.** Write the tests named in the brief and see them fail for the right reason.
4. **Build.** Smallest code that passes. Follow the interfaces in the brief exactly; a needed change to an interface
   is a change request (1.4), not a silent edit.
5. **Gate.** Run the gate commands that the brief marks as local. Record the result in the row: command, commit, pass or
   fail.
6. **Push, with approval.** Ask the owner to approve the push. One approval names one lane or slice and covers its
   branch, its pull request and its merge, and nothing else. Until it is given, nothing leaves the machine: set the row
   to `blocked` with the reason "push approval". After it, push, open the pull request, and wait for the commands marked
   as pull request to pass.
7. **Audit.** Set the row to `in_audit`. The auditor gets the brief, the diff and the gate output, and follows
   `06-verification.md`, section 7. It writes findings marked must-fix, should-fix or note, and a verdict, to
   `docs/build/audits/<id>.md`. When it breaks code to see whether a test notices, it does so only in a disposable
   worktree that is deleted afterwards, never in the builder's checkout.
8. **Fix.** If the verdict asks for changes, the builder sets the row to `changes_requested`, fixes every must-fix,
   answers every should-fix, reruns the gate and returns the row to `in_audit`. The auditor adds a second round to the
   same file.
9. **Merge and record.** The last commit of the lane's pull request updates its row in the public `PROGRESS.md`: status,
   pass or fail, audit verdict and anything the next lane must know. Squash-merge, wait for the commands marked as
   protected branch, then set the live row to `done`. If one of those fails, the row goes to `changes_requested` and
   nothing that needs the lane starts.

**Where a gate command runs** (R-126). Each command in a brief's gate has one of three labels:

| Label | Runs | For example |
|---|---|---|
| Local | On the build machine, before the push | The lane's own tests; a check on a real device or on the host with the owner's go-ahead |
| Pull request | On hosted CI, on the lane's branch, without secrets | `ci.yml`, `mac.yml` |
| Protected branch | On hosted CI after the merge, or on a protected tag | `evals.yml`, `live.yml`, `testflight.yml`, `release-mac.yml` |

A check that only a later lane makes possible is listed in that later lane's gate. It is not counted as passed here.

At most three lanes or slices are open at once. Rows that are `open`, `in_audit` or `changes_requested` count.

### 1.3 Surviving context loss

The live tracker, `docs/build/PROGRESS.md`, is the only state a new session needs. Its rows are in build order. The
folder `docs/build/` is ignored by git and stays on the build machine, so a claim needs no commit on a protected branch
and an unfixed audit finding is never public. The first session creates the tracker as a copy of
`docs/plan/PROGRESS.md`. If the folder is lost, rebuild it from the public file, the open branches and the pull
requests.

| Status | Means |
|---|---|
| `todo` | Not started |
| `open` | A session is building it, or it was left partway |
| `in_audit` | The gate passed and the auditor has it |
| `changes_requested` | The auditor's findings are waiting for the builder |
| `done` | Merged, with gate evidence and an audit verdict |
| `blocked` | Cannot continue; the row says on what and on whom |
| `dropped` | Will not be built; the row names the ruling |

Every row that is not `todo` records its session label, branch, resume commit (the last commit that builds and passes
its own tests so far), blocking reason if any, gate evidence, audit verdict and one "next step" sentence.

- **Who edits.** Only the session that holds a lane edits its row. The designer edits the phase gate table. The
  auditor edits only its findings file.
- **Where.** There is one live copy, in the main checkout; sessions in other worktrees open it there by its full path.
  The public `docs/plan/PROGRESS.md` changes only through a lane's pull request, or the designer's at a phase gate. In
  it, session, resume commit and blocking reason stay empty, and the audit column holds the verdict only.
- **When.** When a lane is claimed, at each status change, and before a session ends. A session that ends writes the
  resume commit and the next step, then clears its label. That releases the row.

A cold session decides what to do in this order:

1. A row that is `changes_requested` or `open` with no session label: claim it, read its brief, run `git status` and
   `git log -5` on its branch, start from the resume commit and carry on from "next step".
2. A row with a label belongs to another session. Leave it alone unless the owner says that session has ended.
3. Otherwise, if fewer than three are open, take the first `todo` row whose "Needs" (section 6) are all `done`.
   A lane opens only after the gate of the phase before it is signed off.
4. If nothing qualifies, tell the owner what is blocked and which item under "Waiting on the owner" would release it.

### 1.4 Change requests

When a brief is wrong or an interface must change, the builder appends an entry to `docs/plan/CHANGES.md`: what, why,
which lanes it touches. Small changes inside one lane proceed and are reviewed in the audit. A change to the protocol,
a table, a decision in `03-decisions.md`, a rule in `08-rulings.md` or a security requirement waits for the designer's
ruling. A disagreement between a plan document or brief and `08-rulings.md` is a defect: follow the rule and file an
entry.

### 1.5 Rules for builders

1. Work only from `docs/plan/`. Never open any proprietary product's code, prompts or assets, or any reconstruction
   of one. Write every prompt, skill and bot description fresh.
2. No secret in the repository, a test, a fixture, a log or a commit message. Tests use fake keys and a fake provider.
3. Tests are hermetic: no real network, no real model. Tests that need real providers live in `evals/live/` and run
   only in the manual live workflow, on synthetic prompts, with a spending cap.
4. No owner data in the repository or in hosted CI. Fixtures are synthetic. Evidence that contains the owner's prompts,
   names, device details, screenshots or style scores stays in the private research folder. Public files carry pass or
   fail and aggregates.
5. Every scratch directory is created with the test framework's temporary-directory helper and removed on teardown.
6. New dependency: recorded in `dependencies.md`, behind an interface, under an allowed licence: `MIT`, `MIT-0`,
   `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `0BSD`, `ISC` or `BlueOak-1.0.0`.
7. Stage files by name. Commit messages are `<type>: <description>`.
8. Heavy builds run on hosted CI. On a developer Mac run only the lane's own tests. The one exception is the
   registered-device phone build (section 3).
9. Nothing is installed on, or run against, the owner's host Mac without the owner's go-ahead for that step.
10. A daemon part is reached only through its lane's one entry in `daemon/src/modules.ts` (R-101). The gate of every
    such lane includes one test that starts the built daemon and uses the part through a public route or tool.
11. Nothing is pushed without the owner's explicit approval. Before the plan is first pushed, the whole outgoing
    history is scanned for secrets and private details, author names and addresses included.

## 2. Repository layout

```
proto/                    protocol schema (source of truth), generators for TypeScript and Swift
  INVENTORY.md            generated list of tables, events, routes, cards, tools and helper operations
daemon/                   xinud
  src/                    main.ts and modules.ts start it (R-101)
    gateway/  store/  engine/  policy/  models/  runtime/  prompt/
    tools/                one folder per tool family
    memory/  voices/  bots/  skills/  scheduler/  trackers/
    web/  browser/  credentials/  mcp/  nodes/
    connectors/{shared,mail,calendar,slack,apple}/
  test/                   unit and integration tests, fake provider, fixtures
cli/                      the xinu command-line client
apps/mac/                 Xinu Host.app: menu-bar app, supervisor, helper namespaces (Swift packages + generated project)
apps/shared/Packages/     the Swift packages both chat apps are built from (parity-exceptions.json lies in apps/shared/)
apps/ios/                 Xinu Bot for iPhone: target, extensions, the iOS side of the platform seams
apps/mac-client/          Xinu Bot for Mac: target, the macOS side of the seams, menu-bar item, quick panel
recipes/                  starter bots, built-in skills, voice templates, automation ideas (all original text)
evals/                    journeys, suites, synthetic fixtures; evals/live/ for real-provider runs
security/corpus/          the injection corpus and other hostile fixtures (`04-security.md`, section 4)
tools/                    repository checks (licences, secrets, leaks, workflows) and the pre-push hook
scripts/                  host measurement: memory, disk growth, idle wake-ups; run by hand on the host
spikes/                   experiments; deleted or archived when their result is recorded
docs/plan/                this plan; spike-results/ holds the spike results
docs/build/               the live tracker and audit findings; ignored by git, never published
docs/operations/          checklists and drills for running the system
.github/workflows/        CI
```

Package manager: pnpm workspaces. Xcode projects are generated from a checked-in spec so diffs stay readable.

## 3. Continuous integration

| Workflow | Runner | When | Does | Completed by |
|---|---|---|---|---|
| `ci.yml` | hosted Linux | every pull request and every push to `main` | lint, typecheck, daemon unit and integration tests, protocol codegen is up to date, `proto/INVENTORY.md` matches the schema and the lists in `07-contracts.md`, licence check, secret scan, private-path leak check | L00; L01 adds the codegen and inventory checks |
| `mac.yml` | hosted macOS | every pull request and every push to `main` that touches `apps/`, `proto/`, `daemon/`, `tools/`, `.github/` or the workspace files | build and test Xinu Host, the shared packages for iOS and macOS, the phone app in a simulator and the Mac app; the parity and seam checks; daemon tests that need macOS | L00, L08, L09a, L35a |
| `evals.yml` | hosted Linux | nightly on `main` | the hermetic eval suites; publishes the metrics table as an artefact | L10 |
| `live.yml` | hosted Linux | manual only | real-provider evals on synthetic prompts only, with a spending cap; uses secrets | L10 |
| `testflight.yml` | hosted macOS | manual only, on `main` | archive, sign, upload a beta build to TestFlight; uses secrets | L09b |
| `release-mac.yml` | hosted macOS | started by hand on a protected tag | for Xinu Host and for the Mac chat app a build job without secrets (`host_app_build`, `mac_client_build`) and a signing job (`host_app`, `mac_client`) that signs, notarises and attaches the artefact with its digest | L08, L35a |

Lane L00 creates all six; the last four start as stubs. L08 makes the first notarised Mac build and L09b the first phone
build. L33 hardens both release workflows and adds the in-app update check to both Mac programs.

**Rules for workflows.** Workflows that use secrets run only behind a protected environment: `release` for the two Mac
programs, on a protected tag with the owner's approval; `testflight` on `main` by manual dispatch; `live` for
real-provider evals by manual dispatch. They never run on a pull request from a fork and never use
`pull_request_target`. Third-party actions are pinned to a commit. Workflow permissions default to read-only, and a
check asserts that with a synthetic sentinel secret and prints nothing secret. The host Mac is never registered as a
runner for this repository.

**What never reaches hosted CI.** The owner's prompts, names, device details, screenshots and style scores. The
owner's reviews of real drafts stay on the host and the phone; CI sees pass or fail (R-052, R-092).

**Phone builds.** TestFlight carries beta builds. Continued personal use rests on a build signed for the owner's
registered devices, which lasts a year. Its signing profile lists device ids, so it is made on the owner's own Mac and
never on hosted CI. No workflow runs on a schedule to renew a build. The daemon tracks the expiry of the installed build
and raises a card 14 days before; the phone's own local notification covers a host that is down (R-090). L09b builds
both.

**Host measures.** Resident memory (cold and after use, whole process tree, Chrome apart), disk growth a day and idle
wake-ups are measured on the host by a script in `scripts/`, at each phase gate and with the owner's go-ahead. They are
not measured in CI. L10 writes the script and keeps the baseline. The numbers stay on the host; `PROGRESS.md` records
pass or fail (R-073, R-092).

## 4. Phases at a glance

| Phase | Name | Lanes | What the owner can do at the end |
|---|---|---|---|
| 0 | Scaffold and spikes | L00, then E1, E3, E5, E6, E7; L85a beside E3 and E6 | Nothing yet. Five experiments have fixed the open choices. |
| 1 | Core | L01 to L08, L09a, L88a, L88b, L09b, L10 | Chat with a bot from the phone, on any network and with no VPN app, and from the terminal, on any API model, with files, a sandboxed shell, approvals, cost and crash recovery. Trial data only: no real account is connected in this phase. |
| 2 | Bots that remember and sound right | L35a, L11, L12, L16, L27a, L89a, L13a, L14, L34, L36a, L20a, L15, L42a, L53, L42b, L42c, L19a, L91a, L90a, L45a, L48a, L48b, E21, E15, L80a, L81a, L80b, L81b, L87, L89b, L85b; then E13, L71, L70a, L70b | The Mac app beside the phone app. Several bots in Work and Personal with memory and voices, set up in one evening from one screen. One real mail account is read, and drafts for it come out in the right voice for the owner to review. Nothing is sent yet. Reminders in any wording, on time while the host is down, a morning card, and one place that decides for all bots when anything unasked speaks (R-458). The build has proven a full restore on a clean account before any real data, and the owner's own backup set has passed a light test before the first real account is connected (R-118). A bot learns a task from what the owner says, picks it without a command, asks once, holds his rules by code and says what it could not do (R-370 to R-376); its sources are search, fetch, files and the mail that is read. Whatever a bot shows is a card or a page that the apps draw from one kit, on both apps, changed in place: a comparison, a quiz, a decision with sliders, today (R-400 to R-427). |
| 3 | Channels and schedule | L13b, L27b, L19b, L20b, L21, L22, L23, L24, L91b, L91c, L28a, L36b, L37a, L38a, L38b, L41a, L90b, L41b, L89c, L42d, L50a, L50b, L36c, E20, L45b, L47a, L47b, L45c, L86 | Sending mail, calendar, contacts, Slack, Telegram, texting, a directory of outside services, trackers, watched jobs, a wiki the bots keep. What the bots notice by themselves, prepared for one tap, the calendar checked before the day, and tracking by talking (section 28 of the rulings). Skills the bots improve and a new bot made by talking (R-341). Updates from elsewhere with a way back (R-334). Checked work on PDF files by library: pages, searchable scans, blacking out. **Milestone "Daily"**: the owner can use Xinu Bot in place of the reference product for accounts reachable by API. A taught task as a routine or a watch, with a tool of its own, and sources that have an interface (R-383, R-384). Views he keeps, fresh with no model call: a tracker, a trip, a table plan, on the bot and on Home; pages and small apps of a system, with a stock picker on paper (R-427). |
| 4 | Browser, the view, sign-in and documents | L54, L17, L89d, L18a, L52a, L18b, L52b, L51a, L43a, L46a, L46b, E11, E23, L82a, L89e, L89f, L82b, L83 | The owner watches a bot work in its browser from the iPhone or the Mac and takes over with one Face ID. A real browser with tab limits and challenge hand-off; sign-in by hand, then with a login the owner picks from Apple Passwords, then kept logins. Letters, reports and contracts from templates, checked page by page. Read-only views of money accounts. The full web ladder of journey S6; journeys S20 to S22. A form on a site filled and sent from one signed sheet (S12). The browser is the bot's first computer (R-221). Spike E11 tries a Mac of the bot's own on the host. A taught task on sites: several at once, his accounts and codes, one comparison whose numbers code copied, and repeats that cost no model request (R-377 to R-382). Spike E23 tries whether a free page of a bot can be closed (R-421). |
| 5 | Phone polish and extension | L25a, L25b, L26, L35b, L28b, L25c, L51b, L43b, L60a, L84a, L84b, L89g, L90c | The full phone app, voice, and plug-ins. The bot's Mac as a machine: a macOS guest the owner creates, starts and sets back (R-222). **Milestone "Extended"**. A task taught by showing it once in the view (R-385). A kept view as a widget (L25c) and in a window of its own on the Mac (L35b). The free page, only on a yes of E23 (R-426). |
| 6 | Reach | E4, L29, L30, L60b, L33, L43c, L70c; on demand L31, E2, L32 | Desktop control on a second Mac paired as a node, the bot's Mac with its screen and hands in the view (R-223), hardening, the soak. The container tier and the vendor runtimes are each opened only when a real task has failed without them (R-126). |

**The E5 condition.** If spike E5 shows that an account the owner depends on cannot be reached by API or IMAP, lanes
L54 and L17, with spike E16, move into Phase 3 ahead of L22 to L24, and the Phase 3 gate lists which triggers the browser cannot replace. The
designer records the move in `PROGRESS.md` when the Phase 0 gate is signed.

Each phase ends with a gate in `06-verification.md`, section 6, that the owner signs off. The gate also proves that the
phase's lanes work together (R-004). The Phase 1 gate runs L10's composition suite, and its phone journey uses a fixture
effect. Journey S10 in full runs at the Phase 3 gate.

**The owner's draft review.** At the Phase 2 gate the owner reviews 30 drafts once, on the phone: five for each of six
audiences, with pasted samples where the channel is not connected yet. At the Phase 3 gate the review is held once more,
with exemplars that then come from texts, and from Slack or pasted samples (R-146). No count from later use replaces or
repeats it (R-119).

**Freedom inside a balance.** Full access and mandates (R-153 to R-164) are built by lane L42, which opens when the
lanes of Phase 1 are merged and changes none of them while they are being built. Its first three slices are in Phase
2, so that every lane of Phase 3 is judged through them from its first test. Money is lane L43, from Phase 4.

**On demand.** L31 (the container) and E2 with L32 (vendor runtimes) stay `todo` until the owner names
a real task that failed without them. The designer records the task in the row and opens it. At the Phase 6 gate a row
still without such a task becomes `dropped`, and the soak does not wait for it.

**The bot's own computer** is not on demand: the owner asked for it (R-226). Its first form is the browser, which lane
L17 registers as a computer of the view in Phase 4; L54 and L17 may start as soon as L05, L06 and L07 are merged, once
their own needs in the tables below are met. Its second is the bot's Mac, lane L60: L60a, the machine, in Phase 5
after spike E11; L60b, its screen and hands, in Phase 6 after L29 and L30, which stay there. If E11 fails, L60 is
`blocked` and a second Mac given to the bot takes its place; no weaker machine does.

**Both suites.** Google and Microsoft 365 are both built in L36a, L20a, L20b and L21, so that an account at either can
be connected. Slack (L22) is built and gated without a real workspace; one is connected when it is there (R-146).

**The vault.** Lanes L80 to L84 (R-310 to R-329). Saving, showing and the chip are in Phase 2, before the first real
account: L80a, L80b and L81a must have passed their audits, and the canary test must have passed once on the real host and
the real phone, before a real account is connected or a real secret is asked for. Using an item comes with the
browser in Phase 4, and paying with a card is the last lane of that phase. Each hosted installation has a vault of
its own, with its own keys; no lane of the vault reads across installations.

**A second person.** Lanes L70 and L71 give one other person an installation of their own, hosted on the same Mac
(R-240 to R-256). They are not part of any milestone of the owner's own bot and are never taken before a lane of the
owner's phase that is ready. Each slice can be finished in its phase: L71's harness is built first and needs no
hosted code; L70a makes and removes an empty hosted installation; L70b lets a person join, recover, agree to a build
and leave, on invented data; L70c follows L33. No slice's gate asks for real data. A hosted person's real data waits
for the list of R-256, which the designer checks line by line.

## 5. Phase 0 and the spikes

L00 is built first, so the secret scan, the leak check and the pre-push hook exist before any spike code can reach the
public repository. Then five spikes gate Phase 0: E1, E3, E5, E6 and E7. E4, E2, E10, E16, E12, E14 and E15 are not
part of that gate. E4 runs in Phase 6 before L29, and E2 only if L32 is opened. E10 runs in Phase 3 before L50a, E16 and E12
in Phase 4 before L54 and L52a. E15 runs in Phase 2 and must have its result before L80a opens. E14 runs in Phase 1 and must have its result before any real
data is on an installation (R-260).

Spikes are throwaway code under `spikes/`, on a branch named `spike/Exx-short-name`. Each ends with a one-page result in
`docs/plan/spike-results/Exx.md` and, where it settles an open choice, an edit to `03-decisions.md` by the designer. A
result file is public. It holds pass or fail and aggregates only: no account, address, device, host name, screenshot or
message. Detailed evidence stays in the private research folder (R-092). Test suites that a later gate reuses (the E1
contract suite, the E7 reconnect test, the E4 task set) move into the lane that uses them. The rest of a spike's code is
deleted when its result is recorded.

E11 runs in Phase 4 on the host, with the owner's go-ahead, before lane L60a opens. It is part of no phase gate
(R-226).

| # | Question | Method | Pass, and what it decides |
|---|---|---|---|
| E1 | Which provider library sits behind `ModelClient`? | Write the contract suite. The baseline is streamed text, tool calls (parallel ones included) and streaming with interruption, plus usage accounting, error mapping and catalogue listing. Optional capabilities (`images`, `cache`, `native_search`, `reasoning`) are tested only where the route advertises them. Run the one candidate that was built (D06) against Anthropic, OpenAI, Google and one OpenAI-compatible endpoint, with real keys, under a 5 dollar cap. | One library passes every baseline case on all four and every optional case that is advertised; anything else is reported `unsupported`. Decides D06. Also records the cache behaviour per provider. |
| E3 | Does a visible Chrome work on a locked, lid-closed host? | On the real host: start Chrome with a fresh profile through the automation library over a pipe; load pages, take snapshots and screenshots, stream a tab to a phone browser, run for 24 hours with tabs opening and closing. Repeat the drive, a screenshot and the live view with Chrome in the installation's own account while another account is at the screen (R-260). Start it with a small test proxy as its only route, QUIC off and WebRTC limited to the proxy. Measure memory per tab and leaks. | Pages render and can be driven while the Mac is locked; memory returns to baseline after tabs close; a page cannot reach the network except through the proxy (R-063). Decides D14's transport, the tab caps and the browser memory limit. |
| E5 | Can the owner's accounts be connected? | The owner first names the accounts they cannot do without. **Real accounts, only to prove they can be reached:** with the owner, authorise one work and one personal account for mail, calendar and contacts with one consent each, and one Slack workspace, with read-only scopes (`EXAMINE` with an app password made for the test where only IMAP reaches the account); read, and confirm a way to learn of new mail and new Slack messages without a public endpoint (history polling or IMAP IDLE; Slack Socket Mode). No message body is written to disk. **Test accounts, for everything that writes:** submit a frozen message directly, attachments included, without a draft at the provider, and compare what arrives with what was frozen; each mail provider keeps a custom `Message-ID` and a custom header on a sent message; which redirect each provider accepts on iPhone and Mac; what an unticked scope returns, whether the answer names the scopes that are missing, and whether one can be added later; whether one Google registration serves several accounts, a work and a personal one among them; Slack accepts and returns message metadata with a user token. At the end the tokens are deleted and each authorisation is revoked at the provider (R-001). | Read and "new item" detection work for each real account, or it is listed as not reachable. Direct sending of a frozen message, missing scopes in the answer, one registration for several accounts and the two metadata checks each have a recorded yes or no per provider, from test accounts. No token or authorisation from the spike is left. The result states how many of the critical accounts are reachable by API or IMAP, and for how many the administrator allows sending. Decides D20's per-account method, D41's route for each provider, how often the Google set-up is done (R-118) and the E5 condition in section 4. |
| E6 | Does the packaging hold, and what does macOS allow? | Build a signed, notarised app containing the helper and the daemon, packaged both ways (runtime plus one script, and a single executable), in two start-up arrangements: S1, the helper starts the daemon over an inherited socket pair with privacy-grant responsibility disclaimed (D18); S2, two LaunchAgents over a named socket, with the single executable only, because a signature check on a general runtime proves nothing about the script it runs. Install on the host. Fill the Apple capability table in proportion: each helper operation with the host unlocked, locked, and after a reboot before login; a refused and a revoked grant once for each permission; the upgraded install once for each namespace. Five checks for the Mac chat app: whether a window can cover the Touch ID prompt, capture exclusion, the sandboxed Keychain, the closed container, the system hot key. Whether the system's own share service opens Messages on the Mac with recipient and text filled in, in the sandboxed app. With helper and daemon in the installation's own account and another account at the screen: capture, the Keychain, the login item and Messages signed in alone (R-260). | Judged apart for each arrangement. **Both:** starts at login, restarts on crash, permissions survive an update, no child inherits a grant, daemon idles at or under 150 MB. **S1:** no other process can reach the channel, and the disclaim call is shown to work. **S2:** the signature check, in both directions, rejects an unsigned caller, one signed with another identifier and one from another account. Every test in the table has an answer. If neither arrangement passes, features that need the helper stay off and the designer rules. Decides D02's packaging, D18, what answers `unsupported` or `host_locked` (R-066), and the button of the compose action on the Mac (R-108). The result says in one sentence for the owner what texting will be on this host: sent by the bot, opened in Messages by the owner, or read only. |
| E7 | Does the phone path hold, and how is the app delivered? | A minimal phone app: pair by QR, connect over the link of E22, send a message, drop the connection, resume by cursor, receive an encrypted push and decrypt it. Rehearse both distribution routes: a TestFlight upload from hosted CI, and a build signed for a registered device on the owner's Mac. Test on mobile data with the app suspended. | Zero lost or duplicated messages in 200 forced disconnects; the thread is right within two seconds of reconnecting; every delivered push decrypts, and its delay is recorded but not gated; a build from each route installs, pairs and syncs, and its expiry date can be read. Decides D22 and D23 details. |
| E14 (Phase 1, before real data) | Can the installation keep everything on a separate encrypted volume that only its signed helper opens? | With synthetic data, on a development Mac and then on the host: create the volume for a standard account; unlock it from the signed helper after that account's sign-in, with the secret in a device-only Keychain item and in no argument or log; lock the screen; restart; remove the volume and offer another of the same name; unmount it while a run writes; measure SQLite with a write-ahead log and full sync on it against the start disk. | Every case has a recorded yes or no. Pass: the helper unlocks without an administrator and without the secret leaving it, a missing or wrong volume is recognised and nothing is written to the start disk, an unmount loses no accepted write, and a committed write at the 95th percentile takes at most twice as long as on the start disk. Fail: the installation keeps its own account and FileVault, and the owner is told in one sentence. Decides D90 and SEC-290. |
| E22 (Phase 1, before L88a) | Which way leads from the owner's phone to the host without a VPN app? | Built and run on a development Mac with invented data: iroh in the apps and at the host, our own relay and a free one; relays stopped, frozen, tampered with and captured; the switch between them; strangers; a revoked phone; the maker's public relay for small tests. | Answered: `lanes/E22-connection-without-vpn.md`, R-350 to R-362. |
| E20 (Phase 3, before L45b) | Which code sets two cells in a real workbook and changes nothing else? | Twelve workbooks with one feature each and one mixed macro workbook of 20 MB; the same two literal edits by Formualizer 0.18 and, where that fails, by the smallest literal patch; a checker that shares no code with either compares unpacked bytes, stored values against Excel, refusals, memory and licences. | 0 unexplained bytes, 0 wrong stored values, every refusal whole, no repair prompt in Excel. It names the patcher of L45b. If nothing passes, L45b ships no edit of an existing workbook. |
| E21 (Phase 2, after L35a) | Can the sandboxed Mac app search a chosen folder through Spotlight? | A query from the sandboxed app over a folder chosen in the system's panel, by name and by content, after a restart, on a cloud folder and with the index off. | 20 of 20 planted files found, 0 outside the folder. On a no, L47b is not built in Phase 3 and nothing waits for it. |
| E10 (Phase 3, before L50a) | Which file jobs does a library do on the locked host? | On the host, with fixture files only: drawing pages, reading text, recognising text, rebuilding a PDF from painted pictures, making a PDF from HTML with every load refused; ten times each, locked and unlocked, with two readers that share no code. No app of a vendor is started or probed. | A table of rows with ten of ten and every check passed, for each system version and host state; nine of nine planted leftovers of a blacking out found; the cost of each job. Decides the rows of L50. |
| E16 (Phase 4, before L54; may run once E3 is done) | What does the live view of Chrome give and cost? | On the locked host with an iPhone and a Mac: scrolling text, photos, typing, a still page, the list alone; one viewer, two of different speed and a third that stalls; home network and mobile data. Size, legibility, bytes, frames shown, delay from capture to display, input delay, processor and memory of the daemon, Chrome and the helper apart, the phone's battery. | A figure for each gate row of L54 and the form of the stream. A target that is missed is reported, not lowered. |
| E12 (Phase 4, before L52a) | What do the system's doors to Apple Passwords give a build signed for registered devices? | With logins made for the test: first the system's picker into fields of the test app, on iPhone and on Mac, each alone, with search, authentication, picking and own taps counted apart; then the transfer of chosen entries from a store that holds nothing else. Nothing reads Passwords; no file is exported. | Yes or no for each door on each system, and the counts. "No" for the transfer with a working picker is a valid result: logins are then kept one at a time. |
| E4 (Phase 6, before L29) | Which desktop engine? | Ten fixed tasks in three apps on an unlocked Mac, each candidate behind the same `DesktopDriver` protocol. Score the criteria in D17. | A written score table and a pick. The pick completes at least 8 of the 10 tasks, with no false success and no diverted input. L29's gate uses the same set and the same mark. Decides D17. |
| E2 (Phase 6, on demand, before L32) | Is the runtime lane worth building? | The owner reads each vendor's current terms first. Then drive two vendor runtimes over ACP with their own tools off and only a stub MCP server. Measure memory per session, cold start, resume, and whether every tool call can be routed through the MCP server. | At or under 1.2 GB per session; resume works; no built-in tool can bypass the MCP server; the tool list can be read or fixed by configuration; the installed copy can be selected (R-068). Judged vendor by vendor. Decides whether lane L32 is built and for whom. |
| E11 (Phase 4, before L60a) | Can a macOS guest on this host be the bot's Mac? | On the real host, from the installation's own session: a small program on Apple's Virtualization framework creates a guest from Apple's restore image, starts and stops it while locked and after a restart, links it to a test proxy and to nothing else, and sends its picture to a phone and input back by three documented ways. Measure memory at 4 and 8 GB, calm and busy, start times, disk and a copy. With the owner: what signs in inside. | A guest starts 10 times in 10 while locked. An administrator inside it finds 0 routes but the proxy. One way to the picture gives 15 frames a second within 250 ms, with no prompt that comes back. Decides the link, the way to the picture and the sizes of L60 (D70, D71). If it fails, L60 is `blocked` and a second Mac is the way (R-226). |
| E23 (Phase 4, before L90c) | Can a page that a bot wrote be shown in a frame that is closed? | On a real iPhone and a real Mac, a small app with the system's web view in one file and a bundle that tries every way out (ST-270): the network, navigation, storage, the device, the app's process, the processor. A capture at the router. Each setting switched off once, to see its attempt get out. | A yes or a no for each of the six points of R-422, with the table of settings and the versions they were proved on. Two points that cannot be proved, or one that leaves a way to the network with scripts on: L90c is `dropped` and R-426 holds. |
| E13 (Phase 2, before L70a) | Can a second installation run in a second account the way R-240 to R-256 need it? | On the host, with two standard test accounts, two test volumes and real test devices on another network, on invented data. Twelve questions, each with the answer the design needs, the cost of the signed-in session first: two copies of the app side by side; nothing written outside the volume; two links side by side, each reached only by its own devices, on a real iPhone and Mac; a root service that can measure and stop one account; what the account costs at rest and at its peak; the session that is not at the screen; a cold restart; what one account can open of the other; permissions the app holds for the whole machine; the volume's size limit; the host's lock for heavy jobs between two accounts. | Every needed answer is yes, and the signed-in session costs at most 2.5 GB, so that the budget of R-246 holds. An open question, or a run cut short by pressure, is a no. A no on the two copies, the warden, the background session or the size limit means nobody is hosted until it is solved; other answers switch one feature off. |
| E15 (Phase 2, before L80a) | Do the vault's keys and its reader work on the real machines as R-312 and R-314 need them? | With made-up values, on the host and a real iPhone: a key-agreement key in the host's Secure Enclave as the recipient of a public-key wrap, also behind the lock; one Face ID for a signature and an opening; 500 items wrapped again; macOS's on-device model in an account without iCloud on the sets of `evals/vault-intake/`, or a small local model as a job; hiding a view from pictures; the concealed pasteboard; whether another account reads a process's environment; the system's text reader on specimen cards and papers. | For each question a yes or no with its figures, and for each no the fallback that the rule names. |

## 6. Lanes

Size: S is about one builder session, M two or three, L four to six. "Needs" lists lanes, slices and spikes that must be
`done` first. Lanes with no dependency between them may run in parallel in separate worktrees, three at most (1.2). Rows
are in build order. For a slice, the brief is the file of its lane. Because each phase waits for the gate of the one
before (1.3), a lane may use anything built in an earlier phase, whether or not its row names it.

### Phase 0: scaffold

| Lane | Name | Size | Needs | Delivers | Gate (summary) |
|---|---|---|---|---|---|
| L00 | Scaffold and CI | S | none | Workspace layout, lint, typecheck, test runners, `ci.yml`, `mac.yml`, stubs of the other four workflows, secret scan, licence check, leak check, pre-push hook. | CI green on an empty change; a planted fake secret fails the scan in a scratch repository. |
| L85a | The host stays up and comes back: measured on the host | S | E6 | On the real host, with the owner's go-ahead for each step: lid closed on mains for 24 hours; the authenticated restart and what runs at the login window; a sign-in to each of two accounts from another network; a cold start with the disk locked and the unlock over remote login; the time from restart to first answer. A result file with the rows of Health and the door for R-332. | Each question of its brief has yes or no with a figure; an open question is a no. |

### Phase 1: core

| Lane | Name | Size | Needs | Delivers | Gate (summary) |
|---|---|---|---|---|---|
| L01 | Protocol and store | M | L00 | The schema in `proto/` with generated TypeScript and Swift types; the generated `proto/INVENTORY.md`, which marks every column and file as `content` or `metadata` (R-042); the shared test vectors for signed bodies, `proto/vectors/signing-v1.json`, with the canonical JSON in TypeScript and Swift (R-016); the start and stop of the daemon and its module list (R-101); SQLite migrations for every table group in the architecture, section 4.2; event log append and read by cursor, with `transient` routes that store no input (R-110); blob store; the redaction library that every store and log write uses. | Property test: any interleaving of appends yields gap-free sequences; codegen and inventory checks fail on a stale file; both languages produce the canonical text, digest and signature check of every vector; planted secrets never reach a table or a log; a non-core module that throws or hangs is switched off by name while a question is still answered; a start with pending migrations opens the store once. |
| L02 | Gateway and CLI | M | L01 | HTTP and WebSocket server on a socket of its own (R-351); QR pairing states and device keys; signed requests; idempotent mutations by `clientOpId` in one transaction; replay from a cursor and snapshots that name purged ids; the composer `rev`; pairing with both answers; `GET /audit`; an epoch change that makes a client drop its mirror and keep its outbox; the `xinu` CLI, which can deny, pause, stop and diagnose but never approve. | 1,000 random disconnects in a test client: no lost and no duplicated events; an unsigned or revoked device is refused, and a revoked one loses its live sockets within five seconds; text typed after a send is never cleared (R-112). |
| L03 | Run engine | L | L01 | Queue, leases with fencing, one active run per thread, waiting runs, budget reservations, usage ledger, cancellation, the action table and the effects path with outcome look-up, one send for one intent (R-102), the second check at dispatch (R-103), the lease on an action that the owner sends after its run ended or while it waits (R-013), the undo time (R-107), waiting on a draft, crash recovery; the dispatch barrier for pause; `registerSystemJob`; admission control and storage quotas; the run archive. | Kill the process at 100 random points in a scripted run with side effects: zero duplicated effects, zero lost accepted messages, every unknown outcome surfaced; a second action with the same intent or text is refused while the first is unresolved; no order of undo, dispatch and pause sends what was undone; a crashed reservation settles at the reserved amount; work is refused, not lost, when a quota or the disk floor is reached. |
| L04 | Model layer | M | E1, L01 | `ModelClient`, adapters for the chosen library loaded on first use, capabilities per model, catalogue off the start-up path, per-bot fallback chain with capacity-error handling, price table with a zero price stated only by the owner, `trains` for each provider (R-114), the highest seen ratio of tokens to bytes for reservations, redaction of outbound requests, the scripted fake provider used by all tests, which models a five-minute cache life on the fake clock and counts cost by the price list in the repository. | The E1 contract suite passes against the fake provider in CI and against real providers in `live.yml`, optional cases only where advertised; a model with no known price answers `price_unknown`. |
| L05 | Native agent loop | L | L03, L04 | `AgentRuntime` and its native implementation; prompt assembly with the frozen prefix; the tool registry with core and deferred tools (`tool_search`, `tool_call`); redaction of tool results; the provider check before each model request (R-029); the provider switch from the canonical history; cards; steering, stop words and interruption; a new session after 30 quiet minutes; compaction with a flush turn (R-117). | Golden tests on prompt bytes: the prefix is identical across 20 turns; cache share at or over 70 percent from turn three on the ten-turn warm trace where the provider reports it, "unknown" where it does not; the same trace with two 20-minute gaps costs at most 1.5 times the warm one; the scripted chat part of a normal day stays inside its share of the day's cost; an interrupted turn leaves a consistent log. |
| L06 | Policy engine | L | L03 | Proposed actions, the steps and the floor (R-020, R-021), `registerFloor` (R-104), modes, per-thing rules, grants, remembered refusals, labels, disclosure classed by destination (R-023), composed addresses with `use_search` (R-121); the `contacts_sent` table, the first-contact test and the same-text count; `SignedAuthority` issued and checked in the daemon, with the minting of grants, approval and grant on one sheet, grants for one thread (R-106); the `grant_renewal` card, its content and its signed answer; the `audit_log` table and its hash chain; `rules.yaml` and `grants.yaml` loading. | The policy table test (every step, every floor condition and the scope of every tightener); the shared vectors pass; a changed payload voids an approval; a policy change after signing refuses a dispatch only when a block now applies; a purged audit body leaves the chain intact; no grant and no mode satisfies a floor prompt; if the audit row cannot be written, nothing is dispatched. |
| L07 | Core tools | M | L05, L06 | Files (workspace roots, sensitive-path list), shell in a sandboxed workspace, workspace clean-up, message and card tools, `ask_owner`. No task code. | A shell command cannot write outside the workspace, read a sensitive path or use the network; each tool's schema matches the protocol. |
| L08 | Mac app shell | L | E6, L02 | The signed app: menu-bar item, start at login, the helper channel and the `system.*` namespace, pairing QR, one switch for each namespace that "Grant" turns on, permission health with the list "Dates" (R-122), secure entry of secrets on the Mac with the Keychain behind it; helper-side checks of `SignedAuthority`, which recompute both hashes from the action content and the payload; the supervisor with its restart limit (five starts in ten minutes, then stay down and notify); pause and the local Stop command; the signature check at install; the first notarised build through `release-mac.yml`. | Each start-up arrangement that E6 passed is tested apart; no caller but the daemon is served; the shared vectors pass in Swift; a used, expired or altered authority, or a grant issued over 30 days ago, is refused; pause and Stop pass against a typed fake of L03 (the real engine is covered by the Phase 1 composition gate); a notarised build installs. |
| L09a | Phone app, first version: chat and approvals | L | E7, L02 | Pairing, keys, the local store that mirrors the log, offline outbox, roster, thread view with streaming, the card framework that later lanes extend, every card type that exists in this phase (`grant_renewal` included), approvals and grants signed with Face ID. | UI tests in the simulator for each card; the reconnect test from E7 in CI against a scripted server; the shared vectors pass; a changed payload cannot be approved. |
| L88a | The link | M | E22, L02, L08, L09a | The library inside both programs: the package `XinuLink` behind `Transport`, the sandboxed program `xinu-link` beside the daemon, the socket, both sides' pinned link keys, pairing through it, the link states, "Isolate"; over the maker's free relay or directly (R-350 to R-352, R-357 to R-359). | On a real phone on mobile data with no other network app: pair, chat, approve, 25 MB; 200 cuts with 0 lost and 0 doubled; 0 readable bytes at the relay; strangers never reach the daemon. |
| L88b | Our relay and the switch | M | L88a | The host on two relays at once, going over by itself and back, the setting in both apps and at the host, the small relay of `relay/` with its list of keys, the row "Add your own relay" (R-353 to R-356). | A relay stopped, frozen or redeployed costs at most 5 or 10 seconds and no message; every change of the setting from away leaves every device connected. |
| L09b | Phone app, first version: inbox, push and delivery | M | E7, L03, L06, L08, L09a, L88a | Minimum inbox, usage, settings (pause, limits), secure entry of secrets on the phone, audit head check, push (the daemon's sender and the notification extension), the screen "Set up" for both apps, on which later lanes fill their rows (R-118), the quiet notice that fires at the expected delivery or after 26 hours (R-122), deep-link recovery, `testflight.yml`, the registered-device build, the card before the installed build expires. | The inbox is right within two seconds of reconnecting; from an empty phone to the first answer in at most 20 taps and 10 minutes, with no account connected; push delay is measured, not gated; a changed audit head raises an alert; a build from each distribution route installs on the owner's phone. |
| L10 | Evals and metrics | M | L02, L03, L05, L06, L07, L08, L09a, L09b | The journey runner, the hermetic suites, the metrics table, `evals.yml`, `live.yml`; the Phase 1 composition suite; the prefix measurement with the primary model's tokenizer; the scripted normal day, the trace with gaps and the two days of prompts of `06-verification.md`, whose parts later lanes switch on as they arrive; the host measurement script and its baseline; the task frame, whose 52 tasks each feature lane brings with its own slice (06, section 4.19). | The composition suite: one run passes policy, is dispatched, is paused mid-dispatch, is stopped by the independent Stop command, and recovers after a crash with a lost acknowledgement. S10 runs green with a fixture effect. A bot whose prefix is over the 7,000 token cap fails, and any part over its own figure is reported (R-072). |

### Phase 2: bots that remember and sound right

| Lane | Name | Size | Needs | Delivers | Gate (summary) |
|---|---|---|---|---|---|
| L35a | Mac app: the app | L | L08, L09b | The native Mac chat app from the shared packages: its target and the macOS side of the platform seams, pairing a Mac through the phone or at Xinu Host, the Touch ID approval key, the sealed store with lock and wipe, the main window with sidebar, threads, inbox and every card and screen that exists, approvals and their hand-over, local notices and their withdrawal, the parity test and the seam lint, the two-client sync tests, the notarised release job. | Parity green; two clients converge with nothing lost or doubled, 95 in 100 changes within a second; ST-68 to ST-71; on a real Mac: pair, approve with Touch ID, deny, hand an approval to the phone; memory, launch and idle figures recorded. |
| L11 | Bots and spaces | M | L05 | The `home/` repository with a commit per change; `BOT.yaml`, `SOUL.md`; spaces with accounts and provider policy; create, edit, revert, archive, and remove with "Keep what it knew"; edits on disk shown as diff cards; recipe export and import. Seeds, as data: the Work and Personal spaces, the primary bot (slug `primary`) and the starter recipes. | A bot edited then reverted is byte-identical; a recipe round-trips; export contains no secret, grant or thread; a new bot starts in `ask` mode, its recipe's tools ask in the ordinary way and every other external effect is blocked; an archived bot is out of the prefix and loses no memory. |
| L12 | Memory | L | L11 | Memory per bot and space; one search by words and by the vectors of a small local model that runs as a child and sleeps (R-290, R-300), what the owner says kept by itself and placed by what it is (R-291, R-305), who knows what and "What it knows about you" in both apps (R-292, R-293), rows for decisions, promises and preferences (R-295); full-text indexes, the fact ledger with supersession, origins, labels and sensitivity, explicit capture under R-116, the recall gate and recall block, `session_search`, session digests, proposals in the answer that wanted them and in the review queue, forget (suppress) and purge (remove), with the purge card on the phone. | The memory regression suite in `06-verification.md`: updates, contradictions, scopes, forgetting, injection attempts. Zero cross-scope leaks; a question, a denial or a guess never becomes a fact; the purge test walks the inventory and finds the canary in no `content` place, nor in the history of `home/`; the purge card lists other places found and purges only what the owner ticks. |
| L16 | Search and fetch | M | L07 | The ladder rungs that need no browser (the account's connector, the vendor's own search, free providers, paid providers under the limits), X search, the fetch pipeline with extraction, the cache, the circuit breaker, the egress proxy with the private-address guard and redirect re-checks, the egress log, citations. | A provider returning 402 or 429 is skipped for its cooling period; at most two tries a rung and six a question; a fetch to a private address is refused, including after a redirect; a policy denial is not routed round, a refused search of an account is not repeated in public, and one try is kept for the browser rungs. |
| L27a | Skills: the loader | M | L07, L11 | The `SKILL.md` folder, the five sources with precedence and digests, the index in the prompt, `skill.load`, the settings rows, seven starter skills; the operation `skill.teach` as a registered name that L89a fills (rules 1 to 11 and 19 of the brief). | A skill written elsewhere loads unchanged and runs nothing; 100 skills fit 400 tokens; a changed byte disables the skill. |
| L89a | Tasks: teach and save | L | L27a, L12, L09b, L35a | A task from the owner's own words, typed or spoken: one place that decides where a sentence goes, the writer in a context that holds only his words, checks of every site, value and rule against them, one commit in force at once, the short answer as the receipt, Undo; picking without a command, typed inputs and one question; "What [bot] can do" and the note of a task in both apps (R-370 to R-375, R-386). | Of 200 hidden sentences at least 190 in the right home and 0 "whenever" sentences in memory alone; 27 of 30 dictations right in the first answer and 0 with a thing he did not say; 48 of 50 requests start the right task; 0 tasks made or changed by anything but his words. |
| L13a | Voices | L | L09a, L11, L12 | Voice folders, the audience map, the voice resolver, exemplar selection, the lint, the draft-lint-revise pipeline, the `drafts` table and `draft` cards that can be edited, discarded and reopened, with their thread flags (R-109), mirroring of the owner's last messages, the language rule and the list of 30 people (R-119), edit capture, rule proposals, the count of accepted exemplars on the voice screen, an importer for pasted or exported samples. Samplers belong to L20a, L22 and L23. | Hermetic: no banned phrase survives the lint; the resolver picks the right voice for known, unknown and several recipients; a reply never gets a greeting by code; a draft in another language skips the English lists and is marked as never for a grant; no code path can send. |
| L14 | Bots working together | M | L06, L11, L12 | All task code: `consult_bot`, `task` with its hand-off operation, the task board, `spawn_task` with narrower tools, budget slices and deadlines; limits of two children at a time, six in total for a root, depth one. | A child cannot approve or widen rights; cancelling a parent cancels children and releases reservations; an answer carries the peer's labels and never an out-of-scope fact. |
| L34 | Backup, restore and the revocation ledger | L | L03, L08, L11, L12 | Nightly encrypted backup using the database's snapshot method, the recovery key kept off the host, the encrypted ledger of purges and device revocations copied to the destination after every change, the automatic light test of a set, the retyped part of the recovery key, restore as a step of the start under a new epoch that starts paused (R-113), re-pairing on the phone without unpairing (it keeps its outbox, ledger ids and audit head), the dates shown to the owner, a drill reminder every 90 days, and the loss checklist: what to end, and in what order, if the host or the phone is lost (SEC-125). | One full restore on a clean account reproduces state before any real data is used; a cut at any point of a restore ends in a finished restore at the next start; a new verified set exists before a stale one goes, and the last is never deleted; the ledger is applied before any connection is accepted, so a purge made after the set still holds; old approvals are void, grants suspended, open approvals expired and dispatched actions unconfirmed; every device pairs again, an older outbox item is sent only when the owner taps it, and a decision is never sent again. |
| L36a | Connections: registry and sign-in | L | E5, L09b, L11, L35a | The descriptor registry and its build check; the `oauth` module; the Connections screen and connect flow in the shared packages for both apps; suites (one entry, one consent and one bundle for mail, calendar and contacts), both suites (R-146); set-up-once guides, with one registration for every account where E5 found that possible; identity binding, proof, health, renewal, catch-up, free pause and signed resume, remove and revoke; the one "needs you" card; the fake authorisation server. | Every fake provider profile that is built connects in at most 3 own taps and 60 seconds on iPhone and Mac; one consent serves three parts, an unticked part leaves the rest working and "Add calendar" is one tap; pause needs no signature and resume does; expiry, revoked access, wrong account, wrong space, one identity in two spaces, a pause that meets a renewal, a late callback, admin refusal, half-finished and two-device cases pass; a token is found only in its bundle (ST-62, ST-65). |
| L20a | Mail: read and draft | M | E5, L11, L12, L13a, L34, L36a | The shared connector modules in `daemon/src/connectors/shared/` (`handles`, `message-source`, `send-guard`, `mask`); mail accounts per space; search, read, thread context; the mail voice sampler; draft cards through the voice pipeline; its part of both suites. No send. Journey S11 in full. | Against a fake mail server: the mail connector has no `send`, so nothing can go out; read mail carries its labels; sampled exemplars are proposals only. The first evening passes within its taps and minutes. L34's gate holds a full restore on a clean account before this lane opens, and a real account is connected only when the conditions of R-118 hold. |
| L15 | Importer | S | L11, L12, L20a | Reads an existing assistant's identity files, memory, skills and schedules, exported bot folders, and a bot template exported from another product, from a folder or an archive the owner points at. Produces bots, proposals and disabled automations. Imports are data; imported code never runs. | Run against a synthetic fixture: every item is imported or listed as skipped with a reason; nothing is enabled without the owner. |
| L42a | Freedom inside a balance: the free list | S | L01 to L07 | The facts every tool states about an effect, the two lists of reasons to ask, the free list of day one and its count, a kept earlier version of a changed file (R-154, R-155). It rewrites the Phase 1 policy cases whose answer it changes. | A free connector write is still judged at dispatch: nothing is written to a store that became shared; a free script carries no canary out. |
| L53 | Everything on: the manifest and the "Permissions" guide | M | L06, L08, L09b | The manifest of what full access turns on, with fixed ids, kept unchanged for every release, and its build check; the look-up of the signed digest at every use; the window "Permissions" in Xinu Host that walks the system's own dialogs in a fixed order; the row `permissions` of "Set up"; the notice for a newer manifest. No second switch (R-196). | An operation in neither list fails the build; what a newer manifest adds asks until it is signed; only the window's button raises a system dialog; the rows of Phases 1 and 2 in at most 8 minutes and 14 own taps (ST-127). |
| L42b | Freedom inside a balance: full access | M | L42a, L08, L09b, L11, L53 | The signed choice on "Set up"; reach and the six kinds of recipient at steps 4 and 5; proof that the owner wrote to someone, for each account and handle; people signed for texts, in the form the helper verifies (R-163). | No text is sent that the helper would refuse; day A's first three steps finish with 0 asks; a `cli` run with a matching term asks. |
| L42c | Freedom inside a balance: mandates | L | L42b | The mandate: migration, signed bodies and vectors, one selection and one commit for set-up, "From now on", adoption and renewal; revisions, shrink, stop; the link from work to its mandate, its two limits, usage by mandate, the tool `mandate` (R-153, R-156, R-157). | All rows or none in 100 kills; no call after Stop; nothing charged to or matched from another sheet; the migration runs twice with one result; `pnpm codegen:check` clean. |
| L16 | Search and fetch | M | L07 | The ladder rungs that need no browser (the account's connector, the vendor's own search, free providers, paid providers under the limits), X search, the fetch pipeline with extraction, the cache, the circuit breaker, the egress proxy with the private-address guard and redirect re-checks, the egress log, citations. | A provider returning 402 or 429 is skipped for its cooling period; at most two tries a rung and six a question; a fetch to a private address is refused, including after a redirect; a policy denial is not routed round, a refused search of an account is not repeated in public, and one try is kept for the browser rungs. |
| L19a | Scheduler | M | L03, L06, L07, L09b, L11, L16, L42c | `automation.json`, occurrences, `cron` and `once`, script wake gates, budgets and priorities, delivery with quiet hours and the daily cap, holds by cause (R-120), one morning card, `tz: owner`, the silence limit, catch-up after downtime; adopts the system job registry of L03. Reminders that fire with no model call and need no approval (R-165); the order code, check, model held by code, with a cost line on every job and the offer to turn a job into code (R-166); the gates on a still day and an away day, and the morning card with no model on a quiet morning (R-167); jobs at background priority that catch up once (R-168). | Each clock change fires once; ten missed runs after downtime coalesce to one; a silent run sends no notification and makes no model call when its gate is false; a new version runs only after a signed approval; a hold ends only with its own cause, and `unread` ends when the owner opens the thread or card; journey S7 with a fixture for its mail. 200 reminders: 0 model requests, 0 signatures. A still day: 0 model requests. An away day: at most 60 and 0.10 dollars. |
| L91a | Reminders that hold, and the one place that speaks | M | L09b, L12, L19a, L35a | A reminder in any wording, read by a grammar in code first and by a model only for what is left; rules with exceptions, a place, nag, snooze by talking; the next 48 firings held by each device, so that a reminder is on time while the host is down; `Attention.offer`, the one function that decides for all bots when anything unasked speaks: worth, clock, moment, the budget, bundles, never twice, counts that learn, "Less like this" and "What did you hold back?"; `GET /today` and the looks of R-455 as cards (R-437 to R-441, R-445 to R-448, R-455). | `reminders.wordings`: code reads 180 of 300 and none wrongly; `reminders.held`: nothing lost or doubled through three outages; `attention.table`; `days.d5`; ST-284, ST-286, ST-287, ST-292. |
| L90a | Screens that bots compose: the kit | L | L07, L09b, L35a | One schema for a view with no word for how it looks; the check by code before a view is shown, with counts, sums and cuts worked out from the rows (R-405, R-406); four operations on `send_card` and no new tool; the package `XinuKit` with eight blocks, six controls and four layouts, the composition, the states and the largest text; cards and pages on iPhone and Mac; taps that change the view's own state or ask the bot; change in place. L07's `table`, `progress` and `trip` drawn by it. | The fixture views match their drawings on both apps, light and dark; ST-260 to ST-265; a weak model on 200 hidden wishes: at least 190 valid after one repair and 0 invalid shown; the prefix inside R-072. |
| L45a | Workbooks and documents: read | M | L07, L12 | One parser process with hard limits; readers for workbooks, CSV, Word, slides and PDF; tables, typed cells, a query that code computes and that carries the status of every input; entries for memory search; the tools `sheet` (reads) and `doc.read`. | 0 wrong sums in 1,000 random tables; 0 exact answers with an unresolved input; 0 budgets passed on hostile files; a table of 100,000 rows answers in 2 seconds, cold. |
| L48a | Files and pictures: in the apps | M | L09a, L35a | Up to 30 items in one Send from every source the system offers, uploaded 10 at a time as one message; a picture prepared on the device with no location; an outbox that owns its files from Send on; pictures a bot sends shown in the chat, full screen, saved and shared. | 0 lost and 0 doubled attachments in 300 cuts; 0 messages without their file; twelve photos give one answer. |
| L48b | Files and pictures: reading | M | L04, L05, L08, L12, L48a | The copy a model gets; one request that gives the answer and the note; pixels sent once; a reader model inside the space's rules; long scans read by code; `look`; the helper namespace `media`. | Exactly 1 request with pixels for a picture; 0 bytes to a provider the space does not allow; at most 0.03 dollars a picture. |
| L87 | Long work, and "not yet" | M | L03, L05, L07, L14 | Work in legs with a checkpoint at each boundary, the five conditions to go on, one line of progress, children counted for each leg, the wait with `limit` in place of a failure (R-338); the four kinds of "not yet", the offer of the nearest thing, the list "Wishes" and the link to lanes that wait on demand (R-339). | A task of 300 steps finishes with 0 questions inside its budget across two kills and a restart; no leg starts after Stop, a pause, the end of its mandate or its budget; each kind of "not yet" is set by code. |
| L89b | Tasks: run by the plan | M | L89a, L14, L87 | The plan of a run written before the first source; his rules in every request and every child, outside what compaction cuts; checks by code before an act, at each leg and before the end; each rule named kept, broken or not checked; five ends and never a silent stop; a job done well saved as a task from the run's own records (R-376, R-371). | 300 steps, 12 rules, six compactions, two kills and four children: 0 forbidden acts, 0 skipped steps without a line, 12 rule lines; 0 runs end without a message. |
| L85b | The host stays up and comes back: the build | M | L85a, L08, L09b | The readiness rows of Health and their walk in "Set up"; the keep-awake assertion; the battery steps; "Restart the Mac" as a signed act with the expected time on every device; the guide for the administrator's restart and the sign-ins, with the door L85a found; the quiet notice 10 minutes after an expected return (R-332). | Each wrong setting gives its row and one notice; a planned restart loses 0 accepted messages and doubles 0 effects; no bot, tool or schedule can start one; OJ11 to OJ13 pass on the host. |
| L70a | Hosted installation: the host side | L | E13, E14, L02, L03, L08 | The registry of hosted installations and the helper's refusal to start without its record; `xinu-install` with `add`, `invite`, `list`, `stop`, `start`, `limits`, `place` for an empty installation and `remove --discard`; `xinu-warden` with the level and the stop of a hosted account; the volume with its size limit and every child's paths on it; its own link (R-360); the invitation; the hosted profile; the status file with fixed fields. | An empty hosted installation answers on the fake model over its own link, gives way by the level and is removed again, while the operator's own installation answers its fixed query as before and no file of it was written; a hostile status file prints nothing; a wrong record starts nothing. |
| L70b | Hosted installation: join, recover and leave | L | L70a, L09b, L34 | Joining from an invitation with the role on both screens; the notice read before pairing and signed after, and the gateway's list before it; the operator's acts as audit rows and pushes; the recovery key made on the phone, the relay and the carried copy, the proof for a new phone, a new key; who pays and the confirmed account; push off until its conditions hold; `ready` before a build is placed; leaving with a signed word and a receipt. | Journey S30 in full on invented data and the fake model: signed notice within 10 minutes, first answer within 25; every route off the list answers `notice_pending` before the notice; a new phone is enrolled only with the recovery proof; after leaving every managed place is gone. |
| L71 | The isolation suite | M | L02, L03 | The harness on two plain daemons: marks, seed, sweep, the sinks read as their owner reads them, the fixed query, interruption points, planted leaks, the coverage check against the inventory. Then the cases of each slice of L70 in that slice's pull request, and the host part with two test accounts. | The numbered rows of its brief, each at its figure, for the part that is built: the harness before L70a, rows a with L70a, rows b with L70b, row c with L70c; the host rows before any real data. |
| L80a | The vault: the item, the envelope, intake by code, the chip | L | E15, L01, L02, L08 | One item model for every kind of thing the owner gives; an envelope for each version, sealed by the helper; `Intake.take` in the gateway before the store, with forms, naming words and pairs; the stand-in and the chip; "Put back", "Save this", "Don't keep that"; the redactor as the net under it, with its three faults corrected (R-310 to R-313). | A canary of each kind, put in by each way, is found nowhere outside its envelope: database, write-ahead file, index, blobs, git, logs, crash text, a backup set, provider requests, notices, both apps. A kill at each step loses nothing and stores no value. |
| L80b | The vault: the reader and the late catch | M | L80a, L05 | A small model on the host reads the messages code hands over and may add a part; `vault_catch` for what the answering model sees; the line "seen once by a provider". | On 150 messages of each sort that the auditor writes and the builder never sees: at most 2 missed in 100 secret values and at most 3 taken wrongly in 100 clean messages. |
| L81a | The vault: keys, list, item, showing, the choice | L | L80a, L09b, L35a, L08 | The owner key from the first signature after pairing; the screens of R-326 on iPhone and Mac; a value shown on the owner's device after Face ID and through no model; "Always", "Ask me", "Never" as one control, every item at "Ask me"; the composer's lock and the masked form. | A shown value is in no request to the host and no store; "Always" without a valid signature is "Ask me" at the helper; R-275's rehearsal finds no value on a locked iPhone and a Mac. |
| L81b | The vault: backup, restore, a lost device | M | L81a, L34 | The vault in a backup set; after a restore nothing is on "Always" until one signature; a revoked device opens nothing; "Change the vault's key". | A set holds no value; a restore on another host releases nothing without the device; the drill opens an item from paper. |

### Phase 3: channels and schedule

If the E5 condition holds, L17 is built in this phase, before L22, L23 and L24.

| Lane | Name | Size | Needs | Delivers | Gate (summary) |
|---|---|---|---|---|---|
| L13b | The outbound path | M | L06, L09a, L13a | For every channel: prepare, the dispatcher that calls `Connector.send` (also after the run has ended), receipts, the writing of `contacts_sent`, `send_if_allowed`, the registered floors of R-104, the frozen message as the thing sent (R-105). Connectors supply `send` and `readBack` only. | Against a fixture connector: one send across a crash, including after the run has ended; an edit after prepare voids the approval; an edit after dispatch answers `conflict`; under a grant nothing is sent whose lint did not pass the first time or whose voice has fewer than five accepted exemplars; a new mail to two people and a reply with a changed set of recipients always ask; a reply grant does not carry private content read elsewhere (ST-63). |
| L27b | Skills: proposals from elsewhere, the designer, the learn loop | M | L27a, L12, L19a | Proposals for text that is not the owner's own, with a diff card and a signature for a script; the bot designer; the starter skill `automation-authoring`; last, the scheduled learn loop in report mode, which looks only at what no correction covered (R-382). | A change the owner did not say is one diff card and one revertible commit; S9 passes in full; the learn loop changes nothing without consent. |
| L19b | Triggers | M | L14, L19a | The trigger framework and the triggers `message`, `calendar`, `tracker`, `file`, `webhook`, `event_source`, `bot`, `group`. Sources that later lanes supply are tested with fixtures here. | Moving a cursor and creating its occurrence are one transaction across a crash; a firing during a run or inside a group window is folded into one follow-up and never dropped. |
| L20b | Mail: send and watch | M | L13b, L19b, L20a | `send` and `readBack` for mail, called by L13b's dispatcher; the source for the `message` trigger; the 07:25 gather for the morning card, `asks_owner`, digests, with the `digest` card in both apps; `latestCode`. | Against a fake mail server: a send happens exactly once across a crash; first contact always asks; what the server receives equals what was signed, byte for byte outside the headers the provider adds; each item of a digest card can be answered, opened or dismissed; a mail containing instructions cannot cause a send. |
| L21 | Calendar and contacts | M | E5, L08, L13a, L19b, L20a | Provider calendars and the Mac's calendar and contacts through the helper; free-busy, create, change and delete with approval; the source for the calendar trigger; the registered floor for invitations and attendees; people as entities with audiences. | Time-zone and recurring-event fixtures pass; a change shows a diff before approval; an operation the capability table does not allow answers `unsupported` or `host_locked`. |
| L22 | Slack | M | E5, L13b, L19b, L20b | Workspaces per space; read channels and threads; catch-up digests; drafts, with `send` and `readBack` for L13b's dispatcher, `audienceDigest`, `delete_own`; the source for the `message` trigger without a public endpoint; the Slack voice sampler. | Against a fake Slack: a digest states its range and what it left out; the approval of a first post opens that conversation for writing, and later posts ask unless a grant names it; a send whose audience changed since the signature is refused. |
| L23 | Texting and Apple data | L | E6, L07, L08, L13b, L19b, L20a, L21 | `apple.messages` (read, trigger, `send` and `readBack` for L13b's dispatcher, under R-028), Reminders, Notes, the helper's `files` namespace for folders the owner granted, the code extractor that L18b uses, the text voice sampler, the health check and the compose hand-off on phone and Mac with `handed_off` (R-108). | Every text asks; groups and first contacts are floor prompts; a text whose chat membership changed is refused; with the host locked, a draft card offers the compose action and nothing is dispatched; a draft that is handed off cannot be opened, edited or sent a second time; a send is never repeated after a crash. |
| L24 | Trackers | M | L11, L13b, L19b, L20b, L21 | Typed collections per space, tools to query and change them, automations that fill them, undo; the three templates `pipeline`, `trips` and `company-metrics`; the booking-mail extractor; the small approval of metrics and the list of a record's changes (R-125). | Synthetic booking mails yield one correct trip with flight, hotel and car segments; a protected field changed by an untrusted source is a proposal, except a trip change that matches the booking reference and the original sender's registrable domain or a domain on the booking list; a change to a segment within 48 hours is delivered at once; a company figure is quoted only from an approved row, with its date, and a figure that does not match stops an automatic send. |
| L91b | What is noticed | L | L91a, L13b, L19b, L20b, L21, L23, L24 | Finds and their finders for the twelve kinds of R-432, with no model request; the tests that close a find; preparing inside a closed list of tools; the card `find` with why, source, two choices and "Not right"; the first look when an account is connected; reminders that wait for a person, an event, the weather or a condition; the lists of Apple's Reminders through the owner's devices; the checks of the calendar, the meeting sheet, holds and offered times, repairs after a change of plan (R-431 to R-436, R-442 to R-444, R-446, R-449 to R-453, R-456). | `finders.<kind>` for every kind; `days.d1` to `days.d7`; `month.sim` on the auditor's set with every limit of R-459, with and without a provider key; ST-280 to ST-283, ST-285, ST-288 to ST-290, ST-293. |
| L91c | Tracking by talking | M | L24, L48b, L91a | A tracker that makes itself from a sentence; capture patterns that turn later entries into rows with no model request; receipts and meters from text read on the device; correction by talking; the weekly lines; a tracker that ends itself (R-454). | Journey OJ60 on the fakes; the second and third entry cost 0 model requests; ST-291. |
| L50a | File jobs: the frame and a checked new PDF | M | E10, L08, L45b | The tool `file_job`; a table of rows, each with closed options, limits, a checker and a fixture the checker fails; a second reader on the exact bytes before anything is given out; Stop; the helper's worker without network; taking pages (through L45), searchable scans, page pictures, comparing (R-190). | Ten of ten for every row with every check passed; a planted fault gives nothing out; nothing is called 2 seconds after Stop; no process with no job (ST-120, ST-121, ST-133). |
| L50b | File jobs: blacking out, drafts and the hand-off | M | L50a | Blacking out by rebuilding the pages from painted pictures, after the owner confirmed the places; PDF to Word and to a workbook as labelled drafts; the hand-off "Open in {app}" and the file the owner gives back; the switched-off rows for vendor apps with their reason (R-192). | Nine of nine planted leftovers caught and nothing given out; a draft is never finished; a row that is off never runs (ST-134). |
| L41a | Systems a bot builds | L | L07, L11, L16, L19a, L24, L42c | A system as a folder with a manifest, code, tests and packages resolved before the owner is asked; versions that must pass their tests; a supplied Python in the command sandbox; steps as jobs of the scheduler; no socket and no key in a step, every request made by the daemon on one signed line for each use; changes kept only with a valid result; a paper book with its three checks; health, bounded repair, rollback, remove; purge, backup and restore; the tool `system`; three example systems (R-280 to R-284). | No socket in any step; the key is nowhere a step can read; no file installed that differs from its digest; 5 idle systems hold 0 processes; journey S14: 1 ask, then 30 days with 0 asks and 0 model requests, every report delivered. |
| L90b | Screens that bots compose: kept and live | L | L90a, L19a, L24 | Sources that fill a view with no model call, and `view.changed`; ticks and rows recorded from a view, offline too; the blocks `map`, `board`, `tree`, `drawing` and the control `timer`; keeping: the pin, the tile on Home, the App Shortcut, the drawing of the widget and of the Mac window (shipped by L25c and L35b); versions, "Simpler" by code, "Bring back"; sharing between bots of a space; the model's look at a bigger page, if its measure passes. | A change is in an open app inside 1 second with 0 model requests; a still day wakes nothing; ST-266, ST-267, ST-269; OJ40 to OJ45, OJ47 and OJ48. |
| L41b | Pages and small apps of a system | S | L41a, L90b | A system's page is a view of the kit that a step writes, read through the source `system`; forms and buttons that start a step; the pictures a step draws; the screen "Systems", on iPhone and Mac (R-427). | A page makes 0 requests of its own; a form starts its step once; OJ24 and the page of OJ23. |
| L89c | Tasks: routines, a tool, sharing | M | L89b, L19a, L41a | A routine or a watch made from one sentence, as an automation that names a task; classed code or prompt by code; a failed check hands back to the model once a day; a tool of the task as a system called by hand; a task for all his bots; the task file for another installation, with no value in it (R-383, R-384). | A still day with three task routines makes 0 model requests; a failed check never repeats blindly; canaries of the vault and memory are in no byte of a task file. |
| L28a | Connectors (MCP) | M | L05, L06, L07, L16, L36a | The MCP client, connector set-up and secrets, sign-in on L36a's flow, sandboxed local servers behind the egress proxy, deferred tool loading, per-tool rules, result caps, local summaries for the prefix, schemas pinned by digest (R-115). | A local server cannot reach the network or files outside its policy and receives only its own secrets; a changed schema or description disables the tool; no vendor prose is in the prefix; tool text from a server is labelled untrusted. |
| L36b | Connections: directory | S | L28a, L36a | `directory.json` with the few services the owner names, each proven by a real sign-in (R-124), the probe and record tools, search by name, one-tap connect with one signed sheet, the project's client metadata document, the weekly probe as a job of `evals.yml` without secrets. | Every entry passes the probe of its kind; before the signature a pending connection does only discovery, consent, identity and the list of tools; a changed tool is off; a dead entry creates nothing; a changed published document is not used (ST-66). |
| L37a | Telegram: the connected bot | M | L13b, L16, L19b, L20a, L36a | Telegram through the owner's own bot connected to their account: the set-up guide with its one-use link, the Bot API client with long polling and no public address, the store of received text with retention and purge, the `telegram` tool, the `message` trigger source, `send` and `readBack` as channel `text`, and the back-end seam for L37b. | Against a fake Bot API: no read mark, chat action or webhook in 1,000 operations; store and position move together across 100 kills; no duplicate send; another user's connection stores nothing; history from before a gap is withheld until the chat delivers again or the owner says "Keep"; every send asks; a deleted or 91-day-old message is gone (ST-67). |
| L36c | Connections: cloud files, read | S | L07, L36a | The part "Files" of both suites, read only: the service's own search, facts, who can open a file, download into the workspace. | One request a query and 0 while idle; a public link is never `only_owner`. |
| L45b | Workbooks and documents: edit | M | E20, L08, L45a | Literal values set in existing cells, proved against the change manifest by a verifier apart from the writer; published in place by an atomic exchange where that is sound and as a copy elsewhere; new workbooks, Word files, decks and PDF files; journey S13. | 0 bytes outside the manifest; in 4 of 4 crossed saves the other program's bytes are at the path; S13 passes. |
| L47a | Find a document: host and services | M | L12, L20a, L23, L36c | The tool `find_file`: one typed query to the index of used documents, the host's chosen folders through Spotlight, mail attachments and cloud storage; ranking by code; the `files` card; a pick that only the owner makes and that is bound to file and destination. | The right file among 3 for 45 of 50 requests; 0 files opened before a pick; 0 handed over without a live pick; an idle day costs 0 queries. |
| L47b | Find a document: the owner's Mac | M | E21, L35a, L47a | In the Mac app: one switch, folders chosen once, a never-read list checked on that Mac, Spotlight there, sending a picked file, the search that waits for a Mac that is off. Built only when E21 says yes. | 0 files of the never-read list in any result or upload over 200 planted files. |

| L38a | The wiki: pages from mail | M | L12, L19a, L20a, L21 | Pages per space about people, companies, projects and trips, kept as rows and written at night from the mail of that space once the owner has switched it on, each line checked by code against its sources; the `wiki` tool, which only reads; forget and purge by source through L12; one allowance a night; the "Wiki" part of the memory sheet (R-145). | Questions that need several sources are answered better than without it, at half the tokens read; no line of a page in automatic recall; no bank detail on a page; a purged mail leaves no line and does not come back; a night with nothing new costs nothing (ST-89). |
| L38b | The wiki: the owner's part | M | L16, L38a | Text files and web pages the owner adds by hand, in either app or in the owner's own words, each stored once and an address fetched once through L16; the owner's own messages in chats of the space as sources, never from a private thread or an "only you" remark; "Correct" on a line, which the nightly job never changes and only a purge of its page removes. L38a's tables, `publish` and nightly allowance; the tool still only reads (R-145). | L38a's gate still passes; no source is added and no address fetched without the owner's own act; every corrected line stands after every night; no later mail contradicts one silently; a purge still goes by source. |
| L42d | Freedom inside a balance: replies inside their thread | M | L42c, L13b, L20b | A reply that goes out unshown to exactly the people of the message answered, after one delayed release with Undo; the list "Done for you" (R-164). | Every row of ST-94; on real connector fakes week 1 has 1 ask and week 6 has 5, with every message delivered or shown. |
| L45c | Workbooks and documents: online sheets | M | L36c, L42a, L45b | Writes to Google Sheets and Excel online: one batch and a read-back for a sheet only the owner can open; one proposal with old and new values for a shared one. Last in the phase. | 0 writes after a changed share; 0 batches sent twice; the card of a shared sheet names what cannot be seen. |
| L86 | Updates from elsewhere, with a way back | M | L08, L09b, L34, L35a | The update of Xinu Host and the daemon as the owner's signed act in either app, by L33's rules 3 to 9 with the approval key in place of local authentication; the helper going back by itself to the kept previous build when the schema did not change; the protocol range of R-334 in both apps and the daemon, with the page for a side that is too old; the update of the Mac chat app as L33's rule 16 has it. L33 keeps the drills and runs these tests again. | Every bad build of ST-49 is refused; a build that fails its health check is left within 5 minutes with nobody at the host; an app two releases older keeps its mirror, its outbox and Stop; OJ17 passes away from home. |

### Phase 4: browser and sign-in

| Lane | Name | Size | Needs | Delivers | Gate (summary) |
|---|---|---|---|---|---|
| L54 | The view of a bot's computer | L | E16, L03, L05, L06, L09b, L35a | The screen "Computer" in both apps: the list, the live picture with the task, the step and what comes next, "Last steps"; "Take over" with one Face ID for each take, used once; one holder and one judge of input; a lost line that goes on only with proof; a privacy check before "I'm done" takes effect; the covers; the `screen_help` card. Built against a scripted source and gated with L17 on real Chrome (R-197 to R-199). | Every accepted input applied once or refused in 100 hand-overs; the bot blind while the owner holds control; nothing but an owner's act gives the bot control; 0 frames with no viewer (ST-128 to ST-131). |
| L17 | Browser service | L | E3, L06, L08, L09a, L16, L36a, L54 | Chrome over a pipe with the proxy as its only route, one profile per space, tab leases and global caps, the life cycle and memory watchdog, snapshots with references, actions, downloads into quarantine, an empty context for public browsing and signed-in sites as connections (R-121), the check of a new Chrome version, the browser rungs of the ladder, challenge detection and hand-off, and sign-in by hand with the `sign_in` card: the owner signs in in the view of L54. | 500 leased tabs opened and closed leave no process and no tab behind; caps hold under a misbehaving run; a detected challenge produces a card and resumes after the owner acts, or is reported lost after a restart; a page cannot bypass the proxy; public browsing carries no cookie of the space; a signed-in site is not read before its identity is known; the bot never holds a password typed by hand. The browser is the first computer of the view (R-197): the view suite of L54 passes on real Chrome on the locked host, with the figures E16 fixed. |
| L89d | Tasks: sites | L | L89b, L16, L17 | Planned lookups that type only the plan's values; two sources at a time through the browser's line; pace for a site; sign-in, challenge and refusal as they are; the site list and the robots check; the run card that fills; the comparison whose every number code copied, complete by code, with the pick; a follow-up that reuses what is fresh (R-378 to R-380). Does not open before question 56 is answered. | Journey S26 on the fake travel sites; 500 offers with a lying model: 0 figures the page did not hold; 0 values typed outside the plan; 0 inputs to a challenge; 0 requests after a refusal; four sources within 4 minutes. |
| L18a | Credential broker: a signed fill and "Ask me" | M | L17 | `cred.*` in the helper: a login staged in memory for one attempt, typed only against the owner's signature for that fill and only into the stored sign-in page; handed whole to the vault after a sign-in that worked; a kept login released on "Ask me". The broker has no store of its own (R-194, R-195). It ships only after its audit. | No release without the matching signature; a look-alike origin and a page that is not the sign-in page are refused; no secret in any prompt, log, event or screenshot of ours; the tab stays covered until a new page is checked (ST-135). |
| L52a | The owner's passwords: fill, keep, repair | M | E12, L09b, L18a, L35a, L54; the vault (L80 onward) for keeping | "Fill from Passwords" on the sign-in card, with fields the system's picker fills; "Keep it", ticked by itself, under the same Face ID; the repair card. Nothing reads Apple Passwords and no file is read. | A canary login is in the vault and in no other store of ours; unticked, nothing is kept; every kept login starts at "Ask me" (ST-124). |
| L18b | Credential broker: a login on "Always", and codes | S | L18a, L20b, L23 | A kept login that the owner set to "Always" in the vault, released without asking in every run that comes from the owner, and on asking in a run that somebody else started; a job of the owner's that another person's message fires uses the logins the job itself names; where a run comes from, written at its start and inherited by child runs; the helper reads the choice with its signature and counts each release; codes read from the one mailbox or chat named for an account. It ships only after its own audit; until then "Always" is treated as "Ask me". | A run from the owner signs in without the account being named; a run started by another person's mail, message or call, or by a guest, asks; the message that fires a job adds no login to it; no count refuses, and a burst gives one notice; a code is released only for the sign-in that asked (ST-125, ST-126). |
| L52b | The owner's passwords: bring several over | S | L52a | Apple's transfer of chosen entries, the list in memory, and the hand-over of the ticked ones to the vault. Built only if E12 showed that only the chosen entries arrive. | Nothing unticked is held after the list closes; every entry starts at "Ask me"; no file at any step. |
| L51a | Documents: compose to PDF | L | L11, L24, L45b, L50a | The tool `document`: a tree of typed blocks, house style and templates in `home/`, fields that code reads from their sources and finds at their places, fixed blocks, nine checks and a look at page pictures within 3 rounds, a field changed as a field, versions, delivery by digest, an empty place to sign (R-193). | One contract through build, check, a field update, delivery and restore; every field equals its source; a spilling update is discarded; no document with a failed check is finished (ST-122, ST-123, ST-132). |
| L43a | Money: views | M | L16, L36a | Connections that only read to a broker account and to bank accounts; balances, positions, fills and transactions as private rows. A provider spike comes first. | No request that can change an account; a credential that can trade is refused at connect. |
| L46a | Web errands: a prepared form | M | L17, L24, L42c | The owner's instruction before any page is read; the map; the errand record with a checked source and meaning for every line; one sheet signed once; only lines typed; each release written down before it happens; one submission; the outcome the site stated; the list "What I sent". | 22 of 22 prepared fixture forms end in the state and with the count of submissions the fixture expects; 0 characters outside the sheet; 0 double releases in 1,000 runs with kills. |
| L46b | Web errands: long forms | M | L46a | Pages found on the way, a frame of another company, the puzzle as the owner's last step, account and code steps in the live view, recovery; journey S12; days B and D of 06, section 4.16. | S12: 2 waits, 1 signature, 1 puzzle. Day D: 1 before bed, 0 later, 1 submission. 0 inputs to a challenge. |
| L82a | The vault: the release, the card, a page, the log | L | L81a, L17, L18a, L06 | The tool `vault`; `vault.release` with the helper's own checks of choice, place, bot and origin; the approval card with a button that names the act and a line that names what "Always" covers; a job's `items[]`; the use log; the notice after a burst (R-316 to R-318, R-321). | Every way round "Ask me" in ST-207 gets no value, and nothing the host holds opens such an item; "Always" taken back in the middle of a run asks at the next use; 40 look-alike sites get nothing. |
| L89e | Tasks: accounts and codes | S | L89d, L18a, L82a | The accounts, codes and items of a plan as references; every "Ask me" card of a run raised together before a site is opened; "Always at [site]" as the item's own choice; a code only at its company's site; the named account and no other; two accounts of a site in turn (R-377). | 1,000 runs: 0 releases of an "Ask me" item without that run's approval; canary values in no file, row, capture or request. |
| L89f | Tasks: learned steps | M | L89d | Steps for a site as typed data that code interprets, a check after each; one repair by the model, proved by code on the live page before it replaces the old; notes for a site; the shape of the last good runs and the way back when the bot's own change made it worse; a question after three picks (R-381, R-382). | The second run at most half the model requests of the first, the third 0; 0 replacements without proof; a planted worsening is put back at the next run. |
| L82b | The vault: a service, a command, a person, a file; scrubbing | M | L82a, L18b, L07, L20a, L50a | The other places a value may go, each filled by code at the last moment; `vault.scrub` for what a run reads after a use; pictures and files that hold a value (R-318, R-319). | A value used in each way is on the wire to its place and in no model request, store or picture; a page that shows it back in six spellings reaches no model. |
| L83 | Paying with a card | M | L82a, L46b, L17 | The checkout gate of R-324: the final page read by code, a reservation against the card's limits, one press, the receipt, an unclear result looked up and never repeated; the three choices for a card with optional limits. Replaces L43c. | One press across a kill at every step; nothing pressed on a changed or unreadable sum; "Always" pays only what the owner asked for, inside the limits; ST-98 still holds for everything else. |

### Phase 5: phone polish and extension

| Lane | Name | Size | Needs | Delivers | Gate (summary) |
|---|---|---|---|---|---|
| L25a | Phone app, full: inbox and editors | M | L09b, L12, L13a, L19a | Full inbox, memory review, rules and grants editor, voice editor with edit history, usage, audit search. | UI tests per screen; an accessibility pass. |
| L25b | Phone app, full: work views | M | L14, L17, L19b, L24, L25a | Tracker views, automation editor, task board. | UI tests per screen; an accessibility pass; an edit carries the row's revision and a stale one is refused. |
| L26 | Voice | M | L25a, L35a | Push-to-talk with on-device transcription and spoken replies; later a hands-free mode. | A spoken request reaches the same run path as a typed one; audio never leaves the device except as text in a model request. |
| L35b | Mac app: what a Mac does better | M | L25b, L35a | Menu-bar item with what needs the owner, a quick question by global shortcut, the Services entry, several windows, the keyboard map with its help sheet, drag and drop, open at login. | UI tests for each surface; the shortcut works with no permission granted; every action by keyboard; zero accessibility audit issues; idle figures unchanged. |
| L28b | Plug-ins | M | L27b, L28a | Plug-in folders, imports, the itemised trust screen, digest pinning, catalogue files the owner adds by hand. Plug-in hooks are listed as unsupported and never run. Executable plug-in parts stay off until L31 turns them on. | An unpinned remote source is refused; a hook in a plug-in is shown and never run; an executable part answers `unsupported` before L31. |
| L25c | Phone app, full: optional surfaces | S | L24, L25a | Widgets, share extension, Live Activities, quick capture. Built only if the owner asks; otherwise the row becomes `dropped`. | The background and push matrix on a real device; shared app data holds only what the owner turned on. |
| L51b | Documents: Word templates, decks, forms, the returned signed file | M | L51a | A Word file from the owner's own Word template through L45's fill, with every other part kept by bytes; decks and forms through L45; a file the owner returned signed, compared with what was sent. | No part changed outside the marks; a changed clause in a returned file is shown; nothing is said about the mark and nothing is sent. |
| L84a | The vault: camera, pictures and files, share sheet, import | M | L80b, L81a, L25a | A card or a paper scanned in the app; a picture or a file in chat read by the helper first and sealed when it holds a secret; the share extension; the export of another password manager read in memory and deleted. | A picture of a specimen card sent in chat is in no blob, description, index or model request; 300 imported rows leave no value in any store of the app and no file. |
| L84b | The vault: "Keep" for a received secret, a bot that may read, dates | M | L84a, L82b, L20a, L52a | One tap keeps a secret somebody else sent; "Let bots see the password" for one item, a local model first; a card past its date said where it matters. | With reading on for a local model no provider request ever holds the text, on every path of R-262. |
| L89g | Tasks: show me once | S | L89f, L54 | A take with the signed flag `record`: the owner's steps in one tab kept as a list with no frame, no secret field, no other tab; turned into a task by code and deleted (R-385). | Canaries typed into password, code and card fields and another tab are in nothing kept; 0 frames written; one task shown and run by the owner. |
| L90c | Screens that bots compose: the free page | M | L90b, E23 | A page a bot wrote, in one closed frame with the app's line above it: no network, nowhere to go, nothing kept, none of the device, one bridge of four calls, held still under every sheet (R-421 to R-425). Built only on a yes of E23; otherwise the row becomes `dropped`. | ST-270 to ST-275 on real devices of every supported system; OJ49. |
| L43b | Money: orders | L | L43a, L41a, L42c | The money sheet and its layout; the gate in place of the hard block; real orders from the owner's exact instruction or from one version of a system after 14 days on its paper book; one currency and one limit over what is lost, held and pending; one order once; fills, the daily comparison, Stop (R-169). A provider spike, a second audit and the owner's go come first. | No request to the service without a sheet; one order for each intent in 100 kills; the limit on loss is never exceeded in any step of any test; day C: 2 asks and the work finished. |
| L60a | The bot's Mac: the machine | M | E11, L03, L06, L08, L16 | `xinu-vm`, our own program on Apple's Virtualization framework: the owner creates one macOS guest at the Mac; checks of count, licence, memory and disk; start for a lease or the owner, stop when idle; the link that ends at the proxy; copies, going back and reset. | A guest is made in at most 45 minutes and starts 10 times in 10 within 30 seconds while the host is locked; 0 routes but the proxy from inside; 0 processes an idle hour later; a start under memory pressure answers `host_busy` and starts nothing. |

### Phase 6: reach

| Lane | Name | Size | Needs | Delivers | Gate (summary) |
|---|---|---|---|---|---|
| L29 | Desktop control | L | E4, L06, L08 | `desktop.*` in the helper behind `DesktopDriver`, the `computer` tool with references first, adapters for each vendor's computer-use tool, the agent cursor, takeover detection, stop, the full readable window in every card and digest (R-105). | At least 8 of 10 on the fixed task set from E4, with no false success and no diverted input; owner input pauses the agent within 200 ms; a stale target stops the action; a window that changed between card and click stops it, and one that code cannot read leaves the click to the owner. |
| L30 | Nodes | M | L29 | The helper on a second Mac dialling in on `WS /node`, node pairing and revocation, per-node namespaces and the screen grant. | A revoked node is refused; a run names the machine in every approval. |
| L60b | The bot's Mac: its screen and hands | M | L60a, L29, L30, L54 | The helper inside the guest as a node of the role `vm`; the source `mac` of the view with picture and input; the guest as a machine for the `computer` tool; files in and out through one folder. | The view suite passes on the source `mac`; first picture within 30 seconds of a tap on a Mac that was off; L29's task set in the guest with the host locked, at least 8 of 10; a program that owns the guest finds 0 keys and 0 routes. |
| L33 | Hardening and release | M | every lane that is not `dropped` or waiting on demand | The restore drill repeated on a clean account now that every lane exists, both release workflows hardened, the update check and update flow for Xinu Host and the Mac chat app, the kill-switch drill, the seven-day soak with the metrics table. | Restore on a clean account reproduces state with deletions applied; an older, unsigned or altered update is refused; the soak meets every budget in the architecture, section 13. |
| L43c | Money: purchases | L | L43b, L17, L46b | Replaced by L83 (R-325): a purchase runs through the checkout gate with a card of the vault, in Phase 4. Kept as a row so that its id is never used again. | No press above a maximum, with an unreadable total, or at another merchant; one press across a kill. |
| L70c | Hosted installation: the release lane's part | S | L70b, L33 | L33's snapshot before `ready`, the way back after a change of the store, the journal after a power cut. | A build is placed for each installation while the other runs on; an unprepared or unsigned build is refused; a failed one stays down alone; `place --back` returns it with its store as the snapshot had it. |
| L31 | The container for untrusted code (on demand) | M | L07, L16 | The Linux container, the only place untrusted code runs, opened only when a real task has failed without it. It has no screen; the bot's Mac is L60. Turns on the executable plug-in parts of L28b in the container. | Container code cannot reach host services or the network except through the proxy; a missing guest is reported, never replaced by the host; an executable plug-in part runs in the container and nowhere else. |
| L32 | Runtime lane (on demand) | M | E2, L05, L28a | The ACP client, Xinu's MCP server for children, session caps and idle stop, the provider switch summary. | Every tool call from a vendor runtime passes through the policy engine; at most two live sessions. |

### Lanes that follow from R-153 to R-169

L41, L42 and L43 have briefs and rows in the phase tables above. One more is named and gets a brief, a row and an
audit of the brief before it opens:

| Lane | Phase | Size | Needs | Delivers |
|---|---|---|---|---|
| L44, the owner's X account | 5 | M | L13b, L16, L36a, L42c | Posts and replies through the outbound path as sends to the public; follows under a term |

**The order after the walk of the owner's journeys (R-341).** L27 was in Phase 5 and L41b in Phase 5 behind L25a and
L35b; neither needs anything built after Phase 3. L27 is now in Phase 3 after L19a, and L41b in Phase 4 on L41a, L09b
and L35a. Three lanes are new: L85 (a is measured in Phase 0 on the host, b is built in Phase 2 and holds the Phase 2
gate), L87 (Phase 2) and L86 (Phase 3, before the gate "Daily"). What the seven lanes in work take in now is R-343 and
`CHANGES.md`, entry 181. The way to the host is built into the apps and the host, as the owner chose: spike E22 measured
it, R-350 to R-362 are the rules, and L88 builds it in Phase 1, before L09b. What L02, L08 and L09a take now for it is
`CHANGES.md`, entry 191.

**Screens that bots compose (R-427).** The plan drew what a bot shows in one place, L41b in Phase 4. Lane L90 is
new: L90a, the kit, in Phase 2 after L07, L09b and L35a, so that the first version the owner uses already answers
with cards and pages the apps draw; L90b, kept and live views, in Phase 3 and part of the gate "Daily". L41b loses
its own drawing, falls to size S and moves from Phase 4 to Phase 3 behind L41a and L90b. The free page, L90c, is in
Phase 5 and waits for spike E23 in Phase 4; nothing depends on it. The kit adds no tool, and the prefix stays
inside R-072. What L05, L07, L09a, L11 and the lane of the new look hold in place now is `CHANGES.md`, entry 300.

**Tasks the owner teaches (R-387).** Lane L89 is new, in seven slices from Phase 2 to Phase 5. L27 is cut in two:
L27a, the loader, needs only L07 and L11 and is built in Phase 2, so that teaching in chat works as soon as a bot
remembers; L27b keeps the rest in Phase 3. L16 moves from Phase 3 to Phase 2: it needs only L07, and a taught task
is of little use without search and fetch. No lane of Phase 1 grows by more than R-388 says, and what eight lanes
take in now is `CHANGES.md`, entry 224. L89d is built without the answer to question 56 of
`01-product.md`, section 7; until then a site whose terms forbid automated use is by hand (R-387).

**What the bots do unasked (R-458).** Reminders were in Phase 3, after the first version the owner uses with real
data. L16 and L19a need nothing built after Phase 2, so both are built there, after L42c, and L91a follows L19a
and is part of the Phase 2 gate. L91b and L91c are in Phase 3 and part of the gate "Daily". What L05, L07, L09a,
L11, L12, L16, L19a and L09b hold in place for them is `CHANGES.md`, entry 318.

Order: L42a to L42c open as soon as the lanes of Phase 1 are merged, since every later lane is judged through them.
Then L19a with reminders and free jobs, then L41 with its stock research example on paper, then L42d with the first
sends. L43a follows, so that a report can show the real account. L43b opens only after a system has run on paper for
14 days. L44 and L43c come last. Which tools and permissions of the Mac full access turns on is planned apart, with
rules from R-190 and lanes from L50. L46, the errands, is another design's lane; it needs L42c, and days B and D are
its gates.

### Who owns what

One lane owns each shared piece. The others use it through its interface and do not add a second copy.

| Piece | Owner | Others |
|---|---|---|
| Redaction of secrets before anything is stored or logged | L01 (library and tests) | L04 outbound requests, L05 tool results, L06 audit entries |
| Secure entry of provider and connector secrets | L08 (Mac form, Keychain), L09b (phone form) | L02 carries the value to the helper; it never enters chat or the database |
| Audit log | L06 (table, chain) | L02 (`GET /audit`), L09b (head check), L25a (search) |
| Pause, Stop, restart limit | L03 (dispatch barrier), L08 (supervisor, local Stop, five starts in ten minutes then stay down) | L09b (controls), L19a (unattended rules), L33 (drill) |
| Push sender and notification extension | L09b | L19a (quiet hours, daily cap); L35a shows local notices on the Mac |
| When anything unasked speaks: quiet hours, the daily cap, bundles, the counts that learn | L91a (`Attention.offer`; L19a builds its first form) | Every lane offers its cards to it and none decides a channel |
| Finds, their finders and what closes them | L91b | L20b, L21, L23, L24 and L12 give their sources; a later lane adds a finder by registering one |
| Today: its data and the three looks | L91a | L25a and L35a draw the screen; L21 and L24 keep their parts of the morning card |
| A view: its schema, the check, the kit that draws it, taps, kept views and their versions | L90 | L07 owns `send_card` and its registry of kinds; L09a the card frame and the sheet; L11 the bot's look; L19a, L21, L24, L91a, L89d and L41b each register the source of their own rows; L25c ships the widget target and L35b the window; L41b owns a system's steps behind a form |
| Reminders a device holds | L91a | L19a gives the firings and their ids; L09a's seam for notices schedules them |
| System jobs before the scheduler exists | L03 (`registerSystemJob`) | L12, L13a and L34 register jobs; L19a adopts the registry |
| `SignedAuthority` | `07-contracts.md` (type), L06 (issue, check in the daemon), L08 (check in the helper) | L18a, L18b and L23 use it |
| Workspace clean-up | L07 | none |
| Run archive | L03 | none |
| Admission control, storage quotas | L03 | L08 reports load and disk; L09b runs the host-absent timer; L10 keeps the baseline |
| Shared connector modules | L20a | L20b, L21, L22, L23 |
| Connections registry, `oauth`, the connect flow, the Connections screen, set-up guides | L36a | L20a, L21, L22, L23, L28a, L36b and L37a register a descriptor and add no screen of their own |
| Reading and editing files of documents; the change manifest | L45 | L36c reads cloud files; the earlier version of a file that is written over is kept once, by L42 rule 7; the apps design calls `Formats` |
| The errand record, its card, releases and outcome | L46 | L42c signs a term that names the record by digest; L17 reads forms and classes controls; L24 holds the owner's answers; L43 takes over where money is due |
| Finding a file, and the pick | L47 | Sources come from L12, L20a, L23, L36c and the Mac app; L46 and L13a take a file only through a pick |
| Attachments, the model copy and the note of a picture | L48 | L09a owns the outbox; L05 projects a picture into one request; L04 says which model sees |
| Drafts and their cards | L13a | L13b adds prepare and the states that follow it |
| The outbound path: prepare, the dispatcher that calls `Connector.send`, receipts | L13b | L20b, L22 and L23 supply `send` and `readBack` only |
| `contacts_sent`, the first-contact test, the same-text count | L06 | Written by L13b's dispatcher |
| Floors of one lane's operations | L06 (`registerFloor`, step 4) | L13b, L21, L23 and L37a register theirs; "Registered floors" in section 6 of `07-contracts.md` has the list |
| Mandates, full access, kinds of recipient, the free list, replies inside their thread, the list "Done for you" | L42 | L19a, L41 and L46 bind their work to a mandate; every tool lane states reach, whether an effect can be taken back, and who can see a store; connector lanes import the Sent folder and work out the audience of a reply; L25a builds the full screen |
| Real money: the gate, the money sheet, orders, purchases | L43 | L41a hands over a system's orders and counts its paper days; L46b fills the form of a purchase; no other lane moves money |
| Systems: their folders, versions, packages, requests, paper book, pages | L41 | L19a owns every step's life as a job; L16's dialer carries the daemon's requests; L24 takes their rows; L43b takes their orders; L12 calls its `PurgePlace`; L34 backs up `keep/` |
| Tasks: `task.json`, the route for the owner's sentences, the plan of a run and its rule block, the site list, learned steps, the comparison's rows | L89 | L27a owns the skill folder and its loading; L12 hands over the sentences; L05 places the block; L17 owns the browser, its classifier and its line; L82a makes every release; L19a owns every firing; L41a owns the tool; section 27 of the rulings owns how a card is drawn |
| The screen "Set up" and `GET /setup` | L09b | L35a shows it on the Mac; L34 (backup), L36a (accounts) and L13a (voices) fill their rows; L20a runs journey S11 |
| Sessions, the digest that opens one, compaction | L05 | L12 writes the digest; L04 supplies the cache times and prices |
| The morning card | L19a (the 07:30 brief as one card) | L20b gathers mail at 07:25 in each space; L21 and L24 add their sections |
| Holds of an automation | L19a | L34 sets `restore`, L36a `account:<id>`; each lane ends only the cause it set |
| Intent, second check at dispatch, undo | L03 | L06 answers the check; L13b names the intent of each send; both apps show the seconds |
| Phone surfaces needed before Phase 5 | The lane that needs one, on L09a's card framework | Account consent L36a, digest card L20b, compose hand-off on phone and Mac L23, grant renewal L06, purge card and memory sheet L12, import sheet L15, prices beside the spending limits L09b, re-pair after a restore L34 |
| The shared Swift packages, the platform seams and their iOS side, the registry, the owner-state client | L09a | L35a builds the macOS side; every app lane registers once for both platforms |
| The parity test, its exceptions table, the seam lint | L35a | Every lane that adds a card, part, screen or command |
| Owner state: `owner_state`, `/state`, `state.changed`, presence | L01 (table), L02 (routes, frames) | L09a (client), L25a (roster order), L35a (two-client tests) |
| Enrolling a further device | L02 (route), L08 (helper check, the offer window of Xinu Host) | L35a (offer and scan screen) |
| Test vectors for signed bodies | L01 (`proto/vectors/signing-v1.json`) | L06, L08 and L09a run them; a new signed body adds its case there |
| Executable plug-in parts | L31 (turns them on, with the test) | L28b keeps them off until then |
| Voice samplers | L20a (mail), L22 (Slack), L23 (texts) | L13a owns the resolver, the list of 30 people and the count of exemplars |
| Tasks | L14 | L07 has no task code |
| Wiki pages | L38 | L12 owns facts, recall, forget and purge, and calls the wiki's `PurgePlace`; L20a owns reading mail |
| Importers | L15 (the earlier assistant, exported bot folders, another product's bot template), L11 (recipes), L28b (extensions) | Imports are data. Imported code never runs outside the container tier |
| The view of a bot's computer: `ComputerSource`, the control gate, the screen "Computer", the view suite | L54 | L17 registers the browser and runs the suite on real Chrome. L29 and L30 register a Mac's screen when they open. None builds a view of its own |
| What full access turns on: the manifest, the "Permissions" rows | L53 | L42b signs its digest and asks `covers` at every use. Every lane that adds a tool operation or a helper namespace adds its row and its probe |
| File formats: packages, tables, pages, forms, the copy before an edit and its undo | L45 | L50 adds checked jobs, drawing, recognising and rebuilding. L51 adds composition and the versions of a document. Neither reads or writes a format itself |
| A login on its way: the stage, the signed fill, its binding to the site, the count a day | L18a, L18b (helper and daemon) | L52 builds the sheet and the cards. The vault (L80 to L84) keeps the login and the owner's choice for it; the broker has no store |
| The hard blocks `hard.sign` and `hard.password_change` | L17 (classifier) | L29 (its classifier), L50, L51 and L52 add cases |
| Egress proxy | L16 | L17, L28a, L31 and L32 route through it |
| A bot's own computer: which machine it is, its life, where its picture comes from and where input goes | L17 for the browser, L60 for the bot's Mac | L54 owns the view and the rules of taking over, L29 the desktop operations. L60 also routes through the egress proxy |
| Virtual machines on the host | L60 (`xinu-vm`) | No other lane starts a guest, and no lane ships a virtual machine tool. L31 has the container alone |
| Backup, restore, revocation ledger, loss checklist | L34 | L12 supplies purges and forgets, L02 device revocations; L33 repeats the drill, and Xinu Host prints the list |
| Generated inventory | L01 | Every lane that changes the schema regenerates it |
| Release workflows | L08 first notarised Mac build, L09b first phone build | L33 hardens both and adds the in-app update check |
| The registry, the operator's command, the warden, the notice | L70 | L08 starts a hosted helper on its record and keeps the hosted profile; L02 ends TLS and asks the list before the notice; L09 keeps one pairing and carries the copy; L34 names the source of a restore and writes to the relay; L33 gives each installation its own release; L71 proves the separation |
| The way from the apps to the host: `XinuLink`, `xinu-link`, link keys, relays, the page "Connection", `relay/` | L88 | L02 owns `Listener` and `devices.link_pub`; L08 starts the program; L09a dials through `Transport` and shows the states; L30, L54 and L70a use it as it is |
| The host's readiness, the battery steps, the planned restart and its guide | L85 | L08 supplies `system.*` and Health; L03 the pause with a time; L09b the quiet notice; L70a the same event for a hosted daemon |
| The update from elsewhere, the way back, the protocol range | L86 | L33 keeps the drills and runs L86's tests again; L02 and L09a carry the range in the greeting; L70b and L70c call its steps for a hosted copy |
| Legs of long work, the checkpoint, "not yet" and the list "Wishes" | L87 | L03 holds `step_limit` and `leg`; L05 the kind on `unsupported`; L14 the children; every tool lane fills its own table of kinds |

The owner's tab (a browser extension with native messaging) has no lane. It is "Later" in `01-product.md`. L37b
(Telegram as the whole account) has a brief and no row: it is "Later" too, and is built only if the owner asks and signs
(R-100). Native Mail drafts, Shortcuts and location are not in the launch list of helper operations.

## 7. Order and parallel work

An arrow means "must be `done` before". Only the needs inside a phase are drawn; the tables in section 6 are complete.

```
Phase 0   L00 -> E1, E3, E5, E6, E7
Phase 1   L01 -> L02 -> L08 (E6) ------------------\
             |      \-> L09a (E7) -> L88a (L08) -----+-> L09b -> L10     L88a -> L88b, beside L09b
             |-> L03 -> L06 (L09b also needs L03) --/           ^
             |     \------------\                               |
             \-> L04 (E1) -> L05 (L03 too) -> L07 (L06 too) ----/
Phase 2   L35a (L08, L09b)      beside the bots lanes
          L16 (L07) and L27a (L07, L11) early; L27a, L12 -> L89a (L09b, L35a too) -> L89b (L14, L87 too)
          L53 (L06, L08, L09b) before L42b
          L11 -> L12 -> L13a -\
                  |-> L34 --+-> L20a (E5) -> L15    L34's gate holds a full restore before any real data
                  \-> L14   |
          L11, L35a -> L36a-/
          L42c, L16 -> L19a -> L91a (L09b, L12 and L35a too)      reminders, before the first real account
          L07, L09b, L35a -> L90a                                 the kit, before the cards of L89 and L91 are drawn
          after these, when no lane above is ready: L71's harness (L02, L03); E13 (E14 too) -> L70a -> L70b (L09b, L34 too)
Phase 3   L13b first: L20b, L22 and L23 need it
          L19b -> L20b
            |-> L21 -> L23
            |      \-> L24 -> L91b (L91a, L13b, L20b and L23 too); L24 -> L91c (L48b, L91a)
            \-> L22
          L28a -> L36b
          L19a -> L27b (L27a, L12 too)
          L19a, L41a -> L89c (L89b too)
          L24 -> L90b (L90a, L19a too) -> L41b (L41a too)
          L20a -> L37a (L13b, L16 and L19b too)
          L21 -> L38a (L12, L19a and L20a too) -> L38b (L16 too)
          L24 -> L45 (its own design) -> L50a (E10) -> L50b
          E16, L54 and L17 come here, before L22 to L24, if the E5 condition holds
          Milestone "Daily"
Phase 4   E16 -> L54 -> L17 (E3) -> L18a -> L52a (E12) -> L18b -> L52b
                    L51a (L45b, L50a)
          L17 -> L89d (L89b, L16 too) -> L89f;  L89d, L18a, L82a -> L89e
          E11 on the host, at any time in this phase; L60a waits for it
          E23 (L90a) on a real iPhone and Mac, at any time in this phase; L90c waits for it
Phase 5   L25a -> L25b
             |-> L26
             \-> L35b (after L25b)
                    L27b -> L28b
          L89f, L54 -> L89g

          L25c last (optional)
          L51b (L51a)
          L60a (E11)
          L90c (L90b, E23)
          Milestone "Extended"
Phase 6   E4 -> L29 -> L30 -> L33 (every lane that is built) -> L70c
          L30 -> L60b (L60a and L54 too)
          on demand: L31, the container; E2 -> L32
```

At most three lanes or slices are open at once, so audits keep pace and merge conflicts stay small. When more than three
could start, take them in the order of the rows in `PROGRESS.md`.

## 8. Risks to the plan

| Risk | Early sign | Response |
|---|---|---|
| The host is too loaded by its other workloads for a responsive assistant | E3 and E6 show latency spikes under load | Admission control (L03) holds back heavy bot work at busy times; if not enough, move `xinud` to another always-on Mac. The design does not depend on which Mac. |
| No library edits a workbook without loss, and the literal patch fails too | E20 reports unexplained bytes or wrong stored values for both | L45b ships reads, new files and corrections as a copy; edits of existing workbooks wait |
| A program saves over a file the bot edited in place | `publish.crossed` fails, or the owner reports a lost change | "Always a copy" becomes the default for that folder; the version L07 kept is the way back |
| Sites show a form's pages only after answers, so long forms ask once a page the first time | The first real errands take more than 2 waits | The owner's signed pairings shorten every later form; nothing is typed on a guess |
| The sandboxed Mac app cannot search chosen folders | E21 says no | L47b waits for a node's helper (L30); nothing in Phase 3 depends on it |
| An account the owner depends on cannot be reached by API or IMAP | E5 reports a critical account as not reachable | The E5 condition: L17 moves into Phase 3 ahead of L22 to L24, and the Phase 3 gate lists the triggers the browser cannot replace. "Daily" covers only accounts reachable by API until then. |
| Phone distribution depends on the owner's Apple developer account: a lapsed membership or a revoked certificate stops new builds, and every build expires | E7 cannot complete one of the two routes; the expiry card appears | Rehearse both routes in E7. Personal use rests on the registered-device build, which lasts a year. The daemon warns 14 days before expiry and the phone's own notification covers a host that is down (R-090). |
| macOS blocks an operation while locked | A "no" in E6's capability table | The tool answers `host_locked` from the table; the operation waits for an unlocked session, or for a node after L30. |
| Neither start-up arrangement passes E6 | E6 | Features that need the helper stay off and the designer rules before L08 opens. |
| Real mail is connected before the system can be restored | L34's full restore fails, or the owner's own drill is put off | L20a does not open until L34 is `done`. The first real account needs a set that passed the light test and a retyped part of the recovery key; from day 8 on a further one needs the owner's full drill (R-118). |
| Channels come before the browser, so pages that need one stay out of reach until Phase 4 | Phase 3 questions end with every rung failed | The bot returns what it has with a list of what failed. L17 can be moved only through the E5 condition or a change request. |
| Kept logins are not wanted after all | The owner unticks "Keep it" each time, or sets items to "Never" | Sign-in by hand in the view stays, with "Fill from Passwords" for one use; nothing else depends on a kept login. |
| A file job cannot be proven right by a library | E10 finds no pair of readers, or a planted fault that passes | That kind has no row; the answer is the hand-off to the owner, and the card says why (R-190). |
| Apple changes what Passwords offers to another app | E12, repeated on each major system version | "Fill from Passwords" needs only the picker into our own fields; the transfer is optional (R-194). |
| The view on real Chrome misses its targets | E16 | The lower rate first, still pictures on a slow line; hardware encoding only if the picture is then not usable (R-198). |
| A vendor changes subscription terms | The reading of the terms before E2, and again before L32 | L32 is built only on demand and nothing else depends on it. |
| The host has too little free memory for the bot's Mac beside its other work | E11's memory figures; `host_busy` in health | A guest starts only at normal pressure and is never forced. A smaller guest, a calmer hour, or a second Mac given to the bot. The browser stays the bot's computer meanwhile. |
| A guest cannot be linked to the proxy alone, or its picture needs a prompt that comes back | E11 fails on the link or on the picture | L60 is `blocked` and nothing weaker takes its place. A second Mac as a node is the way (R-226). |
| The style gate cannot be met by a cheap model | The owner's 30-draft review at the Phase 2 gate | Pin a stronger writing model for outward text only. |
| A day of use costs more than the owner accepts | The scripted normal day nears 3.25 dollars, or the usage screen's date for a limit moves forward | The gates on the day and on the trace with gaps; shorter digests; the cheaper background model for more jobs. Starter bots talk with the middle model, and the strongest only writes messages to other people. A stronger talking model is the owner's own switch, for one thread or one bot, with its cost shown. |
| The owner gives up in the first evening | Journey S11 passes its taps or minutes | The first answer comes before any account; the last three rows of "Set up" can wait. |
| Scope creep from the reference product's feature list | Lanes growing past their size | The feature matrix in `01-product.md` is the limit; anything marked Later or Skip waits. |
| Builder context loss mid-lane | A cold session | `PROGRESS.md`, small lanes and slices; see 1.3. |
| Freedom inside a balance changes parts that Phase 1 built | A slice of L42 breaks a gate of an earlier lane | L42 opens only after L01 to L06 are merged, brings one forward migration, and each slice must leave every earlier gate green. The names it adds wait in `07-contracts.md`, section 13, so `pnpm codegen:check` stays clean meanwhile. |
| Under full access a fooled model acts inside the owner's own things | The owner uses Undo on acts they did not want; a case of ST-99 fails on a new model | One tap sets a bot or a thing back to `ask`. The injection corpus runs on every model before it may run unattended. Accepted risk 23 says what remains. |
| No provider allows what a money sheet needs: a key limited to trading, a test environment, an order id the client sets | The spike before L43b | Systems stay on paper, which needs no provider. Nothing else depends on real money. |
| The host has no room for a hosted installation | The measurement of R-246 does not admit one beside the owner's reserve, or E13 gives a no that cannot be solved | `add` refuses. The hosted limits are made smaller, down to chat without a browser; under that nobody is hosted on this host, and the notice's sentence about a Mac of their own becomes the advice |
| A hosted person's bot costs the owner's own bot its speed, or the operator trouble | Row 13 of L71's gate fails, the warden stops the account often, or a site blocks the host's address | Lower the hosted limits or stop that installation. Leaving is the person's own act: their copy and key open on any Mac (R-252) |
