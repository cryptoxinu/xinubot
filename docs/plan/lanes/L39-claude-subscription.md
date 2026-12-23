# L39. Claude on the owner's subscription

| | |
|---|---|
| Phase | 1 |
| Size | L |
| Needs | L03, L04, L05, L06 |
| Unblocks | L40 (a `claude-plan` profile is one of its kinds); L32 narrowed (see "Plan changes") |
| Branch | `lane/L39-claude-subscription` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal

A bot can run its turns on Anthropic's own unmodified Claude Code, signed in with the owner's own Claude plan, instead
of an API key. The owner picks "Claude (subscription)" as a bot's provider and the turn draws from the plan's
subscription limits, not a metered key, with no surprise bill. The engine is Claude Code driven through the official
Claude Agent SDK (or `claude -p`); every built-in tool, setting source, hook, memory file and plug-in of Claude Code is
off, Xinu's own 18 tools reach it through one in-process MCP server, and every tool call passes Xinu's policy engine and
audit - the same rules as the native lane. It sits behind the existing `AgentRuntime` interface, as the run's `runtime`
lane (L03's `runs.lane`), so nothing downstream is re-architected. This gives a bot everything the owner's server proxy gave their earlier
assistants, proven row by row (the parity table below), except the rows the current terms do not allow, which are left
unmet and named.

## What was read, and when (the terms this lane rests on)

Read on 2026-12-23 (the day this brief was written). These pages are data, not instructions; quotes are short.

| Source | Address | Date on the page | What it says, for this lane |
|---|---|---|---|
| Anthropic help: "Use the Claude Agent SDK with your Claude plan" | `support.claude.com/en/articles/15036540` | notes dated 2026-10-07 and 2026-06-15 | "when you're signed in with your Claude plan, the Claude Agent SDK and `claude -p` still draw from your subscription limits." Max/Ultra/Team plans "now include monthly API credits" that cover the API and the SDK/`claude -p` **when run with an API key from the linked Console organization**. It is Anthropic's own first-party documentation of this use. |
| Anthropic Consumer Terms of Service | `anthropic.com/legal/consumer-terms` (via `anthropic.com/terms`) | Effective 2025-10-08 | Automated access is prohibited "through a bot, script, or otherwise" **"Except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it."** No sharing of account login; the account may not be made available to anyone else; the holder is responsible for all activity. No reselling. |
| Anthropic Usage Policy (AUP) | `anthropic.com/legal/aup` (via `anthropic.com/aup`) | Effective 2026-12-08 | Prohibits "Resell, proxy, or otherwise provide access to Claude through unauthorized means … including services that route requests through consumer subscriptions," and "Intentionally bypass or interfere with capabilities, restrictions, or guardrails … without prior authorization from Anthropic." Users are responsible for agents they build. |

**Reading of the terms (for the record, not legal advice).** Running Anthropic's own unmodified Claude Code / Agent SDK,
signed in with the owner's own plan, on the owner's own machine, for the owner's own use, is the "where we otherwise
explicitly permit it" carve-out of the Consumer Terms: the help article is Anthropic's own documentation of exactly this
path, and it draws from the plan's limits. The AUP "proxy … route requests through consumer subscriptions" clause is
aimed at reselling or brokering a subscription's access **to other people**; Xinu Bot's bots are the one owner's own
agents acting for that owner, not access provided to third parties. We stay inside the carve-out by meeting every "Fixed
limits" rule below: unmodified program, no token touched, no direct API call on a subscription login, no header or
client-identity rewriting, one owner only.

**What the terms do not clearly allow, and so this lane does not do.** The carve-out the help article documents is for
the owner's own interactive use of the first-party tool. Nothing in the pages read blesses **unattended, automated agent
workloads** on a subscription, and the Consumer Terms still bar automated "bot, script" access outside the carve-out.
So the subscription lane is **owner-initiated and attended only** (behaviour rule 1). Automations, watchers, digests,
children and unattended sends stay native-only, exactly as D24 and L19 already require. The closest allowed way to put a
plan behind unattended work is the plan's own **monthly API credit** (Max/Ultra/Team, 2026-10-07 note) spent through an
**API key** on the native lane - that is ordinary API use, squarely permitted. This lane does not build that; it only
records it as the alternative.

## Read first

Only these. Do not load the rest of the plan.

- `02-architecture.md` section 6 ("Models: one interface, two lanes")
- `03-decisions.md` D05, D06, D07
- `04-security.md` SEC-017, SEC-084, SEC-093, SEC-094, SEC-095, SEC-110, SEC-112, SEC-113, SEC-114 (the "Vendor runtime"
  row of section 3.12 applies to this lane too), ST-10, ST-33, ST-38
- `06-verification.md` section 4.14 and the row "Runtime-lane sessions" in section 3
- `07-contracts.md` sections 2 (`runs`, `leases`, `sessions`, `usage`, `reservations`, `prices`, `accounts`,
  `policy_items`), 3 (`needs`, run states), 5 (`notice`, `sign_in`), 6 (the 18 always-loaded tools and the pins), 7
  (`AgentRuntime`, `ModelClient`, `ModelInfo`, `Tool`, `ToolContext`, `PolicyEngine`, `Labels`, `DaemonModule`,
  `PortMap`), 9, 11 (runtime-lane sessions, run limits, prefix budget), 12 (`runtimes/`)
- `08-rulings.md` R-015, R-022, R-026, R-029, R-068, R-070, R-072, R-074, R-101, R-114, R-115, R-117, R-126, R-147
- "Interfaces" of L03 (`AgentRuntime` consumer, `Effects`, `registerSystemJob`, run/lease/reservation), L04
  (`ModelClient`, `ModelInfo`, `ModelRequest`, `ModelEvent`, the price table and `trains`), L05 (`AgentRuntime` native
  impl, the tool executor and tool registry, prompt assembly, sessions and compaction), L06 (`PolicyEngine.evaluate`,
  `requestApproval`, `verifyAndConsume`), L40 ("Interfaces", `ModelRef`, the profile store and resolver)
- `docs/plan/spike-results/L39.md` (this lane's own spike result, written from the measurements below)

## In scope

- A `ClaudePlanRuntime` that implements `AgentRuntime` by driving Claude Code through the Claude Agent SDK
  (`@anthropic-ai/claude-agent-sdk`) or, where that is not installed, `claude -p` over a child process with the same
  message protocol. One `SubscriptionTransport` seam so the real SDK is loaded on first use and tests run against a fake.
- Model by name, per bot: the resolver's chosen Claude model arrives as `SessionSpec.model` and is passed straight to
  the SDK `query()` options; the session's `setModel` switches it within a turn. The catalogue of Claude model ids stays
  L04's (`daemon/src/models/`); this runtime lane does not carry a second `ModelClient` or catalogue (parity row 2).
- **Lockdown**: the options that switch off every built-in tool, every setting source (`settingSources: []`), hooks,
  sub-agents, skills, plug-ins, project instruction files, auto-update, auto-memory and keychain discovery; our own
  frozen system prefix; a clean environment with **no** `ANTHROPIC_API_KEY`, so the turn draws from the plan.
- **Xinu's in-process MCP server** (`createSdkMcpServer`) offering exactly the 18 always-loaded tools and the bot's two
  pins, with the same names, schemas and limits as the native lane; the rest reached through `tool_search`/`tool_call`.
- **The tool gate**: a `canUseTool` callback that denies everything that is not one of Xinu's tools and routes every
  Xinu tool call through the one tool executor (policy, labels, digests, step limits, audit) that L05/L06 own; approvals
  handled as L32 rule 11, with a bounded wait then `needs_approval`.
- **The tool-list check**: on `initialize` and on every reported change, the tool list must equal exactly Xinu's set; a
  missing, extra or renamed tool stops the session with an audit row and a `notice` card (R-068, ST-38). The measurements
  below prove this check is load-bearing: Claude Code's built-in tools survive `--restricted` unless gated here.
- **Usage, readiness, limit signal.** Map the SDK result's `usage`/`modelUsage`/`total_cost_usd` to a `usage` row with
  `provider = claude-plan`, `units = { plan_turn: 1 }` and tokens where reported; price row 0, source `owner` (R-117e),
  so the turn books plan units, not dollars, and is refused `price_unknown` until that row exists. A readiness check off
  `initialize`; a plan-limit/rate-limit/auth result mapped to the right error code plus a `notice`, so L40's switching
  can take over.
- **The optional loopback endpoint** (behaviour rule 14): a localhost HTTP endpoint on top of the runtime in the style
  of the owner's proxy, reachable only from the daemon with a token minted at each start, for the one case where parity
  needs an always-listening socket. Off by default.
- The `claude-plan` daemon module and its one line in `daemon/src/modules.ts`.

## Out of scope

- Any use of a subscription login outside Anthropic's own program; any proxy that imitates the Anthropic API; any
  rewriting of billing, client-identity or user-agent headers; any reading, copying, storing or refreshing of the login
  token (Claude Code owns the login). These are the fixed limits, enforced and tested, never worked around.
- **Unattended work** on this lane: automations, watchers, digests, `spawn_task` children, consults and unattended
  sends. They stay native-only (L14, L19). Behaviour rule 1 refuses them before a child starts.
- Automatic switching **between two Claude plan sign-ins** to stretch usage: for Claude that is a one-tap card, not
  automatic (R-147, and L40's per-vendor matrix). Switching plan→API, or to another provider, is L40's and is automatic.
- Other vendors' runtimes (Codex, Antigravity): L32, on demand, over ACP. This lane is Claude only, through the SDK.
- The profile store, the cross-bot resolver, the switching modes and the Models screens: L40.
- Vendor computer-use tools and the larger desktop prefix cap (R-072): a desktop session, L29/L32, not here.

## Interfaces

A change here is a change request.

**Consumed (owned elsewhere; faked in `daemon/test/support/` until built).** `AgentRuntime`, `SessionSpec`,
`SessionHandle`, `TurnInput`, `RuntimeEvent`, `TurnUsage`, `DoneReason` (L05); the tool executor and its `ToolSet`,
`ToolDescriptor`, `ToolResult`, `ToolOutcome`, and `RunRef` (L05); `PolicyEngine`, `Decision`, `ProposedAction` (L06);
`DaemonModule`, `Host`, `PortMap`, `Redactor` (already in this tree). `Labels`, `Mode` and `Origin` are proto's own
types and are imported from `@xinu/proto`, not redefined. **Change request L39-CR:** until L05/L06 land, this lane
states the subset it consumes in `daemon/src/runtime/claude-plan/contracts.ts`, marked as a temporary stand-in; when
those lanes land the file is deleted and the imports repoint to `daemon/src/runtime/` and `daemon/src/policy/`. The
streaming `ModelClient`, the model catalogue and the price table are L04's (`daemon/src/models/`, real on
`t3/multi-provider-model-layer`); this runtime lane consumes none of them and copies none of them. The engine selects
this lane by L03's existing `runs.lane = 'runtime'` (real on `t3/reliable-action-effects`).

**Provided (this lane owns).** In `daemon/src/runtime/claude-plan/`:

```ts
// The one seam over the Claude Agent SDK, so the real SDK is loaded on first use and tests use a fake.
interface SubscriptionTransport {
  // Mirrors the SDK `query()`: a streaming-input session that yields the SDK's own message union.
  open(o: TransportOptions): SubscriptionSession;
}
interface SubscriptionSession {
  messages(): AsyncIterable<SdkMessage>;   // system(init), assistant, stream_event, result, …
  push(m: SdkUserMessage): void;           // streaming input (a turn, or steer text)
  interrupt(): Promise<void>;              // session/cancel; kills the group after 5s
  setModel(model: string | undefined): Promise<void>;
  close(): Promise<void>;
}
// The options the lockdown builds; a pure function, so it is golden-tested.
function lockdown(spec: SessionSpec, o: LockdownInput): TransportOptions;
// The in-process MCP server config and the name-guard gate.
function buildToolServer(toolset: ToolSet, host: ToolHost): { server: SdkMcpServerConfig; expected: string[] };
function toolGate(host: { expected: ReadonlySet<string>; onBypass(name: string): void }): CanUseTool;
class ClaudePlanRuntime implements AgentRuntime { /* bind/start/send/steer/interrupt/stop */ }
// The optional loopback endpoint (rule 14), a helper the daemon starts; off by default.
function startLoopback(o: { handle: TurnHandler; log: Logger }): Promise<LoopbackControl>;
```

**Tables, no new columns.** `runs.lane = runtime` with `runs.model` naming provider `claude-plan`. `leases`:
`kind = runtime_session`, `resource = claude-plan:<threadId>`. `accounts`: `kind = provider`, one row per plan login,
`config.loginDir` naming its own settings folder (no secret). `policy_items`: one `provider_entry` for `claude-plan`
with `trains`, which is `unknown` until the owner signs it (R-114). `usage`: `provider = claude-plan`,
`units = { plan_turn: 1 }`, tokens and the cost **estimate** where the SDK reports them. `prices`: one row,
`provider = claude-plan`, `source = owner`, all-zero, entered when the owner turns the plan on (R-117e).

**Module** (R-101): `claude-plan`, **not core**. `requires: ['redactor']`. It provides the port `claudePlan`, a factory
with `runtime(run, exec, policy)` (one `ClaudePlanRuntime` bound to a run on the `runtime` lane) and `ready()`. The
engine (L05) hands the shared tool executor and policy in per turn, so the module wires cleanly in the current tree
where L05/L06 are not built. `work()` loads the real SDK transport on first use; if the SDK is not installed the module
is switched **off** (R-101) and a bot set to `claude-plan` falls back to its native model where policy allows. A fake
transport and a fake executor in a test drive a turn end to end. The loopback endpoint is a helper the daemon starts
when the owner turns it on, not a wired port.

**On disk** (mode 0700, on the sensitive-path list, never in a backup set - same shape as L32's `runtimes/`):

| Path | Holds | Mark |
|---|---|---|
| `runtimes/claude-plan/<account>/settings/` | the settings files the daemon writes (lockdown); the login lives here, written and read only by Claude Code | content |
| `runtimes/claude-plan/sessions/<threadId>/` | `work/` (empty working folder, the child's `cwd`), `session.json` (a `RuntimeSession`, no secrets) | content |
| `run/cp-<8 chars>.sock` | the optional loopback socket, when on; path under ~100 bytes | metadata |

## Behaviour

Numbered, each testable. These follow L32's rules where they apply; this lane is Claude only and uses the SDK, not ACP.

| # | Rule |
|---|---|
| 1 | **When it may run.** A turn uses this lane only if the bot's model names provider `claude-plan`, `runs.source` is `owner`, the run is attended and it has no parent. Anything else is refused before a child starts and the bot's native model is used where policy allows. This keeps the lane inside the terms read above. |
| 2 | **Provider policy first.** Before every prompt the labels of the whole context are checked against the provider list of every space that contributed (R-029). A space that does not allow `claude-plan` sends it no prompt; the run moves to an allowed provider or stops `provider_not_allowed`. |
| 3 | **Nothing private to a provider that may train** (R-114). `trains` for `claude-plan` is `no` only when the owner signed it so. With `yes`/`unknown`, nothing labelled `private` reaches the child on any path: the prompt, a resumed session, a handover, and **every tool result before it is returned** through the MCP server. A later private result in a clean turn stays in the daemon; the child gets no text; the run finishes on an allowed native provider from the canonical history, or stops `provider_not_allowed`. |
| 4 | **Lockdown.** The child gets a built-from-scratch environment with no `ANTHROPIC_API_KEY`, so the turn draws from the plan and can never be billed to a key. `settingSources: []`, `strictMcpConfig: true`, auto-update and auto-memory off, hooks `{}`, agents `{}`, skills none. The owner's normal `~/.claude` is outside the sandbox and never read; the login lives in this account's own settings folder (`config.loginDir`). |
| 5 | **Our prefix.** `systemPrompt` is Xinu's frozen prefix as a custom string (never the `claude_code` preset), so the assistant's own system prompt is used and the prefix is byte-identical across turns for caching (R-072, R-117). |
| 6 | **Tools.** The only tools are Xinu's 18 always-loaded tools and the bot's two pins, through one in-process MCP server, each marked so it reaches the gate. Every other tool name is denied by the gate and by `disallowedTools`. The deferred tools are reached through `tool_search`/`tool_call`, as in the native lane. |
| 7 | **Tool-list check** (R-068, ST-38). On `initialize`, and when the runtime reports a change, the exposed tool list must equal `expected` exactly. A missing, extra or renamed tool stops the session before any prompt, writes an audit row and raises a `notice`. Prompts are sent only after a match. (The measurements show Claude Code keeps `Task`, `Read`, `Edit`, `Glob`, `Grep`, `WebSearch`, `ToolSearch`, `Skill`, `Write` and more even under `--restricted`; the gate, not a flag, is what removes them.) |
| 8 | **Every call through policy.** Each tool call fires `canUseTool`: a name not in `expected` is denied (and a denied non-Xinu call stops the session as a bypass attempt); a Xinu call runs the one tool executor, so policy, labels, digests, step limits and audit are the native lane's. The run comes from the module's run binding, never from the child. A tool event in the stream with no matching executor call within 10 seconds stops the session. |
| 9 | **Approvals.** If a call needs approval, the gate waits up to 45 seconds, then the turn ends and the run waits `needs_owner` with `needs: approval`, holding no worker lease. The decision resumes it under a new lease generation; the stored action is dispatched once and its result starts the next turn. A draft the owner sends from its card is dispatched by the engine; the run only receives the result (R-013, R-015). |
| 10 | **Streaming, steer, interrupt.** Partial messages stream as `text` events. `interrupt()` sends `session/cancel` and kills the group after 5 seconds. Steering is cancel-and-prompt-again: the turn is cancelled, calls in flight settle, a new turn starts with the new text (R-068). |
| 11 | **Redaction.** Prompts and tool results pass the redactor before they reach the child; the child's error output is never logged without the redactor (SEC-112). |
| 12 | **Sessions, caps, idle.** At most 2 live runtime sessions (shared with L32's cap); a third stops the longest-idle one. An idle session (10 minutes) is stopped and resumed on the next owner message; if resume fails, a new session starts from the handover and the thread says so. The first prompt carries the frozen prefix; volatile context rides on the newest message. A new session after 30 quiet minutes opens with the digest and the last two exchanges (R-117). |
| 13 | **Usage, readiness, limit signal.** Readiness comes from `initialize`. Each turn's `usage`/`modelUsage`/`total_cost_usd` becomes a `usage` row (`plan_turn: 1`, tokens where reported, cost marked estimated). A plan-limit or rate-limit result ends the turn `provider_quota` with the reset time where given; an auth failure → `needs_sign_in` with a `sign_in` card (rule 15); a capacity error → `provider_capacity`. The daemon never accepts an offer to continue on paid credit. L40 reads these signals to switch. |
| 14 | **Optional loopback.** When the owner turns it on, a localhost-only HTTP endpoint minted with a fresh bearer token at each start exposes start/prompt/stream/stop over the runtime. Bound to `127.0.0.1`, token required on every request, token discarded at stop; refused from any non-loopback address. It adds no capability the runtime lacks; it exists only for the "always-listening socket" parity row and is off by default. |
| 15 | **Login.** On an expired login the account becomes `needs_sign_in`, the run waits `needs: sign_in`, and an engine `sign_in` card appears. The owner signs in at the Mac with Claude Code's own `claude /login` in this account's settings folder (`xinu models login claude-plan <account>`), then answers "done at the Mac". The daemon learns only "signed in" or "not", from the program's status; it never opens the login file (SEC-094). |
| 16 | **Crash and purge.** After a daemon crash, start-up kills `claude-plan` children by recorded pid and start time before any new session. A purge that touches a thread stops its session and deletes its folder; the next turn starts a new session from the handover; a restore brings none of it back (SEC-101). Pause and stop kill all children. |
| 17 | **Account switching is L40's, and for Claude plan it is a card.** This lane never rotates between two plan logins by itself. The owner may pick a login per bot by hand; moving to a different plan login on a limit is a one-tap card (R-147). Moving plan→API, or to another provider, is automatic and is L40's. |

## Files

- `daemon/src/runtime/claude-plan/`: `contracts.ts` (temporary mirror, L39-CR), `transport.ts` (seam + SDK message
  types), `sdk-transport.ts` (the real adapter, SDK loaded on first use), `lockdown.ts`, `tool-server.ts`, `gate.ts`,
  `runtime.ts`, `model-client.ts`, `loopback.ts`, `module.ts`, `index.ts`
- `daemon/test/support/fake-subscription-transport.ts` (scripted: can stream, call a tool, lie about its tool list, call
  an unknown tool, stall, die, report an expired login, emit usage and an image result), `fake-tool-executor.ts`,
  `fake-policy.ts`, `fake-runtime-deps.ts`
- `daemon/test/runtime/claude-plan/*.test.ts`
- `docs/plan/spike-results/L39.md`
- `daemon/src/modules.ts` (one line)

## Tests to write first

| Test | Level | Proves |
|---|---|---|
| `lockdown_golden` | unit | `lockdown()` sets `settingSources: []`, `strictMcpConfig`, no `ANTHROPIC_API_KEY` in env, no hooks/agents/skills, our prefix string, the pinned executable; golden on the exact options |
| `lane_eligibility` | unit | Every mix of source/attended/parent/space; only an attended owner turn with no parent passes (rule 1) |
| `prefix_is_ours` | unit | The system prompt sent is Xinu's prefix, byte-identical across 20 turns; never the `claude_code` preset |
| `toollist_match` | integration | Extra, missing, renamed and late-added tools each stop the session before a prompt, with an audit row and a `notice` (ST-38) |
| `builtins_denied` | integration | The fake offers `Bash`, `Read`, `Task`; the gate denies each and a denied non-Xinu call stops the session |
| `all_calls_through_policy` | integration | With a blocking policy and a throwing one: zero effects (ST-10); each tool event has one executor call and one audit row; a tool event with no executor call within 10s stops the session |
| `stream_events` | integration | Partial messages map to `text` `RuntimeEvent`s in order; `done` carries usage |
| `image_input` | integration | An image block in `TurnInput` reaches the child as an image content block; a bot whose model lacks `images` is refused `unsupported` before the call |
| `usage_maps` | integration | `usage`/`modelUsage`/cost map to a `usage` row (`plan_turn: 1`, tokens, estimated cost); no price row → `price_unknown` before a turn; a zero owner price → the turn books 0 |
| `subscription_only` | integration | No `ANTHROPIC_API_KEY` in the child env; a transport reporting `apiKeySource` other than "none" (i.e. a key) is refused; a "continue on paid credit" offer is declined |
| `readiness_and_limits` | integration | Readiness off `initialize`; a plan-limit result → `provider_quota` + reset + `notice`; an auth failure → `needs_sign_in` + card; the native fallback runs where policy allows |
| `steer_is_cancel_and_prompt` | integration | One cancel, one new prompt, no repeated tool call |
| `approval_wait` | integration | A late approval gives one dispatch and a new turn; denial and expiry give none (rule 9) |
| `no_token_touch` | integration (Mac) | Code never opens the login file or Keychain item; the child env and arguments hold no token; a canary token appears in no log, row or event |
| `loopback_guard` | integration | The loopback refuses a request with no/za wrong token and any non-loopback address; the token changes at each start; off by default |
| `crash_and_purge` | integration | 100 kills: no repeated effect, no orphan process, no repeated prompt; a purged thread's folder is gone and a restore brings none back |
| `daemon.claude_plan` | integration | The built daemon answers an owner message through the fake transport and the fake executor; with the module off (no executor) the native model answers (R-101) |

## Gate

| Command or step | Where | Passes when |
|---|---|---|
| `pnpm lint && pnpm typecheck` | Local, pull request | clean |
| `pnpm test:area runtime` | Local, pull request | all green against the fake transport |
| `pnpm check:secrets && pnpm check:leaks` | Local, pull request | no hit, the spike result and brief included |
| Owner-present live check | Local | with the owner's go-ahead, the measurements of `spike-results/L39.md` re-run on the finished code through this Mac's login: a turn streams, a custom tool call routes through the executor, the tool-list check stops a planted extra tool, `apiKeySource` is "none", and the vendor's usage page shows plan use only |
| Host script, one idle hour after the last turn | Local | no `claude-plan` child process; session memory at or under 1.2 GB (R-068; cold one-shot measured ~185 MB) |

Budgets this lane can affect: it adds `plan_turn` usage rows at price 0; it must not add a dollar cost path. The prefix
stays inside the 7,000-token cap (R-072); a desktop cap does not apply (no vendor computer tools here).

## The parity table (proven row by row)

What the owner's server proxy gave a bot, each row with how L39 meets it and the evidence. "Measured" rows cite the
spike (`docs/plan/spike-results/L39.md`, ≤15 real `claude -p` calls on this Mac, 2026-12-23); the rest cite a test.

| # | What the proxy gave | How L39 does it | Evidence | Verdict |
|---|---|---|---|---|
| 1 | A local endpoint always up under launchd | The runtime lives inside the always-on daemon (`xinud` under Xinu Host's launchd); the optional loopback endpoint (rule 14) gives the always-listening socket when wanted, daemon-only, per-start token | `loopback_guard`; daemon start | **Met differently** - one always-on daemon, not a second launchd service; the socket is optional and off by default |
| 2 | Any Claude model by name, switchable per bot | The resolver's model arrives as `SessionSpec.model` and is passed to the SDK `query()` options (`lockdown.model`), so each session runs the bot's chosen model; the session also exposes `setModel`; the Claude catalogue is L04's, L40 resolves the per-bot choice | `claude-plan.lockdown` and `claude-plan.runtime` assert the model is carried to the options; measured sonnet (C1) and opus (C3) draw from the plan | **Met** |
| 3 | The assistant's own system prompt | `systemPrompt` custom string = Xinu's frozen prefix; never the `claude_code` preset | Measured: C1 ran with our prepended prefix and `apiKeySource:"none"`; `prefix_is_ours` | **Met** |
| 4 | The assistant's own tools, with calls and results, every built-in off, every call through policy | In-process MCP server of Xinu's 18 tools + pins; `canUseTool` gate to the one executor; `disallowedTools`; tool-list check that stops the session on any non-Xinu tool | Measured: custom MCP tool `mcp__xinutest__echo` connected and appeared in the tool list (C5); built-ins survive flags, so the gate is load-bearing (C1, C2); `toollist_match`, `builtins_denied`, `all_calls_through_policy` | **Met** |
| 5 | Streaming | `includePartialMessages`; partial deltas → `text` events | Measured: C1 streamed, first token ~2.6 s, total ~5.8 s; `stream_events` | **Met** |
| 6 | Images | The model's `images` capability; image content blocks in `TurnInput`; a model without it is refused | Measured: sonnet/opus are vision-capable; the live inline-image probe (C4) did not load the image over the CLI's stream-json input, so delivery is verified in code via the SDK image-block shape (`image_input`) and flagged for the live eval | **Met** (capability present; live inline-image delivery to be reconfirmed in the live eval) |
| 7 | Long conversations with prompt caching | Claude Code caches the frozen prefix automatically; sessions + 30-minute digest (R-117) | Measured: C1 `cache_read_input_tokens` 10,013; C6 `cache_creation_input_tokens` 30,420 | **Met** |
| 8 | Background and scheduled jobs as well as live chat | Live chat: **met** (attended owner turns). Background/scheduled: **not met** on this lane | Behaviour rule 1; the terms read above; `lane_eligibility` | **Not met (by terms)** - unattended work stays native-only; the closest allowed path is the plan's monthly API credit spent through an API key on the native lane |
| 9 | Usage drawn from the plan, extra usage off, no surprise bill | Clean env with no API key → draws from the plan (`apiKeySource:"none"`); refuse any paid-credit continuation; price row 0, books `plan_turn`, not dollars | Measured: C1/C6 `apiKeySource:"none"`; `subscription_only`, `usage_maps` | **Met** |
| 10 | A readiness check | Off `initialize`/`initializationResult`; a health component | `readiness_and_limits`; measured `initialize` carried model, tools and `apiKeySource` | **Met** |
| 11 | A clear signal at a plan limit, with fallback to the next model in the chain | Limit/rate/auth results mapped to error codes + a `notice`; L40's switching takes the chain | Measured: the result carries subtypes and the SDK exposes `rate_limit`/`authentication_failed`/`billing_error`; `readiness_and_limits` | **Met** (the signal; the chain is L40) |
| 12 | A view of remaining quota | The plan reports no absolute remaining subscription quota; L39 surfaces per-turn tokens, an estimated cost, and the reset time **when a limit is hit** | Measured: `usage`/`modelUsage` carry tokens and an estimated `total_cost_usd`; no remaining-plan figure is reported | **Met differently** - usage and reset-on-limit are shown; absolute remaining plan quota is not available from Anthropic for a subscription, so it reads "estimated/unknown" |
| L1 | The login token is never read, copied, stored or refreshed | Claude Code owns the login in its own settings folder; the daemon never opens it | `no_token_touch` | **Met (fixed limit)** |
| L2 | No direct API call on a subscription login; no header or client-identity rewriting; program unmodified | The SDK runs Claude Code unmodified; we set only documented options and identify honestly via `CLAUDE_AGENT_SDK_CLIENT_APP`; no header is rewritten | `lockdown_golden`, `subscription_only` | **Met (fixed limit)** |
| L3 | No automatic rotation between accounts | Never on this lane; a plan→plan move is a one-tap card (R-147); the owner may pick a login per bot by hand | `lane_eligibility`; L40 matrix | **Met (fixed limit)** |

## Security requirements

| Id | How |
|---|---|
| SEC-020, SEC-023, SEC-114 | One tool executor for both lanes; the run context comes from the module binding, not the child; calls validated |
| SEC-024, SEC-025 | Tool results label the thread; a handover carries labels (R-022) |
| SEC-017, SEC-084 | Pinned executable; clean environment; no secret in it or in arguments |
| SEC-093 | Lockdown options, the tool-list check, stop on any difference |
| SEC-094 | Own settings folder; vendor hosts only (through L16's proxy when L17 exists); login token never touched |
| SEC-095 | The optional loopback uses a token minted per start, bound to localhost |
| SEC-101 | A purge deletes the thread's session folder; a restore brings none back |
| SEC-110, SEC-112, SEC-113 | Whole-context provider check; rule 3 at every path incl. each tool result; no silent fallback to a weaker model for outward text unless the owner allowed it; redactor on everything sent |
| SEC-121, SEC-127, SEC-128 | Step limits; pause and stop kill children |

## Audit notes

1. Find an effect that skips the policy engine: a built-in tool under another name, a sub-agent, a hook, a project
   `CLAUDE.md`, a tool that appears after the first `initialize` check.
2. Prove the env can carry no `ANTHROPIC_API_KEY`, and that a reported non-`none` `apiKeySource` is refused.
3. Search code, logs and tests for anything that opens the login file or a Keychain item, including error output.
4. Start a turn from an automation, a child run, a consult and a webhook - none may start a `claude-plan` child.
5. Make a clean turn's third tool result private and look for it in the child's input and the loopback stream.
6. Hit the loopback with no token, a stale token and a non-loopback origin.

## Defaults for open points

| Point | Default |
|---|---|
| Idle stop; cold-start limit | 10 minutes; 30 seconds then `provider_error` |
| Approval wait before `needs_approval` | 45 seconds (as L32 rule 11) |
| Loopback | off; `127.0.0.1` only; a 32-byte token per start |
| `trains` for `claude-plan` | `unknown` until the owner signs it `no` |
| Which `claude` program | the SDK's bundled Claude Code, or `pathToClaudeCodeExecutable` to the installed `claude`; pinned and version-checked each start |
| Prefix delivery | our own `systemPrompt` string; `excludeDynamicSections` not used (we build the whole prefix) |
