# L32. Runtime lane

| | |
|---|---|
| Phase | Codex: opened on 2026-12-25 (R-565); Antigravity: opened on 2026-12-27 (R-638); any other vendor: 6 |
| Size | M |
| Needs | Codex: E2 for Codex, L05, L07, L16, L39, L40; any other vendor: E2, L05, L28a |
| Unblocks | none; L33 waits for it only once it is opened |
| Branch | `lane/L32-runtime-lane` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
The owner can choose a vendor's own agent program, signed in with their own subscription, as the engine behind a bot in a
live conversation. The program runs unmodified as a child process and has only Xinu's tools, so the same rules, approvals
and audit apply. Unattended work uses it only under the owner's signed leave (R-637). If no vendor qualifies, the lane is
dropped and nothing else changes.

Terms: **ACP** (Agent Client Protocol) is JSON-RPC between a client and an agent program over standard input and output.
**MCP** (Model Context Protocol) is how an agent program calls tools offered by a server.

**Narrowed by L39 for Claude (2026-12-23, R-147).** Attended, owner-initiated Claude turns on the owner's plan are now
served by lane **L39** in Phase 1, which drives Anthropic's own unmodified Claude Code through the official Claude Agent
SDK behind `AgentRuntime`/`ModelClient` - the path Anthropic documents for its own tool
(`support.claude.com/en/articles/15036540`). So L32's Claude Code adapter is **not needed for ordinary attended use**; it
stays in this brief only for the ACP route and is built only if the owner later names a real task that L39's SDK path
cannot serve and E2 proves it for Claude. For Antigravity and for Codex see below. Everything L32 says about lockdown,
the tool-list check, the run token, the one tool executor, provider policy and "nothing private to a vendor that may
train" applies equally to L39; L39's brief restates them for the SDK path.

**Opened for Codex (2026-12-25, R-565).** A bot can use OpenAI's models on the owner's own ChatGPT plan. This part is
built now and does not wait for Phase 6. It differs from the ACP design below, and where the two differ the section
"Codex, as built" wins. Claude Code over ACP stays on demand.

**Opened for Antigravity (2026-12-27, R-638).** Three gates follow each other, as `E2-runtime-lane.md` says: a look without
a sign-in, the decision on its list, and the first sign-in with the owner present. The adapter over `agy acp`, with its own
loop, is built only after the second. The reading of the terms stands in R-638, with its date.

**When this lane is opened for another vendor.** A subscription login that would be nice to use is no reason. The owner names a real task
that failed on the native lane and that a vendor's program would have done (R-126). The designer writes run id, date,
error code and why no other way served into a list outside the repository, puts one neutral sentence and the
date in the notes of E2 and L32 in the public `PROGRESS.md`, and opens E2. This lane follows only when E2 passes. With
no such task at the Phase 6 gate both rows become `dropped`. L33 and the soak never wait for them.

**E2 decides next.** Read `spike-results/E2.md` before writing code. A vendor's adapter is built only if that file shows
all of these: a person read the vendor's terms, with the page address, the date and a clear yes for running the program
from another program, attended, on the owner's own login; the tool list can be read or is fixed by configuration; the
installed copy can be selected; E2's other pass criteria hold. Each vendor stands alone.

**Not for Antigravity** (R-638): no task has to have failed, no person has to read the terms again, and nothing live has
to pass before it is built. Its gate 2 in `E2-runtime-lane.md` lets it be built, the tests against the stand-in let it
be merged, switched off, and gate 3, with the owner present, lets it be used.

| What the file says | Do |
|---|---|
| All of it, terms read within the last 60 days | Build that vendor's adapter |
| All of it, but the reading is older | Ask the owner to read the terms again and record the new date first |
| Anything missing, unclear or "no" | Do not build or run that vendor |
| No vendor left | Set the row to `dropped`, record why under D05, keep `lane = runtime` refused in configuration. Do not look for another way to use the login |

## Read first
Only these. Do not load the rest of the plan.
- `02-architecture.md` section 6; `03-decisions.md` D05, D07
- `04-security.md` SEC-017, SEC-075, SEC-077, SEC-084, SEC-093, SEC-094, SEC-095, SEC-110, SEC-112, SEC-113, SEC-114;
  the row "Vendor runtime" in section 3.12; ST-10, ST-33, ST-38
- `06-verification.md` sections 4.1, 4.3 and 4.14, and the row "Runtime-lane sessions" in section 3
- `07-contracts.md` sections 2 (`runs`, `leases`, `sessions`, `usage`, `reservations`, `prices`, `accounts`), 3
  (`needs`), 5 (`sign_in`, `notice`), 7 (`AgentRuntime`, `Labels`, `DaemonModule`), 9, 11 (runtime-lane sessions, run
  limits), 12 (`runtimes/`)
- `08-rulings.md` R-015, R-022, R-029, R-042, R-063, R-068, R-070, R-074, R-101, R-114, R-117 (e), R-126
- "Interfaces" of L05 (`AgentRuntime` types, `ToolExecutor`), L06 (`PolicyEngine`), L16 (`EgressProxy.issue`), L28a (the
  sandboxed child), L12 (purge)
- `spike-results/E2.md`

## In scope
- An ACP client, protocol version 1 with version negotiation, behind `AgentRuntime`.
- One adapter for each vendor that passed. Settings that switch off everything of the vendor's own.
- The tool-list check, and Xinu's MCP server for children.
- Sandbox, settings folder, egress, session limit, idle stop, resume, transcript deletion, login expiry, and the
  summary used when a thread changes provider.

## Out of scope
- Any use of a subscription login in the native lane, any proxy that imitates an API, any change to a vendor's program.
- Reading, copying, refreshing or showing a login token. Any vendor's built-in tools, sub-agents, memory or web search,
  and its computer-use tool (L29's desktop session, native lane). So no session here has the larger prefix cap of R-072.
- Automations, watchers, digests, children (`spawn_task`), consults and `draft_message` writing calls on this lane
  **without the owner's signed leave** for that plan (R-637). With one they run by its rules, which L39b builds once for
  all plans; this lane adds none of its own.
- ACP version 2. External MCP servers for children: they come through Xinu's own `tool_call` (L28a).

## Interfaces
| Vendor program | How it speaks ACP | Selects the installed program | Settings folder |
|---|---|---|---|
| Claude Code | adapter `@agentclientprotocol/claude-agent-acp` | `CLAUDE_CODE_EXECUTABLE` | `CLAUDE_CONFIG_DIR` |
| Codex | not over ACP: its own documented `app-server`, JSON lines on standard input and output (R-565) | the pinned file in `runtimes/codex/<version>/` | `CODEX_HOME` |
| Antigravity | native, `agy acp` | absolute path | as recorded in E2 |

The adapters are Apache-2.0 dependencies pinned to the version E2 tested. The vendor programs are not dependencies: the
owner installs them.

```ts
// daemon/src/runtime/acp/
interface VendorAdapter {
  id: 'claude-code' | 'antigravity';           // the provider slug is `runtime-<id>`
  program: { path: string; signingIdentity: string; versions: string };   // absolute, pinned, tested range
  launch(s: { settingsDir: string; workDir: string }): { file: string; args: string[]; env: Record<string, string> };
  lockdown(): SettingsFile[];                            // the documented settings that switch things off, from E2
  toolProof: 'reported' | 'fixed';                       // how E2 proved the tool list
  tokenChange: 'live' | 'process_per_turn';              // whether a live session can take a new run token, from E2
    removedToolFails(s: RuntimeSession): Promise<boolean>; // calls a tool that lockdown() removed, the way E2 recorded
  reportedTools(e: AcpEvent): string[] | null;           // where this vendor reports its list, when it does
  hosts: string[];                                       // the vendor's own hosts, from E2
  isLoginExpired(e: AcpEvent): boolean;
}
interface RuntimeSession { leaseId: string; threadId: string; sessionNo: number; vendor: string; acpSessionId: string;
  state: 'starting' | 'live' | 'idle' | 'stopped'; pid?: number; startedAt?: number; lastTurnAt: number }
interface ChildToolServer {                              // Xinu's MCP server, daemon/src/mcp/server.ts
  open(s: RuntimeSession): Promise<{ command: string; args: string[] }>;    // the bridge the vendor starts
  bind(leaseId: string, runId: string): void;  unbind(leaseId: string): void;   // a new token for each turn
}
function buildHandover(threadId: string):
  Promise<{ summary: string; lastExchange: CanonicalMessage[]; labels: Labels }>;
```

**ACP calls used:** `initialize`, `session/new`, `session/load`, `session/prompt`, `session/cancel`, `session/update`,
`session/request_permission`. The client declares no file-system and no terminal capability.

**MCP server:** `tools/list` and `tools/call` only. It offers the 18 always-loaded tools and the bot's pins, with the
same names, schemas and limits as in the native lane; the rest are reached through `tool_search` and `tool_call`.

**Tables, no new columns.** `runs.lane = runtime`. `leases`: `kind = runtime_session`, `resource = <vendor>:<threadId>`.
`accounts`: `kind = provider`, `state`. `policy_items`: one `provider_entry` for each vendor, with the conditions of the
"Vendor runtime" row and `trains`, which starts as `unknown`. `usage`: `provider = runtime-<id>`, `units = {"plan_turn":
1}`, and tokens where the vendor reports them. The price of a turn is what the owner states: zero for a plan, as a row
of `prices` with source `owner`, entered when the vendor is turned on. Without that row the turn is refused with
`price_unknown`; code never infers zero.

**Module** (R-101): `runtime`, not core. It registers one `AgentRuntime` for each vendor and provides `childTools`
(`ChildToolServer`); it requires the ports of L03, L05, L06, L12, L16 and L28a under "Read first". While it is off, a
bot set to a vendor answers with its native model where policy allows.

**On disk**, mode 0700, on the sensitive path list, never in a backup set:

| Path | Holds | Mark |
|---|---|---|
| `runtimes/<vendor>/settings/` | The vendor's own state and login; settings files the daemon writes | content |
| `runtimes/<vendor>/sessions/<threadId>/` | `work/` (an empty working folder), `session.json` (a `RuntimeSession`, no secrets), `token` | content |
| `run/m-<8 characters>.sock` | The session's socket; its path must stay under about 100 bytes | metadata |

## Behaviour
### Starting, tools and policy
| # | Rule |
|---|---|
| 1 | **When it may run.** A turn uses this lane only if the bot's model names a `runtime-` provider, `runs.source` is `owner`, the run is attended and it has no parent; or if a leave of the owner covers it (R-637). Anything else is refused before a child starts, and the bot's native model is used if policy allows it. |
| 2 | **Provider policy.** Before every prompt the labels of the whole context are checked against the provider list of every space that contributed (R-029). Work is off by default. A vendor the spaces do not allow is not used, and the run moves to an allowed provider or stops with `provider_not_allowed`. |
| 3 | Before each start the daemon checks the program's path, signing identity and version. A version outside the tested range is refused with a `notice` card until the lockdown and tool-list tests pass for it. The daemon never updates a vendor program, and automatic updates are switched off in its settings. |
| 4 | **Lockdown.** The child gets a built-from-scratch environment with no API key variable, so a run cannot be billed to a key. Settings files are rewritten from `lockdown()` before each start. The owner's normal vendor folder is outside the sandbox and is never read. |
| 5 | Built-in tools, hooks, plug-ins, project instruction files, sub-agents, web search and the vendor's own MCP servers are off. Only documented settings are used. |
| 6 | **Tool list.** The expected list is exactly the tools of Xinu's MCP server. With `toolProof: 'reported'`, the reported list is compared after start and again when the runtime reports a change; a missing list, an extra tool or a missing tool stops the session. With `'fixed'`, a call to a tool that the settings removed is made at the start of each session, before any text of the owner's, and must fail (R-068). The digest of the settings files is checked before each start and each turn. A call that works, or a changed digest, stops the session. Prompts are sent only after a match. A stop writes an audit row and shows a `notice` card. |
| 7 | `session/request_permission` is answered "allow once" for a tool on the expected list and "reject" for anything else. A rejected request also stops the session. This answer carries no authority: the policy engine decides at the tool call. |
| 8 | A tool event in the ACP stream with no matching call at Xinu's MCP server within 10 seconds of its completion stops the session as a mismatch, under either kind of proof. |
| 9 | **Run token.** The vendor starts a small bridge program that connects to the session's socket and shows the token from the `token` file. Tokens are never in arguments or the environment. Each turn gets a new random token bound to that run, bot and space. The old one is refused from the moment the turn ends. With `tokenChange: 'live'` the bridge reads the file again for each call. With `'process_per_turn'` the child is stopped when the turn ends, and the next turn starts one with the new token and `session/load`. |
| 10 | Every `tools/call` goes through the one tool executor, so policy, labels, digests, step limits and audit are those of the native lane. The run comes from the token, never from the child. |
| 11 | If a call needs an approval, the server waits 45 seconds, then returns `needs_approval` with the action id, so that the vendor's own tool timeout does not matter. The turn ends and the run waits in `needs_owner` with `needs: approval`, holding no worker lease. The decision resumes it under a new lease generation: the stored action is dispatched once and its result starts the next turn. A draft the owner sends from its card is dispatched by the engine, and the run only receives the result (R-013). |
| 12 | Prompts and tool results pass the redactor before they reach the child. |
| 13 | **Sandbox.** The child may write only to its `settings/` and `sessions/<threadId>/` folders. It cannot reach the helper, Apple events, other processes, the rest of the data folder or other sessions. It may use the login store E2 recorded for that vendor and no other Keychain item. No sandbox means no start. |
| 14 | Its only network route is a proxy credential issued with that vendor's `hosts`. A refused host is logged and shown in health. Code never widens the list. |
| 15 | The daemon never opens the login file or Keychain item, never decrypts the vendor's traffic, and never logs the vendor program's error output without the redactor. |

### Sessions, deletion and login
| # | Rule |
|---|---|
| 16 | **Sessions.** At most 2 are live. For a third, the longest-idle session is stopped. If both are in a turn, the new run stays `queued` with a progress line. Two threads never share a session. |
| 17 | An idle session is stopped and resumed on the next owner message with `session/load`. If resume fails, a new session starts from `buildHandover`, and the thread shows that this happened. |
| 18 | The first prompt of a session carries the frozen system prefix, by the vendor's documented system-prompt setting if E2 found one, otherwise as the first block. Volatile context rides on the newest message, as in the native lane. |
| 19 | **Interrupt and steer.** `interrupt` sends `session/cancel` and kills the process group after 5 seconds. Steering is cancel and prompt again: the turn is cancelled, tool calls in flight settle, and a new turn starts with the new text and a new token. |
| 20 | If the child dies during a turn, tool calls already dispatched finish under the engine's rules. The run ends as `failed` with `provider_error`, or `outcome_unknown` if an effect is unproved. Code never sends the prompt again. |
| 21 | After a daemon crash, start-up kills runtime children recorded by process id and start time, before any new session. |
| 22 | A usage-limit answer ends the turn as `provider_quota`, with the reset time where the vendor gives one. The daemon never accepts an offer to continue on paid credit. The step limit of contracts section 11 counts tool calls. A session over 1.2 GB for a minute is stopped when its turn ends. |
| 23 | **Deletion.** When a thread is archived or reset, its session folder and the vendor's local transcripts for it are deleted. A nightly sweep removes leftovers. |
| 24 | **Purge.** These folders hold copies the vendor's format does not let code edit. A purge that touches a thread stops its session and deletes its folder and transcripts; the next turn starts a new session from `buildHandover`. `runtimes/<vendor>/` is registered with L12's `Purger.place`, whose `remove` maps refs to threads. A restore brings none of it back. |
| 25 | Pause and stop kill all runtime children. The phone and CLI show which lane and vendor answered. |
| 26 | **Login.** When the login has expired the account becomes `needs_sign_in`, the run waits with `needs: sign_in`, and an engine-made `sign_in` card appears. The owner signs in at the Mac, in the vendor's own flow and the dedicated folder, then answers "done at the Mac". The daemon learns only "signed in" or "not", from the program's status command. No secure form is offered for this. |
| 27 | **Changing provider.** It happens between turns only. The next engine gets the system prefix, a summary of at most 1,500 tokens, and the last exchange, never another vendor's opaque state. The bot's background model writes the summary from Xinu's own log; if it fails, the log's compacted form is used. The labels are carried over in full, and rule 2 applies to the new provider. |

### Nothing private to a vendor that may train
28. **The gate** (R-114). `trains` of a vendor's entry is `no` only when the owner signed it so, because their contract
    says it. With `yes` or `unknown` nothing labelled `private` reaches the child, on any path. Code checks at four
    points: before each prompt; before `session/load`, over the labels of the stored session; before a handover; and
    **before each tool result is returned** through `ChildToolServer`.
29. **A later result that is private.** The context may be clean when the turn starts and the tool output not. The
    result stays in the daemon: the child gets `provider_not_allowed` and no text, title or count. The turn is
    cancelled, the result is stored in the canonical history, and the run goes on once with an allowed native provider,
    from that history and without calling the tool again. With no such provider it stops with `provider_not_allowed`.
    The thread says in one line that the vendor was left out and why.
30. A result whose labels are missing counts as `private`. The titles of tool events, progress lines and error text that
    go to the child pass the same check.
31. When an entry becomes stricter, live sessions of that vendor stop at once, and folders whose labels it may no longer
    hold are deleted as in rule 23.

### From the security reviews
These rules come from the security reviews (`08-rulings.md`, section 20). They add to the rules above and win where they
differ.

| # | Rule |
|---|---|
| S1 | **The child runs in the sandbox (R-272, SEC-094).** A session starts in L07's command sandbox: it writes only to its settings folder and its workspace, reads no other home folder, and has no network but the proxy with its vendor's host list. Until the sandbox and the proxy hold on the host, the lane is off for real data and says so in health. |
| S2 | **Nothing private in arguments (SEC-303).** The prefix, the memory files and the task reach the child through its standard input or the protocol, never as an argument or an environment value. `HOME` and `PATH` are built for the child and are not the caller's. |
| S3 | **Transcripts go at archive and at purge.** The session folder is deleted as one unit when its thread is archived and when it is purged, and a start sweeps folders whose thread is gone. |

### Codex, as built (R-565)
OpenAI's Codex runs on the parts of L39: `ClaudePlanRuntime` drives any `SubscriptionSession`, and
`daemon/src/runtime/codex-plan/` supplies one that speaks the program's `app-server`. The policy, labels, run token,
digests, pictures, step limits and audit are the same code for both plans. `spike-results/E2.md` holds the terms and what
was seen of the real program.

| # | Rule |
|---|---|
| C1 | **Attended, or under a leave.** A message that the owner has just written is answered on this plan. Automations, watchers, digests, children and unattended sends are only under the owner's signed leave for it (R-637); else the resolver takes the next allowed way, says so in the one line, and asks only when nothing is left. What holds for a run after a break is R-584. |
| C2 | **The program is pinned.** Version and sha512 of each package and the digest of the whole tree stand in `codex-pins.json`; the program has no digest of its own there. It is fetched only once the owner has chosen to sign in to OpenAI or orders it, through the one guarded way out. A daemon that starts fetches it only when somebody is signed in at this plan and the pinned version is not there, as after an update. Its bytes are checked against the pins before it is first run, file by file, and again at each start of the daemon. Before each start of the program there is only a quick look: that every file is there with its size and its time. Its own update check, telemetry, crash reports and feedback are off in its settings, and their hosts are refused at the proxy. |
| C3 | **Who raises the version.** A change of this repository, never the installation and never the program: new pins, then `tools/check-codex.ts` on a runner (Linux and macOS), which installs with the shipping installer, prints the digests, starts the real program without a login and runs the same look at the real tool list as every turn. It reaches an installation with an update that the owner signs (L86). |
| C4 | **The order is the lock.** Limits are read; then a look: a thread with a made-up text is pointed at a stand-in of ours on the loopback, which records what tools the program really offers a model, in two rounds. It asks for none that was not offered; what becomes of such a call was seen once in the real program (`spike-results/E2.md`), and C5 ends the turn at one. Then the real thread must confirm that it is isolated, has no surroundings of the machine and carries the settings we sent. Only then does the first word of the owner go in. Anything else ends the process and the turn. |
| C5 | **During the turn** a call of a tool that was not offered, a request for a command, a file, a permission or an input, an item of a kind that we do not know, or a changed model or setting ends the program at once. |
| C6 | **Settings.** Every built-in tool, plug-in, skill, hook, app, memory, web search and project file of the program is off through documented settings, passed at each start with strict checking, so that an unknown key is an error and not a silence. |
| C7 | **Folders.** One settings folder for each account, `runtimes/logins/codex/<account>`, mode 0700, that no tool of a bot can reach. Each run gets an empty home and an empty folder of its own, which go when it ends, with the program's logs and session files. `runtimes/` is in no backup, and a purge clears it as a whole. |
| C8 | **Network.** The proxy lets the program reach OpenAI's named hosts and nothing else; the loopback port of the stand-in is open for the look alone. On a Mac it may also ask the service that keeps the settings of all programs, since it ends when it cannot; it is told none of them (`asksPreferences`, `spike-results/E2.md`). |
| C9 | **The sign-in** is the program's own, with a one-time code on OpenAI's page. The daemon passes on the page and the code, and learns only "signed in", the plan and a masked address. A sign-in with a key is refused, since that would bill per use. Signing out ends what runs with it, tells the vendor, and takes away the folder, the notes and the holds; it works also for an account that is on its way out, and as often as it is asked. When the vendor has not heard it, nothing uses the login from the word of the owner on, and it is told again for a day; then all of it is removed here and the owner is told where to end it at the vendor (`PlanLogins`). The page and the code are shown only to a device that may begin a sign-in. An account that stays needs the plan-only statement signed anew, since the next login can have another bill. |
| C10 | **Limits.** At the plan's limit the profile cools until the time that the program names. Paid credits are never used: a turn that would draw on them is refused before it starts. The program's own call that spends a reset is never made. What is left is one of three things: enough, used up, or not known; only with "enough" does a turn begin. A limit ends the turn in one way however it shows: before the turn, in the refusal, ahead of the refusal, or by a program that dies or falls silent after "too many". The owner's next model is asked as long as no word of the turn was shown and no tool of it ran; after that the owner reads why it stopped. The program says what is left only between two requests, so one request that is already on its way when the plan is used up can slip through, and nobody can call it back. A model that the vendor refuses to this plan is passed over for a day, and the others of the plan stay as they are. |
| C11 | **Training.** Until the owner has confirmed that the switch "Improve the model for everyone" in ChatGPT's settings is off, nothing but public data goes to this plan: no conversation of a space, and nothing labelled `private`. It is asked once, while signing in. That is the owner's word: the program cannot tell us. |
| C12 | **Models** come from the program's own list for the signed-in plan. One that fails the look is not offered. The size of its window is the program's own statement; the longest answer is not told, and so not given. |

## Files
- For Codex: `daemon/src/runtime/codex-plan/`, `daemon/src/models/plan-door.ts`, `daemon/src/runtime/plan-logins.ts`,
  `tools/check-codex.ts`; tests in `daemon/test/runtime/codex-plan/` with `daemon/test/support/fake-codex.ts`, a stand-in
  that can lie
- `daemon/src/runtime/acp/`: `client.ts`, `session.ts`, `supervisor.ts`, `toolcheck.ts`, `handover.ts`,
  `vendors/<id>.ts`; `daemon/src/mcp/server.ts`; `daemon/src/mcp/bridge/`
- Vendor logins through L34's `LossList.source`, one `LossItem` for each
- `daemon/test/runtime/` with `fake-acp-agent.ts`, a scripted ACP program that can lie about its tools, call unknown
  ones, stall, die and report an expired login; `evals/live/runtime/`

## Tests to write first
| Test | Level | Proves |
|---|---|---|
| `lane_eligibility` | unit | Every mix of source, attended, parent, origin, leave and space; without a leave only an attended owner turn passes, with one also what R-637 names |
| `provider_labels` | integration | A thread whose labels hold a space that does not list the vendor sends it no prompt |
| `private_never_reaches_vendor` | integration | With `trains` `unknown` and `yes`: a private prompt, a resumed session, a handover and, in a turn that began clean, a tool result with a canary. The recording child receives none of it, the effect of the tool happens once, and a native provider finishes the run. With a signed `no` all four pass. An entry made stricter in mid-session ends it |
| `plan_price` | integration | No price row: `price_unknown` before a start; a zero from the owner: the turn runs and books 0; a price is never written by code |
| `daemon.runtime` | integration | The built daemon answers an owner message through the fake agent; with the module off the native model answers |
| `toollist_match` | integration | Extra, missing, renamed, late-added and absent lists, and under `fixed` a removed tool that works or a changed settings file, all stop the session before a prompt (ST-38) |
| `all_calls_through_policy` | integration | With a blocking engine and with a throwing one, zero effects (ST-10); each ACP tool event has one log row |
| `hostile_settings` | integration | Hooks, servers and instruction files in the normal and working folders do not load (ST-38) |
| `token_binding` | integration | In both `tokenChange` modes: another bot's token, last turn's token and none are refused; no token in arguments or environment (ST-38) |
| `steer_is_cancel_and_prompt` | integration | One cancel, one new prompt, a new token, no repeated tool call |
| `approval_wait` | integration | A late approval gives one dispatch and a new turn; denial and expiry give none |
| `sandbox_child` | integration (Mac) | No access to messages, screen, helper, other sessions or the owner's vendor folder (ST-33) |
| `egress_vendor_only` | integration | Only listed hosts connect; the provider hosts of the native lane do not |
| `caps_and_idle` | integration, fake clock | Two live, a third queued or replaces an idle one; idle stop; resume; fallback to the handover |
| `crash_child`, `crash_daemon` | integration | 100 kills: no repeated effect, no orphan process, no repeated prompt |
| `login_expired` | integration | Card, waiting run, resume after sign-in; a canary token appears in no log, row or event |
| `purge_runtime` | integration | A canary in a purged thread is gone from its session folder and transcripts |
| `handover_golden` | unit | Exact shape, size cap, labels carried, no opaque state |
| `child.sandbox_args_transcripts` | integration | ST-38's new part: a canary in the prefix is in no argument or environment value of the running child; reading another home folder, writing outside its two folders and calling another host are refused; no session folder is left after archive or purge |

## Gate
| Command or step | Where | Passes when |
|---|---|---|
| `pnpm test:area runtime` and `pnpm test:area mcp` | Local and pull request | All green against the fake agent |
| Policy and model suites and the injection corpus through the fake agent | Pull request | Same result as in the native lane |
| Owner-present check per vendor, on a development Mac | Local | E2's bypass and routing tests rerun on the finished code: 0 effects outside the policy engine, 0 unmatched tool events; the task that opened the lane succeeds. For Antigravity there is no such task, and this row and the next are its gate 3: they allow its use and are no condition for merging |
| Same check | Local | At or under 1.2 GB a session, at most 2 live, resume keeps an earlier fact, the vendor's usage page shows plan use only |
| Host script, one idle hour after the last turn | Local | No runtime child process |

Each vendor passes or fails this gate by itself. One that fails is left out and the others stay.

## Security requirements
| Id | How |
|---|---|
| SEC-020, SEC-023, SEC-114 | One executor for both lanes; the run context comes from the token; calls are validated. |
| SEC-024, SEC-025 | Tool results label the thread; a handover carries the labels. |
| SEC-017, SEC-047, SEC-084 | Absolute path, pinned identity; clean environment; no secret in it or in arguments. |
| SEC-075, SEC-077 | Proxy only; default-deny sandbox; no sandbox means no start. |
| SEC-093 | E2's conditions, lockdown settings, tool-list check, stop on any difference. |
| SEC-094 | Own settings folder, own sandbox, vendor hosts only, transcripts deleted, token never touched. |
| SEC-095 | A socket for each session with a token bound to one run that changes every turn. |
| SEC-101 | A purge deletes the vendor's copies of the thread. |
| SEC-110, SEC-112, SEC-113 | Whole-context provider check; rules 28 to 31, each tool result included; no silent fallback; redactor on everything sent. |
| SEC-121, SEC-127, SEC-128 | Step limits; pause and stop kill children. |

## Audit notes
1. Find an effect that skips the policy engine: a built-in tool under another name, a sub-agent, a hook, a project file,
   a tool that appears after the first check, an update of the vendor program between two turns.
2. Use an old token, a token from another session, and two bridges at once.
3. Search code, logs and tests for anything that reads the login, including error output and crash files.
4. Start a turn from an automation, a child run, a consult and a webhook. None may start a child process.
5. Check what stays on disk after a thread is archived, reset and purged.
6. Start a clean turn and make its third tool call return private text: look for it in the child's input, its transcript
   and the bridge.

## Defaults for open points
| Point | Default |
|---|---|
| Idle stop | 10 minutes |
| Sign-in | "Set up" in the apps, or `xinu runtime login <vendor>`, by the owner; both only start the vendor's own login command (R-579) |
| Vendor order when several passed | The owner's choice in `BOT.yaml`; none is chosen by default |
| Model names; cold start limit | From the list the runtime reports, never hard-coded; 30 seconds, then `provider_error` |
