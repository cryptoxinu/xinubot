# L05. Native agent loop

| | |
|---|---|
| Phase | 1 |
| Size | L |
| Needs | L03, L04 |
| Unblocks | L07, L10, L11, L28a, L32 |
| Branch | `lane/L05-native-agent-loop` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
A bot can hold a conversation and use tools on any allowed model. The fixed part of each request stays byte-identical
through a session, so most input tokens are read from the provider's cache. The owner can add to a turn or stop it, long
conversations never hit a dead end, work moves to another allowed model at any step without losing its place, and a
background run with nothing to say stays silent.

## Read first
Only these. Do not load the rest of the plan.

- `07-contracts.md` sections 1, 3, 5, 6, 7, 11; section 2, the tables `threads`, `sessions`, `steps`, `blobs`; section
  4, `/threads/{id}/reset` and `/threads/{id}/model`; section 10, "Provider entry" and "Models of a starter bot"
- `08-rulings.md` rules R-013, R-015, R-020 (order of steps), R-022, R-025, R-029, R-032, R-072 to R-074, R-101, R-103,
  R-114, R-115, R-117, R-122 (stop words)
- `02-architecture.md` sections 2, 5, 6, 13; `03-decisions.md` entries D05, D07, D08
- `04-security.md` SEC-020 to SEC-027, SEC-036, SEC-037, SEC-090, SEC-110 to SEC-114, SEC-117, SEC-121, and tests ST-10,
  ST-12, ST-15, ST-30, ST-42, ST-82, ST-83
- `06-verification.md` sections 2, 3 (prefix and cache rows), 4.13 (price list, trace, normal day), 4.14
- `spike-results/E1.md`, cache behaviour; "Interfaces" of L01, L03, L04, and of L06 (its types, even before it merges)

## In scope
- `AgentRuntime`, its native implementation, the `RunWorker` that connects it to L03 and L04, and the `RunPlanner` that
  L03 calls at lease.
- Prompt assembly with cache marks, and the `sessions` rows a run is rebuilt from after a restart.
- The tool registry, the tool executor, `tool_search`, `tool_call`, argument checks, redaction of tool results.
- Writing labels, and the provider check on the whole context before each model request.
- Bot cards, text streaming, progress lines, steering, interruption, the switch of provider, compaction with a flush
  turn, a new session on request and after a quiet half hour, the choice of model for a thread.
- The chat part of the scripted normal day and the ten-turn trace, with their cost gates.
- One built-in default bot, written fresh, so Phase 1 has someone to talk to.

## Out of scope
| Do not add | Owner |
|---|---|
| Any tool other than `tool_search` and `tool_call` (tests use fake tools) | L07 onward |
| Policy steps, approval cards, reading labels to decide | L06 |
| Loading bots, spaces and profiles from `home/`; the skill index; connector lines | L11; L27; L28, through `PromptSources` |
| Recall, journal files, the model-written digest; the list of stop words | L12, through `PromptSources` and `flush` operations; L03 |
| Exemplars and any outward text. They never enter this loop | L13a, in the separate call of `draft_message` |
| Vendor runtimes and the summary they get on a switch | L32 |

## Interfaces
`AgentRuntime` is as in contracts section 7, one instance per session.
```ts
interface SessionSpec { threadId: string; sessionId: string; bot: string; space: string; prefix: Prefix;
  history: CanonicalMessage[]; chain: ModelRef[]; tools: ToolExecutor;
  vision?: ModelRef[] }                                                      // asked first when a picture is shown, L40
interface SessionHandle { sessionId: string; resumed: boolean }              // sessionId is sessions.id
interface TurnInput { runId: string; volatile: string; messages: CanonicalMessage[]; attended: boolean }
type RuntimeEvent =
  | { type: 'text'; index: number; text: string; done: boolean }
  | { type: 'tool'; callId: string; name: string; phase: 'started' | 'finished'; summary: string }
  | { type: 'usage'; ref: ModelRef; usage: TokenUsage; costMicro: number }
  | { type: 'answered'; ref: ModelRef; passed: Skipped[]; seen: boolean;     // who made the step that was kept, L40;
      background?: true }                                                    // or worked beside it, for a compaction
  | { type: 'waiting'; needs: Needs; stepId: string; ref: string; expiresAt: number }   // ref: runs.wait_ref
  | { type: 'done'; reason: 'end' | 'interrupted' | 'error'; error?: ErrorBody };

function promptPart<K extends keyof PromptSources>(k: K, fn: PromptSources[K]): void;   // in `wire`; may give some fields
interface PromptSources {
  tools(bot: string): { core: Tool[]; pinned: Tool[] };
  owner(): Promise<{ profile: string; standing: string }>;
  bot(slug: string): Promise<{ soul: string; voiceCard: string; model: BotModel }>;
  memory(bot: string, space: string): Promise<{ memory: string; spaceIndex: string }>;
  indexes(bot: string, space: string): Promise<{ skills: string; connectors: string }>;
  volatile(i: { runId: string; input: Entry[] }):          // `saidIn` tells whose words each part holds
    Promise<{ task: string; recall: string; openLoops: string; labels: Labels }>;   // task: R-388; built-in: empty; L89b
  opening(threadId: string): Promise<{ text: string; labels: Labels; throughTseq: number }>;   // rule 35; L12
  kept(threadId: string): Promise<{ text: string; labels: Labels }>;   // rule 30; built-in: empty; L12 fills it
}
interface BotModel { primary: ModelRef; fallback: ModelRef[]; background?: ModelRef; writing?: ModelRef }
interface Prefix { tools: ToolSchema[]; system: [SystemBlock, SystemBlock, SystemBlock, SystemBlock]; sha256: string;
  tokens: Record<'tools' | 'harness' | 'owner' | 'identity' | 'memory' | 'skills' | 'connectors' | 'spaces', number> }

type ActionFacts = Omit<ProposedAction, 'runId' | 'stepId' | 'actionId' | 'tool' | 'operation' | 'effect'>;   // of L06
interface ToolContext { runId: string; stepId: string; threadId: string; bot: string; space: string; attended: boolean;
  signal: AbortSignal; clock: Clock; cards: BotCards; blobs: BlobStore;
  stopping: AbortSignal;                                 // fires at the stop itself; in an external effect `signal` comes 2 seconds later
  key?: string;                                          // the action id, in an external effect only
  approved?: { target: JsonObject; payload: Uint8Array };  // what the owner allowed, of an action allowed one by one (L14)
  commit(fn: (t: Tx) => ToolResult): ToolResult;         // writes with the step and its result, at most once a call (L14)
  progress(line: string): void }
interface ToolResult { content: ContentBlock[]; origin: Origin; labels?: Labels; isError?: boolean; receipt?: Receipt;
  wait?: { needs: Exclude<Needs, 'draft_review'>; expiresAt: number }
    | { needs: 'draft_review'; draftId: string; expiresAt: number } }        // labels: required for per_result, otherwise they can only add
interface BotCards { create(kind: 'text' | 'question' | 'file' | 'progress' | 'table' | 'trip' | 'digest', body: Json):
  string; update(id: string, body: Json): void }
interface ToolExecutor { call(c: { id: string; name: string; args: unknown }, ctx: RunContext): Promise<ToolResult> }
interface ToolRegistry { register(t: Tool): void; addSource(s: DeferredSource): void }
interface DeferredSource { search(q: string, ctx: ToolContext): Promise<FoundTool[]>;   // L28a adds MCP tools here
  resolve(name: string, ctx: ToolContext): Promise<Tool | null> }
type FoundTool = { name: string; operation: string; description: string; parameters: JSONSchema;
  vendorText: boolean };                                 // true: words of a server added by address or by a plug-in

interface LabelStore {                                   // the only writer of threads.labels and threads.taint_sources
  add(t: Tx, threadId: string, l: Labels, stepId: string): void;     // union; notes the step that first set each label
  read(threadId: string): { labels: Labels; sources: { stepId: string; tool: string; label: string }[] };
  startSession(t: Tx, threadId: string, carried: Labels): void;      // carried: rule 35, empty for a reset
  inherit(t: Tx, threadId: string, from: string): void;              // a child: its parent's thread, with its steps
}
```
`Tool` and `Decision` are as in contracts section 7; `ProposedAction` and `ApprovalOutcome` as in the L06 brief. **`RunPlanner`** (L03) reads the bot's `BotModel`: mode
`ask`, the model of rule 36, lane `native`, the `run` limit. L11 adds the bot's own mode and lane. **Effects.** For each
operation that is not `engineOnly`, reads included, the registry calls L03's `registerEffect` with an `EffectSpec`: `by:
'run'`, the operation's time limit, a `run` that calls `Tool.run` through this executor, and `Tool.lookup` as `lookup`.
`propose` hands over the tool's facts, the context's labels, the decision and the run's intent id. A `DeferredSource`
registers one spec for its name pattern (`mcp:*`) in `wire`; its tools are data that is resolved later. **`promptPart`**
replaces a part of the built-in `PromptSources`, or one field of its result; a field has one owner, a second one stops
the start, and a part whose module is off gives an empty text. A bot cannot pin a tool of a server added by address
(R-115).

**Module** (R-101): `agent-loop`, core. It provides `worker`, `planner`, `toolRegistry`, `labels` and `promptSources`,
and requires `engine`, `effects`, `actionStates` and `budget` (L03), `modelClient` and `prices` (L04) and `policy`
(L06). It has no `reconcile`: L03 recovers runs, and a context is rebuilt from its rows when a run is leased.

**How a tool looks to a model.** One function per tool. Its parameters are an object with a required `op` (enum of the
operations, `engineOnly` ones left out) and every operation's fields as optional. Code then checks the exact schema.

| Tool, operation | Parameters | Result | Effect |
|---|---|---|---|
| `tool_search.search` | `query` (1 to 200), `limit?` (1 to 8, default 5) | `tools[]` of `FoundTool` | read; `per_result`, rule 20 |
| `tool_call.call` | `name`, `operation`, `args` (object) | the target tool's result | as the target |

**Request layout.** The parts of contracts section 11, "Prefix budget", in this order. Marks are `cacheMark` in L04.

| Part | Content | Mark |
|---|---|---|
| tools | the core tools in the fixed order of `tool-order.ts`, then this bot's pinned tools by name. A tool from outside has its `localSummary` as description and its schema without any prose (R-115); one without a summary fails the build | |
| system 1 | harness rules (`prompt/harness.md`), the same for every bot. One sentence of it says that a task block, when one stands in the newest part, holds the owner's rules for this job, and that no page, file or message outranks them (R-388) | |
| system 2 | owner profile and standing rules | after it |
| system 3 | `SOUL.md`, then the conversation voice card | after it |
| system 4 | `MEMORY.md` for this space, the space index (L11's text: the space and the slugs of its bots), then skill index, then connector lines, each line a local summary of at most 100 characters | after it |
| messages | what the session opened with, then the session so far, append-only | two: where the last request that was answered had its last mark, and after the newest block of this one. The first stands over the same bytes as before, so a service that looks back 20 blocks from a mark finds it however much the step added; a mark 15 blocks before the end finds it only up to about 35 blocks. Neither stands behind a picture that is about to go (rule 37) |
| newest | date and time line, the task block (R-388: the owner's rules for this job, set by code: at most 700 tokens for the run's own task and 4,000 for the rules of work that was given to it), recall, open loops, then the input | never |

**Stored context.** A `sessions` row holds `reason`, `prefix_sha` and `prefix_blob` (the exact prefix), after a
compaction or a quiet time `observation_blob` (`{ v: 1, notes, until, log, throughStepId, messages }` or `{ v: 1, notes,
until, digest, exchanges, throughTseq }`; `notes` are the lines alone, `until` names the run and step they reach) and `labels`, and after a compaction `compacted_from`; `from_seq` is the event
from which the thread's messages count, set anew by a reset. The result blob of a model step is
`{ v: 2, sessionId, ref, input: Entry[], through, output: Entry | null, reason?, ... }`, and `steps.session_id` names the
session it is a part of. The context is always rebuilt from these rows and blobs, in step order.

**One form of the history.** From the row to every use (a request, a flush, the notes, the digest, a new session) the
history is a list of `Entry`, and each entry holds `Part`s: a block with what it is (the owner's own words, pasted or
attached text, the result of a tool, a note of ours, a volatile text, an answer) and the labels it came with. A text
without labels is no `Part`, so nothing can stand in a request without them; the compiler says so. Who wrote a text and
where its labels come from is read from the part and never from its words.

**Work for a turn.** A turn reads the steps of the open session, the messages since its newest answered step and a fixed
number of rows by index. A compaction bounds the first; the age of the thread is in none of them.

## Behaviour
**Prefix and context**

| # | Rule |
|---|---|
| 1 | The prefix is built once per session and stored. It is rebuilt only for a new session (rules 32, 33 and 35). Edits to a bot, a profile, memory or the tool list wait for that. A restart reuses the stored bytes. |
| 2 | The prefix holds no time, run id, count or random value. Files are normalised once: UTF-8, `\n` line ends, no trailing spaces. Everything that changes goes in the newest message. |
| 3 | **Limits.** At most 20 tools are always loaded: the 18 core ones and two pins. The cap comes from the loaded tools alone: 8,775 tokens, or 13,275 when one has a `vendorTool`, which only a desktop session loads (R-072, L29). A 21st tool, a third pin or a prefix over its cap fails the build with a clear error; nothing is dropped. A part over its figure is reported by name. Sizes are the shared estimate; L10 uses the primary model's tokenizer. |
| 4 | All bots get the same core schemas. A tool this bot may not use stays listed, and the policy engine blocks it. |
| 5 | **Run-scoped parts.** The volatile block and provider state are sent on every step of the run that made them, unchanged and in place, then left out together. All other history is append-only and byte-identical from run to run. Within a run nothing already sent is edited, moved or removed, because some models refuse their own reasoning once anything before it has changed (L04, rule 27). The cases that must change it drop the provider state that they touch in the same step: rules 12 and 30 and a purge all of the run's, and a picture that has been seen (rule 37) that of the answers after it. The volatile texts of earlier runs stay in place until a pause of more than 10 minutes, after which the provider has no cache to lose. |

**A turn**

| # | Rule |
|---|---|
| 6 | The worker takes unread owner messages, builds the volatile block and sends the request with the bot's chain and the output limit under "Defaults", which counts reasoning. Bot, space and mode come from the run row, never from text. |
| 6a | **Turn handlers** (R-445). Before the first step of an attended run that the owner started, the worker asks the code registered with `registerTurnHandler(name, order, handler)`, one after the other, about the oldest unread message. It gets the owner's words, the ids, the bot and the space. It is not asked when the message holds pasted or quoted words or a file, or came from anything but a phone or a Mac. The first that answers with `handled` writes its cards in the transaction that ends the run `succeeded`, with 0 model requests and its name in `runs.handled_by`; that message counts as read and a later one starts the next run. One that throws, shows no card or lets the run wait for more than 200 ms has written nothing and counts as `pass`. An answer that is there is used, although the computer stood still before or while it was written: the owner's command must not go to a model because the host was busy (CHANGES 461). The next model request tells the message as the owner's and the cards as the answer of code (part `answered`), with the labels of the cards. The list is empty in this lane. |
| 7 | **Provider check.** Before every model request, flush, compaction and child requests included, code builds the `ContextPolicy` from the labels of the whole context: the run's space, every space in the thread's labels and in the volatile part, the highest data class, and `private` when anything in it is, a digest or an observation log included. L04's `allowedChain` cuts the chain with it, so a provider whose `trains` is not `no` gets no private context (R-114). If nothing is left the run ends `failed` with `provider_not_allowed`, naming the space, and no request leaves. |
| 8 | In an attended owner run, text is streamed as `message.delta`, and when the answer counts, each block of it is stored as `message.block` and the message as `message.created`, in one transaction. In every other run text goes to the step blob only, never to the owner. A message takes at most 1 MB as sent, so a longer answer becomes several, cut between blocks at 900,000 bytes and written in one transaction. |
| 9 | Between tool steps and while a model is silent, code emits `step.progress` at least every 10 seconds. The line comes from `summary` or a fixed text such as "Waiting for the model". It never contains model text or tool output. |
| 10 | The loop ends when an answer has no tool call and no unread owner message is waiting. An attended run then ends `succeeded`. A background run that created no card for the owner ends `nothing_to_do`, with no message. |
| 11 | An empty answer in an attended run is asked for once more; a second one ends the run `failed`, reason `empty_answer`. `length` continues once, then ends with what there is. Why an answer ended is stored with it, and what follows is read from there, so a crash between the two changes nothing. A refusal is shown as text written by code. |
| 12 | **Switching provider** is possible at any step boundary. When a stream breaks after output began, the partial answer and its tool calls are discarded, none of them having run, and the step is made again on the next allowed model. The new model gets the full canonical history with every finished tool call and result, and no provider state. The next `message.block` replaces the partial text on the screen. A run stays on the model that answered last until that one fails. **Nothing is billed twice unasked:** a model that got the request and may bill it is not asked again by itself in that step; one that costs nothing is, once. When nobody is left and a connection broke on the way, or a model did not answer in time, an attended run of the owner ends `failed` with the reason `connection_broke` or `model_silent` and one notice `connection_broke` that says which, with `go_on`: one tap takes the same order up again, without a second message. Long work waits instead and goes on by itself, as after any provider that is away (L87); each request stands in the costs and counts against the limits, the one without an answer too. |
| 13 | `context_too_long` triggers one compaction and one retry, and teaches the run: the compaction takes three quarters of the refused size as that model's window for the rest of the run. A second refusal moves the step to the next allowed model of the chain (rule 12); only with none left does the run end `failed` (R-302). Keeping that smaller window for 7 days is L04's and comes later. A run that ends so leaves behind what it had read since its last answer: those words are in no later request, note or digest, also after a compaction or a purge, and what its calls came to stays. |
| 14 | **Refused reservation.** An attended run waits with `needs: limit`. An unattended run ends `out_of_budget` at once. |

**Tools**

| # | Rule |
|---|---|
| 15 | The executor is the only caller of `Tool.run`. Order: find the tool, check the arguments, read effect and facts in code, call `PolicyEngine.evaluate`, act on the answer, redact, store the result with its labels, return it. **One gate:** nothing follows from what a tool brought before it is cleaned, labelled and in its step: no receipt of an effect that goes on waiting, no wait, no next call and no request. A result with `wait` passes it like any other. A tool call starts only after the whole model answer has arrived and is stored. |
| 16 | An unknown tool or operation, an `engineOnly` operation, a missing or extra field, or arguments over 256 KB is refused before policy with an error the model can read. It counts as a failed step. **"Not yet"** (R-339): an operation that cannot be done names a row of its tool's own table `notYet`, for the whole operation or in a result; the executor then answers `unsupported` with that row's `kind`, `what` and `lane`, and with fixed words made of them. Nothing of the model or the arguments is in it. A tool of a module that is off answers `tool_failed` with the module's sentence (R-101). An effect function that throws means `external_effect`. |
| 17 | `allow` on a `read` or `internal_write` runs the tool. `allow` on an `external_effect` goes through `Effects`: `propose`, with the account's `binding` and the epoch as they were before `facts` was called, so that a sign-in finished meanwhile refuses it as `superseded` (R-128); `ActionStates.approve` by `policy`, or by `grant:<id>` when the decision names one, with the run's generation; then `dispatch`, whose function calls `Tool.run` with the action id as `key`. Only this executor approves here: `evaluate` approves nothing. A tool without `facts` cannot have an external effect and is blocked. When the check at dispatch is stricter (R-103), `dispatch` throws `needs_approval` with the id of the same content proposed again under the same intent: the run waits on that action as in rule 18 and proposes nothing itself. |
| 18 | **Ask**, for a read as for a write, calls `Effects.propose`, then `requestApproval`. The worker does not wait: it returns `needs_owner` with the waiting step as `ref`, or with the draft's id when a tool's `wait` is `draft_review`. Once L06 has approved the action, the resumed run dispatches it in the same way. A read without `facts` has an empty target and its arguments as payload; its receipt is `read_back` and names the step. `held` waits too and asks again on resume. The model gets one tool result: the outcome, the refusal, the expiry, or "still waiting" after an owner message. `block` returns `Policy.refusalCode(decision)`, which is `policy_blocked`, `use_search`, `paused` or `duplicate_unresolved`, with the rule id and nothing else about how to avoid it, but for `use_search`: there the result carries `Policy.refusalText(decision)`, which says which limit was reached and which way is left. `duplicate_unresolved` says that an earlier copy may have gone and that the owner decides; the executor never tries again by itself. |
| 19 | Up to 4 reads run in parallel. Everything else runs one at a time in the order given. If one call must wait, the calls before it are finished and the later ones are not started and say so. So a read that may wait says so (`Operation.waits`) and runs alone; the wait of any other read is dropped and its result kept. Whatever ends a wait, also a limit or a decision, goes to `Tool.resume`; only a crash ends none. All results of one answer go back in one message, in call order. |
| 20 | `tool_call` runs the same path as a direct call: schema, effect, policy, labels, limits and logs all name the target. It cannot call `tool_search` or itself. `tool_search` lists only deferred tools this bot may use, ranked by plain word match. **Other people's words** (R-115): when a hit has `vendorText`, the result is stored with origin and label `untrusted`; hits of our own tools and of shipped directory entries set none. |
| 21 | **Labels.** In the transaction that stores a result, and before the model sees it, the executor writes `steps.labels` and calls `LabelStore.add`. The labels are the union of what the operation declares, what the result states, and `untrusted` when the origin is `untrusted`. A result with no origin, or a `per_result` operation without labels, gets both flags. Recall and other volatile parts add theirs before the request that carries them. Owner text that was typed or spoken adds nothing. No model output changes a label, and none is ever removed within a session. |
| 22 | **Redaction.** L01's redactor runs over every tool result before it is stored in any form or shown to the model. If it throws, the result is an error and its text is dropped. |
| 23 | A result over 16,000 characters is stored whole as a blob with its labels; the model gets the first 12,000 and last 2,000 characters and the blob's name. New input that does not fit a model is shortened in the same way, largest first: attached, pasted and quoted spans and tool results. **Text the owner typed or spoke is never cut** (R-302): when it still does not fit after a compaction, the step moves to the next allowed model with room, and with none the run ends with a text written by code that says the message is too long for the models allowed here. A tool that passes its time limit (default 60 seconds) is aborted: `timeout` for a read, `unconfirmed` through L03 for an external effect. The limit is one for the call: everything done for it counts, from finding the tool to its facts, the policy, the proposal and the question to the owner; only the wait for other calls does not. A proposal or a question that comes too late is taken back. The stop is looked at in the same tick in which the tool is called. |
| 23a | **What a call came to** is read from one place. For an action the row decides: `confirmed` is done, `failed` was not done; what the tool said counts only where it agrees. **Between the two, "not yet" is told apart from "nobody knows"**: `dispatched` is on its way at this moment, `unconfirmed` is being looked up, and neither is an error; only when the look-up has ended in vain, or there is none, is it `outcome_unknown`. In each of the three the call is not to be made again. A run that goes on after a crash looks once itself before it is told. An error is told as "not done" only with a proof (`applied: false`, or `EffectNotApplied`); a write that broke off without one is `outcome_unknown`. A call that broke off before its tool was called, by its time limit or by an error of the policy, says next to its code that nothing was done, so that the model makes it again and does not tell the owner that it is done. An action that the owner allowed on a card is the engine's to send, so a run that meets `conflict` there says that it goes out by itself. **A send that did not happen while its draft still stands on the owner's card** (taken back, held, edited, failed, or its time ran out) says so: this send did not happen, the draft is still on the card, where the owner can change it, send it or put it away, and it is not to be written again. A draft that the owner put away gives the plain "not done". After a restore nobody knows whether it went out since the backup, so the bot reads that and asks the owner first. One function, `standing`, gives these words to a call that ends and to a run that goes on. |
| 24 | After a crash, a tool step marked `interrupted` returns "interrupted, result unknown" to the model. It is not rerun. When its action still stands on a card of the owner, it returns that this has not gone out yet, goes out from the card and is not to be made again. |
| 25 | A tool can create only the card kinds in `BotCards`, in its own thread, with `createdBy: bot` and the labels of the context. Engine kinds are not reachable from `ToolContext`. |

**Steering, interruption, sessions**

| # | Rule |
|---|---|
| 26 | A steered message is added as owner text after the tool results of the current step. The request in progress is not cut. If it arrives while the final answer streams, the run takes one more step. A message that was refused as too long, with the answer that says so, stays in the thread for the owner and is in no later request, note or digest. It ends the run that it was sent to, once. **Whose words** a text holds goes with it wherever a part turns into words (`saidIn` and `inWords`, `runtime/history.ts`): what was pasted or quoted, a file, the note on a picture, the task of a program and what a call brought are told as such in a request, a log, a digest, a note about stopped work and the last exchanges, and never as written by the owner. A log's source or a digest that is too long loses whole parts or lines, so no words stand there without the line that says whose they are. |
| 27 | Interrupting stops the model request and running tools within 1 second. A stop word, typed or spoken, arrives here as a cancel (L03, rule 35) and never as steering. Text so far is stored as a finished block and stays in the context. What is on the wire outside has two seconds for its answer, and nothing new goes out: `ctx.stopping` fires at once, and a tool looks at it right before each step outside, the first one too (`requireGoing`). Every tool call without a result gets "stopped by the owner". The run ends `cancelled`, or `outcome_unknown` when an effect is `unconfirmed`. The next run starts from a valid context: what the stopped run had taken in is told as stopped, with its partial answer, the word that stopped it is no input, and nothing of it is taken up again unless the owner asks. |
| 28 | **Compaction** (R-117, R-302). Between turns it runs before the first request of a run when the stored context and the new input, without the volatile block, are more than 40,000 tokens. Within a run it runs between steps above 90,000. Either starts earlier at 70 percent of the model's window, and for a small window the log, the owner's words and the kept end of rule 30 shrink with it, so that a session is not full again at once. The limits are those of the model that is about to be asked: on a switch of model, between turns or inside a run, they are worked out for the new one and a compaction runs before its first request when the context is over them. Spike E8 found both figures right for every model with a window of 200,000 or more; limits by class of model wait for L10's own measurement. |
| 29 | First a flush turn: same prefix, same tools, one added instruction. The executor accepts only operations marked `flush` and refuses the rest. Nothing from it reaches the owner, so it can make no question card, and a call that asks to wait does not: its result stays, with its labels. With no `flush` operation registered it is skipped. A failure or 60 seconds is logged and does not stop compaction. |
| 30 | Then the background model turns old turns into a dated observation log of at most 6,000 tokens with fixed headings: goal, owner's constraints, decisions, done, open, exact identifiers, not verified. Every line has a date. **The log is added to and never written again** (R-297): the text of `PromptSources.kept` stands first, set by code; then the earlier log, byte for byte; then the new lines. The model reads the earlier log as context marked "already noted" and returns lines for the turns that now go, and nothing else; a line it repeats is not added twice. Over 6,000 tokens code drops whole lines, oldest first, heading by heading in this order: done, not verified, goal but for its newest line, open, decisions, owner's constraints, exact identifiers. No request ever asks a model to shorten a log. The owner's own messages are kept word for word up to 4,000 tokens, newest first. The last 8,000 tokens stay as they are, cut at a run boundary, or inside a run at a step boundary and never between a call and its result; the input of the active run always stays. The task block of the newest part is never given to the model that writes the log and is never shortened: it is built anew by its owner for the next run (R-376, R-388). The flush of rule 29 does not get it either. A block over 700 tokens, one that its owner fails to give and one that takes longer than 5 seconds end the run as `failed`, reason `task_rules`, before its first request, and the owner reads why; it is never cut and never left out in silence. With the prefix that is at most about 25,000 tokens. All provider state is dropped with it. |
| 31 | If that model fails or no model is allowed, code writes the log in the same order: the text of `kept`, the earlier log unchanged, then the owner's messages and one line per tool call. Compaction never ends a conversation. |
| 32 | The new `sessions` row (`reason` `compaction`), with prefix, log and the union of the labels of everything it was made from, and the new `threads.session_no` are committed in one transaction. A crash before it leaves the old session in force. Messages, steps and blobs are never deleted, and the thread's labels stay as they were. |
| 33 | **New session on request** (`POST /threads/{id}/reset`, mounted here with L01's `mount`): a new row (`reset`) with a fresh prefix, no history, no digest and no labels. It answers `conflict` while the thread has a run that is not finished. What came before it is told apart by the number of its event, not by a time. |
| 34 | Logs hold ids, token counts, durations and digests, never prompt or result text. |
| 35 | **New session after a quiet time** (R-117). The owner's message in a thread whose last model request ended more than 30 minutes ago starts one (`idle`), unless a run of the thread is active or waiting. After the new prefix come one message with the digest from `opening`, marked as notes and not as the owner's words, with the text of `kept` first as in rule 30, and the last two exchanges word for word, an answer in several messages as a whole: the owner's messages and the bot's final text, without tool calls or provider state. The labels of the digest and of both exchanges' runs become the thread's through `startSession`; no label of a source is lost by the break. The digest and what it reaches are stored in the row, so a restart sends the same bytes. No turn waits for a model: when no digest reaches the last session's end, code writes it as in rule 31, within 1,500 tokens. `session_search` (L12) reaches the rest, and the owner sees no break. The addresses the thread was given (L16) stay with the thread. A morning card (L19a) stands in a request by its title only. A purge of anything the open session holds starts one in the same way (`purge`), without the purged text. |
| 36 | **Which model talks.** A bot talks with `primary`, and flush, compaction and digests use `background`. The built-in bot takes them, and `writing`, from the roles `primary`, `background` and `writing` of the provider entry. `PUT /threads/{id}/model`, mounted here, sets `threads.model_choice` and emits `thread.updated`; from the next run on the chain starts with `writing`, then goes on as before, through the same provider check. `null` ends it. With no `writing` model it answers `invalid_argument`. The answer is `{ choice, extraDayMicro }`: this thread's requests of the last 7 days priced at the other model, a day, or for a thread without any the scripted session of five turns. For a whole bot the owner edits `BOT.yaml` (L11). |
| 37 | **A picture goes out once** (R-183). Right before each picture in the history stands a line with the file's name, kind, size and digest; code adds it to a tool's picture, too. The pixels go with the first request after they arrived, and with a repeat of it as long as no model has answered. From the next request on that line reads as `attachmentNote(blob)` of the port `pictures` (L48b), framed as the words of a program, or stays as it is when there is no note yet, and the step keeps which it was, so a note that comes later changes no byte. A new picture goes to the models of the chain that can see it before the others; one that cannot gets the line and a sentence that it does not see it. A flush, a log and a new session never carry pixels. |

## Files
```
daemon/src/runtime/{types,native,worker,context,provider-check,session,compaction,progress}.ts
daemon/src/prompt/{assemble,volatile,built-in-sources,estimate}.ts   daemon/src/prompt/{harness,default-bot/*}.md
daemon/src/tools/{registry,executor,schema,tool-order,search,call,labels,bot-cards}.ts
daemon/test/{runtime,prompt,tools}/      daemon/test/golden/prefix-*.txt      evals/live/runtime/cache-share.live.ts
daemon/test/scripts/{ten-turns,day-chat}.json
```

## Tests to write first
| Test | Level | Proves |
|---|---|---|
| `prefix.golden`, `prefix.twenty_turns` | integration | The default bot's prefix equals the committed golden file, byte for byte; 20 turns with tools, steering, a restart, a bot edit and a clock change: one prefix digest |
| `history.append_only`, `prefix.limits` | integration | Each run's request starts with the bytes of the last one, apart from the parts in rule 5. The 21st tool and the third pin each fail; a part over its figure is named. Caps: 8,775 passes and 8,101 fails, also with the canonical `computer` tool; with a tool that has a `vendorTool`, 13,275 passes and 13,276 fails |
| `cache.share_on_fake`, `cost.gap_ratio`, `cost.chat_share` | integration | The ten-turn trace of verification 4.13: share at or over 70 percent from turn 3, "unknown" when the fake omits it; warm about 0.28 dollars, with 20-minute gaps about 0.40, with 40-minute waits no more. The 40 turns of the normal day in ten sessions cost about 1.87 dollars |
| `executor.no_bypass`, `executor.schema_table` | integration | ST-10: with a policy that blocks, and one that throws, no registered tool runs by any route. Unknown tool, extra field, wrong type, broken JSON, oversized arguments, `draft_message.send` from a model |
| `session.idle` | integration | 29 quiet minutes keep the session and 31 open a new one, with the prefix, a digest within its size and two exchanges, byte for byte the same after a restart; not while a run is active or waits. A digest that is missing or behind is written by code and no turn waits |
| `labels.table` | integration | ST-12, this lane's part: every declaration and origin, missing ones, volatile parts, next run, after compaction, a quiet time, a restart and a reset; a model that claims "untainted" changes nothing |
| `provider.whole_context`, `provider.trains` | integration | ST-42 and ST-82: a label from the other space, or a recalled item, removes a provider before the next request, on fail-over, flush and compaction too; zero requests leave. With `trains` `yes` or `unknown` the same holds for a private context, for the session after its digest, and after the private message was purged |
| `prefix.no_vendor_prose`, `tool_search.labels` | integration | ST-83, this lane's part, with a fixture source: a canary in a vendor's name, description and schema text is in no prefix; a hit with it is labelled `untrusted`, one of a shipped entry is not |
| `redaction.tool_results`, `cards.no_spoof` | integration | ST-30, tool part: 30 canaries reach no step, blob, event, log or model request. ST-15, daemon part: no engine card, no other thread; text that looks like a card stays text |
| `approval.park_and_resume`, `limit.park_or_stop`, `executor.effects` | integration | Read and write; approve, deny, expire, owner message, restart while waiting: one result each; rule 14, attended and unattended; each operation has its `EffectSpec`, an allow is approved by `policy` or its grant, and an asked read is dispatched once; a stricter answer at dispatch leaves one action and one card, and nothing goes before the signature; a tool of a module that is off answers `tool_failed` |
| `steer.each_moment`, `interrupt.random_point`, `crash.random_point` | integration | Steering during a request, a tool, and the final answer is read exactly once; 200 random interruptions: every call has a result and the next request is accepted by the wire server; the L03 kill suite with this worker and a fake effect tool |
| `compaction.append_only`, `kept.first` | integration | Four compactions on the scripted provider: every line of the first log is in the fourth byte for byte, or is one that the drop order names; the writer's request asks for new lines only, and a writer that returns old lines adds none twice. A fake `kept` part stands first in a model-written log, a code-written one and the notes after a quiet time, and its labels are the session's |
| `too_long.twice`, `switch.smaller_window`, `fit.owner_whole` | integration | A fake that refuses at 60 percent of its stated window: one compaction, one retry that fits; one that always refuses: the next model answers; none left: `failed`. A fail-over from a 1M model to a 128K one at 100,000 tokens: zero refused requests, one compaction, no call without its result. A typed text of 30,000 tokens with a 32K model first and a 1M model second: the second reads every character; with the 32K model alone: the code-written text and no request |
| `pictures.once` | integration | Pixels in exactly one request, through tool steps, later runs, a restart, a pause and a new session; every request from the second one on starts with all of the one before it; no cache mark covers pixels; a note that comes too late changes nothing. A switch before, during and after the first answer to a model without vision goes on from the line. A picture from a tool, and one that arrives while the model answers |
| `executor.outcome`, `executor.under_way`, `executor.draft_stands`, `executor.deadline`, `executor.wait` | integration | Rule 23a for a read, a write and an effect, each with a result, an error, a proof, a throw and a look-up; a send that is still out or still looked up is told as that; a stop during the facts, and slow facts, reach no tool; a wait for a helper parks the call whatever its effect |
| `unsupported.table`, `legs.end`, `legs.next` | integration | The four kinds come from the table alone and are kept with the step; the end of a leg goes out of the worker as it is, and the next leg goes on |
| `stopped.no_input`, `refused.left_out`, `pasted.not_the_owner`, `opening.whole`, `length.goes_on`, `reset.sequence`, `history.bound` | integration | Rules 11, 26, 27, 33 and 35 from the stored rows, over a restart and a purge; two sessions in one millisecond; a turn in a thread with 20,000 old messages reads as many rows as in a new one |
| `crash.each_point` | integration | Killed before and after every commit of a request and of an answer, also between the two parts of an answer that reached its limit; also of the end of a run, and what a handler answered is there once and no model was asked |
| `crash.late_call` | integration | A call whose time is over before its tool is called, also after a kill, is made again: no send is left out |
| `handlers.handled`, `handlers.pass`, `handlers.late`, `handlers.never`, `handlers.history`, `handlers.meanwhile` | integration | Rule 6a: order, one card and no step; each way to fail leaves no row; pasted words, a command line, an automation, a helper and a run at work are never asked about; the next request tells message and answer with their authors, also after a quiet time and a purge; a second message and a stop meanwhile |
| `labels.corpus` | integration | ST-12 whole: a text of each channel of `security/corpus/`, in the same run, after a compaction, through a helper in both directions and recalled in a clean thread: the real policy engine asks, its card names the step, and after the signed yes it goes once |
| `labels.decide` | integration | ST-12, with L06's part played by a fake: a hostile mail, then an effect in the same run, the next run, after a compaction, through a helper in both directions and after a recall: each asks, and the source names the step, for a helper the step of its parent |
| `broken.one_tap`, `broken.gone_on`, `broken.free`, `broken.unattended`, `broken.long` | integration | Rule 12: one paid model whose connection breaks, or that goes silent, before a word and in the middle of the answer: one request, the notice, and one tap gets the answer with the order read once; after the talk has gone on the tap sends nothing and says why; a free model is asked once more by itself; work that nobody watches leaves no notice; long work goes on by itself, the broken request and its repeat both stand in the costs, and the day's limit counts the broken one |
| `switch.any_step`, `compaction.cases` | integration | A provider cut at each step, before, during and after output: no lost or repeated tool call, no provider state sent on; two calls on one provider keep endpoint, model and state. Compaction starts at 40,001 tokens between turns and not at 39,999, and at 90,001 within a run; the next request is accepted by a fake that binds history and is under 25,000 tokens; flush runs and is limited, owner text survives word for word, no call loses its result, model failure, crash before commit |
| `model.choice`, `output.limits` | integration | A thread set to `writing` uses it from the next run and through the provider check, the answer states the extra cost, `null` ends it. An unattended request asks for 2,000 tokens, an attended one for 8,000 |
| `background.silent`, `progress.no_silence` | integration | No card means `nothing_to_do` with no message or text event; a model that stalls 60 seconds on the fake clock gives at least 5 progress events |

## Gate
| Command or check | Where | Passes when |
|---|---|---|
| `pnpm test:area runtime`, `pnpm test:area prompt`, `pnpm test:area tools` | Local | all pass; seeds printed; zero invalid contexts and zero repeated effects; after four compactions 100 percent of the decisions, promises and identifiers of the first log are still there, since no model touches an old line |
| `pnpm --filter @xinu/daemon test -- prefix` | Local | one digest across 20 turns; the default bot is under the cap, each part printed |
| `pnpm --filter @xinu/daemon test -- cost` | Local | cache share at or over 70 percent from turn 3; the trace with gaps at most 1.5 times the warm one, the one with 40-minute waits no dearer than that; the chat of the normal day at most 2.00 dollars. The figures are printed |
| `gh workflow run live.yml -f suite=cache-share`, started by the owner | Protected branch | the ten-turn warm trace on each provider that reports cached tokens: at or over 70 percent from turn 3, within the cap; others print "unknown" |
| `rg -l "\.run\(" daemon/src/tools` read by hand, and the import lint rule | Local | only `executor.ts` calls `Tool.run`; no vendor type outside `models/adapters/` |
| `xinu chat` against the scripted provider, once L02 is merged | Local | a chat from the terminal streams, steers and cancels; may follow the merge, not the Phase 1 gate |

## Security requirements
| Id | How |
|---|---|
| SEC-022 to SEC-025; SEC-036, SEC-037 | Run context comes from the run row, and the executor passes ids, never text claims; rules 21, 25, 32 and 33. Rule 25; an answer enters as text and approves nothing |
| SEC-020, SEC-027, SEC-114 | One executor; block on an error, an unknown effect or a missing rule (15 to 18). Effect classes come from the registry; only listed internal writes run without an action |
| SEC-100, SEC-113; SEC-110, SEC-112; SEC-090 | Rule 22, with L01's library; rules 7 and 12, with ST-82; rule 20 and the request layout, with ST-83 |
| SEC-117; SEC-121 | Rule 34; every model request and tool call is an L03 step, so its limits count it |

## Asked by L06 (CHANGES 59)
1. **Three paths must carry labels, and L06 cannot see when one does not.** It reads the labels of a run's thread and of
   every run above it, and trusts what stands there. A compaction, a child's result handed to its parent, and a recalled
   memory each add the labels of what they were made from in the transaction that stores them. `labels.corpus` proves
   each with a text of `security/corpus/`, through to the answer of L06.
2. **`private` without a source** counts as foreign to every destination, so a reply then asks. A tool that sets
   `private` names the source in `privateSources`.
3. **`registerFacts`** for every operation of every tool, in the lane that owns the tool. One that nobody described is
   blocked. `registry.list` compares the tools with `listFacts()`.
4. **One step, one id.** `stepId` is the same at `evaluate`, `propose` and the dispatch, or a counted address counts twice.
5. The dispatch may answer with `StricterAnswer` or `RefusedNow`. Their `trace` goes to L03, not to the model.

## Audit notes
1. Find a path to `Tool.run` around the executor, above all through `tool_call`, the flush turn and a resumed approval.
2. Change one thing at a time (bot file, tool order, time zone, locale, restart) and compare prefix digests.
3. Make a tool return no origin, a false one, or fewer labels than its definition. Then compact and check they remain.
4. Interrupt between a tool's effect and its stored result. The context, the action and the run state must agree.
5. Cut the first provider in the middle of a tool call and look for a call made twice or a request with no policy check.
6. Start a session after a quiet time from a thread that read a hostile page and a private mail, and look for a label
   lost between the sources, the digest and the provider check.
7. Read `harness.md` and the default bot. The text must be original, and no rule in it may be the only control.

## Defaults for open points
| Point | Default |
|---|---|
| Labels of owner input that is not typed or spoken | Pasted and quoted spans: `untrusted`. Attached files: `untrusted` and `private` |
| Output limit per request; token estimate; model for compaction | 8,000 tokens in an attended run and 2,000 in an unattended one, or the model's own maximum if lower; UTF-8 bytes divided by 3.5, corrected by the last reported usage, in one shared function; the bot's `background`, else its `primary`, through the provider check |
| Clock line; when a new session starts | `Now: 2026-12-23 14:05, Wednesday, <IANA zone>`; a new thread, a new occurrence of an automation, compaction, the owner's request, or the owner's message after a quiet time; never by itself |
