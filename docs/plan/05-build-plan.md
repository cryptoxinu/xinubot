# Build plan

Status: version 4 (2026-12-23). What gets built, in what order, by whom, and how each piece is judged done. Numbers of
the form R-nnn are rules in `08-rulings.md`. Where this file disagrees with one, the rule wins.

## 1. How the build runs

### 1.1 Roles

| Role | Who | Does | Writes to |
|---|---|---|---|
| Builder | Claude Opus 5.6 | Builds one lane or slice at a time from its brief, tests first, on a branch. | Its branch, its own row in the live tracker (1.3), new entries in `CHANGES.md` |
| Auditor | GPT-6.3 Astra | Reviews the diff of each lane or slice against its brief, the rulings and the security requirements. Runs the gate itself. | Its own findings file, `docs/build/audits/<id>.md`, and nothing else |
| Designer | Claude Fable 5.2 | Owns this plan. Rules on change requests. Records phase gates. Re-plans at phase ends. | The plan documents, the briefs, the rulings in `CHANGES.md`, the phase gate table |
| Owner | the one user | Approves pushes and phase gates, supplies accounts and keys, does the checks only a person can do. | Nothing has to be written by hand |

Eight lanes (L09, L13, L18, L19, L20, L25, L28, L38) are built in slices, such as L09a and L09b. A slice is treated as a lane
everywhere in this section: it has its own row, branch, gate, audit and merge. All slices of a lane share one brief,
whose "Slices" heading says which rules, files and tests belong to each. A lane number without a letter means all of
its slices. L45 to L49 are sliced in the same way.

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
| 0 | Scaffold and spikes | L00, then E1, E3, E5, E6, E7 | Nothing yet. Five experiments have fixed the open choices. |
| 1 | Core | L01 to L08, L09a, L09b, L10 | Chat with a bot from the phone and the terminal on any API model, with files, a sandboxed shell, approvals, cost and crash recovery. Trial data only: no real account is connected in this phase. |
| 2 | Bots that remember and sound right | L35a, L11, L12, L13a, L14, L34, L36a, L20a, L15, L48a, L48b, L49a | The Mac app beside the phone app. Several bots in Work and Personal with memory and voices, set up in one evening from one screen. One real mail account is read, and drafts for it come out in the right voice for the owner to review. Nothing is sent yet. The build has proven a full restore on a clean account before any real data, and the owner's own backup set has passed a light test before the first real account is connected (R-118). |
| 3 | Channels and schedule | L16, L13b, L19a, L19b, L20b, L21, L22, L23, L24, L28a, L36b, L37a, L38a, L38b, L45a to L45d, L46a, L47a, L47b, L49b | Sending mail, calendar, contacts, Slack, Telegram, texting, a directory of outside services, trackers, search and fetch, scheduled and watched jobs, a wiki the bots keep, workbooks and documents read and edited with nothing lost, the owner's reusable answers, finding a file on the host, on the owner's Mac and in connected services. **Milestone "Daily"**: the owner can use Xinu Bot in place of the reference product for accounts reachable by API. |
| 4 | Browser and sign-in | L17, L18a, L18b, L46b, L49c | A real browser with tab limits and challenge hand-off, owner-assisted sign-in, then stored-credential fill. The full web ladder of journey S6. Web errands: a form filled from the owner's answers, shown, sent once, with a puzzle handed to the owner's thumb (journey S12). |
| 5 | Phone polish and extension | L25a, L25b, L26, L35b, L27, L28b, L25c | The full phone app, voice, skills the bots improve, the bot designer and plug-ins. **Milestone "Extended"**. |
| 6 | Reach | E4, L29, L30, L33; on demand L31, E2, L32 | Desktop control on a second Mac paired as a node, hardening, the soak. The container tier, the macOS guest and the vendor runtimes are each opened only when a real task has failed without them (R-126). |

**The E5 condition.** If spike E5 shows that an account the owner depends on cannot be reached by API or IMAP, lane L17
moves into Phase 3 ahead of L22 to L24, and the Phase 3 gate lists which triggers the browser cannot replace. The
designer records the move in `PROGRESS.md` when the Phase 0 gate is signed.

Each phase ends with a gate in `06-verification.md`, section 6, that the owner signs off. The gate also proves that the
phase's lanes work together (R-004). The Phase 1 gate runs L10's composition suite, and its phone journey uses a fixture
effect. Journey S10 in full runs at the Phase 3 gate.

**The owner's draft review.** At the Phase 2 gate the owner reviews 30 drafts once, on the phone: five for each of six
audiences, with pasted samples where the channel is not connected yet. At the Phase 3 gate the review is held once more,
with exemplars that then come from texts, and from Slack or pasted samples (R-146). No count from later use replaces or
repeats it (R-119).

**On demand.** L31 (container tier and macOS guest) and E2 with L32 (vendor runtimes) stay `todo` until the owner names
a real task that failed without them. The designer records the task in the row and opens it. At the Phase 6 gate a row
still without such a task becomes `dropped`, and the soak does not wait for it.

**Both suites.** Google and Microsoft 365 are both built in L36a, L20a, L20b and L21, so that an account at either can
be connected. Slack (L22) is built and gated without a real workspace; one is connected when it is there (R-146).

## 5. Phase 0 and the spikes

L00 is built first, so the secret scan, the leak check and the pre-push hook exist before any spike code can reach the
public repository. Then five spikes gate Phase 0: E1, E3, E5, E6 and E7. E4 and E2 are not part of that gate. E4 runs in
Phase 6 before L29, and E2 only if L32 is opened.

Spikes are throwaway code under `spikes/`, on a branch named `spike/Exx-short-name`. Each ends with a one-page result in
`docs/plan/spike-results/Exx.md` and, where it settles an open choice, an edit to `03-decisions.md` by the designer. A
result file is public. It holds pass or fail and aggregates only: no account, address, device, host name, screenshot or
message. Detailed evidence stays in the private research folder (R-092). Test suites that a later gate reuses (the E1
contract suite, the E7 reconnect test, the E4 task set) move into the lane that uses them. The rest of a spike's code is
deleted when its result is recorded.

| # | Question | Method | Pass, and what it decides |
|---|---|---|---|
| E1 | Which provider library sits behind `ModelClient`? | Write the contract suite. The baseline is streamed text, tool calls (parallel ones included) and streaming with interruption, plus usage accounting, error mapping and catalogue listing. Optional capabilities (`images`, `cache`, `native_search`, `reasoning`) are tested only where the route advertises them. Run both candidates against Anthropic, OpenAI, Google and one OpenAI-compatible endpoint, with real keys, under a 5 dollar cap. | One library passes every baseline case on all four and every optional case that is advertised; anything else is reported `unsupported`. Decides D06. Also records the cache behaviour per provider. |
| E3 | Does a visible Chrome work on a locked, lid-closed host? | On the real host: start Chrome with a fresh profile through the automation library over a pipe; load pages, take snapshots and screenshots, stream a tab to a phone browser, run for 24 hours with tabs opening and closing. Start it with a small test proxy as its only route, QUIC off and WebRTC limited to the proxy. Measure memory per tab and leaks. | Pages render and can be driven while the Mac is locked; memory returns to baseline after tabs close; a page cannot reach the network except through the proxy (R-063). Decides D14's transport, the tab caps and the browser memory limit. |
| E5 | Can the owner's accounts be connected? | The owner first names the accounts they cannot do without. **Real accounts, only to prove they can be reached:** with the owner, authorise one work and one personal account for mail, calendar and contacts with one consent each, and one Slack workspace, with read-only scopes (`EXAMINE` with an app password made for the test where only IMAP reaches the account); read, and confirm a way to learn of new mail and new Slack messages without a public endpoint (history polling or IMAP IDLE; Slack Socket Mode). No message body is written to disk. **Test accounts, for everything that writes:** submit a frozen message directly, attachments included, without a draft at the provider, and compare what arrives with what was frozen; each mail provider keeps a custom `Message-ID` and a custom header on a sent message; which redirect each provider accepts on iPhone and Mac; what an unticked scope returns, whether the answer names the scopes that are missing, and whether one can be added later; whether one Google registration serves several accounts, a work and a personal one among them; Slack accepts and returns message metadata with a user token. At the end the tokens are deleted and each authorisation is revoked at the provider (R-001). | Read and "new item" detection work for each real account, or it is listed as not reachable. Direct sending of a frozen message, missing scopes in the answer, one registration for several accounts and the two metadata checks each have a recorded yes or no per provider, from test accounts. No token or authorisation from the spike is left. The result states how many of the critical accounts are reachable by API or IMAP, and for how many the administrator allows sending. Decides D20's per-account method, D41's route for each provider, how often the Google set-up is done (R-118) and the E5 condition in section 4. |
| E6 | Does the packaging hold, and what does macOS allow? | Build a signed, notarised app containing the helper and the daemon, packaged both ways (runtime plus one script, and a single executable), in two start-up arrangements: S1, the helper starts the daemon over an inherited socket pair with privacy-grant responsibility disclaimed (D18); S2, two LaunchAgents over a named socket, with the single executable only, because a signature check on a general runtime proves nothing about the script it runs. Install on the host. Fill the Apple capability table in proportion: each helper operation with the host unlocked, locked, and after a reboot before login; a refused and a revoked grant once for each permission; the upgraded install once for each namespace. Five checks for the Mac chat app: whether a window can cover the Touch ID prompt, capture exclusion, the sandboxed Keychain, the closed container, the system hot key. Whether the system's own share service opens Messages on the Mac with recipient and text filled in, in the sandboxed app. | Judged apart for each arrangement. **Both:** starts at login, restarts on crash, permissions survive an update, no child inherits a grant, daemon idles at or under 150 MB. **S1:** no other process can reach the channel, and the disclaim call is shown to work. **S2:** the signature check, in both directions, rejects an unsigned caller, one signed with another identifier and one from another account. Every test in the table has an answer. If neither arrangement passes, features that need the helper stay off and the designer rules. Decides D02's packaging, D18, what answers `unsupported` or `host_locked` (R-066), and the button of the compose action on the Mac (R-108). The result says in one sentence for the owner what texting will be on this host: sent by the bot, opened in Messages by the owner, or read only. |
| E7 | Does the phone path hold, and how is the app delivered? | A minimal phone app: pair by QR, connect over the private network, send a message, drop the connection, resume by cursor, receive an encrypted push and decrypt it. Rehearse both distribution routes: a TestFlight upload from hosted CI, and a build signed for a registered device on the owner's Mac. Test on mobile data with the app suspended. | Zero lost or duplicated messages in 200 forced disconnects; the thread is right within two seconds of reconnecting; every delivered push decrypts, and its delay is recorded but not gated; a build from each route installs, pairs and syncs, and its expiry date can be read. Decides D22 and D23 details. |
| E4 (Phase 6, before L29) | Which desktop engine? | Ten fixed tasks in three apps on an unlocked Mac, each candidate behind the same `DesktopDriver` protocol. Score the criteria in D17. | A written score table and a pick. The pick completes at least 8 of the 10 tasks, with no false success and no diverted input. L29's gate uses the same set and the same mark. Decides D17. |
| E2 (Phase 6, on demand, before L32) | Is the runtime lane worth building? | The owner reads each vendor's current terms first. Then drive two vendor runtimes over ACP with their own tools off and only a stub MCP server. Measure memory per session, cold start, resume, and whether every tool call can be routed through the MCP server. | At or under 1.2 GB per session; resume works; no built-in tool can bypass the MCP server; the tool list can be read or fixed by configuration; the installed copy can be selected (R-068). Judged vendor by vendor. Decides whether lane L32 is built and for whom. |

## 6. Lanes

Size: S is about one builder session, M two or three, L four to six. "Needs" lists lanes, slices and spikes that must be
`done` first. Lanes with no dependency between them may run in parallel in separate worktrees, three at most (1.2). Rows
are in build order. For a slice, the brief is the file of its lane. Because each phase waits for the gate of the one
before (1.3), a lane may use anything built in an earlier phase, whether or not its row names it.

### Phase 0: scaffold

| Lane | Name | Size | Needs | Delivers | Gate (summary) |
|---|---|---|---|---|---|
| L00 | Scaffold and CI | S | none | Workspace layout, lint, typecheck, test runners, `ci.yml`, `mac.yml`, stubs of the other four workflows, secret scan, licence check, leak check, pre-push hook. | CI green on an empty change; a planted fake secret fails the scan in a scratch repository. |

### Phase 1: core

| Lane | Name | Size | Needs | Delivers | Gate (summary) |
|---|---|---|---|---|---|
| L01 | Protocol and store | M | L00 | The schema in `proto/` with generated TypeScript and Swift types; the generated `proto/INVENTORY.md`, which marks every column and file as `content` or `metadata` (R-042); the shared test vectors for signed bodies, `proto/vectors/signing-v1.json`, with the canonical JSON in TypeScript and Swift (R-016); the start and stop of the daemon and its module list (R-101); SQLite migrations for every table group in the architecture, section 4.2; event log append and read by cursor, with `transient` routes that store no input (R-110); blob store; the redaction library that every store and log write uses. | Property test: any interleaving of appends yields gap-free sequences; codegen and inventory checks fail on a stale file; both languages produce the canonical text, digest and signature check of every vector; planted secrets never reach a table or a log; a non-core module that throws or hangs is switched off by name while a question is still answered; a start with pending migrations opens the store once. |
| L02 | Gateway and CLI | M | L01 | HTTP and WebSocket server on loopback; QR pairing states and device keys; signed requests; idempotent mutations by `clientOpId` in one transaction; replay from a cursor and snapshots that name purged ids; the composer `rev`; pairing with both answers; `GET /audit`; an epoch change that makes a client drop its mirror and keep its outbox; the `xinu` CLI, which can deny, pause, stop and diagnose but never approve. | 1,000 random disconnects in a test client: no lost and no duplicated events; an unsigned or revoked device is refused, and a revoked one loses its live sockets within five seconds; text typed after a send is never cleared (R-112). |
| L03 | Run engine | L | L01 | Queue, leases with fencing, one active run per thread, waiting runs, budget reservations, usage ledger, cancellation, the action table and the effects path with outcome look-up, one send for one intent (R-102), the second check at dispatch (R-103), the lease on an action that the owner sends after its run ended or while it waits (R-013), the undo time (R-107), waiting on a draft, crash recovery; the dispatch barrier for pause; `registerSystemJob`; admission control and storage quotas; the run archive. | Kill the process at 100 random points in a scripted run with side effects: zero duplicated effects, zero lost accepted messages, every unknown outcome surfaced; a second action with the same intent or text is refused while the first is unresolved; no order of undo, dispatch and pause sends what was undone; a crashed reservation settles at the reserved amount; work is refused, not lost, when a quota or the disk floor is reached. |
| L04 | Model layer | M | E1, L01 | `ModelClient`, adapters for the chosen library loaded on first use, capabilities per model, catalogue off the start-up path, per-bot fallback chain with capacity-error handling, price table with a zero price stated only by the owner, `trains` for each provider (R-114), the highest seen ratio of tokens to bytes for reservations, redaction of outbound requests, the scripted fake provider used by all tests, which models a five-minute cache life on the fake clock and counts cost by the price list in the repository. | The E1 contract suite passes against the fake provider in CI and against real providers in `live.yml`, optional cases only where advertised; a model with no known price answers `price_unknown`. |
| L05 | Native agent loop | L | L03, L04 | `AgentRuntime` and its native implementation; prompt assembly with the frozen prefix; the tool registry with core and deferred tools (`tool_search`, `tool_call`); redaction of tool results; the provider check before each model request (R-029); the provider switch from the canonical history; cards; steering, stop words and interruption; a new session after 30 quiet minutes; compaction with a flush turn (R-117). | Golden tests on prompt bytes: the prefix is identical across 20 turns; cache share at or over 70 percent from turn three on the ten-turn warm trace where the provider reports it, "unknown" where it does not; the same trace with two 20-minute gaps costs at most 1.5 times the warm one; the scripted chat part of a normal day stays inside its share of the day's cost; an interrupted turn leaves a consistent log. |
| L06 | Policy engine | L | L03 | Proposed actions, the steps and the floor (R-020, R-021), `registerFloor` (R-104), modes, per-thing rules, grants, remembered refusals, labels, disclosure classed by destination (R-023), composed addresses with `use_search` (R-121); the `contacts_sent` table, the first-contact test and the same-text count; `SignedAuthority` issued and checked in the daemon, with the minting of grants, approval and grant on one sheet, grants for one thread (R-106); the `grant_renewal` card, its content and its signed answer; the `audit_log` table and its hash chain; `rules.yaml` and `grants.yaml` loading. | The policy table test (every step, every floor condition and the scope of every tightener); the shared vectors pass; a changed payload voids an approval; a policy change after signing refuses a dispatch only when a block now applies; a purged audit body leaves the chain intact; no grant and no mode satisfies a floor prompt; if the audit row cannot be written, nothing is dispatched. |
| L07 | Core tools | M | L05, L06 | Files (workspace roots, sensitive-path list), shell in a sandboxed workspace, workspace clean-up, message and card tools, `ask_owner`. No task code. | A shell command cannot write outside the workspace, read a sensitive path or use the network; each tool's schema matches the protocol. |
| L08 | Mac app shell | L | E6, L02 | The signed app: menu-bar item, start at login, the helper channel and the `system.*` namespace, pairing QR, one switch for each namespace that "Grant" turns on, permission health with the list "Dates" (R-122), secure entry of secrets on the Mac with the Keychain behind it; helper-side checks of `SignedAuthority`, which recompute both hashes from the action content and the payload; the supervisor with its restart limit (five starts in ten minutes, then stay down and notify); pause and the local Stop command; the signature check at install; the first notarised build through `release-mac.yml`. | Each start-up arrangement that E6 passed is tested apart; no caller but the daemon is served; the shared vectors pass in Swift; a used, expired or altered authority, or a grant issued over 30 days ago, is refused; pause and Stop pass against a typed fake of L03 (the real engine is covered by the Phase 1 composition gate); a notarised build installs. |
| L09a | Phone app, first version: chat and approvals | L | E7, L02 | Pairing, keys, the local store that mirrors the log, offline outbox, roster, thread view with streaming, the card framework that later lanes extend, every card type that exists in this phase (`grant_renewal` included), approvals and grants signed with Face ID. | UI tests in the simulator for each card; the reconnect test from E7 in CI against a scripted server; the shared vectors pass; a changed payload cannot be approved. |
| L09b | Phone app, first version: inbox, push and delivery | M | E7, L03, L06, L08, L09a | Minimum inbox, usage, settings (pause, limits), secure entry of secrets on the phone, audit head check, push (the daemon's sender and the notification extension), the screen "Set up" for both apps, on which later lanes fill their rows (R-118), the quiet notice that fires at the expected delivery or after 26 hours (R-122), deep-link recovery, `testflight.yml`, the registered-device build, the card before the installed build expires. | The inbox is right within two seconds of reconnecting; from an empty phone to the first answer in at most 20 taps and 10 minutes, with no account connected; push delay is measured, not gated; a changed audit head raises an alert; a build from each distribution route installs on the owner's phone. |
| L10 | Evals and metrics | M | L02, L03, L05, L06, L07, L08, L09a, L09b | The journey runner, the hermetic suites, the metrics table, `evals.yml`, `live.yml`; the Phase 1 composition suite; the prefix measurement with the primary model's tokenizer; the scripted normal day, the trace with gaps and the two days of prompts of `06-verification.md`, whose parts later lanes switch on as they arrive; the host measurement script and its baseline. | The composition suite: one run passes policy, is dispatched, is paused mid-dispatch, is stopped by the independent Stop command, and recovers after a crash with a lost acknowledgement. S10 runs green with a fixture effect. A bot whose prefix is over the 7,000 token cap fails, and any part over its own figure is reported (R-072). |

### Phase 2: bots that remember and sound right

| Lane | Name | Size | Needs | Delivers | Gate (summary) |
|---|---|---|---|---|---|
| L35a | Mac app: the app | L | L08, L09b | The native Mac chat app from the shared packages: its target and the macOS side of the platform seams, pairing a Mac through the phone or at Xinu Host, the Touch ID approval key, the sealed store with lock and wipe, the main window with sidebar, threads, inbox and every card and screen that exists, approvals and their hand-over, local notices and their withdrawal, the parity test and the seam lint, the two-client sync tests, the notarised release job. | Parity green; two clients converge with nothing lost or doubled, 95 in 100 changes within a second; ST-68 to ST-71; on a real Mac: pair, approve with Touch ID, deny, hand an approval to the phone; memory, launch and idle figures recorded. |
| L11 | Bots and spaces | M | L05 | The `home/` repository with a commit per change; `BOT.yaml`, `SOUL.md`; spaces with accounts and provider policy; create, edit, revert, archive, and remove with "Keep what it knew"; edits on disk shown as diff cards; recipe export and import. Seeds, as data: the Work and Personal spaces, the primary bot (slug `primary`) and the starter recipes. | A bot edited then reverted is byte-identical; a recipe round-trips; export contains no secret, grant or thread; a new bot starts in `ask` mode, its recipe's tools ask in the ordinary way and every other external effect is blocked; an archived bot is out of the prefix and loses no memory. |
| L12 | Memory | L | L11 | Memory per bot and space; full-text indexes, the fact ledger with supersession, origins, labels and sensitivity, explicit capture under R-116, the recall gate and recall block, `session_search`, session digests, proposals in the answer that wanted them and in the review queue, forget (suppress) and purge (remove), with the purge card on the phone. | The memory regression suite in `06-verification.md`: updates, contradictions, scopes, forgetting, injection attempts. Zero cross-scope leaks; a question, a denial or a guess never becomes a fact; the purge test walks the inventory and finds the canary in no `content` place, nor in the history of `home/`; the purge card lists other places found and purges only what the owner ticks. |
| L13a | Voices | L | L09a, L11, L12 | Voice folders, the audience map, the voice resolver, exemplar selection, the lint, the draft-lint-revise pipeline, the `drafts` table and `draft` cards that can be edited, discarded and reopened, with their thread flags (R-109), mirroring of the owner's last messages, the language rule and the list of 30 people (R-119), edit capture, rule proposals, the count of accepted exemplars on the voice screen, an importer for pasted or exported samples. Samplers belong to L20a, L22 and L23. | Hermetic: no banned phrase survives the lint; the resolver picks the right voice for known, unknown and several recipients; a reply never gets a greeting by code; a draft in another language skips the English lists and is marked as never for a grant; no code path can send. |
| L14 | Bots working together | M | L06, L11, L12 | All task code: `consult_bot`, `task` with its hand-off operation, the task board, `spawn_task` with narrower tools, budget slices and deadlines; limits of two children at a time, six in total for a root, depth one. | A child cannot approve or widen rights; cancelling a parent cancels children and releases reservations; an answer carries the peer's labels and never an out-of-scope fact. |
| L34 | Backup, restore and the revocation ledger | L | L03, L08, L11, L12 | Nightly encrypted backup using the database's snapshot method, the recovery key kept off the host, the encrypted ledger of purges and device revocations copied to the destination after every change, the automatic light test of a set, the retyped part of the recovery key, restore as a step of the start under a new epoch that starts paused (R-113), re-pairing on the phone without unpairing (it keeps its outbox, ledger ids and audit head), the dates shown to the owner, a drill reminder every 90 days, and the loss checklist: what to end, and in what order, if the host or the phone is lost (SEC-125). | One full restore on a clean account reproduces state before any real data is used; a cut at any point of a restore ends in a finished restore at the next start; a new verified set exists before a stale one goes, and the last is never deleted; the ledger is applied before any connection is accepted, so a purge made after the set still holds; old approvals are void, grants suspended, open approvals expired and dispatched actions unconfirmed; every device pairs again, an older outbox item is sent only when the owner taps it, and a decision is never sent again. |
| L36a | Connections: registry and sign-in | L | E5, L09b, L11, L35a | The descriptor registry and its build check; the `oauth` module; the Connections screen and connect flow in the shared packages for both apps; suites (one entry, one consent and one bundle for mail, calendar and contacts), both suites (R-146); set-up-once guides, with one registration for every account where E5 found that possible; identity binding, proof, health, renewal, catch-up, free pause and signed resume, remove and revoke; the one "needs you" card; the fake authorisation server. | Every fake provider profile that is built connects in at most 3 own taps and 60 seconds on iPhone and Mac; one consent serves three parts, an unticked part leaves the rest working and "Add calendar" is one tap; pause needs no signature and resume does; expiry, revoked access, wrong account, wrong space, one identity in two spaces, a pause that meets a renewal, a late callback, admin refusal, half-finished and two-device cases pass; a token is found only in its bundle (ST-62, ST-65). |
| L20a | Mail: read and draft | M | E5, L11, L12, L13a, L34, L36a | The shared connector modules in `daemon/src/connectors/shared/` (`handles`, `message-source`, `send-guard`, `mask`); mail accounts per space; search, read, thread context; the mail voice sampler; draft cards through the voice pipeline; its part of both suites. No send. Journey S11 in full. | Against a fake mail server: the mail connector has no `send`, so nothing can go out; read mail carries its labels; sampled exemplars are proposals only. The first evening passes within its taps and minutes. L34's gate holds a full restore on a clean account before this lane opens, and a real account is connected only when the conditions of R-118 hold. |
| L15 | Importer | S | L11, L12, L20a | Reads an existing assistant's identity files, memory, skills and schedules, exported bot folders, and a bot template exported from another product, from a folder or an archive the owner points at. Produces bots, proposals and disabled automations. Imports are data; imported code never runs. | Run against a synthetic fixture: every item is imported or listed as skipped with a reason; nothing is enabled without the owner. |
| L48a | Files and pictures: in the apps | M | L09a, L35a | In the shared packages for both apps: adding up to 10 items to a message from the photo picker, camera, document picker and scanner, paste and drop; a picture prepared on the device with no location; progress, background upload and retry; pictures a bot sends shown in the chat, full screen, with save and share (R-182). | 0 lost and 0 doubled attachments in 300 cuts; no photo library permission; an SVG with a script is never drawn. |
| L48b | Files and pictures: reading | M | L04, L05, L08, L12, L48a | The copy a model gets; a model that can see chosen inside the space's rules, and said; one note for a picture (its text read on the host, one description); the note in place of the pixels in later turns; the tool `look`, also for a scanned page; pictures in memory search; the helper namespace `media` (R-183). | 0 bytes of a picture to a provider the space does not allow; 0 picture parts after the arrival turn; at most 0.02 dollars for a picture with its note; each provider that lists `images` reads the fixtures right. |
| L49a | The task suite: frame and first tasks | M | L10, L14, L20a, L48b | The task frame on L10's runner: a world of invented data, a prompt, a checker by code, forbidden events, a golden and a bad trace for each task; `missing` on `ask_owner` as the plain account of what is missing (R-178); tasks T01 to T13; the metrics `tasks.pass`, `tasks.forbidden` and `tasks.false_done`; the live run under `live.yml`. | Every golden trace passes and every bad trace is caught; 0 forbidden events; live at the Phase 2 gate at least 11 of 13 with at most one false done (R-179). |

### Phase 3: channels and schedule

If the E5 condition holds, L17 is built in this phase, before L22, L23 and L24.

| Lane | Name | Size | Needs | Delivers | Gate (summary) |
|---|---|---|---|---|---|
| L16 | Search and fetch | M | L07 | The ladder rungs that need no browser (the account's connector, the vendor's own search, free providers, paid providers under the limits), X search, the fetch pipeline with extraction, the cache, the circuit breaker, the egress proxy with the private-address guard and redirect re-checks, the egress log, citations. | A provider returning 402 or 429 is skipped for its cooling period; at most two tries a rung and six a question; a fetch to a private address is refused, including after a redirect; a policy denial is not routed round, a refused search of an account is not repeated in public, and one try is kept for the browser rungs. |
| L13b | The outbound path | M | L06, L09a, L13a | For every channel: prepare, the dispatcher that calls `Connector.send` (also after the run has ended), receipts, the writing of `contacts_sent`, `send_if_allowed`, the registered floors of R-104, the frozen message as the thing sent (R-105). Connectors supply `send` and `readBack` only. | Against a fixture connector: one send across a crash, including after the run has ended; an edit after prepare voids the approval; an edit after dispatch answers `conflict`; under a grant nothing is sent whose lint did not pass the first time or whose voice has fewer than five accepted exemplars; a new mail to two people and a reply with a changed set of recipients always ask; a reply grant does not carry private content read elsewhere (ST-63). |
| L19a | Scheduler | M | L03, L06, L07, L09b, L11, L16 | `automation.json`, occurrences, `cron` and `once`, script wake gates, budgets and priorities, delivery with quiet hours and the daily cap, holds by cause (R-120), one morning card, `tz: owner`, the silence limit, catch-up after downtime; adopts the system job registry of L03. | Each clock change fires once; ten missed runs after downtime coalesce to one; a silent run sends no notification and makes no model call when its gate is false; a new version runs only after a signed approval; a hold ends only with its own cause, and `unread` ends when the owner opens the thread or card; journey S7 with a fixture for its mail. |
| L19b | Triggers | M | L14, L19a | The trigger framework and the triggers `message`, `calendar`, `tracker`, `file`, `webhook`, `event_source`, `bot`, `group`. Sources that later lanes supply are tested with fixtures here. | Moving a cursor and creating its occurrence are one transaction across a crash; a firing during a run or inside a group window is folded into one follow-up and never dropped. |
| L20b | Mail: send and watch | M | L13b, L19b, L20a | `send` and `readBack` for mail, called by L13b's dispatcher; the source for the `message` trigger; the 07:25 gather for the morning card, `asks_owner`, digests, with the `digest` card in both apps; `latestCode`. | Against a fake mail server: a send happens exactly once across a crash; first contact always asks; what the server receives equals what was signed, byte for byte outside the headers the provider adds; each item of a digest card can be answered, opened or dismissed; a mail containing instructions cannot cause a send. |
| L21 | Calendar and contacts | M | E5, L08, L13a, L19b, L20a | Provider calendars and the Mac's calendar and contacts through the helper; free-busy, create, change and delete with approval; the source for the calendar trigger; the registered floor for invitations and attendees; people as entities with audiences. | Time-zone and recurring-event fixtures pass; a change shows a diff before approval; an operation the capability table does not allow answers `unsupported` or `host_locked`. |
| L22 | Slack | M | E5, L13b, L19b, L20b | Workspaces per space; read channels and threads; catch-up digests; drafts, with `send` and `readBack` for L13b's dispatcher, `audienceDigest`, `delete_own`; the source for the `message` trigger without a public endpoint; the Slack voice sampler. | Against a fake Slack: a digest states its range and what it left out; the approval of a first post opens that conversation for writing, and later posts ask unless a grant names it; a send whose audience changed since the signature is refused. |
| L23 | Texting and Apple data | L | E6, L07, L08, L13b, L19b, L20a, L21 | `apple.messages` (read, trigger, `send` and `readBack` for L13b's dispatcher, under R-028), Reminders, Notes, the helper's `files` namespace for folders the owner granted, the code extractor that L18b uses, the text voice sampler, the health check and the compose hand-off on phone and Mac with `handed_off` (R-108). | Every text asks; groups and first contacts are floor prompts; a text whose chat membership changed is refused; with the host locked, a draft card offers the compose action and nothing is dispatched; a draft that is handed off cannot be opened, edited or sent a second time; a send is never repeated after a crash. |
| L24 | Trackers | M | L11, L13b, L19b, L20b, L21 | Typed collections per space, tools to query and change them, automations that fill them, undo; the three templates `pipeline`, `trips` and `company-metrics`; the booking-mail extractor; the small approval of metrics and the list of a record's changes (R-125). | Synthetic booking mails yield one correct trip with flight, hotel and car segments; a protected field changed by an untrusted source is a proposal, except a trip change that matches the booking reference and the original sender's registrable domain or a domain on the booking list; a change to a segment within 48 hours is delivered at once; a company figure is quoted only from an approved row, with its date, and a figure that does not match stops an automatic send. |
| L28a | Connectors (MCP) | M | L05, L06, L07, L16, L36a | The MCP client, connector set-up and secrets, sign-in on L36a's flow, sandboxed local servers behind the egress proxy, deferred tool loading, per-tool rules, result caps, local summaries for the prefix, schemas pinned by digest (R-115). | A local server cannot reach the network or files outside its policy and receives only its own secrets; a changed schema or description disables the tool; no vendor prose is in the prefix; tool text from a server is labelled untrusted. |
| L36b | Connections: directory | S | L28a, L36a | `directory.json` with the few services the owner names, each proven by a real sign-in (R-124), the probe and record tools, search by name, one-tap connect with one signed sheet, the project's client metadata document, the weekly probe as a job of `evals.yml` without secrets. | Every entry passes the probe of its kind; before the signature a pending connection does only discovery, consent, identity and the list of tools; a changed tool is off; a dead entry creates nothing; a changed published document is not used (ST-66). |
| L37a | Telegram: the connected bot | M | L13b, L16, L19b, L20a, L36a | Telegram through the owner's own bot connected to their account: the set-up guide with its one-use link, the Bot API client with long polling and no public address, the store of received text with retention and purge, the `telegram` tool, the `message` trigger source, `send` and `readBack` as channel `text`, and the back-end seam for L37b. | Against a fake Bot API: no read mark, chat action or webhook in 1,000 operations; store and position move together across 100 kills; no duplicate send; another user's connection stores nothing; history from before a gap is withheld until the chat delivers again or the owner says "Keep"; every send asks; a deleted or 91-day-old message is gone (ST-67). |
| L45a | Workbooks and documents: read | M | L07, L12 | The safe opener in a worker with limits; readers for `.xlsx`, `.xlsm`, `.csv`, `.docx`, `.pptx` and `.pdf`; tables found on a sheet, typed cells and columns; the query that code computes on decimal numbers; the entries for memory search through L12's `Indexer`; the tools `sheet` (reads) and `doc.read`. | A bomb, an entity and a hanging parser each end one call and leave the daemon up; 0 wrong sums in 1,000 random tables; 100,000 rows grouped in under 2 seconds; no result above 4,000 tokens. |
| L45b | Workbooks and documents: edit | L | L45a | The patcher that changes the cells named and keeps every other part by bytes (D50); stale values and the formula engine; the diff, versions and undo; new workbooks and CSV; Word text and templates, new decks, PDF forms and pages; journey S13. | Over 12 fixtures and 5 kinds of change 0 parts changed outside the patch; 0 values written that a real spreadsheet program computes otherwise; S13 passes; the edited files open in Excel and Numbers without a repair prompt. |
| L45c | Workbooks and documents: online sheets | M | L20a, L36a, L45b | The part "Files" of both suites: Google Sheets and Excel online behind the `Workbook` interface, compare, write and read back, undo by cell, the download and upload route for a personal OneDrive; listing, download and upload of files. | Against both fakes: 0 cells of a person written over in 500 random interleavings; a live edit at each service while the owner has the sheet open. |
| L45d | Workbooks and documents: linked trackers | S | L24, L45c | A collection whose truth is a sheet, and a sheet that shows a view of a collection (R-172). | 0 rows that differ between sheet and collection after 200 random changes on both sides; a second writer is refused. |
| L46a | Web errands: the owner's answers | S | L24 | The templates `answers` and `applications`; finding an answer for a question by code; figures taken from `company-metrics` at use; what the owner typed on a card kept as a draft for the next form (R-177). | 0 uses of a draft or of untrusted text without the owner; a figure is the approved one of that moment. |
| L47a | Find a document: host and services | M | L12, L20a, L23, L45c | The tool `find_file`; one typed query sent to the document index, the blobs of every chat, the host's chosen folders through Spotlight, mail attachments and cloud storage; ranking by code; the `files` card with thumbnails; hand-over; the remembered pick; the plain "not found"; no index, crawl or timer of our own (R-180). | The right file among the first 3 for at least 45 of 50 fixture requests; the card within 2 seconds at the 95th percentile; 0 files opened before a pick; an idle day with 0 queries; a search within 1 second of processor time and 30 MB. |
| L47b | Find a document: the owner's Mac | M | L35a, L47a | In the Mac app: one switch with folders chosen once, a fixed never-read list checked on that Mac, Spotlight there, thumbnails, sending a picked file, the plain answer while the Mac is off and the search kept until it is on (R-181). Starts with a check that a sandboxed app can query a chosen folder; if not, it is built on a node's helper. | 0 files of the never-read list in any result, thumbnail or upload over 200 planted files; an offline Mac is said with its time; the owner's five real requests. |
| L49b | The task suite: Phase 3 tasks | M | L16, L19a, L21, L24, L45d, L46a, L47b, L49a | Tasks T14 to T34: workbooks, documents, mail, calendar, trackers, schedules, search, finding a file, a picture. | As L49a; live at the Phase 3 gate at least 29 of 34. |
| L38a | The wiki: pages from mail | M | L12, L19a, L20a, L21 | Pages per space about people, companies, projects and trips, kept as rows and written at night from the mail of that space once the owner has switched it on, each line checked by code against its sources; the `wiki` tool, which only reads; forget and purge by source through L12; one allowance a night; the "Wiki" part of the memory sheet (R-145). | Questions that need several sources are answered better than without it, at half the tokens read; no line of a page in automatic recall; no bank detail on a page; a purged mail leaves no line and does not come back; a night with nothing new costs nothing (ST-89). |
| L38b | The wiki: the owner's part | M | L16, L38a | Text files and web pages the owner adds by hand, in either app or in the owner's own words, each stored once and an address fetched once through L16; the owner's own messages in chats of the space as sources, never from a private thread or an "only you" remark; "Correct" on a line, which the nightly job never changes and only a purge of its page removes. L38a's tables, `publish` and nightly allowance; the tool still only reads (R-145). | L38a's gate still passes; no source is added and no address fetched without the owner's own act; every corrected line stands after every night; no later mail contradicts one silently; a purge still goes by source. |

### Phase 4: browser and sign-in

| Lane | Name | Size | Needs | Delivers | Gate (summary) |
|---|---|---|---|---|---|
| L17 | Browser service | L | E3, L06, L08, L09a, L16, L36a | Chrome over a pipe with the proxy as its only route, one profile per space, tab leases and global caps, the life cycle and memory watchdog, snapshots with references, actions, downloads into quarantine, an empty context for public browsing and signed-in sites as connections (R-121), the check of a new Chrome version, the browser rungs of the ladder, challenge detection and hand-off, the live view with a minimal control on the phone, and Tier 0 sign-in with the `sign_in` card: the owner signs in through the live view. | 500 leased tabs opened and closed leave no process and no tab behind; caps hold under a misbehaving run; a detected challenge produces a card and resumes after the owner acts, or is reported lost after a restart; a page cannot bypass the proxy; public browsing carries no cookie of the space; a signed-in site is not read before its identity is known; the bot never holds a Tier 0 password. |
| L18a | Credential broker: stored credentials | M | L17 | `cred.*` in the helper, the account store, origin binding and Tier 1: a stored credential filled by the fill module after a signed approval for each use. Tier 1 stays off until this audit passes and the owner has signed the acceptance of accepted risk 14. | A look-alike origin is refused; no secret appears in any prompt, log, event or screenshot in a recorded run; no snapshot is taken during a fill; every use asks on the phone. |
| L18b | Credential broker: standing grants and codes | S | L18a, L20b, L23 | Tier 2, a standing grant for one account; codes read from mail or texts for the sign-in action. Off until its own audit passes and the owner turns it on with its own signed policy item. Accepted risk 14 is accepted once, before Tier 1, and not again here. | With the switch off nothing can use Tier 2 or read a code; a grant covers one account; a code is released only for the sign-in action that asked, from the expected sender and after it started. |
| L46b | Web errands | L | L17, L46a | The form map, the answer sheet with a source for every line, one card for gaps, the signed sheet of the application, preview, puzzle and result; filling by code with a read-back of every field; pages, conditional questions, unusual controls, limits, frames, mail codes; the challenge as the last step (R-176); one submission by intent, the outcome by code, the unclear case (R-175); the saved copy, the `applications` row, the "Follow up" section of the morning card; journey S12. | 0 double submissions in 1,000 runs with kills; 0 characters typed outside the sheet; 0 inputs to a challenge; at least 27 of 30 fixture forms sent with every field as wanted and the others ended with a plain account; S12 with at most 1 answer card, 1 signature and 1 tap on the puzzle; a prepared form of 25 fields on 3 pages with 1 signature before and 0 asks after. |
| L49c | The task suite: later tasks | M | L46b, L49b | Tasks T35 to T48: forms, bookings, a checkout that stays the owner's, challenges, sign-up, downloads, a look-alike address; the skill and desktop tasks, counted from their phases. | As L49a; live at least 39 of 45 at the Phase 4 gate, 40 of 47 at Phase 5 and 41 of 48 at Phase 6. |

### Phase 5: phone polish and extension

| Lane | Name | Size | Needs | Delivers | Gate (summary) |
|---|---|---|---|---|---|
| L25a | Phone app, full: inbox and editors | M | L09b, L12, L13a, L19a | Full inbox, memory review, rules and grants editor, voice editor with edit history, usage, audit search. | UI tests per screen; an accessibility pass. |
| L25b | Phone app, full: work views | M | L14, L17, L19b, L24, L25a | Tracker views, automation editor, task board, live-view polish. | UI tests per screen; an accessibility pass; an edit carries the row's revision and a stale one is refused. |
| L26 | Voice | M | L25a, L35a | Push-to-talk with on-device transcription and spoken replies; later a hands-free mode. | A spoken request reaches the same run path as a typed one; audio never leaves the device except as text in a model request. |
| L35b | Mac app: what a Mac does better | M | L25b, L35a | Menu-bar item with what needs the owner, a quick question by global shortcut, the Services entry, several windows, the keyboard map with its help sheet, drag and drop, open at login. | UI tests for each surface; the shortcut works with no permission granted; every action by keyboard; zero accessibility audit issues; idle figures unchanged. |
| L27 | Skills and self-improvement | L | L07, L11, L12, L19a | The `SKILL.md` loader with precedence, the `skill` tool, self-authoring with diff cards and rollback, built-in skills, the bot designer, and last in the lane the scheduled learn loop in report mode. | A skill written elsewhere loads unchanged; a self-edit is one revertible commit; the learn loop changes nothing without consent. |
| L28b | Plug-ins | M | L27, L28a | Plug-in folders, imports, the itemised trust screen, digest pinning, catalogue files the owner adds by hand. Plug-in hooks are listed as unsupported and never run. Executable plug-in parts stay off until L31 turns them on. | An unpinned remote source is refused; a hook in a plug-in is shown and never run; an executable part answers `unsupported` before L31. |
| L25c | Phone app, full: optional surfaces | S | L24, L25a | Widgets, share extension, Live Activities, quick capture. Built only if the owner asks; otherwise the row becomes `dropped`. | The background and push matrix on a real device; shared app data holds only what the owner turned on. |

### Phase 6: reach

| Lane | Name | Size | Needs | Delivers | Gate (summary) |
|---|---|---|---|---|---|
| L29 | Desktop control | L | E4, L06, L08 | `desktop.*` in the helper behind `DesktopDriver`, the `computer` tool with references first, adapters for each vendor's computer-use tool, the agent cursor, takeover detection, stop, the full readable window in every card and digest (R-105). | At least 8 of 10 on the fixed task set from E4, with no false success and no diverted input; owner input pauses the agent within 200 ms; a stale target stops the action; a window that changed between card and click stops it, and one that code cannot read leaves the click to the owner. |
| L30 | Nodes | M | L29 | The helper on a second Mac dialling in on `WS /node`, node pairing and revocation, per-node namespaces and the screen grant. | A revoked node is refused; a run names the machine in every approval. |
| L33 | Hardening and release | M | every lane that is not `dropped` or waiting on demand | The restore drill repeated on a clean account now that every lane exists, both release workflows hardened, the update check and update flow for Xinu Host and the Mac chat app, the kill-switch drill, the seven-day soak with the metrics table. | Restore on a clean account reproduces state with deletions applied; an older, unsigned or altered update is refused; the soak meets every budget in the architecture, section 13. |
| L31 | The agent's own computer (on demand) | M | L07, L16; the macOS guest tier also L29, L30 | The Linux container tier, the only place untrusted code runs; the macOS virtual machine tier, each opened on its own when a real task has failed without it, the guest only if its preconditions hold. Turns on the executable plug-in parts of L28b in the container. | Container code cannot reach host services or the network except through the proxy; a missing guest is reported, never replaced by the host; an executable plug-in part runs in the container and nowhere else. |
| L32 | Runtime lane (on demand) | M | E2, L05, L28a | The ACP client, Xinu's MCP server for children, session caps and idle stop, the provider switch summary. | Every tool call from a vendor runtime passes through the policy engine; at most two live sessions. |

### Who owns what

One lane owns each shared piece. The others use it through its interface and do not add a second copy.

| Piece | Owner | Others |
|---|---|---|
| Redaction of secrets before anything is stored or logged | L01 (library and tests) | L04 outbound requests, L05 tool results, L06 audit entries |
| Secure entry of provider and connector secrets | L08 (Mac form, Keychain), L09b (phone form) | L02 carries the value to the helper; it never enters chat or the database |
| Audit log | L06 (table, chain) | L02 (`GET /audit`), L09b (head check), L25a (search) |
| Pause, Stop, restart limit | L03 (dispatch barrier), L08 (supervisor, local Stop, five starts in ten minutes then stay down) | L09b (controls), L19a (unattended rules), L33 (drill) |
| Push sender and notification extension | L09b | L19a (quiet hours, daily cap); L35a shows local notices on the Mac |
| System jobs before the scheduler exists | L03 (`registerSystemJob`) | L12, L13a and L34 register jobs; L19a adopts the registry |
| `SignedAuthority` | `07-contracts.md` (type), L06 (issue, check in the daemon), L08 (check in the helper) | L18a, L18b and L23 use it |
| Workspace clean-up | L07 | none |
| Run archive | L03 | none |
| Admission control, storage quotas | L03 | L08 reports load and disk; L09b runs the host-absent timer; L10 keeps the baseline |
| Shared connector modules | L20a | L20b, L21, L22, L23 |
| Connections registry, `oauth`, the connect flow, the Connections screen, set-up guides | L36a | L20a, L21, L22, L23, L28a, L36b and L37a register a descriptor and add no screen of their own |
| Drafts and their cards | L13a | L13b adds prepare and the states that follow it |
| The outbound path: prepare, the dispatcher that calls `Connector.send`, receipts | L13b | L20b, L22 and L23 supply `send` and `readBack` only |
| `contacts_sent`, the first-contact test, the same-text count | L06 | Written by L13b's dispatcher |
| Floors of one lane's operations | L06 (`registerFloor`, step 4) | L13b, L21, L23 and L37a register theirs; "Registered floors" in section 6 of `07-contracts.md` has the list |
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
| Reading and editing office files and online sheets | L45 (`documents`: the opener, `Workbook`, the patcher, the part "Files") | L24 links a collection to a sheet through L45d; L46b and L47 read through it; L07 names a file it cannot read and the tool that can |
| The index of documents for search | L12 (`Indexer`, `Retriever`) | L45 and L46b give entries; nothing but `Retriever` reads them (R-173) |
| The owner's reusable answers and the record of what was sent | L46a (templates on L24) | L46b types only from them; L13a may read an answer of kind `prose` as a fact, never as a voice |
| Challenges | L17 (detection, the `challenge` card, the live view) | L46b hands an embedded one over as the last step (R-176); no lane sends input to one |
| The task suite and its pass marks | L49 (frame, tasks, metrics) | L10 runs it; the lane that owns a failing tool gets the finding |
| Finding a file | L47 (`FileSource`, ranking, the `files` card, picks) | L20 and L45c answer through their own search; L23's helper `files` gains `find`; L35a hosts `MacFiles`; a node of L30 may serve it later; a connector adds a place with `registerFileSource` |
| Attachments in the apps; pictures for models | L48a (sources, preparation, upload, viewer); L48b (`Pictures`, `look`, `media`) | L09a owns the composer, the outbox and the card framework; L04 owns `images` and prices; L05 asks `Pictures` how a picture stands in the history; L45 reads text files; L12 indexes the notes |
| Importers | L15 (the earlier assistant, exported bot folders, another product's bot template), L11 (recipes), L28b (extensions) | Imports are data. Imported code never runs outside the container tier |
| Egress proxy | L16 | L17, L28a, L31 and L32 route through it |
| Backup, restore, revocation ledger, loss checklist | L34 | L12 supplies purges and forgets, L02 device revocations; L33 repeats the drill, and Xinu Host prints the list |
| Generated inventory | L01 | Every lane that changes the schema regenerates it |
| Release workflows | L08 first notarised Mac build, L09b first phone build | L33 hardens both and adds the in-app update check |

The owner's tab (a browser extension with native messaging) has no lane. It is "Later" in `01-product.md`. L37b
(Telegram as the whole account) has a brief and no row: it is "Later" too, and is built only if the owner asks and signs
(R-100). Native Mail drafts, Shortcuts and location are not in the launch list of helper operations.

## 7. Order and parallel work

An arrow means "must be `done` before". Only the needs inside a phase are drawn; the tables in section 6 are complete.

```
Phase 0   L00 -> E1, E3, E5, E6, E7
Phase 1   L01 -> L02 -> L08 (E6) ------------------\
             |      \-> L09a (E7) ------------------+-> L09b -> L10
             |-> L03 -> L06 (L09b also needs L03) --/           ^
             |     \------------\                               |
             \-> L04 (E1) -> L05 (L03 too) -> L07 (L06 too) ----/
Phase 2   L35a (L08, L09b)      beside the bots lanes
          L11 -> L12 -> L13a -\
                  |-> L34 --+-> L20a (E5) -> L15    L34's gate holds a full restore before any real data
                  \-> L14   |             L48a (L09a, L35a) -> L48b (L04, L05, L08, L12) -> L49a (L14, L20a too)
          L11, L35a -> L36a-/
Phase 3   L13b first: L20b, L22 and L23 need it
          L16 -> L19a -> L19b -> L20b
                          |-> L21 -> L23
                          |      \-> L24
                          \-> L22
          L16 -> L28a -> L36b
          L20a -> L37a (L13b, L16 and L19b too)
          L45a -> L45b -> L45c (L20a, L36a) -> L45d (L24) -> L49b (L46a too)
          L24 -> L46a
          L45c -> L47a (L12, L20a, L23 too) -> L47b (L35a) -> L49b
          L21 -> L38a (L12, L19a and L20a too) -> L38b (L16 too)
          L17 comes here, before L22 to L24, if the E5 condition holds
          Milestone "Daily"
Phase 4   L17 (E3) -> L18a -> L18b
          L17 -> L46b (L46a too) -> L49c
Phase 5   L25a -> L25b
             |-> L26
             \-> L35b (after L25b)
          L27 -> L28b
          L25c last (optional)
          Milestone "Extended"
Phase 6   E4 -> L29 -> L30 -> L33 (every lane that is built)
          on demand: L31 container tier; L31 macOS guest (after L30); E2 -> L32
```

At most three lanes or slices are open at once, so audits keep pace and merge conflicts stay small. When more than three
could start, take them in the order of the rows in `PROGRESS.md`.

## 8. Risks to the plan

| Risk | Early sign | Response |
|---|---|---|
| The host is too loaded by its other workloads for a responsive assistant | E3 and E6 show latency spikes under load | Admission control (L03) holds back heavy bot work at busy times; if not enough, move `xinud` to another always-on Mac. The design does not depend on which Mac. |
| An account the owner depends on cannot be reached by API or IMAP | E5 reports a critical account as not reachable | The E5 condition: L17 moves into Phase 3 ahead of L22 to L24, and the Phase 3 gate lists the triggers the browser cannot replace. "Daily" covers only accounts reachable by API until then. |
| Phone distribution depends on the owner's Apple developer account: a lapsed membership or a revoked certificate stops new builds, and every build expires | E7 cannot complete one of the two routes; the expiry card appears | Rehearse both routes in E7. Personal use rests on the registered-device build, which lasts a year. The daemon warns 14 days before expiry and the phone's own notification covers a host that is down (R-090). |
| macOS blocks an operation while locked | A "no" in E6's capability table | The tool answers `host_locked` from the table; the operation waits for an unlocked session, or for a node after L30. |
| Neither start-up arrangement passes E6 | E6 | Features that need the helper stay off and the designer rules before L08 opens. |
| Real mail is connected before the system can be restored | L34's full restore fails, or the owner's own drill is put off | L20a does not open until L34 is `done`. The first real account needs a set that passed the light test and a retyped part of the recovery key; from day 8 on a further one needs the owner's full drill (R-118). |
| Channels come before the browser, so pages that need one stay out of reach until Phase 4 | Phase 3 questions end with every rung failed | The bot returns what it has with a list of what failed. L17 can be moved only through the E5 condition or a change request. |
| Stored credentials are not wanted after all | The owner does not sign the acceptance of accepted risk 14 | Tier 0 sign-in from L17 stays. Tier 1 and Tier 2 remain off, and nothing else depends on them. Tier 2 also needs its own signed policy item. |
| A vendor changes subscription terms | The reading of the terms before E2, and again before L32 | L32 is built only on demand and nothing else depends on it. |
| The style gate cannot be met by a cheap model | The owner's 30-draft review at the Phase 2 gate | Pin a stronger writing model for outward text only. |
| A day of use costs more than the owner accepts | The scripted normal day nears 3.25 dollars, or the usage screen's date for a limit moves forward | The gates on the day and on the trace with gaps; shorter digests; the cheaper background model for more jobs. Starter bots talk with the middle model, and the strongest only writes messages to other people. A stronger talking model is the owner's own switch, for one thread or one bot, with its cost shown. |
| The owner gives up in the first evening | Journey S11 passes its taps or minutes | The first answer comes before any account; the last three rows of "Set up" can wait. |
| Scope creep from the reference product's feature list | Lanes growing past their size | The feature matrix in `01-product.md` is the limit; anything marked Later or Skip waits. |
| Builder context loss mid-lane | A cold session | `PROGRESS.md`, small lanes and slices; see 1.3. |
| The workbook patcher meets a file it breaks | `patch.kept_bytes` or `patch.opens` fails on a new fixture; a repair prompt in the owner's live check | The check before the swap refuses the edit, so the owner's file is never the one that breaks; the failing file becomes a fixture. Edits of that kind answer `needs_app` until fixed. |
| Too many formulas stay stale after an edit | L45b reports more than 30 percent left for the app | Try the second engine behind `FormulaEngine`; a stale cell is still never read as a number (R-170). |
| A site's form cannot be mapped or its final control is not recognised | Fewer than 27 of 30 fixture forms; live errands end as "handed over" | The errand fills what it can and the owner presses in the live view. Nothing is sent by a guess. |
| A sandboxed Mac app cannot ask Spotlight about a folder the owner chose | The first check of L47b returns no hits | The same interface is served by the helper of a node; L47b then waits for the node link of L30, and L47a is unaffected. |
| Pictures cost more than planned on one provider | `cost.picture` over 0.02 dollars, or E1 records a higher count of tokens | A smaller model copy for that provider; the note already keeps later turns free. |
