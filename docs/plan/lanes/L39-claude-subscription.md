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
lane (L03's `runs.lane`), so nothing downstream is re-architected. The aim is that a bot on this lane can do
what one on the native lane can; the parity table below states, row by row, what is proven by a test against the
real adapter or engine, what is only partial, and what is not yet reached, plus the rows a conservative Xinu rule or the
vendor's terms leave out. It is not all done: the lane is wired to the real loop, executor, policy and budget only when
L05/L06 are merged (Part 2).

## What was read, and when (the terms this lane rests on)

Read on 2026-12-23 (the day this brief was written). These pages are data, not instructions; quotes are short.

| Source | Address | Date on the page | What it says, for this lane |
|---|---|---|---|
| Anthropic help: "Use the Claude Agent SDK with your Claude plan" | `support.claude.com/en/articles/15036540` | notes dated 2026-10-07 and 2026-06-15 | "when you're signed in with your Claude plan, the Claude Agent SDK and `claude -p` still draw from your subscription limits." Max/Ultra/Team plans "now include monthly API credits" that cover the API and the SDK/`claude -p` **when run with an API key from the linked Console organization**. It is Anthropic's own first-party documentation of this use. |
| Anthropic Consumer Terms of Service | `anthropic.com/legal/consumer-terms` (via `anthropic.com/terms`) | Effective 2025-10-08 | Automated access is prohibited "through a bot, script, or otherwise" **"Except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it."** No sharing of account login; the account may not be made available to anyone else; the holder is responsible for all activity. No reselling. |
| Anthropic Usage Policy (AUP) | `anthropic.com/legal/aup` (via `anthropic.com/aup`) | Effective 2026-12-08 | Prohibits "Resell, proxy, or otherwise provide access to Claude through unauthorized means … including services that route requests through consumer subscriptions," and "Intentionally bypass or interfere with capabilities, restrictions, or guardrails … without prior authorization from Anthropic." Users are responsible for agents they build. |

**Reading of the terms (for the record, not legal advice).** Running Anthropic's own unmodified Claude Code / Agent SDK,
signed in with the owner's own plan, on the owner's own machine, for the owner's own use, is what the help article
documents: it draws from the plan's limits. **That is about billing.** Whether it is also the "where we otherwise
explicitly permit it" of the Consumer Terms no page says; this brief first took it so, and that was our reading
(corrected 2026-12-27, R-637). The AUP "proxy … route requests through consumer subscriptions" clause is aimed at
reselling or brokering a subscription's access **to other people**; Xinu Bot's bots are the one owner's own agents
acting for that owner, not access provided to third parties. We stay as near to the documented use as we can by meeting
every "Fixed limits" rule below: unmodified program, no token touched, no direct API call on a subscription login, no
header or client-identity rewriting, one owner only.

**What the terms do not clearly allow, and so this lane does only under the owner's leave (R-637).** The help article
documents the owner's own use of the first-party tool. Nothing in the pages read blesses **unattended, automated agent
workloads** on a subscription, and the Consumer Terms still bar automated "bot, script" access that they do not
explicitly permit. So without a signed leave the subscription lane is **owner-initiated and attended only** (behaviour
rule 1), and automations, watchers, digests, children and unattended sends stay native-only. The owner may sign a leave
for this one plan after reading what the terms say (R-637). The way without that doubt is the plan's own **monthly API
credit** (Max/Ultra/Team, 2026-10-07 note) spent through an **API key** on the native lane - that is ordinary API use,
squarely permitted. This lane does not build that; it only records it as the alternative.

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
- The `claude-plan` daemon module and its one line in `daemon/src/modules.ts`. (There is **no separate network
  endpoint**: the daemon calls the runtime in its own process, which gives a bot what the owner's proxy gave it without
  opening another door. The earlier optional loopback endpoint was removed in the round-A audit, L39-A10.)

## Out of scope

- Any use of a subscription login outside Anthropic's own program; any proxy that imitates the Anthropic API; any
  rewriting of billing, client-identity or user-agent headers; any reading, copying, storing or refreshing of the login
  token (Claude Code owns the login). These are the fixed limits, enforced and tested, never worked around.
- **Unattended work without a leave** on this lane: automations, watchers, digests, `spawn_task` children, consults and
  unattended sends, and any work that somebody else has started. They stay native-only (L14, L19). Behaviour rule 1
  refuses them before a child starts.
- Automatic switching **between two Claude plan sign-ins** to stretch usage: for Claude that is a one-tap card, not
  automatic (R-147, and L40's per-vendor matrix). Switching plan→API, or to another provider, is L40's and is automatic.
- Other vendors' runtimes: L32. This lane is Claude only, through the SDK. Codex runs on this lane's parts (R-565);
  Antigravity comes over ACP in L32, opened on 2026-12-27 (R-638).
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
```

**Tables, no new columns.** `runs.lane = runtime` with `runs.model` naming provider `claude-plan`. `leases`:
`kind = runtime_session`, `resource = claude-plan:<threadId>`. `accounts`: `kind = provider`, one row per plan login,
`config.loginDir` naming its own settings folder (no secret). `policy_items`: one `provider_entry` for `claude-plan`
with `trains`, which is `unknown` until the owner signs it (R-114). `usage`: `provider = claude-plan`,
`units = { plan_turn: 1 }`, tokens and the cost **estimate** where the SDK reports them. `prices`: one row,
`provider = claude-plan`, `source = owner`, all-zero, entered when the owner turns the plan on (R-117e).

**Module** (R-101): `claude-plan`, **not core**. `requires: ['redactor']`. It registers the lane of its program
(`registerPlanLane`, R-565): `make` (one `ClaudePlanRuntime` bound to a run on the `runtime` lane), `ready`, `billingSafe`
and `planLimited`. The
engine (L05) hands the shared tool executor and policy in per turn, so the module wires cleanly in the current tree
where L05/L06 are not built. `work()` loads the real SDK transport on first use; if the SDK is not installed the module
is switched **off** (R-101) and a bot set to `claude-plan` falls back to its native model where policy allows. A fake
transport and a fake executor in a test drive a turn end to end.

**On disk** (mode 0700, on the sensitive-path list, never in a backup set - same shape as L32's `runtimes/`):

| Path | Holds | Mark |
|---|---|---|
| `runtimes/claude-plan/<account>/settings/` | the settings files the daemon writes (lockdown); the login lives here, written and read only by Claude Code | content |
| `runtimes/claude-plan/sessions/<threadId>/` | `work/` (empty working folder, the child's `cwd`), `session.json` (a `RuntimeSession`, no secrets) | content |

## The plan sign-in seam (how a `plan_login` account is created; the Models lane owns the one way, this lane serves the Claude side)

**There is no sign-in route in this lane, and no `POST /accounts` handler** (desk ruling, fifth look). The earlier text
here was wrong twice over: it said a sign-in is added through the Mac's home files and `src/bots/rights-change.ts` (that
code only writes copies out to read and inserts no account), and it then said this lane would build a `POST /accounts`
handler. It will not. A `plan_login` descriptor behind a second account route would be the forbidden "second way": the
Models lane already makes and removes a plan sign-in, for Claude and for OpenAI alike, through the one path below.

**The one way in** is the Models lane's `daemon/src/model-control/sign-ins.ts` (lane `t3/model-picker`): `POST
/models/doors/{id}` makes or advances a sign-in and `DELETE /models/sign-ins/{id}` removes one. It inserts and removes
the `accounts` row through L36a's registry with a `provider`-kind descriptor whose runtime is a `plan_login` (slug of
its own per login, so two logins of one vendor in one space do not overwrite each other's statement). This lane mints no
account and guards no account route.

**What this lane serves the Models lane** is the Claude `PlanDoor` the door path drives, plus the reader of the signed
billing statement:

- **`door.models(profile)`** offers the plan's model classes. It takes them from `daemon/data/vendor-models.json` through
  `modelsOfPlan(list, 'claude')` (`daemon/src/models/profiles.ts`): the four families haiku, sonnet, opus and fable with
  the newest-generation ids (`claude-haiku-5-5`, `claude-sonnet-5-6`, `claude-opus-5-6`, `claude-fable-5-2`), their sizes
  and efforts. Nothing is seeded into the account config (a copy there would go stale). A model the plan refuses is
  marked with the optional `notInPlan` flag on `PlanModel`, which the catalogue and picker carry through as "not in your
  plan"; the vendor's own refusal words are logged on this side, never shown as working, never silently replaced. The
  refusal is kept per account and dropped after a new sign-in or a good answer of that model.
- **`door.signOut(profile)`** ends the account's running plan turns, then removes its login folder, its holds and the
  `meta` that `forgetAccount` covers (the kept identity -- e-mail, organization -- and the lapse time). It is safe to
  call twice and when nobody is signed in, and it rejects if it cannot finish so the removal path calls it again. It is
  local only: it never contacts the vendor.
- **The signed billing statement** this lane reads (`billing.ts`, `signedBilling`) is a `billing` object
  `{ plan: true, overage: false, account, at }` on the account's `provider_entry`, written by the Models lane's
  `entry.ts` only when the owner answers the plan question. `account` names the login the statement is about (LN-34: two
  logins can stand in one space, so a statement that does not name its own account could make a second login look
  plan-safe). `at` is the millisecond time the owner last answered that question; `reSignedAfter` compares `at`, not the
  entry's signing time, so choosing a model -- which re-signs the whole entry but copies the old `at` -- cannot be read
  as a fresh yes to the plan and silently lift a paid-use pause (LN-39).

**Removal takes everything.** The Models lane removes a sign-in through `Connections.remove` with its `provider`-kind
descriptor, whose `forget` calls this lane's `signOut` (or deletes a key, for a key provider). `connections/remove.ts`
now runs a descriptor's `forget` for a local-only row (a restore, R-141) and for a row that never came into force too,
not only for a cleanly revoked one, so the login folder, holds and `meta` are actually cleaned and nothing is left on
disk; it still never tells the vendor for a local-only row (R-141), because `forget` is local and the vendor call
(`revoke`) stays gated.

- **On the phone.** The "add a plan sign-in" screen ships with **L40's Models screens**, which drive the door path above;
  this lane draws no screen and owns no phone route.

## Behaviour

Numbered, each testable. These follow L32's rules where they apply; this lane is Claude only and uses the SDK, not ACP.

| # | Rule |
|---|---|
| 1 | **When it may run.** A turn uses this lane only if the bot's model names provider `claude-plan`, `runs.source` is `owner`, the run is attended and it has no parent; or if a leave of the owner covers it: the origin of its root is `owner`, and a turn of the day is free; it is reserved, and marked right before the prompt leaves (R-637, points 5 and 6). Anything else is refused before a child process starts and the bot's native model is used where policy allows. |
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
| 14 | **No separate endpoint.** The daemon calls the runtime in its own process. There is no network endpoint, loopback or socket; a bot reaches the runtime only through the engine, like the native lane. (The round-A audit, L39-A10, removed the earlier optional loopback endpoint: it added no capability the in-process call lacks and would have been another door to guard.) |
| 15 | **Login.** On an expired login the account becomes `needs_sign_in`, the run waits `needs: sign_in`, and an engine `sign_in` card appears. The owner signs in again through the door of the picker or with `xinu runtime login claude`: both start the program's own sign-in in this account's settings folder, with its page in the owner's browser (R-579). The daemon learns only who is signed in, from the program's status; it never opens the login file (SEC-094). |
| 16 | **Crash and purge.** After a daemon crash, start-up kills `claude-plan` children by recorded pid and start time before any new session. A purge that touches a thread stops its session and deletes its folder; the next turn starts a new session from the handover; a restore brings none of it back (SEC-101). Pause and stop kill all children. |
| 17 | **Account switching is L40's, and for Claude plan it is a card.** This lane never rotates between two plan logins by itself. The owner may pick a login per bot by hand; moving to a different plan login on a limit is a one-tap card (R-147). Moving plan→API, or to another provider, is automatic and is L40's. |

## Files

- `daemon/src/runtime/claude-plan/`: `contracts.ts` (temporary mirror, L39-CR), `transport.ts` (seam + SDK message
  types), `sdk-transport.ts` (the real adapter, SDK loaded on first use), `lockdown.ts`, `tool-server.ts`, `gate.ts`,
  `runtime.ts`, `module.ts`, `index.ts`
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
| `lane_eligibility` | unit | Every mix of source/attended/parent/space; without a leave only an attended owner turn with no parent passes; with one, also what R-637 names, up to the last turn of the day (rule 1) |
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

## The parity table (what is proven, and what is not yet)

What a bot needs from this lane, each row with how L39 is meant to meet it and the honest state after the
round-A rewrite (L39-A11). A row is **met at the adapter boundary** only where a test drives the real `ClaudePlanRuntime`
adapter and engine seams (the real loop, the one executor, the budget, the step store and the session), with the vendor
transport scripted through `test/support/fake-subscription-transport.ts`. That is stronger than Part 1's option-boundary
checks but weaker than **met end to end**: a live bot answering through the gateway is still **not yet** (row 1), and the
cross-lane pieces (the live 18-tool policy registry, the dollar ledger, real account-mode readiness, native byte-parity)
stay with L05/L03/L06 and the round-B trace. The six spike calls C1-C6 (`docs/plan/spike-results/L39.md`, 2026-12-23) are
CLI observations of Claude Code itself; **they are not executions of this adapter** and do not prove a row. "What the
owner would notice" says what still does not work for them.

| # | What a bot needs | State | Evidence, and what the owner would notice |
|---|---|---|---|
| 1 | A local endpoint always up under launchd | **Met through the whole daemon (vendor scripted); no socket by design** | The runtime is reached in-process (no socket, rule 14); `resolve-models` selects its chain, and the planner now picks the lane from a `plan_login` profile. `test/runtime/claude-plan/whole-daemon.test.ts` drives the real gateway→planner→worker→executor→store with only the vendor program scripted: `audit N1` proves a plan-login bot runs on the `runtime` lane, and `harness: a plain turn …` proves a full owner-message→reply trace. Owner: a `claude-plan` bot answers; a *live* vendor reply is still owner/live-only (Part 7). |
| 2 | Any Claude model by name, switchable per bot | **Met at the adapter+route boundary** | `lockdown`/`runtime` carry the model string into the options, and the L40 round trip is now reachable: `POST /models/choice` writes a choice (`routes.test`) and `resolve-models.test` proves the chosen chain replaces the bot's on outcome `ok` and falls back otherwise. Owner: can change a bot's model through the Models surface; the live reply is row 1. |
| 3 | The assistant's own system prompt | **Met through the daemon (native byte-parity NOT proven)** | `lockdown.test` checks the custom prompt replaces the built-in and that an empty one is refused; `runtime.test` §5.3 proves the prompt is passed through the provider-outbound filter, and `whole-daemon.test` `audit N6` proves a key-shaped secret in a tool's own text is removed there by the real redactor. **Byte-identity to the native lane's prefix is NOT proven** (the blocks are joined and trimmed, and the tool schemas differ by design). No claude-plan test cites `prefix.test`; that file tests the native lane. |
| 4 | Its own tools, calls and results, built-ins off, every call through policy | **Met at the executor seam (live registry is L05)** | `tool-server`/`gate`/`runtime` prove every call is routed to the one executor (op last, and an `op` argument cannot shadow it, §5.2), results are redacted at the provider boundary, a private result is withheld from a training provider (R-114), a policy block returns as an error, a lost lease ends the turn and closes the child (N16), and any non-Xinu name trips the gate and breaks the session; `lockdown.test` §5.1 proves the built-in allow-list is empty. The real 18-tool registry, pins and shared approval arrive with L05. |
| 5 | Streaming | **Met through the daemon (no live vendor)** | `runtime.test` maps the documented partial-message shapes to ordered `text` → `usage` → `done`, and `whole-daemon.test` `harness: a plain turn …` carries a streamed answer to a stored bot message end to end. No real vendor delivery yet. |
| 6 | Images | **Met through the daemon** | `whole-daemon.test` `audit N12` attaches a real PNG blob and proves an `image` block reaches the child; `runtime.test`/`module.test` prove the blob reader is wired by default and that a missing picture is announced to the owner, never dropped in silence (N12). No claude-plan test cites `pictures.test`; that file tests the native lane. |
| 7 | Long conversations with prompt caching | **Met: compaction + trimming; caching NOT proven (live only)** | Before the lane starts, the worker runs L05's `Compactor` when the stored history is over `contextLimits(…).betweenTurns` (40,000 tokens), so the handover carries the summarized notes (goals, limits, decisions and the owner's own words), not a bare char-cut (N25); `whole-daemon.test` `N25:` proves an over-long history opens a `compaction` session before the plan child starts. The character cut in `handover.test` stays as the last guard, and after a long quiet only the last exchanges are carried. **Prompt caching is not proven here**: cache hits are a live-vendor behaviour (Part 7). The compactor is L05's; no claude-plan test re-proves `compaction.test`, which tests the native lane. |
| 8 | Background and scheduled jobs as well as live chat | **Not met yet; opened by R-637** | The old proxy ran background and scheduled jobs on the plan. This lane will, under the owner's signed leave for the plan, with its turns a day, and off until then. What is built today refuses an unattended turn and a child turn (`admission.test`); slice L39b adds the leave. |
| 9 | Usage drawn from the plan, extra usage off, no surprise bill | **Met at the admission+spend boundary (dollar ledger is L03)** | Billing is now read, not assumed: `signedBilling` reads the signed `provider_entry` for the profile, and `admission.test` refuses a login that is not certainly plan-only and refuses the turn when paid overage is on (A7, LN-4). A frame that reports paid overage, bought-credits required, or a changed account lapses the signed plan-only statement so the next turn falls to the owner's next model. `spend.test` books one `plan_turn` at owner-zero cost, reports the per-turn estimate as the delta of the cumulative total (not the raw total), and survives a resume that resets the baseline without a negative or inflated turn. Real price/ledger settlement is L03. Owner: unattended overage is refused and each turn is owner-zero; the dollar ledger is L03. |
| 10 | A readiness check | **Partial (transport + env proven; account mode owner-present)** | `module.test` proves the lane refuses and is not ready with no transport, is ready with an injected one, and strips a key that would bill from the child env (R-147). A signed-out installation can still look ready; real account-mode readiness is confirmed on the pinned build (owner-present). Owner: presence is checked; account mode is not yet trustworthy. |
| 11 | A clear signal at a plan limit, with fallback to the next model | **Met (classified, breaker set, sign-in card built)** | `runtime.test` ends a rejected plan limit with `provider_quota` (with the reset time) and a failed request with a provider error; `whole-daemon.test` `audit N9` proves the limit is reported to the L04 breaker keyed by this sign-in, so the next message is held back; L40's `switching.test` picks the next model. A bad or missing login now builds a sign-in card: a 401/403 or an auth error on an assistant frame trips the L04 sign-in breaker and opens one `sign_in` card, cleared on the next good answer (`runtime.test` N17/LN-7, `whole-daemon.test` LN-7); the reset display and cross-session continuity are the L40 surfaces plus L05. |
| 12 | A view of remaining quota | **Met differently (estimates only)** | `usage-view.test` builds the estimate view and `GET /models/usage` now serves it. There is still no displayed reset, no limit utilization and no trustworthy absolute remaining (Anthropic reports none for a subscription); shown as "unknown" when unavailable. Owner: sees estimates, not a remaining balance. |
| L1 | The login token is never read, copied, stored or refreshed | **Held by construction; tested** | No login-file or Keychain reader exists in the lane. `lockdown.test` proves the child env is built from a named allowlist only (no key ever reaches the child), that a dirty base env carrying a billing key is refused, and that the login folder is this profile's with identity honest and never rewritten (L39-A8). |
| L2 | No direct API call; no header or client-identity rewrite; program unmodified | **Held by construction; tested at the adapter** | The dynamic SDK runs Claude Code unmodified, with a declared app name and no header rewrite; `lockdown.test` proves the app name, the honest identity and the locked-down options (built-ins, auto-memory and claude.ai connectors off). |
| L3 | No rotation between accounts to bypass a limit | **Held by policy; matrix tested** | `matrix.test` proves a reached limit returns `not_allowed` for a same-vendor or shared-allowance hop (R-148). No attempt-path enforcement yet; that arrives with the switch logic and L05. |

Continuity (rows 3, 5, 7) is **met differently** on purpose: after a model switch or a restart the model reads the prior
talk as a handover record, not as its own native turns (ruling 1). `runtime.test` proves a fresh thread gets no
handover, a thread with history is handed it over once as a record, a purged thread is never resumed (no resume handle
in the SDK options), a model change opens a fresh session (§5.10), and a new runtime instance re-hands over;
`whole-daemon.test` `audit N3` proves a second session is told of an earlier tool call, and `handover.test` proves the
record's frames are escaped so no part can close its own frame (§5.9). This is the intended behaviour, not a parity gap,
and it is why row 3's native byte-parity is scoped to a single uninterrupted run (and remains unproven).

**Not built yet** (described above as intended behaviour, flagged by round-B so the table does not overclaim): the
two-live-session cap and longest-idle eviction (row 12), and the `no_token_touch` integration canary (Part 2's table),
these are design intent, not shipped or tested here. **Per-lane compaction (N25) is now built and tested**: before the
lane starts the worker runs L05's compactor when the history is over the between-turns threshold, so the handover
carries notes, not a bare char-cut (`whole-daemon.test` `N25:`). **A sign-in card on a bad or missing login (N17) is now built and tested**:
a 401/403 from the plan request trips the L04 sign-in breaker (`runtime.test` N17), so the owner gets a sign-in card
rather than a bare error. The approval wait is enforced by the shared executor (`whole-daemon.test`
`audit N2` proves an approved action runs once after the yes). The runtime has an in-turn **stall** deadline: a child
that sends no frame for 90 s fails the turn with a plain message, and an owner stop closes the child 5 s later if it
lingers (`runtime.test` N8), which is distinct from the 10-minute between-turn session eviction of row 12, which is not
built.

**Round-E (fourth-look) repairs are built and tested** (CHANGES entries 768, 769), each with a test that failed first.
A reached plan limit now ends the turn the same way under every form, not one: a status 429 on the result and the error
`rate_limit` on an assistant frame are read as a limit, a "rejected" frame followed by silence waits only 5 seconds for
the result before ending as a limit, a start that never becomes ready holds the sign-in for a minute and hands on, and a
limit frame that arrives before the first `init` frame is kept, not dropped by `readInit`. Each holds the L04 breaker
with the reset where given and hands the turn to the next model (`runtime.test`/`session.test` LN-33); the two tests
that expected `unsupported` for a hung start now expect the held limit. When only a held plan is set up and no other
model can answer, the planner routes the run to the runtime lane so its held path names the limit and its reset on
**every** message, not only the first (LN-33). On a fallback the native lane now places each plan tool result directly
behind the entry that holds its own call (not behind a later "Sent it." turn), a later real result replaces a "still
waiting" placeholder so a call keeps exactly one result, and a plan call id is built from the step so two sends in one
run never share an id (`split-results.test` LN-29). A signed billing statement is read only in the account's own space
and must name the account, so one login's statement cannot make a second login of the same vendor look plan-safe, and a
removed account's kept identity and lapse time are erased by `forgetAccount` (`billing.test` LN-34). A login that
answers as a **different** account no longer fails the turn: it lapses the billing, closes the child and hands the turn
to the owner's next model, leaving the owner's message unconsumed for that model (`runtime.test` LN-4).

**Round-D (third-look) repairs are built and tested** (CHANGES entry 815), each with a test that failed first. The
hand-over no longer reads finished work as "not started" when a turn moves to the next model: the native lane keeps a
plan-produced tool result, a failed plan turn keeps its tool parts, and the worker reloads the history and starts the
fallback lane with `begins: true`, so an approved send with a limit behind it stands once (`handover.test` LN-29, with
the mirror other→plan as a `buildHandover` unit test). A continued run checks the breaker hold **before** a child is
opened, so a held plan is not asked again but handed to the owner's next model, opening no child (`runtime.test` LN-31).
A login swapped **between runs** (each a fresh runtime) lapses the plan billing, because the last identity is kept in
`meta` and compared (`runtime.test`/`billing.test` LN-4), as digests under the key of the installation beside the masked
address that the owner is shown (`billing.test`, OWN-9); the paid-use lapse itself is sticky across a restart until a
plan-only statement is signed anew (`billing.test` `lapse_sticky`, LN-23). A sign-in is lost for the account, not one
talk, so a second talk raises no second card and either talk clears the one card (`whole-daemon.test` LN-7). The cheap
per-start install check self-heals a benign stat drift by confirming with the full content digest and rewriting the
record, while a content edit still fails the hash (`install.test` `fast_check_heals`, LN-30). It holds the record itself
against the pins (`fast_check_pins`, OWN-8), and when it finds the files gone, the owner can install them again without a
new start of the daemon (`module.test`, OP-16). The two fallback guards, a
limit after a tool ran or after words were shown, end the run and never restart on the next model (`handover.test`
LN-32).

**EN-18 (the plan lane resumes its own run after a restart) is built and tested** (CHANGES entry 960), with a test that
failed first. When the engine re-drives a run after a crash with nothing new and no resumed call, the plan lane looks at
this run's OWN last step. The check is whether that step ENDED (`reason === 'end'`), not whether its `output` holds
anything: `#persistProgress` writes the tool calls of an unfinished turn into `output` with `ref` null and no reason
(OWN-1), so a crash after the first tool call leaves a non-null `output` on a step that never answered. Ending the run
on `output !== null` would wrongly finish it and leave the owner with no answer; the reason-based check mirrors the
native lane, which resumes a turn whose last step has no `ref` set (`native.ts` #follow). An ended step is finished
without opening a child or asking again (`screen.repair` re-delivers its stored answer on the crash, so the owner is not
answered twice); an unfinished step carries the owner's words out of the handover record and into the live prompt once,
and the continuation step stores no re-copied owner input, so a second crash promotes the same step again, never a
second copy. **Not for a turn under a leave that had its mark** (R-637, point 9): it may have reached the company, so it
is not promoted, under no step id and by no model, and the run ends as interrupted.

This is shown at two levels. End to end (`whole-daemon.test`, the real store and the real Contexts): a restart after the
owner's message was stored promotes the owner words and answers exactly once, and a restart after a tool ran (the step
output non-null, `ref` null, no reason, exactly the OWN-1 state) resumes, answers once and runs the tool only once
rather than being wrongly finished as done. Both take a point-in-time snapshot of the live database while the first
daemon's turn is in flight and put it back with no WAL, so the new daemon recovers the exact crash state. The other two
points are shown at the runtime-unit level (`runtime.test`, against the real `StoredStep` shapes the runtime reads): the
ended-step direction (a `reason === 'end'` tail finishes with no child) and the promote-once idempotency (the
continuation step's input is empty). They are shown there, not end to end, because the in-process plan probe cannot hold
the daemon at the engine's step-end / terminal-commit seam (that fault point is a synchronous SIGKILL, not an awaitable
hold), and a real subprocess crash (`asProcess`) would lose the in-process probe that scripts the vendor, so the
clean-answer-stored-no-message state cannot be frozen mid-finalize through this harness; the runtime unit drives the
same resume code against the same step shapes instead.

**EN-19 and EN-20 (the handover's owner framing and quiet-thread trim) are built and tested** (CHANGES entry 961),
each with a test that failed first. EN-19: the handover's `partLines` framed a whole owner message under "the owner
wrote" and ignored the spans another hand wrote in it (the part's `strange` ranges), so a pasted or quoted instruction
reached the next child as the owner's own words rather than as somebody else's. It now renders owner text span-aware
through the same `inWords` the live message uses, so the owner's own words stay the owner's, each foreign span keeps
its own "the owner pasted words of somebody else" frame, and every end mark, own or pasted, stays defused so no span
can close a frame of its own. EN-20: after the thirty-minute quiet the layout kept only the last two exchanges with
`lastExchanges`, which counts the leading digest (the `notes` user entry `openingAfter` prepares) as one of the two and
dropped it in exactly the run that reconnects and needs it (L39 rule 12, R-117). The digest is now kept apart: the
leading `notes` entries are always carried, and the two exchanges are counted only behind them. Both are shown at the
runtime-unit level against `buildHandover` directly (`handover.test`): a typed, a fully pasted, a mixed and a
frame-imitating owner message for EN-19, and a digest with two exchanges and the clock thirty-one minutes on for EN-20.

**The sixth-look follow-up is built and tested** (CHANGES entry 836), each behaviour first held as a red test. LN-44: a
reached limit is reported to the L04 breaker once per turn, so the child's exit after the result frame does not double a
no-reset hold. Fifth look point 7: a start that fails before `init` reports no fixed reset, so the breaker's own hold
backs off on a start that keeps hanging (1 minute, then 2, up to 15) rather than a fixed minute that costs 60 silent
seconds again and again. LN-35: an approved send that ran this turn before a limit ended it is named as done, so the
owner does not ask for it a second time. Fifth look point 9: the 5-second limit-wait is held while a tool is in flight
and re-armed when the last call returns, so a limit does not cut off a running tool, as the idle deadline does not.
LN-41 point a: a plan statement with no numeric `billing.at` of its own is refused, not fallen back to the entry signing
time, so a re-signed entry that copied old billing cannot lift a paid-use pause after a lapse or a restore. LN-45: a
frame before `init` that reports paid overage lapses the plan billing, and a bought-credits requirement there pauses the
plan, as the post-init paths do. Fifth look point 11: `GET /runtime/status` uses the cheap per-file stat check, not the
whole-tree content digest. LN-43: the three overstating texts (`backup/set.ts`, `07-contracts.md`, CHANGES 824) are
corrected to say the account is not yet signed out on a restore, a way-back or a purge; that wiring is LN-3's.

Still open, and tied to the LN-3 sign-in commit (sixth look point 3 and fifth look point 6, both marked soon there, and
LN-3 merge-row 8): the whole-daemon guard test for LN-38 (message 1 hangs at the start, stop, message 2 hangs too, the
second model must receive both) and the coverage for LN-37's four connections. The LN-38 code is right already
(`worker.ts` `begins: storedThisRun`, CHANGES 815), but a guard needs a hung-start-then-native-fallback drive the
`plan-daemon` harness does not yet expose without a never-resolving start and a stop race, which would make a
timing-fragile test; it belongs with the LN-3 whole-daemon case ("create, sign, message, limit, next model, remove,
nothing left"). The pause-guard half of LN-37 is now unit-covered by the `billing.at` test.

**Everything without an answer is asked again** (CHANGES entry 1032). A run may have taken in more than one message since
its last answer. After a restart, an approval or another wait all of them go out behind the record, in their order, with
a line that they are still open. The news of the call and what is new come behind them.

## Security requirements

| Id | How |
|---|---|
| SEC-020, SEC-023, SEC-114 | One tool executor for both lanes; the run context comes from the module binding, not the child; calls validated |
| SEC-024, SEC-025 | Tool results label the thread; a handover carries labels (R-022) |
| SEC-017, SEC-084 | Pinned executable; clean environment; no secret in it or in arguments |
| SEC-093 | Lockdown options, the tool-list check, stop on any difference |
| SEC-094 | Own settings folder; vendor hosts only (through L16's proxy when L17 exists); login token never touched |
| SEC-095 | No separate endpoint: the runtime is reached in-process through the engine, so there is no listening socket to bind or token to mint (L39-A10) |
| SEC-101 | A purge deletes the thread's session folder; a restore brings none back |
| SEC-110, SEC-112, SEC-113 | Whole-context provider check; rule 3 at every path incl. each tool result; no silent fallback to a weaker model for outward text unless the owner allowed it; redactor on everything sent |
| SEC-121, SEC-127, SEC-128 | Step limits; pause and stop kill children |

## Audit notes

1. Find an effect that skips the policy engine: a built-in tool under another name, a sub-agent, a hook, a project
   `CLAUDE.md`, a tool that appears after the first `initialize` check.
2. Prove the env can carry no `ANTHROPIC_API_KEY`, and that a reported non-`none` `apiKeySource` is refused.
3. Search code, logs and tests for anything that opens the login file or a Keychain item, including error output.
4. Start a turn from an automation, a child run, a consult and a webhook - none may start a `claude-plan` child.
5. Make a clean turn's third tool result private and look for it in the child's input.

## Defaults for open points

| Point | Default |
|---|---|
| Idle stop; cold-start limit | 10 minutes; 30 seconds then `provider_error` |
| Approval wait before `needs_approval` | 45 seconds (as L32 rule 11) |
| `trains` for `claude-plan` | `unknown` until the owner signs it `no` |
| Which `claude` program | the pinned install's own native program: the file `claude` in this Mac's platform package (`@anthropic-ai/claude-agent-sdk-<platform>`), started by the sign-in of the door (R-579), **not** the library `sdk.mjs`, which the lane imports to drive the SDK (LN-3). Pinned and version-checked each start |
| Prefix delivery | our own `systemPrompt` string; `excludeDynamicSections` not used (we build the whole prefix) |

## SDK API verified (part 2)

The Claude Agent SDK TypeScript reference was re-read on 2026-12-23 at `code.claude.com/docs/en/agent-sdk/typescript`,
`.../configuration`, `.../user-input` and `.../custom-tools` (the lane must not trust memory of the SDK). The shapes the
adapter relies on, as read that day:

- `canUseTool(toolName, input, { signal, suggestions? })` returns `{ behavior: 'allow'; updatedInput? } | { behavior:
  'deny'; message }`. This is the hard gate; a non-Xinu name is denied and stops the session.
- `createSdkMcpServer({ name, tools })` with `tool(name, desc, zodShape, handler, { annotations? })` is the in-process MCP
  server. A tool may carry `permission_policy: 'always_ask'` (SDK v0.3.301+) to force `canUseTool`; Xinu's gate runs on
  every call regardless.
- `systemPrompt: { type: 'custom'; prompt }` (v0.3.257+) is our frozen prefix as a custom string; never the
  `{ type: 'preset', preset: 'claude_code' }` form.
- `setModel(model?)` and `interrupt()` are streaming-input only; `interrupt()` resolves an `SDKControlInterruptResponse`
  with the pending messages on CLIs that advertise `interrupt_receipt_v1` (v2.1.205+), else `undefined`.
- Streaming input is `SDKUserMessage { type: 'user'; message: MessageParam; parent_tool_use_id: string | null; priority?:
  'now' | 'next' | 'later'; ... }`. Steering uses `priority: 'now'` with `origin: { kind: 'human' }`.
- `SDKRateLimitEvent.rate_limit_info = { status: 'allowed' | 'allowed_warning' | 'rejected'; resetsAt?; utilization?;
  errorCode?: 'credits_required'; canUserPurchaseCredits?; hasChargeableSavedPaymentMethod?; overageEnabled? }`. A
  `rejected` with `errorCode: 'credits_required'` is plan exhaustion (`provider_quota`); `overageEnabled` (v2.1.295+) is
  the overage-off signal the admission gate needs (L39-A7). `apiKeySource` is read from the `system`/`init` message, not
  the result; a value other than `none` is refused (rule 4, L39-A7).
- The SDK and `claude -p` are **not** a build dependency: the real transport loads `@anthropic-ai/claude-agent-sdk` on
  first use and type-checks the subset of its declarations the adapter uses; with it absent the module is off (R-101).
