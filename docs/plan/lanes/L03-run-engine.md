# L03. Run engine

| | |
|---|---|
| Phase | 1 |
| Size | L |
| Needs | L01 |
| Unblocks | L05, L06, L09b, L10, L19a, L34 |
| Branch | `lane/L03-run-engine` |

Where this brief disagrees with `08-rulings.md`, the ruling wins; report the difference as a change request.

## Goal
Every piece of work is a run with a state, a budget and a deadline, and it survives a crash at any point. Every external
effect passes one dispatch transaction and is attempted at most once; one wish gives one send; an unknown result is
shown to the owner, never guessed and never repeated. Spending cannot pass a limit by more than the error of the calls
in flight: the worst case is reserved before each request.

## Read first
Only these. Do not load the rest of the plan.
- `08-rulings.md`: R-010, R-012 to R-017, R-044, R-070, R-071, R-086, R-101 to R-103, R-105, R-107, R-109, R-113, R-117
  (d) to (h), R-120 (holds), R-122. `03-decisions.md`: D03, D04.
- `07-contracts.md`: section 1, "Intent"; section 2, the tables `meta`, `runs`, `steps`, `leases`, `actions`, `usage`,
  `reservations`, `credits`, `system_jobs`, `policy_items`, and all text from "Action states" to "After a restore";
  section 3, the engine's events, "Run states" and "`needs`"; section 7, `SendTarget`, `ActionContent`, `Decision`,
  `PolicyEngine`, "engine/", `Tool.lookup`, `DaemonModule`; sections 9 and 11.
- `02-architecture.md`: sections 4.2, 4.3 ("Waiting costs nothing"), 5, 8 ("Spending limits", "Kill switch").
- `04-security.md`: the ids under "Security requirements"; tests ST-13, ST-14, ST-44, ST-45, ST-46, ST-55, ST-72, ST-73.
- `06-verification.md`: section 2 (fault injector); section 3 (recovery, idle activity, start-up); sections 4.1 and
  4.13, every case; section 6, the Phase 1 row.
- `L01-protocol-and-store.md`, "Interfaces" and rules 5, 6, 24 to 27: `Store`, `Tx`, `BlobStore`, `Clock`, `AuditSink`,
  `EngineControl`, `canonicalJson`, `actionDigest`. `L06-policy-engine.md`, "Interfaces": the types only.

## In scope
- The queue, one active run per thread, worker leases with fencing, run limits, waiting runs, steering, stop words,
  cancel; `EngineControl` of L01.
- `Effects`, `ActionStates`, the effect registry, intent and send keys, the undo time, the action lease, look-up of
  unknown outcomes, asking again after a stricter answer, transition hooks, blanking an action for a purge.
- Pause as a barrier in the dispatch path, local recovery at start, and what a new epoch does to runs and actions.
- Reservations, the usage ledger and report, spending limits, the unattended share, notices, priority marks.
- Resource leases, `registerSystemJob`, admission, storage quotas and the disk floor, the run archive, the fault
  injector with its named points and the race harness.

## Out of scope
| Do not add | Owner |
|---|---|
| Model calls, prompts, tools, what the model is told when a run resumes; the token estimate of a request | L04, L05, L07 |
| Policy rules, the duplicate check, the second evaluation, signatures, grants, approval cards, the hash chain | L06, behind `DispatchGate` and L01's `AuditSink` |
| Drafts, prepare and their cards; `send` and `readBack`; `contacts_sent` | L13a, L13b; L20b, L22, L23; L06 |
| Triggers, occurrences, an automation's holds, auto-pause, the silence limit; starting children, budget slices | L19a, L19b; L14 |
| Tab caps; the supervisor and Stop; backup, the restore transaction and the ledger; workspace clean-up; digest vectors | L17; L08; L34; L07, as an archive hook; L01 |

## Interfaces
**Run states** (07 section 3). A terminal state never changes. `Effects`, `ActionStates`, `Receipt`, `Gen` and
`registerSystemJob` are exactly as in 07 section 7 and are built here. The types `Decision`, `StoredFacts` and
`ProposedAction` go into `daemon/src/policy/types.ts`, written here from the L06 brief if L06 has not merged.

| From | Event | To |
|---|---|---|
| none | an input is accepted (R-010) | `queued`. Every transition of a run appends `run.state` |
| `queued` | a worker takes the lease; cancel, or the automation gate says no; deadline passed | `running`, with `mode`, `model`, `lane`, `budget_micro`, `step_limit` and `leg` set from `RunPlanner`; `cancelled`, for the gate with reason `held`; `failed` with reason `timeout` |
| `running` | the worker asks to wait, and nothing has answered that wait yet (rule 5) | `needs_owner` with `needs`, `wait_ref`, `wait_until`; `lease_owner` and `lease_until` are emptied |
| `needs_owner` | answer, decision, owner message, child result, end of the draft, a raised limit, or `wait_until` passed; with `needs: owner_takeover` only the hand-back (rule 5) | `running`, under a new generation |
| `running` | the worker finishes; error, run limit or deadline | `succeeded` or `nothing_to_do`; `failed` with `state_reason` |
| `running` | a reservation is refused | attended: `needs_owner` with `needs: limit`, and `out_of_budget` when that wait ends with the limit not raised. Unattended: `out_of_budget` |
| `running`, `needs_owner` | cancel, a stop word or pause | `cancelled`; a waiting run needs no lease for it |
| `running`, `needs_owner` | the run would end while one of its actions is `unconfirmed` | `outcome_unknown`, whatever else happened |
| `running` | crash, found at start | `running` under a new generation, or a terminal state by rule 19 |

**Action states** (07 section 2). Any other transition throws `conflict`. Each transition has one method and only the
callers named here; no other code writes `actions.state`. Every transition is conditional on the state it starts from,
appends `action.state` and runs the hooks of `onActionState`, all in one transaction.

| Transition | Method | Called only by | `gen` |
|---|---|---|---|
| none to `proposed` | `Effects.propose`, or `freeze` and `insert` | L05's executor, for an allowed external effect and for any ask; L13b's prepare (`insert`) and its `send_if_allowed` step; L03 `reask.ts` (rule 31); L06's `ask_again` | none |
| `proposed` to `approved` | `approve` | With `policy` or `grant:<id>`: L05's executor and L13b's `send_if_allowed` step, each only when the stored `decision.answer` is `allow`. With `approval:<id>`: L06's decision handler | `{run}`; `null` for a decision |
| `proposed` to `refused` | `refuse` | L06's decision handler, on deny or never | `null` |
| `proposed`, `approved` to `expired` | `expire` | L03 `expiry.ts` at `expires_at`; L03 `epochChanged`; L03, for rule 32's last case | none |
| `proposed`, `approved` to `superseded` | `supersede` | L03: run ended or cancelled, a failed check at dispatch (rule 13), `bindingChanged`, a purge. L06: the key that signed was retired. L13b: edit, discard, a new prepare, undo | none |
| `approved` to `dispatched` | `dispatch` | L03 `Effects.dispatch` | `{run}` or `{actionLease}` |
| `dispatched` to `confirmed`, `failed`, `unconfirmed` | `confirm`, `fail`, `unconfirm` | L03 `Effects.dispatch`, receipt step; `unconfirm` also by recovery and `epochChanged` | `null`: fenced by the row still being `dispatched` |
| `unconfirmed` to `confirmed`, `failed` | `resolve` | L03 `Effects.reconcile`, by `lookup`; L06's handler of `POST /actions/{id}/resolve`, by `owner` | none |

| Term | Meaning |
|---|---|
| Digest | `actions.digest` is L01's `actionDigest` of the `ActionContent` and of nothing else. `target` is the JSON object the tool's `facts` returned: for a send the whole `SendTarget` with its attachment digests, for a shell command the working directory, environment names and mounts, for an MCP call the `McpTarget`, for a desktop commit the `DesktopCommit`. `binding` is the `accounts.binding` the caller read before it read the target, 0 without an account. The payload is a byte string: the UTF-8 text of a message for a send, else the canonical JSON of the arguments as they will be dispatched. `payload_blob` stores those bytes. `actionContent(row)` rebuilds the content from a stored row for L06, L13b and the helper calls. |
| Send keys | For a spec marked `send`, `sendKeys` returns `target_key`, an HMAC under `meta.digest_key` over the canonical JSON of account and destination (mail: the sorted set of all To, Cc and Bcc handles, each in the one form of an address, `mailAddress`; what was stored before 2026-12-26 with each as it was written is found by `placesUnder`; Slack: the conversation; text: the chat), and `text_digest`, one over the text after NFKC, case folding, one space for each run of white space and no zero-width characters. No other code forms either. **A desktop commit that sends** is brought to the same form by `desktopDestination` (R-138): when its account is a connected mail or `apple_messages` account and the function registered for that kind finds exactly one destination for the recipients, the keys are the ones that connector's send would have; otherwise they are over application, account and sorted recipients under the tag `desktop`. **A form on a site** (`SiteTarget`, L46a) has keys over origin and form key under the tag `site`; its payload is the release. `proto/vectors/send-keys-v1.json` fixes the keys of every kind of target. |

```ts
interface NewAction { runId: string; stepId: string; tool: string; operation: string; machine: string;
  target: JsonObject; payload: Uint8Array; facts: StoredFacts; labels: Labels; decision: Decision; expiresAt: number;
  binding: number; epoch: number;    // as read BEFORE the target and facts were; 0 without an account
  intentId?: string }                // required for a send: `intentOf`, or `errand:<id>:<n>` and `errand:<id>:final`
                                     // (L46a), compared whole. Bot, space and policy version are read here
interface SiteTarget { kind: 'site'; origin: string; formDigest: string }
type Frozen = { readonly action: NewAction; digest: string; targetKey?: string; textDigest?: string }  // in memory only
interface EffectSpec {                                   // registerEffect(spec), in `wire` only; `tool` and `operation`
  tool: string; operation: string; timeoutMs: number;    // may end in `*` (`mcp:*`); the longest match wins
  by: 'run' | 'engine';                                  // engine: an owner's send; its draft card is the surface
  send?: true;                                           // target is a SendTarget or SiteTarget: intent, send keys,
                                                         // never retried
  precheck?(a: Action): Promise<void>;                   // live target; throws approval_mismatch, host_locked, ...
  still?(r: Reader, a: Action): void;                    // in the dispatch transaction, before the gate: a setting of the owner; what it throws supersedes
  run?(a: Action, key: string, signal: AbortSignal): Promise<Receipt>;        // engine: required. run: what `ask_again`
  lookup?(a: Action): Promise<'applied' | 'not_applied' | 'unknown'>;         // needs. lookup: read-only, Tool.lookup
  costMicro?(a: Action): number }
class EffectNotApplied extends Error {}                  // thrown only on proof that nothing happened
type DispatchGate = Pick<Policy, 'verifyAndConsume' | 'requestApproval'>;     // L06; the first in the transaction
function onActionState(tool: string, operation: string, fn: (t: Tx, a: Action, from: ActionState | null) => void): void;
function sendKeys(target: SendTarget | DesktopDestination | SiteTarget, text: string):
  { targetKey: string; textDigest: string };
function desktopDestination(c: DesktopCommit): Promise<SendTarget | DesktopDestination>;   // in `freeze`; for keys only
function registerDesktopTarget(kind: AccountKind, fn: (account: Account, recipients: string[]) =>   // L20b, L23
  Promise<SendTarget | null>): void;                     // null: no destination, or more than one, fits
function intentOf(runId: string): string;                // of the root: `occ:<occurrence>`, else `msg:<newest one read>`
interface ActionPurge { blank(t: Tx, actionId: string, tombstoneId: string): { unresolved: boolean } }       // rule 28
interface EngineSignals {
  decided(actionId: string): void;                       // L06, after its commit
  sendNow(t: Tx, actionId: string): void;                // L13b, for `send_now`; a held one only, else it throws
  reviewEnded(t: Tx, e: ReviewEnd): void;                // L13b, in the transaction that ends the draft
  bindingChanged(t: Tx, account: string): void;          // L36a, when accounts.binding rises; L37a, on a new connection
  accountPaused(t: Tx, account: string): void;           // L36a: its approved sends wait for `send_now`
  limitChanged(): void;                                  // L06, after its commit
  handedBack(t: Tx, runId: string): void;                // L54, L29: the owner gives the computer back
  nextLeg(t: Tx, runId: string): number }                // L87, in the transaction that decides to go on (rule 6)
function epochChanged(t: Tx): { expired: number; unconfirmed: string[] };    // L34, inside the restore transaction
function setAutomationGate(fn: (t: Tx, run: Run) => string | null): void;    // L19a: null, or why it may not start
interface RunPlanner { plan(run: Run): { mode: Mode; model: string; lane: 'native' | 'runtime'; budgetMicro: number;
  stepLimit?: number; inLegs?: boolean } }               // 50; true: a limit of its steps ends a leg, not the run
class LegEnded extends Error { by: 'step_limit' | 'repeated_call' | 'failure_limit' }     // from `beginStep` (rule 6)
function expectedBackAt(t: Pick<Tx, 'prepare'>, now: number): number | null;             // L02, for `nextExpectedAt`
interface RunWorker { execute(ctx: RunContext): Promise<RunOutcome> }                   // L05 implements
type RunOutcome = { state: 'succeeded' | 'nothing_to_do' } | { state: 'failed'; reason: string }
  | { state: 'needs_owner'; needs: Needs; ref: string; until: number | null } | { state: 'out_of_budget'; limit: LimitName };
type InputEvent = { kind: 'owner_message'; messageId: string } | { kind: 'child'; runId: string; state: RunState }
  | { kind: 'decision'; actionId: string; result: string } | { kind: 'action_result'; actionId: string; state: string }
  | ({ kind: 'draft' } & ReviewEnd);
type ReviewEnd = { ref: string; state: 'sent' | 'discarded' | 'expired'; actionId?: string };     // ref: the draft
interface RunContext { run: Run; signal: AbortSignal; effects: Effects; states: ActionStates; budget: Budget;
  lowDisk: boolean;  resumed?: { ref: string; by: 'answer' | 'decision' | 'owner_message' | 'child' | 'draft' | 'limit'
    | 'expired' | 'crash' };                             // lowDisk: rule 25
  takeInputs(t: Tx): InputEvent[];  onSteer(fn: () => void): void;     // inputs: events after runs.input_seq
  beginStep(s: { kind: 'model' | 'tool'; tool?: string; operation?: string; argsDigest?: string }): Step;
  endStep(id: string, r: { status: 'done' | 'failed'; resultBlob?: string }, also?: (t: Tx) => void): void;
  commit(fn: (t: Tx) => void): void }                    // fenced: throws LeaseLost when the generation moved on
type LimitName = 'run' | 'automation' | 'bot_day' | 'day' | 'month' | 'unattended_day' | 'unattended_month';
interface Budget {
  reserve(r: { runId: string; stepId: string; attempt: number; amountMicro: number; priceVersion: number }):
    { ok: true; id: string } | { ok: false; limit: LimitName; spent: number; ceiling: number; mark?: 80 | 90 };
  settle(id: string, usage: NewUsage | null): void;      // null: nothing was sent, so the reservation is released
  ratio(provider: string, model: string): number | null; // rule 20; L04 multiplies the request's bytes by it
  report(deviceId?: string): UsageReport }               // rule 24; L02's GET /usage
interface PauseSwitch { begin(): void; write(t: Tx, on: boolean, by: string): void; after(): Promise<void> } // rule 18
interface ResourceLeases { acquire(l: { kind: LeaseKind; runId?: string; resource: string; ttlMs: number }): Lease;
  touch(id: string): void; pin(id: string, untilMs: number): void; release(id: string): void; onExpire(kind: LeaseKind,
    fn: (l: Lease) => Promise<void>): void }
function onArchive(fn: (runId: string) => Promise<void>): void;                         // L07 sweeps the workspace
interface HostProbe { sample(): Promise<{ loadPerCore: number; freeDiskBytes: number; memory?: HostMemory }> }    // L08 reports it; memory: R-560
type RoomKind = 'engine' | 'files' | 'browser' | 'logs';     // engine: step results and prefixes; files: other blobs
interface Quotas { assertRoom(kind: RoomKind): void; report(kind: RoomKind, bytes: number): void }
function fault(point: string): void;  function defineFaultPoints(lane: string, names: string[]): void;
```

| Term | Meaning |
|---|---|
| `EngineControl` | As in L01, with one method more: `stopsRun(threadId, blocks)`, which answers the id of the run this owner message stops, or null (rule 35). L02's message route calls it first, passes the answer to `acceptOwnerMessage` as `stops` and calls `cancel` after the commit. |
| Limits | `policy_items` rows in force with `kind = 'limit'` and `value` `{"ceilingMicro": n}`. Keys: `run`, `run:<run id>` (a one-time raise), `automation:<bot>/<slug>`, `bot_day:<bot>`, `day`, `month`, `unattended_day`. `unattended_month` is never stored: it is the share of `month` in 07 section 11. L06's handler of `/limits/raise` writes the row and calls `limitChanged`. `steps.status`: `started`, `done`, `failed`, `interrupted`. A job `schedule` is `every@<n>m`, `daily@HH:MM` or `weekly@<day>@HH:MM` in the owner's zone. |
| Housekeeping columns | `runs.input_seq`, `.recoveries`, `.archived_at`, `steps.leg` (`metadata`); `actions.facts` (json, the `StoredFacts` of L06 it was judged on, `content`). The built-in `RunPlanner` gives mode `ask`, the configured model, lane `native` and the `run` limit; L05 and L11 replace it. |
| Module (R-101) | `engine`, core. Provides the ports `engine` (the `EngineControl` of L01 and L02), `effects`, `actionStates`, `signals`, `budget`, `leases`, `quotas`, `actionPurge` and `pauseSwitch`. Requires `gate` and `audit` (L06) and `worker` (L05); optional: `planner`, `hostProbe`. It stands after L06, L34 and L12 in the list, so restore, ledger and purges come before run recovery. |
| Fault points | `fault('before_<name>')` and `fault('after_<name>')` surround each of `accept_commit`, `lease_commit`, `step_begin`, `step_end`, `wait_commit`, `reserve_commit`, `settle_commit`, `propose_commit`, `approve_commit`, `action_lease_commit`, `dispatch_commit`, `reask_commit`, `effect_call`, `receipt_commit`, `terminal_commit`. `XINU_FAULT=<point>:<count>` kills the process there. `XINU_FAULT_FAIL=<part>` makes one part of the dispatch transaction throw: `pause`, `lease`, `gate`, `reserve`, `state`, `audit`, `event`, `hook`. `race(point, a, b)` in `test/support/race.ts` stops `a` at a point, runs `b` to its commit, lets `a` go on, then does it the other way round. Other lanes add points with `defineFaultPoints`. A release bundle holds no call and no point name. |

## Behaviour
| No. | Rule |
|---|---|
| 1 | **Queue.** Runs start in the order they were queued, owner runs first. One active run per thread. Nothing polls: the queue wakes on `EngineControl.notify`, a commit, a timer or a state change. |
| 2 | **Admission.** A run whose source is not `owner` starts only while the host sample is under the load mark and disk is above the floor (rule 25); an owner run is never held for load. A run of an automation starts only when `setAutomationGate` answers null inside the lease transaction (its version is the approved one, no hold stands); otherwise it is `cancelled` with reason `held`, having spent nothing. So a hold that arrives while the run is queued still stops it. |
| 3 | **Lease and fence.** Taking a run adds 1 to `generation`, sets `lease_owner` to this process start's random id and writes the plan of `RunPlanner`. A child or peer run gets the strictest mode in its chain (SEC-023). Every write for a run checks the generation in the same transaction. A stale worker gets `LeaseLost`, writes nothing and is aborted. |
| 4 | **Inputs.** A run reads its inputs at its start and at each step boundary. When it ends with unread owner messages, the terminal transaction queues the next run. After a stop word everything up to and including that message counts as read, and only what came later starts the next run. `messages.run_id` is set in the transaction in which the run reads a message, so what asks which device a run listens to (L02's `spokeTo`) finds it from then on; `RunPlanner` runs before that. `steer` calls `onSteer`; the message is already committed, so a lost call loses nothing. |
| 5 | **Waiting** (R-015). A `needs_owner` run holds no worker lease and keeps its place in its thread. The transaction that enters a wait first looks for an unread input that answers it, and then does not wait: an answer that came a moment early is never missed. A run that does so four times in a row, with no new input read and no step begun in between, ends `failed` with reason `inputs_unread`. What ends the wait appends its input and resumes the run once, under a new generation. A restart leaves it waiting and sets its timer again. A child's terminal transaction appends `child` for its parent. An unattended run that waits on an approval resumes `by: 'expired'` when the approval expires: silence is never consent. `action_result` alone resumes nothing. `until: null` means that no time ends the wait. `owner_takeover` never has a time, and no message, card or approval ends it: only `handedBack`, a cancel or a stop. A hand-back that comes before the wait counts, until the run reads its inputs again. |
| 6 | **Limits per run** (07 section 11). At the step limit, the limit of identical calls in a row (same tool, operation and argument digest) or the limit of failed steps in a row, the run ends `failed` with reason `step_limit`, `repeated_call` or `failure_limit`. Counters come from `steps`, so a restart does not reset them. **Legs** (R-343): the limit is `runs.step_limit`, and the counters are those of the steps of the present leg. Where the plan says `inLegs`, none of the three limits ends the run: `beginStep` throws `LegEnded` with the reason, as often as it is called and after a crash too, and the run stays `running` with its worker. Only `nextLeg` opens the next leg, in the transaction of the caller (L87) that decides to go on; it starts the counters and the recoveries afresh and changes neither budget nor deadline. It is refused during a pause, after a cancel and for a run that works in no legs. A worker that lets `LegEnded` through ends the run `failed` with that reason. A run past `deadline_at` ends `failed` with reason `timeout`; time spent waiting does not count. |
| 7 | **Propose.** `freeze` computes digest and send keys, once, and writes nothing: the payload stays in memory, so that a prepare which loses to a purge or an edit leaves no copy on disk (R-140). `insert` writes the row, and the payload with L01's `putIn`, in one synchronous transaction, the caller's own or that of `propose`. It compares `binding` and `epoch` with the present ones and throws `superseded` when either moved while the caller was reading outside, so new authority is never joined to old inputs (R-128). Labels, facts, decision and `policy_version` are stored with them. None of these ever changes; a change is a new action. A send without `intentId` is `invalid_argument`. The same run, step and content proposed twice give one live row; a refused, expired, superseded or failed one does not count. |
| 8 | **Who dispatches** (R-013): the table below. Exactly one row applies to an action. One check, `#mayDispatch`, holds for the port, the context of a run and the engine itself: the generation or the action lease must be that of this action's run, and what the owner approved from a card is refused to every run with `conflict`, inside the undo time, after it and while held. |
| 9 | **Before the transaction** the spec's `precheck` runs. A throw there dispatches nothing and is handled by rule 13. |
| 10 | **The dispatch transaction** (R-013), in this order, and any throw rolls all of it back: (a) `meta.paused` is 0; (b) the lease: the run is `running` at the generation this process holds, or the action lease exists, is unexpired and is held by this process; (c) the row is `approved`, unexpired and of the current epoch, and under an action lease of a spec `by: 'engine'` `undo_until` is set and not in the future (a spec `by: 'run'` approved after its run ended has no undo time and needs none); (d) `verifyAndConsume`, which checks `binding`, looks for an earlier copy by `target_key`, `intent_id` and `text_digest`, judges an action of `policy` or a grant again, counts recipients and uses up the authority; (e) the reservation for `costMicro`; (f) `ActionStates.dispatch` with the action id as idempotency key; (g) `AuditSink.append`, kind `dispatch`; (h) the `action.state` event; (i) the hooks of rule 29. Transactions run one after the other, so of two actions with one intent the second always sees the first as `dispatched`. |
| 11 | **After the commit** the in-memory pause barrier is read once more. If it is set, `fn` is not called and the action becomes `failed` with reason `paused_before_call`, which is proof that nothing happened. Otherwise `fn` runs once, under the spec's timeout, on bytes read before the commit. |
| 12 | **The receipt transaction** writes `confirmed` with the receipt and its level, or `failed` on `EffectNotApplied`, or `unconfirmed` on a timeout, a lost connection or any other error; then the audit row of kind `receipt` and the settled reservation; the reservation is settled here whatever has become of the action. It is fenced by the row still being `dispatched`: a late or repeated result is ignored and logged, and state, usage and receipt do not change. |
| 13 | **A dispatch that did not commit** leaves a record in a second transaction: the second table below. |
| 14 | **At most once.** `dispatch` is conditional on `approved`, so two callers give one dispatch. No code path calls an effect for an action that is or was `dispatched`. No transport or library under `fn` may repeat a request unless the operation is marked `idempotent` in 07 section 7; a spec with `send` never is. |
| 15 | **Unknown result.** `Effects.reconcile` calls `lookup`: by itself after 0, 5 and 30 seconds, and each time the owner taps "Check again"; a second call joins the one that runs. `applied` gives `confirmed` with level `read_back`; `not_applied` gives `failed`. **Whoever has heard that it is being looked up hears how it ended:** the run that made it by an input `action_result`, as long as it is at work, and another run at work in the thread too; where that run is over, or ended without reading it, a `notice` says it, `outcome_done`, or `outcome_not_done` for one that was not done or only in part. A run that waits for the owner may do so for hours, so there the `notice` comes as well as the input. It names what it is about in fixed words of the tool (`Tool.about`), there is one for each action, and none where the tool has a card of its own for it, as a calendar with its Undo. `outcome_not_done` keeps to the quiet hours and the cap whoever began the work, and is no push where the owner stopped that work. A call that still waits for the look-up says it itself, and what the engine sends from a card tells it there. With no `lookup`, or still `unknown`, the action stays `unconfirmed`, one `notice` card (`outcome_unknown`) says it may have taken effect, and the run that dispatched it itself, if it is still active, ends `outcome_unknown`. A run that waits on its draft (rule 34) goes on waiting, since the owner may still settle it, and a run that had already ended keeps its state. Look-up and the owner's `resolve` may race: the first commit stands, the other gets `conflict` and changes nothing. Nothing is sent again to find out. While paused nobody looks, so the transaction that writes `unconfirmed`, the pause itself and a start while paused write the card at once, with the code `outcome_unchecked`; the look-up after the resume closes it or makes it `outcome_unknown`. |
| 16 | **Owner dispatch.** When the undo time ends, `owner-dispatch.ts` takes the action lease, calls `Effects.dispatch` with the spec's `run`, releases the lease, and appends `action_result` for the run when it is active. A second call finds the lease or a later state and does nothing. A send that could not be written down and is still due is tried again after 1, 10 and then every 60 seconds, as are the receipt and the end of a run (`tryLater`). |
| 17 | **Cancel.** The abort signal fires at once. New steps and dispatches of that run are refused from that moment, its whole tree of children, queued, waiting or at work, is cancelled in the same transaction, its unused reservations released, its resource leases ended, and its `proposed` and `approved` actions of the first two rows of rule 8 superseded. An effect already running gets 2 seconds, then its action is `unconfirmed`. Cancelling a finished run changes nothing and succeeds. |
| 18 | **Pause** (SEC-127) sets the in-memory barrier, then in one transaction `meta.paused` and the holding of rule 32, then cancels active runs, ends resource leases and emits `system.paused`, all within 2 seconds. An effect already running has until that mark, and its receipt is still recorded. While paused nothing is dispatched, no run starts, queued runs stay queued and look-ups wait; a deny, an owner's `resolve`, undo and system jobs still work. Pause survives a restart. `resume` clears both flags, holds what was approved meanwhile, emits `system.resumed` and sends nothing. The file `run/start-paused` in the data folder makes the next start a paused one: `reconcile` writes the pause in the transaction of the recovery and then removes the file. The port `pauseSwitch` offers the same in three parts, for L02, whose operation row commits with the switch: `begin` sets the barrier, `write` writes in the caller's transaction and does nothing if the switch stands so already, `after` ends what runs, asks the committed switch and nothing else what it is to do, and can be called again. After every commit and rollback the barrier follows the store, so on a resume it falls only after the commit. **A planned stop:** `pause` and `write` take an optional `expectedBackAt`. It is stored with the switch, goes out in `system.paused` as `nextExpectedAt`, and `expectedBackAt(t, now)` answers it until it is over or the owner resumes. It also counts when it comes or changes while the pause stands. A pause without one changes nothing that is stored, and a time that is not ahead is left out: it never stands in the way of the pause. **Who holds it (CHANGES 1366):** a pause has holders and not one owner: `owner`, `update`, `restart` and `power`, each a row of its own in `meta`. `write` with a holder's name puts down or takes away that hold alone, and work goes on when none is left. A full disk holds by the room gate and is no row, as a full disk may take no write; `stillHeld(r)` names it with the others. When the guard of a resume refuses the last hold of a machine, the hold becomes the owner's. A pause that only `restart` or `power` hold parks the runs at work, and that is written in the transaction of the pause: a run that is not parked in time counts as no crash. |
| 19 | **Recovery** is this module's `reconcile` (R-101): the third table below, from local rows only, with no look-up, no effect, no run started and no card that needs the network. It first ends the trees that were being stopped, and all runs when it starts paused, before it takes over any. It fences what was in flight and notes what `work` has to do. |
| 20 | **Reserve** (R-070). One reservation for each model or paid-tool attempt, carrying `attempt` and `price_version`, in one transaction and at one reading of the clock, against every limit it counts under. The port refuses a run that has ended with `conflict`. The limits are: run, parents and root, automation, bot and day, day, month, and for a run that is not attended the two unattended limits. Settled usage and held reservations both count. `ratio` is the highest value, over the `usage` rows of that model in which tokens were counted (more than 0), of (`input` + `cached_read` + `cache_write`) / `request_bytes`, and null with no row; L04 then takes 1.5 times its estimate. A service billed by the item reserves the cap it enforces itself, or `acceptedMicro`. A caller with no `priceVersion` cannot reserve: L04 answers `price_unknown` first. |
| 21 | **Marks** (R-071). A run of an automation whose `priority` is `low` is refused once a limit it counts under stands at the low mark of 07 section 11, `normal` at the normal mark, `high` only at the ceiling. A run with no automation runs to the ceiling. `budget.warning` goes out once for each limit and period at the notice mark, the unattended share included. A bill that comes late warns for the day and the month in which its request began, and `scope` names that one (`month:2026-11`). |
| 22 | **Refused.** An attended run waits with `needs: limit` and continues when `limitChanged` shows room; when the wait ends it is `out_of_budget`. An unattended run ends `out_of_budget` at once. `state_reason` is the limit's name, with `.no_request` added when the run had sent no request yet; L19a counts only the plain form as a budget hit. `budget.reached` and one `notice` card are emitted once for each limit and period, and name the mark when a priority caused it. |
| 23 | **No limit set.** Until the owner has set `day` and `month`, a request that costs money is refused; one whose price the owner stated as zero passes. An unset bot or automation limit means that only the wider limits apply. |
| 24 | **Settle** writes the `usage` row, with `attempt`, units, `request_bytes` and reservation, and closes the reservation in one transaction, then emits `usage.recorded`. A cost below zero, or one that is not whole, is `invalid_argument`. A cost above the reservation is recorded in full, and the next reservation sees it. `usage.source` and `usage.automation` come from the run, never from the caller. Days and months follow the owner's time zone; a daylight-saving day is one day. `report` gives cost by day, bot, automation and provider, money left, the date each limit is reached at the mean of the last 7 days, credit left with each provider (`credits` less usage since its first row, one `notice` at the credit mark), the possible overrun of the calls in flight, and the requests that were refused before any answer and taken as free (`NewUsage.assumedFreeMicro`), with count and sum. For a device it leaves out the lines of threads private to another one (R-127); days, limits and credits stay whole, and so does the sum of requests taken as free, which names no thread. `budget.warning` and `budget.reached` of a limit of one run carry its thread. |
| 25 | **Disk and quotas** (SEC-085). Free space and the quotas of 07 section 11 are read before each run and every 60 seconds. The probe has 2 seconds; while it is late the last values stand, no run waits for it, and it is asked again once a minute. Below the floor only an attended owner run starts, while the smaller amount of 07 section 11 is free: it has `lowDisk`, `assertRoom` throws `disk_low` for `files` and `browser` and passes `engine`, and the answer carries one line written by code. Under that amount no run starts. Normal work returns 1 GB above the floor. At a quota `assertRoom` throws for that kind alone. Each case raises `health.changed` and one `notice` card. Health reads the state of the disk and not the event, which a full disk does not take. Running work may finish. An accepted message and an audit row are always written. |
| 26 | **System jobs.** `registerSystemJob` is the only job registry; L06, L12, L13a and L34 register theirs, and L19a takes the registry over with its table. A job is plain code, runs one at a time and at most once for each due time, and runs once after a start when it was missed. The due time is written before the job runs. A job that comes more often than each ten minutes keeps it in memory instead and writes only an end that differs from the last, so that a daemon at rest does not write each minute; such a job counts as missed at every start, and must be one that may run again. Anything it wants from a model or the outside goes through a run or `Effects`. Three failures in a row raise `health.changed` for `job.<name>`. |
| 27 | **Archive.** A daily job hands each run that ended longer ago than the workspace sweep age of 07 section 11 to the `onArchive` hooks, once, and sets `archived_at`. |
| 28 | **Purge** (R-113). `ActionPurge.blank` works in every state, so a purge or a restore never waits for the outside. It supersedes a `proposed` or `approved` action first. It replaces `target`, `payload_blob`, `receipt` and `facts` by a marker that names the tombstone and keeps state, digest, `intent_id`, `target_key`, `text_digest` and receipt level, so a second send is still stopped. `unresolved` is true for `dispatched` and `unconfirmed`; the caller reports it. A blanked action is never dispatched and never looked up; a receipt that still arrives writes state and level only; the owner settles the rest with `resolve`, on a card without the text. A repeat changes nothing. |
| 29 | **Hooks.** On the move to `dispatched` a hook is a part of the dispatch transaction: one that throws rolls all of it back, nothing is called, and rule 13 applies as for an audit row that cannot be written. So a draft is never still editable while its send is out (R-128). On every other move a hook that throws is rolled back alone, logged and reported as `health.changed` until each step that failed has gone through, and the transition still commits, so that no receipt is lost. Each hook owner repairs its own rows at start. |
| 30 | When idle the engine holds at most one timer, runs no query and starts no child process. |
| 31 | **Asked again at dispatch** (R-103). When `verifyAndConsume` throws L06's `StricterAnswer`, one second transaction supersedes the action with reason `stricter` and, for an ask, inserts the same content as a new `proposed` action with the same step, intent, labels and facts and the new decision. `requestApproval` then makes its card, and `dispatch` throws `needs_approval` with the new id in `details`, on which the worker waits as on any ask. A spec `by: 'engine'` gets no new row: its draft is `open` again through L13b's hook and its card shows the rule. For a block there is no new row and the caller gets `policy_blocked`. |
| 32 | **Undo time** (R-107). For an approval of a spec `by: 'engine'`, `approve` sets `undo_until` to now plus `undo_seconds`, whatever run made the draft, and leaves it empty while paused; no other action has an undo time. `decided` sets the timer. Undo is `supersede` with reason `undone`, accepted for as long as the action is `approved`; from `dispatched` on it is `conflict`. **Held:** a pause or a start that finds such an action `approved`, a refused reservation or an unwritable audit row empties `undo_until`, and the hooks run with `from` equal to `approved`, so the card offers "Send now". Nothing leaves that state by itself but expiry. `sendNow` sets `undo_until` to now and follows rule 16, with no new signature while the approval stands. An approved action of a spec `by: 'run'` whose run has ended (`ask_again`) goes at once, and where a send would be held, by a pause, a resume or a start, it becomes `expired` with reason `held`, so that its card offers "Ask again", and a `notice` card (`approval_lapsed`) says that it was not done. |
| 33 | **An earlier copy** (R-102). On `duplicate_unresolved` the refused action is `superseded` and rule 31 asks for the same content, now with the earlier actions on the card. The owner has two answers. "Check again" calls `Effects.reconcile` for each earlier action and the card is drawn again from what it finds. "Send anyway" is a signed approval whose `despite` names them. The same path serves the other three cases of L06 rule 30, with a card that names the earlier action. No timer, retry, continuation or later run answers for the owner. |
| 34 | **`draft_review`** (R-109). A run whose job is to send returns `needs_owner` with that `needs`, the draft's id as `ref` and an `until` from 07 section 11. L13b calls `reviewEnded` in the transaction that makes the draft `sent`, `discarded` or `expired`; it appends the `draft` input and resumes the run once. A send that fails, an undo or a hold leaves the draft open and the run waiting. At `until` the run goes on once, `by: 'expired'`, the draft stays with the owner, and a later send follows rule 16 without the run. A draft made only for review never causes this wait. |
| 35 | **Stop words** (R-122). `stopsRun` answers the thread's active run when the message is typed or spoken text alone and, in lower case and without punctuation, equals an entry of the fixed list in `stop-words.ts`. The message is then read by that run, `cancel` follows, no model is asked and no new run is queued. While the run waits with `needs: question`, `stop` and `cancel` still stop it; every softer entry of the list is then the answer and stops nothing. A run found at start that already holds such a message is cancelled, not resumed. |
| 36 | **Start and stop** (R-101). In `work`: owner runs start at once; look-ups noted by recovery begin side by side; a run of an automation starts when `Host.settled` answers for the scheduler and for the module that `Host.moduleOf` gives for the connector of every account it names, and a missed job when it answers for the module that registered it, each ready or off (R-137). No fixed wait stands for that. A look-up that hangs holds up nothing. After a paused start, look-ups and runs wait for the resume. Every write of a try checks `live()`. The barrier goes up, the queue closes and the signals of the workers fire at the very start of the stop, before the first module is stopped, so nothing leaves while a request to the gateway is still open. No effect starts from then on. `stop` gives effects in flight the two seconds of rules 17 and 18, so that they end with a known result. Then it cuts them, writes what came of them, and leaves one that does not listen to recovery. |

| Authorised by (rule 8) | Dispatched by | Under |
|---|---|---|
| `policy` or `grant:<id>` | the run's own step: L05's executor, or L13b's tool step for `send_if_allowed` | the run's generation |
| `approval:<id>`, spec `by: 'run'`, its run active | its run, which `decided` resumes at the waiting step, or which reads the decision at its next step boundary. The action is superseded in the run's terminal transaction, and a later decision answers `superseded` | the run's new generation |
| `approval:<id>`, spec `by: 'engine'` (a draft's send), or `by: 'run'` when its run has ended (`ask_again`) | L03 `owner-dispatch.ts`, by rule 32. It does not depend on a run: none is revived, and a waiting or running run receives `action_result` and never dispatches that action itself | a `leases` row of kind `action` whose `resource` is the action id |

| Cause (rule 13) | Then |
|---|---|
| paused, the reservation refused, or the audit row, the event or a hook's write fails | action lease: held (rule 32). A run's action: superseded on a pause; otherwise it stays `approved` until it expires, and a refused reservation follows rule 22. An audit failure, here or at a receipt or a pause, makes health `audit` critical with one `notice` card for each outage; the next entry that can be written takes both back |
| `undo_until` of an engine's send empty or in the future; `LeaseLost`, or the action lease expired | nothing changes: the caller stops and writes nothing, and the present holder decides |
| `approval_expired` | `expire` |
| `StricterAnswer`; `duplicate_unresolved` | rule 31; rule 33 |
| `stale_policy`, `superseded` (the `binding` rose), `approval_mismatch`, `bad_signature`, `stale_epoch`, `device_revoked`, a `precheck` error, or what `still` throws | `supersede` with that reason |

| Found at start (rule 19) | Done |
|---|---|
| Action `dispatched` | `unconfirm`; the look-up of rule 15 is noted for `work` |
| Runs, actions, reservations and leases of an earlier epoch (R-044) | settled before, in L34's restore transaction, by `epochChanged`: `proposed` and `approved` to `expired`, `dispatched` to `unconfirmed`, active runs `failed` with reason `restore` or `outcome_unknown`, held reservations settled, leases deleted |
| Action `approved` by an approval, to be dispatched by the engine | held or expired by rule 32; never sent by the start itself, also when its undo time has passed |
| Run `running` | new generation; open steps become `interrupted`; its actions `approved` by `policy` or a grant, and its `proposed` ones with neither card nor draft, are superseded (such an orphan of a run that has ended too); it is queued to resume `by: 'crash'`. An interrupted tool step is not run again: the worker is told its result is unknown. After 3 recoveries in one leg it is `failed`, reason `crash_loop` |
| Reservation `held` | `settled` at the reserved amount, on the day and month of the request, usage marked `estimated`; a retry reserves afresh |
| Run `needs_owner` | left waiting; its timer is set again; a parent whose child ended meanwhile gets its `child` input |
| Leases; overdue system jobs | kind `action`: deleted, since no process holds it; others: expired through `onExpire` unless pinned. Jobs: noted for `work` |

## Files
```
daemon/src/engine/{engine,module,queue,run-states,lease,resource-leases,recovery,limits,cancel,pause,disk,quotas}.ts
daemon/src/engine/{admission,jobs,archive,effects,action-states,registry,send-keys,intent,reask,undo,purge}.ts
daemon/src/engine/{owner-dispatch,expiry,reconcile,stop-words,budget,usage,report,planner,fault}.ts
daemon/src/engine/{fence,freeze,health,audit-trail,retry,run-end,signals,wakes,waits}.ts
daemon/test/engine/   daemon/test/support/{fault-harness,race,counting-service,scripted-worker,fake-engine}.ts
```
`counting-service` is its own process; it counts effects and can switch look-up off. `fake-engine` (L08): 3 busy runs.

## Tests to write first
| Test (`race.*`: both orders, one winner for each) | Level | Proves |
|---|---|---|
| `recovery.kill_matrix` | integration | A kill at every fault point, then 100 random points: each effect recorded at most once, no accepted message lost, no run left `running` without a lease, every unproved effect `unconfirmed` with one card (ST-44; 06 section 4.1) |
| `recovery.accept_atomic`, `recovery.receipt_lost`, `recovery.local_only` | integration | Killed at each write of an accepted message, then the same `clientOpId` again: nothing or everything was stored, and the repeat creates nothing. Killed after the effect and before the receipt: `confirmed` by look-up, or `unconfirmed` and never sent again when look-up is off. With a look-up that hangs, a service that is down and 50 unfinished actions, `reconcile` opens no connection and the daemon serves; look-ups start in `work`, an owner's question is answered meanwhile, and a late answer of an old try writes nothing |
| `dispatch.parts_fail_closed`, `dispatch.concurrent`, `dispatch.late_result`, `lease.fencing` | integration | One case per part of rule 10, with `XINU_FAULT_FAIL`: zero effect calls and no changed row. The `audit` case also raises the health notice (ST-45). 50 simultaneous dispatches of one action call the effect once (ST-14). A result after `unconfirmed` changes nothing; a worker past its lease cannot write a step, a usage row or a terminal state |
| `intent.one_send`, `race.same_intent` | integration | ST-72 on `counting-service`: after a timeout the same intent comes from a new draft, a continuation, a retried step, a second bot and a later run, and the same text under another intent: `duplicate_unresolved` each time, one send counted. The keys survive a purge. A send without an intent is refused. Two approved actions with one intent, and two with one text, dispatched in the same tick, A first and B first: one goes, the other is superseded with `duplicate_unresolved`. The same when the first is between its commit and its receipt |
| `dispatch.stricter`, `race.stricter_kill` | integration | ST-73, engine half, with a gate that turns stricter between approval and dispatch: ask gives one new action with the same intent and one card, block gives `policy_blocked`, a draft's send only opens its draft. Killed between the second transaction and the card: no orphan is left and nothing goes |
| `undo.times`, `race.undo_dispatch`, `undo.crash_and_pause`, `race.send_now` | integration | Undo at 0, 9.9 and 10.1 seconds, with `undo_seconds` 0, 10 and 30. At the last millisecond with undo first (nothing goes, `superseded`) and dispatch first (one effect, undo `conflict`), also from two devices. An action of a grant has no undo time. A kill and a pause at each point of the undo time, and with the time over but not dispatched: nothing goes at start or on resume, "Send now" sends once without a signature, after expiry it answers `approval_expired`. Two "Send now", and one against a pause, in both orders: at most one effect |
| `race.pause_dispatch`, `pause.barrier`, `pause.one_transaction`, `pause.expected_back`, `race.cancel_dispatch`, `race.expiry_dispatch`, `stop_words.table` | integration, unit | Pause before the commit, between commit and call, and during the call; nothing is called after the acknowledgement; still paused after a restart (ST-55). Cancel, and a stop word, against a dispatch under a grant: cancelled first, nothing goes; dispatched first, one effect with a recorded result. The same for expiry. Every entry typed and spoken; the same word pasted, quoted or inside a sentence stops nothing; while a question waits, `stop` and `cancel` end the run and a softer entry is its answer; a kill after acceptance still stops the run; no new run is queued |
| `owner_dispatch.paths`, `ask_again.run_ended`, `wait.unknown_send` | integration | An engine-owned action approved after its run ended, while it waits, and with a kill while the action lease is held: at most one effect, no run revived, the waiting run gets `action_result` and dispatches nothing. An action asked for again after its run ended goes once, by the engine, with no undo time. A send that times out while its run waits on the draft leaves the run waiting, and the owner's `resolve`, a later success or the end of the wait resumes it once |
| `wait.paths`, `wait.draft_review`, `race.wait_answer`, `race.hold_start` | integration | A restart while waiting; one resume per answer; a child that ends while the parent waits, and while the daemon is down; cancel without a lease; an unattended wait that expires. The draft is sent, discarded, expires, fails and is sent again, or is left alone until the wait ends: the run goes on once, with that result. A decision, a draft's end and a child's end just before and just after the wait is entered: one resume, none lost. A hold set before and after the lease commit: `cancelled` with `held`, or a run that goes on |
| `action.transition_table`, `run.transition_table`, `lease.plan`, `digest.fields`, `send_keys.table` | unit | Every pair of states: the listed ones pass, all others throw `conflict`. A source search finds no writer of `actions.state` outside `action-states.ts` and no caller outside the table. A leased run carries the planner's mode, model, lane and budget, and a child the strictest mode. The shared vectors; changing any field of `ActionContent`, `binding` included, or one payload byte changes the digest; action id, epoch and expiry do not (ST-13). The order and role of recipients, letter case and white space of the text do not change the send keys; account, one recipient or one word does |
| `holder.card_send`, `holder.other_run`, `undo.each_guard_alone`, `action_lease.one_holder`, `approve.only_what_was_allowed` | integration | A run never sends what the owner approved from a card, by its context or by the port, inside the undo time, after it or while held; a context sends nothing of another run. Each guard of the undo time and of the action lease holds with the other one broken. Policy approves only what it allowed |
| `resume.sends_nothing`, `stop.later_message`, `stop.whole_tree`, `pause.unknown_notice`, `start.paused_mark`, `stop.signals`, `wakes.one_throws` | integration | An approval given during a pause goes nowhere. A message after the stop word starts the next run, also over a kill. No child of a stopped or paused run goes on, whether queued, waiting or at work, also over a kill. The owner learns during the pause what may have taken effect |
| `full_disk.due_send`, `audit.one_notice`, `host.late_probe` | integration | A due send on a full disk takes a turn after 1, 10 and 60 seconds, and goes once when there is room. One report and one card for each outage of the audit log. A probe that hangs keeps no owner run waiting |
| `wait.no_end`, `wait.owner_takeover`, `inputs.run_of_a_message`, `send_keys.vectors`, `recovery.errand_release` | integration, unit | Rule 5's last part. The shared vectors of the send keys. The final press of an errand, killed after the effect, is never pressed again |
| `budget.ended_run`, `budget.held_over_a_pause`, `budget.no_negative_bill`, `budget.one_moment`, `budget.private_thread`, `dispatch.paid_reserves` | integration | Rules 12, 20 and 24 at their edges |
| `reconcile.table`, `race.lookup_resolve`, `binding.changed`, `epoch.changed`, `purge.blank` | integration | Applied, not applied, unknown, no look-up, a look-up that throws; "Check again" twice at once; the effect is never called again. The owner's answer and the look-up in both orders: the first stands. A risen `binding` supersedes what waits, in both orders with a dispatch. `epochChanged` settles rows of every state as the third table says and nothing is dispatched. Rule 28 for every action state, for `unconfirmed` and `sending` restored from a set taken during a dispatch, and killed and run again |
| `budget.property`, `budget.cases`, `budget.ratio` | integration | Random parallel reserve and settle with two children and a fail-over: no admission takes held and settled amounts above a limit (ST-46); one call that cost more than its estimate is settled in full, and nothing is admitted after it until there is room. 06 section 4.13: per-item reservation, crash between request and usage row, the unattended share, one notice at the notice mark, each priority at its mark, `.no_request`, pace and credit, sums against the fakes. No history gives null; a request at twice the estimate raises `ratio`; cached tokens count in it, rows without a counted token do not; the overrun is at most the error of the calls in flight |
| `limits.survive_restart`, `limits.of_the_plan`, `legs.*`, `cancel.tree`, `budget.unset`, `budget.day_boundary`, `disk.owner_answer`, `disk.floor_and_quota`, `jobs.registry`, `archive.once`, `admission.load`, `hooks.isolated`, `registry.closed` | integration | Rule 23; both daylight-saving changes and the month end. Counters continue after a kill; children, reservations and leases are gone and a running effect ends `unconfirmed`. At 4 GB and at 501 MB free an owner's question is answered with one line about it, a file and a tab are refused with `disk_low`, and an automation waits; at 499 MB none starts. No audit row or accepted message is dropped (ST-45). Rules 26, 27, 2 and 29, with stubbed probes. An effect, a hook or a job registered after `wire` throws; `mcp:*` answers for a name first seen later |

## Gate
| Command or check | Passes when |
|---|---|
| `pnpm check`; `pnpm test:area engine` | both pass, every `race.*` in both orders |
| `pnpm test:area engine -- recovery.kill_matrix` | 100 random kills and every fault point: zero repeated effects, zero lost messages, the seed printed |
| `pnpm build --release`, then `grep -c` for each fault point name in `dist/xinud.mjs` | 0 for every name |
| `pnpm test:area engine -- idle recovery.timing` | 60 idle seconds on the fake clock: no query, at most one timer, no child process. `reconcile` of 10,000 finished and 50 unfinished runs: under 1 second |

## Security requirements
| Id | How |
|---|---|
| SEC-022, SEC-023 | Rule 5: a waiting run holds no lease, resumes under a new generation, and an unanswered ask expires as a refusal. Rule 3: the run's mode is set by the engine, the strictest in its chain |
| SEC-030, SEC-031 | The digest above, computed once at proposal from `ActionContent` only; payload and attachments are stored blobs and are sent from there |
| SEC-032, SEC-034, SEC-107, SEC-108, SEC-169 | Rules 9, 10 and 13: one transaction that fails closed; `verifyAndConsume` sits in it, immediately before the state change. Rules 12, 14 and 15: receipt levels, one dispatch per action id, never sent again. Rule 32: the engine's half of the undo time; cards and hand-off are L13b's |
| SEC-165, SEC-166 | Rules 7, 10 (d), 28, 31 and 33: intent, send keys and what was judged are stored with every action and checked in the dispatch transaction by L06; a stricter answer asks again |
| SEC-085; SEC-115 | Rule 25; rule 10 (g): no audit row, no dispatch |
| SEC-119, SEC-120, SEC-121 | Rules 20 to 24; rule 6. Automation auto-pause is L19a |
| SEC-123, SEC-127, SEC-128 | `epochChanged`: actions of an earlier epoch are expired or unconfirmed, never dispatched. Rule 18; after a pause or a stop, recovery and the inbox list every action that may have taken effect |

## Audit notes
1. Look for any way an effect runs without a committed `dispatched` row, or runs a second time under another action id.
2. Kill between an effect's return and the receipt commit, and while an action lease is held: unconfirmed or proved.
3. Race undo, cancel, pause and expiry against dispatch; look for an approved send that goes out at start or on resume.
4. Spend past a ceiling with parallel children, or a crash between reserve and settle; hold a worker past its lease.
5. Look for network use in `reconcile`, a second writer of `actions.state`, and `EffectNotApplied` without proof.

## Defaults for open points
| Point | Default |
|---|---|
| Gate and audit sink before L06 is merged | `RefuseAllGate`, which throws `needs_approval`, and L01's `DevAuditSink`, in tests only. A release build refuses to start with either |
| Running runs at once; worker lease | 4; 30 seconds, renewed every 10. Engineering values, not owner settings |
| Deadline; effect timeout; action lease; `limit` wait | 30 minutes of running time for owner runs and 15 for others; 60 seconds unless the spec states another; the effect timeout plus 30 seconds; 24 hours |
| Stop words, in `stop-words.ts` | `stop`, `stop it`, `stop that`, `cancel`, `cancel that`, `cancel it`, `wait`, `no wait`, `hold on`, `no dont`, `dont`; other languages are added to the same file. L01's generator writes the list into `XinuProtocol`, so the apps and the daemon cannot differ |
| Load mark for admission; possible overrun shown; owner time zone; suggested run ceiling when none is set | 1.5 runnable processes per core over one minute, until spikes E3 and E6 report; held amounts times the largest share by which a settled attempt of that model passed its reservation, at least 10 percent; that of the phone last used (`devices.time_zone`), else the host's; the smaller of 1 dollar and what is left of the day |
