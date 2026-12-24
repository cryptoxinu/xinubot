/**
 * `ClaudePlanRuntime` implements the one `AgentRuntime` interface (runtime/types.ts) by driving Claude Code on the
 * owner's subscription through the Claude Agent SDK seam, on the run's `runtime` lane (R-147). It locks the session
 * down, offers only Xinu's tools through the in-process MCP server, checks the init tool list and the subscription
 * source, and — crucially — keeps the native lane's invariants rather than a second path (rulings 1 and 2):
 *
 *  - One `send` is one persisted model step (input blob, budget reserve/settle of one `plan_turn`); every tool call
 *    inside it runs through the ONE executor the native lane uses, with its own effect record, so the kill/step/stop/
 *    approval rules are the executor's (ruling 2).
 *  - The daemon's history is the one truth; the child session is a cache. A live session is reused for the next turn
 *    only while it still holds exactly this history (same prefix, model, profile, tool list); otherwise a fresh session
 *    is opened and the conversation is handed over once, by code, as a record — never the SDK's own disk resume
 *    (ruling 1).
 *  - A private result never reaches a provider that may train (R-114); every outbound text is redacted at the provider
 *    boundary (rule 11); a limit ends the turn rather than offering a second login of the same vendor (standing ruling).
 */
import type { ErrorBody, JsonObject, Labels } from '@xinu/proto';
import { LeaseLost, LegEnded, type NewUsage, type RunContext } from '../../engine/types.ts';
import { XinuError, errorFields } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { ContextPolicy, ModelRef, TokenUsage } from '../../models/types.ts';
import type { LabelStore } from '../../policy/types.ts';
import type { Clock, Redactor } from '../../ports.ts';
import type { Tx } from '../../store/index.ts';
import type { JsonBlob } from '../../tools/stored.ts';
import type { EndReason, StoredStep } from '../context.ts';
import {
  type Entry,
  type Part,
  bare,
  inWords,
  joined,
  labelsOf,
  part,
  plainText,
  resultPart,
  textPart,
  withVolatile,
} from '../history.ts';
import { NONE } from '../../tools/labels.ts';
import { refOf } from '../../tools/outcome.ts';
import type { Resumed } from '../../tools/types.ts';
import { readTo } from '../input.ts';
import { contextPolicy } from '../provider-check.ts';
import type { AgentRuntime, RuntimeEvent, SessionHandle, SessionSpec, TurnInput } from '../types.ts';
import { type AdmitDeps, type TurnFacts, admit } from './admission.ts';
import { buildHandover, systemPromptOf } from './handover.ts';
import { toolGate } from './gate.ts';
import { lockdown } from './lockdown.ts';
import { type PlanSpec, type SessionState, sameSession } from './plan.ts';
import { TurnSpend } from './spend.ts';
import { type ToolReport, buildToolServer, mcpName } from './tool-server.ts';
import type {
  SdkInitMessage,
  SdkMessage,
  SdkRateLimitEvent,
  SdkResultMessage,
  SdkUserMessage,
  SubscriptionSession,
  SubscriptionTransport,
} from './transport.ts';

type LimitInfo = SdkRateLimitEvent['rate_limit_info'];
type Terminal = Extract<RuntimeEvent, { type: 'done' | 'waiting' }>;

/**
 * The slice of `Contexts` (context.ts) the runtime writes a model step through: the one blob store the native lane uses,
 * so a subscription step reads back like any other. An interface, not the class, so a hermetic test can record it.
 */
export interface StepStore {
  blob(step: StoredStep, labels: Labels): JsonBlob;
  swap(t: Tx, stepId: string, from: string | null, to: JsonBlob): void;
}

export interface RuntimeDeps {
  transport: SubscriptionTransport;
  redactor: Redactor;
  clock: Clock;
  log: Logger;
  /** The model-step store the native lane uses, so a subscription step reads back like any other (ruling 2). */
  contexts: StepStore;
  labels: LabelStore;
  baseEnv: Readonly<Record<string, string | undefined>>;
  maxTurns: number;
  executable?: string | undefined;
  /** How long to wait for the init frame before giving up on a session that never becomes ready (A5). Default 10s. */
  startupMs?: number | undefined;
  /** What makes a turn admissible on the subscription: provider, space policy and live billing (A4, A7). */
  admit: AdmitDeps;
  /** Where this profile's Claude Code login lives (no secret; Claude Code owns it there). */
  loginDir: (profile: string) => string;
  /** The child's empty working folder for this thread. */
  workDir: (threadId: string) => string;
  /** Whether this profile's provider may train on what it is sent (R-114); `unknown` is treated as yes. */
  trains: (profile: string) => 'no' | 'yes' | 'unknown';
  /** Reads an image blob's bytes as base64 for the SDK; absent, or null, means the picture cannot be passed (N12). */
  image?: ((blob: string, mediaType: string) => Promise<{ base64: string } | null>) | undefined;
  /** Reports a reached plan limit to the L04 breaker, so the next message is held back, not sent to a fresh child (N9). */
  reportLimit: (p: { provider: string; profile: string }, resetsAt: number | undefined) => void;
  /** How long after an owner stop to wait before force-closing a child that has not stopped on its own. Default 5s. */
  interruptGraceMs?: number | undefined;
  /** How long with no frame from the child before the turn is failed as stalled. Default 90s. */
  idleMs?: number | undefined;
  /** Char budget for the handover record. Default 120k. */
  handoverMaxChars?: number | undefined;
  /** Persists the session identity (session.json) for observability; optional. */
  onSession?: ((s: SessionState) => void) | undefined;
}

const DEFAULT_HANDOVER_CHARS = 120_000;
/** After an owner stop, how long to let the child stop on its own before closing it from here (N8, ruling 7). */
const INTERRUPT_GRACE_MS = 5_000;
/** How long with no frame from the child before the turn is failed as stalled (N8, ruling 7). */
const IDLE_MS = 90_000;

/**
 * The events of ONE turn. A fresh queue is made for each `send`, so an event is never routed to a past or future turn.
 * `finish()` ends the consumer's loop even when no terminal event arrived (EOF or stop), so a reader is never stranded.
 */
class EventQueue {
  readonly #items: RuntimeEvent[] = [];
  #wake: (() => void) | null = null;
  #ended = false;
  push(e: RuntimeEvent): void {
    if (this.#ended) return;
    this.#items.push(e);
    const wake = this.#wake;
    this.#wake = null;
    wake?.();
  }
  finish(): void {
    this.#ended = true;
    const wake = this.#wake;
    this.#wake = null;
    wake?.();
  }
  async *drain(): AsyncIterable<RuntimeEvent> {
    for (;;) {
      const next = this.#items.shift();
      if (next !== undefined) {
        yield next;
        if (next.type === 'done' || next.type === 'waiting') return;
        continue;
      }
      if (this.#ended) return;
      await new Promise<void>((resolve) => (this.#wake = resolve));
    }
  }
}

function mapUsage(r: SdkResultMessage): TokenUsage {
  const u = r.usage;
  return {
    input: u?.input_tokens ?? 0,
    cachedRead: u?.cache_read_input_tokens ?? 0,
    cacheWrite: u?.cache_creation_input_tokens ?? 0,
    output: u?.output_tokens ?? 0,
    units: {},
  };
}

/** HTTP status of a failed API request to an error code: sign-in (401/403), quota (429), capacity (503/529). */
function errorCode(status: number | null): ErrorBody['code'] {
  if (status === 401 || status === 403) return 'provider_auth';
  if (status === 429) return 'provider_quota';
  if (status === 503 || status === 529) return 'provider_capacity';
  return 'provider_error';
}

const RETRYABLE = new Set<ErrorBody['code']>(['provider_capacity', 'provider_error']);
function bodyOf(code: ErrorBody['code'], message: string, details?: JsonObject): ErrorBody {
  const b: ErrorBody = { code, message, retryable: RETRYABLE.has(code) };
  if (details !== undefined) b.details = details;
  return b;
}

/** What one turn carries while it runs. */
interface Turn {
  ctx: RunContext;
  stepId: string;
  ticket: string | null;
  step: StoredStep;
  blob: string;
  labels: Labels;
  ref: ModelRef;
  /** The assistant text streamed so far, kept so the step's output is stored and a kill can restart it. */
  said: string;
  usage: TokenUsage | null;
  cost: number;
}

export class ClaudePlanRuntime implements AgentRuntime {
  readonly #deps: RuntimeDeps;
  readonly #stop = new AbortController();
  readonly #steered: Part[] = [];
  readonly #spend = new TurnSpend();
  #spec: SessionSpec | null = null;
  #plan: PlanSpec | null = null;
  #expected = new Set<string>();
  #session: SubscriptionSession | null = null;
  #identity: SessionState | null = null;
  #reader: Promise<void> | null = null;
  #alive = false;
  #queue = new EventQueue();
  #callNo = 0;
  // Per-turn flags, reset at the start of each send().
  #textIndex = 0;
  /** The tool calls and their results made in this turn, recorded in the step's history so a later session is told (N3). */
  #toolParts: Part[] = [];
  /** The idle deadline: it fires if the child sends no frame for `idleMs`, failing the turn as stalled (N8). */
  #idle: { cancel(): void } | null = null;
  /** The grace timer that force-closes a child that did not stop on its own after an owner interrupt (N8). */
  #grace: { cancel(): void } | null = null;
  #pendingWait: NonNullable<ToolReport['wait']> | null = null;
  #privateWithheld = false;
  #bypass: string | null = null;
  #toollistBroken = false;
  #cancelled = false;
  #broken = false;
  #limit: LimitInfo | null = null;
  /** The SDK's running total cost at this turn's result, for the vendor estimate (A7); null until the result arrives. */
  #turnTotalCostUsd: number | null = null;

  constructor(deps: RuntimeDeps) {
    this.#deps = deps;
  }

  async start(spec: SessionSpec): Promise<SessionHandle> {
    this.#spec = spec;
    const first = spec.chain[0];
    if (first === undefined)
      throw new XinuError('invalid_argument', 'claude-plan started with an empty chain');
    const profile = first.profile ?? first.provider;
    this.#plan = {
      model: first.model,
      profile,
      // The system prompt leaves for the provider, so it passes the same outbound filter as native (N6, rule 11).
      systemPrompt: this.#deps.redactor.redact(systemPromptOf(spec.prefix), 'provider').text,
      loginDir: this.#deps.loginDir(profile),
      workDir: this.#deps.workDir(spec.threadId),
    };
    this.#expected = new Set(spec.prefix.tools.map((t) => mcpName(t.name)));
    return Promise.resolve({ sessionId: spec.sessionId, resumed: spec.history.length > 0 });
  }

  steer(parts: Part[]): void {
    this.#steered.push(...parts);
  }
  interrupt(): void {
    this.#cancelled = true;
    this.#stop.abort();
    void this.#session?.interrupt().catch(() => undefined);
  }
  async stop(): Promise<void> {
    this.#grace?.cancel();
    this.#grace = null;
    this.#clearIdle();
    const session = this.#session;
    this.#session = null;
    this.#alive = false;
    this.#queue.finish();
    await session?.close().catch(() => undefined);
    await this.#reader?.catch(() => undefined);
  }

  async *send(input: TurnInput): AsyncGenerator<RuntimeEvent> {
    const ctx = input.run;
    const signal = AbortSignal.any([ctx.signal, this.#stop.signal]);
    try {
      yield* this.#turn(input, ctx, signal);
    } catch (e) {
      if (e instanceof LegEnded) throw e;
      if (e instanceof LeaseLost || signal.aborted) {
        yield { type: 'done', reason: 'interrupted' };
        return;
      }
      this.#deps.log.error('claude_plan.turn', e, { run: input.runId });
      // Keep a known code (unsupported for a lockdown/init failure, tool_failed for a bad tool list) so the worker can
      // tell the owner why; an unknown throw becomes provider_error.
      const body =
        e instanceof XinuError
          ? bodyOf(e.code, e.message, e.details)
          : bodyOf('provider_error', errorFields(e).error);
      yield { type: 'done', reason: 'error', error: body };
    } finally {
      this.#steered.length = 0;
    }
  }

  #here(): { spec: SessionSpec; plan: PlanSpec } {
    if (this.#spec === null || this.#plan === null)
      throw new XinuError('conflict', 'claude-plan used before start');
    return { spec: this.#spec, plan: this.#plan };
  }

  /** The facts admission reads for this turn, from the spec chain and the live run. */
  #factsFor(ctx: RunContext): TurnFacts {
    const { spec } = this.#here();
    const chosen = spec.chain[0];
    if (chosen === undefined) throw new XinuError('invalid_argument', 'claude-plan turn with an empty chain');
    return {
      attended: ctx.run.attended,
      parentId: ctx.run.parentId ?? null,
      // The provider the resolver chose for this turn; admission checks it against the one this lane serves.
      provider: chosen.provider,
      refs: spec.chain,
      policy: this.#policy(ctx),
    };
  }

  #policy(ctx: RunContext): ContextPolicy {
    const { labels } = this.#deps.labels.read(ctx.run.threadId);
    return contextPolicy(labels, ctx.run.space);
  }

  async *#turn(input: TurnInput, ctx: RunContext, signal: AbortSignal): AsyncGenerator<RuntimeEvent> {
    // Attendance, the space policy and billing can change between turns, so admission runs on every turn (A4, A7).
    const decision = admit(this.#factsFor(ctx), this.#deps.admit);
    if (!decision.ok) {
      ctx.commit((t) => input.take(t));
      yield { type: 'done', reason: 'error', error: bodyOf('provider_not_allowed', decision.reason) };
      return;
    }

    this.#resetTurn();

    // What the owner has since approved (or that ended while the model was told it still waited) runs now, before this
    // turn's own prompt, at the same place the native lane resumes (ruling 3, parity with native.ts:216). An action the
    // owner approved runs here exactly once; a call that still waits re-waits the turn without a new prompt.
    const { spec } = this.#here();
    const resumed = await spec.tools.resume(ctx);
    const stillWaiting = resumed.map((r) => r.result).find((r) => r.wait !== undefined);
    if (stillWaiting?.wait !== undefined) {
      ctx.commit((t) => {
        input.take(t);
        for (const r of resumed) r.told(t);
      });
      const { needs, expiresAt } = stillWaiting.wait;
      yield {
        type: 'waiting',
        needs,
        stepId: stillWaiting.stepId,
        ref: refOf(stillWaiting.stepId, stillWaiting.wait),
        expiresAt,
      };
      return;
    }

    const handover = await this.#ensureSession(ctx);

    // One persisted model step for the whole turn (ruling 2): input blob kept before any prompt leaves.
    const turn = this.#begin(input, ctx, resumed);
    // The new input carries its own labels; a space it widened to may forbid this provider, so admission runs once
    // more now that those labels are known, before any prompt leaves (audit N6).
    const after = admit(this.#factsFor(ctx), this.#deps.admit);
    if (!after.ok) {
      this.#close(turn, 'failed', null);
      yield { type: 'done', reason: 'error', error: bodyOf('provider_not_allowed', after.reason) };
      return;
    }
    const reserved = this.#reserve(turn);
    if (reserved !== null) {
      this.#close(turn, 'failed', null);
      yield reserved;
      return;
    }

    const session = this.#session;
    if (session === null) throw new XinuError('provider_error', 'claude-plan has no session');
    session.push(await this.#userMessage(handover, turn, resumed));

    // An owner stop reaches the turn through the run's abort signal: end the child's turn and wake the drain at once,
    // rather than wait for a frame that a stalled child may never send (N8, ruling 7).
    const onAbort = (): void => this.#abortTurn();
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    this.#armIdle();
    try {
      yield* this.#drain(turn);
    } finally {
      signal.removeEventListener('abort', onAbort);
      this.#clearIdle();
    }
  }

  /** (Re)arm the idle deadline: a child that goes quiet for `idleMs` has stalled, so the turn is failed (N8, ruling 7). */
  #armIdle(): void {
    this.#clearIdle();
    const ms = this.#deps.idleMs ?? IDLE_MS;
    this.#idle = this.#deps.clock.setTimer(ms, () => {
      this.#idle = null;
      if (!this.#alive && this.#session === null) return;
      this.#deps.log.error('claude_plan.idle', new XinuError('provider_error', 'the runtime went idle'), {});
      void this.#session?.interrupt().catch(() => undefined);
      this.#queue.push({
        type: 'done',
        reason: 'error',
        error: bodyOf('provider_error', 'the runtime went idle', { reason: 'idle' }),
      });
      this.#queue.finish();
    });
  }

  #clearIdle(): void {
    this.#idle?.cancel();
    this.#idle = null;
  }

  /** Abort the turn in flight: mark it cancelled, interrupt the child (force-closing it if it lingers), wake the drain. */
  #abortTurn(): void {
    this.#cancelled = true;
    void this.#session?.interrupt().catch(() => undefined);
    // The child is asked to stop; if it has not closed within the grace window, close it from here (N8, ruling 7).
    const grace = this.#deps.interruptGraceMs ?? INTERRUPT_GRACE_MS;
    this.#grace?.cancel();
    this.#grace = this.#deps.clock.setTimer(grace, () => {
      this.#grace = null;
      if (this.#session !== null) void this.#closeSession();
    });
    this.#queue.finish();
  }

  #resetTurn(): void {
    this.#queue = new EventQueue();
    this.#textIndex = 0;
    this.#toolParts = [];
    this.#pendingWait = null;
    this.#privateWithheld = false;
    this.#bypass = null;
    this.#toollistBroken = false;
    this.#cancelled = false;
    this.#limit = null;
    this.#turnTotalCostUsd = null;
  }

  // -- The session (ruling 1)

  /** Reuse the live session when its identity still matches; otherwise open a fresh one and return the handover text. */
  async #ensureSession(ctx: RunContext): Promise<string | null> {
    const { spec, plan } = this.#here();
    const want: SessionState = {
      threadId: spec.threadId,
      lastStepTold: this.#identity?.lastStepTold ?? null,
      prefixDigest: spec.prefix.sha256,
      model: plan.model,
      profile: plan.profile,
      tools: [...this.#expected],
    };
    if (
      this.#session !== null &&
      this.#alive &&
      this.#identity !== null &&
      sameSession(this.#identity, want)
    ) {
      return null; // the live session already holds this history; send only the new input
    }
    await this.#closeSession();
    await this.#open(ctx);
    this.#identity = want;
    this.#deps.onSession?.(want);
    return buildHandover(spec.history, {
      now: this.#deps.clock.now(),
      maxChars: this.#deps.handoverMaxChars ?? DEFAULT_HANDOVER_CHARS,
    });
  }

  async #closeSession(): Promise<void> {
    this.#grace?.cancel();
    this.#grace = null;
    const session = this.#session;
    this.#session = null;
    this.#alive = false;
    if (session !== null) {
      await session.close().catch(() => undefined);
      await this.#reader?.catch(() => undefined);
    }
    this.#reader = null;
  }

  async #open(ctx: RunContext): Promise<void> {
    const { spec, plan } = this.#here();
    const host = {
      run: () => ctx,
      executor: spec.tools,
      redactor: this.#deps.redactor,
      mayTrain: this.#deps.trains(plan.profile) !== 'no',
      // A result's own labels decide whether this provider may see it, under the same filter admission uses (N6).
      maySee: (labels: Labels | undefined): boolean => {
        if (labels === undefined) return true;
        const policy = contextPolicy(labels, ctx.run.space);
        return this.#deps.admit
          .allowed(spec.chain, policy)
          .some((r) => r.provider === this.#deps.admit.subscriptionProvider);
      },
      nextCallId: () => `${ctx.run.id}:plan:${(this.#callNo += 1)}`,
      onStarted: (callId: string, name: string, summary: string) =>
        this.#queue.push({ type: 'tool', callId, name, phase: 'started', summary }),
      onFinished: (report: ToolReport) => this.#onToolFinished(report),
      fatal: () => this.#abortTurn(),
    };
    const { server, expected } = buildToolServer(spec.prefix.tools, host);
    this.#expected = new Set(expected);
    const gate = toolGate({ expected: this.#expected, onBypass: (name) => (this.#bypass = name) });
    const options = lockdown(plan, {
      server,
      canUseTool: gate,
      maxTurns: this.#deps.maxTurns,
      baseEnv: this.#deps.baseEnv,
      ...(this.#deps.executable === undefined ? {} : { executable: this.#deps.executable }),
    });
    const session = this.#deps.transport.open(options);
    this.#session = session;
    try {
      const iterator = session.messages()[Symbol.asyncIterator]();
      const init = await this.#readInit(iterator);
      this.#verifyInit(init, plan.model);
      this.#alive = true;
      this.#reader = this.#readLoop(iterator);
    } catch (e) {
      this.#session = null;
      await session.close().catch(() => undefined);
      throw e;
    }
  }

  #onToolFinished(report: ToolReport): void {
    this.#queue.push({
      type: 'tool',
      callId: report.callId,
      name: report.name,
      phase: 'finished',
      summary: report.summary,
    });
    // Record the call, and its result when there is one, in this turn's history so a later session's handover is told
    // the tool ran (N3). A call that only waits for the owner carries no result yet; its record is the call alone.
    const labels = report.result?.labels ?? NONE;
    this.#toolParts.push(part('bot', { type: 'tool_call', id: report.callId, name: report.name, args: report.args }, labels));
    if (report.result !== null) this.#toolParts.push(resultPart(report.callId, report.result));
    if (report.privateWithheld === true) this.#privateWithheld = true;
    if (report.wait !== undefined) {
      this.#pendingWait = report.wait;
      // The run waits for the owner; end the child's turn now rather than let it answer past the wait (rule 9).
      void this.#session?.interrupt().catch(() => undefined);
    }
  }

  async #readInit(iterator: AsyncIterator<SdkMessage>): Promise<SdkInitMessage> {
    const ms = this.#deps.startupMs ?? 10_000;
    let cancelTimer: () => void = () => undefined;
    const deadline = new Promise<never>((_, reject) => {
      const timer = this.#deps.clock.setTimer(ms, () =>
        reject(new XinuError('unsupported', 'the runtime did not become ready in time')),
      );
      cancelTimer = (): void => timer.cancel();
    });
    try {
      for (;;) {
        const step = await Promise.race([iterator.next(), deadline]);
        if (step.done === true)
          throw new XinuError('provider_error', 'the runtime ended before it was ready');
        const msg = step.value;
        if (msg.type === 'result')
          throw new XinuError('provider_error', 'the runtime produced a result before it was ready');
        if (msg.type === 'system' && msg.subtype === 'init') return msg;
      }
    } finally {
      cancelTimer();
    }
  }

  #verifyInit(init: SdkInitMessage, requestedModel: string): void {
    if (init.apiKeySource !== 'none')
      throw new XinuError('unsupported', 'claude-plan requires a subscription login, not an API key');
    const xinu = init.mcp_servers.find((s) => s.name === 'xinu');
    if (xinu?.status !== 'connected')
      throw new XinuError('unsupported', 'the Xinu tool server did not connect');
    if (init.model !== requestedModel)
      throw new XinuError(
        'unsupported',
        `the runtime chose ${init.model}, not the requested ${requestedModel}`,
      );
    const got = new Set(init.tools);
    const extra = init.tools.filter((t) => !this.#expected.has(t));
    const missing = [...this.#expected].filter((t) => !got.has(t));
    if (extra.length > 0 || missing.length > 0) {
      this.#deps.log.error('claude_plan.toollist', new XinuError('tool_failed', 'tool list mismatch'), {
        extra: extra.join(','),
        missing: missing.join(','),
      });
      throw new XinuError('tool_failed', 'the runtime exposed a tool list other than Xinu’s');
    }
  }

  async #readLoop(iterator: AsyncIterator<SdkMessage>): Promise<void> {
    try {
      for (;;) {
        const step = await iterator.next();
        if (step.done === true) {
          this.#alive = false;
          this.#queue.finish();
          return;
        }
        this.#onMessage(step.value);
        if (this.#broken) {
          const session = this.#session;
          this.#session = null;
          this.#alive = false;
          this.#queue.finish();
          await session?.close().catch(() => undefined);
          return;
        }
      }
    } catch (e) {
      this.#deps.log.error('claude_plan.reader', e);
      this.#alive = false;
      this.#queue.push({
        type: 'done',
        reason: 'error',
        error: bodyOf('provider_error', 'the stream failed'),
      });
      this.#queue.finish();
    }
  }

  #onMessage(msg: SdkMessage): void {
    // Any frame proves the child is still working, so the idle deadline starts over (N8).
    if (this.#idle !== null) this.#armIdle();
    switch (msg.type) {
      case 'system':
        if (msg.subtype !== 'init') return; // a status/compaction frame is not an authoritative tool list (A6)
        if (!this.#toollistMatches(msg.tools)) {
          this.#toollistBroken = true;
          this.#broken = true;
          this.#queue.push(this.#terminal(null));
        }
        return;
      case 'rate_limit_event':
        if (msg.rate_limit_info.status === 'rejected') this.#limit = msg.rate_limit_info;
        return;
      case 'stream_event': {
        const delta = msg.event.delta;
        if (
          msg.event.type === 'content_block_delta' &&
          delta?.type === 'text_delta' &&
          delta.text !== undefined
        )
          this.#queue.push({ type: 'text', index: this.#textIndex, text: delta.text, done: false });
        return;
      }
      case 'assistant':
        return; // text arrives via stream_event; tool_use is handled by the gate/handler
      case 'result':
        this.#turnTotalCostUsd = msg.total_cost_usd ?? null;
        this.#queue.push({ type: 'usage', ref: this.#here2ref(), usage: mapUsage(msg), costMicro: 0 });
        this.#queue.push(this.#terminal(msg));
        return;
    }
  }

  #here2ref(): ModelRef {
    const { plan } = this.#here();
    return { provider: this.#deps.admit.subscriptionProvider, model: plan.model, profile: plan.profile };
  }

  #toollistMatches(tools: string[]): boolean {
    const got = new Set(tools);
    if (got.size !== this.#expected.size) return false;
    for (const t of this.#expected) if (!got.has(t)) return false;
    return true;
  }

  /** The turn's terminal event. `null` result: a mid-session failure (tool-list change) with no result frame. */
  #terminal(r: SdkResultMessage | null): Terminal {
    const wait = this.#pendingWait;
    if (wait !== null)
      return {
        type: 'waiting',
        needs: wait.needs,
        stepId: wait.stepId,
        ref: wait.ref,
        expiresAt: wait.expiresAt,
      };
    if (this.#toollistBroken || this.#bypass !== null)
      return {
        type: 'done',
        reason: 'error',
        error: bodyOf('provider_error', 'the runtime broke its lockdown'),
      };
    if (this.#privateWithheld)
      return {
        type: 'done',
        reason: 'error',
        error: bodyOf('provider_not_allowed', 'a private result may not go to a provider that may train'),
      };
    if (this.#cancelled) return { type: 'done', reason: 'interrupted' };
    if (this.#limit?.status === 'rejected') {
      const resets = this.#limit.resetsAt;
      // Hold the sign-in back at the L04 breaker until the reset, so the next message is not simply sent to a fresh
      // child of a vendor that has already said no (N9, standing ruling: never a second sign-in of the same vendor).
      const { plan } = this.#here();
      this.#deps.reportLimit({ provider: this.#deps.admit.subscriptionProvider, profile: plan.profile }, resets);
      const when = resets === undefined ? '' : `; resets ${new Date(resets).toISOString()}`;
      return {
        type: 'done',
        reason: 'error',
        error: bodyOf(
          'provider_quota',
          `the plan limit is reached${when}`,
          resets === undefined ? undefined : { resetsAt: resets },
        ),
      };
    }
    if (r?.is_error === true) {
      const code = errorCode(r.api_error_status ?? null);
      return { type: 'done', reason: 'error', error: bodyOf(code, `the request failed (${code})`) };
    }
    if (r?.subtype === 'success') return { type: 'done', reason: 'end' };
    return {
      type: 'done',
      reason: 'error',
      error: bodyOf('provider_error', r?.subtype ?? 'the turn did not end'),
    };
  }

  // -- The model step (ruling 2)

  #begin(input: TurnInput, ctx: RunContext, resumed: readonly Resumed[]): Turn {
    const { spec } = this.#here();
    const { id: stepId } = ctx.beginStep({ kind: 'model' });
    const ref = this.#here2ref();
    // A call the owner has approved has now run; record its result in this turn's history, beside the call the earlier
    // turn already recorded (N3), so a later session's handover is told what became of it.
    for (const r of resumed)
      if (r.result.wait === undefined)
        this.#toolParts.push(resultPart(r.callId, r.result));
    let kept: { step: StoredStep; blob: string; labels: Labels } | null = null;
    ctx.commit((t) => {
      input.take(t);
      for (const r of resumed) r.told(t);
      input.look();
      const now = { at: this.#deps.clock.now(), run: ctx.run.id };
      const news = joined(input.input, this.#steered.splice(0));
      const added = withVolatile(news, input.volatile).map((e) => ({ ...e, ...now }));
      this.#deps.labels.add(t, ctx.run.threadId, labelsOf(added), stepId);
      const labels = this.#deps.labels.read(ctx.run.threadId).labels;
      const step: StoredStep = {
        v: 2,
        sessionId: spec.sessionId,
        ref: null,
        input: added.map(bare),
        through: readTo(t, ctx.run.id),
        output: null,
      };
      const first = this.#deps.contexts.blob(step, labels);
      this.#deps.contexts.swap(t, stepId, null, first);
      t.prepare('UPDATE steps SET labels = ?, session_id = ? WHERE id = ?').run([
        JSON.stringify(labels),
        spec.sessionId,
        stepId,
      ]);
      kept = { step: { ...step, input: added }, blob: first.sha256, labels };
    });
    if (kept === null) throw new LeaseLost();
    const k = kept as { step: StoredStep; blob: string; labels: Labels };
    return {
      ctx,
      stepId,
      ticket: null,
      step: k.step,
      blob: k.blob,
      labels: k.labels,
      ref,
      said: '',
      usage: null,
      cost: 0,
    };
  }

  /** Reserve the plan turn. A refusal (a limit at 0 cost is still a limit) ends the turn out_of_budget. */
  #reserve(turn: Turn): RuntimeEvent | null {
    const { ctx, ref, stepId } = turn;
    const r = ctx.budget.reserve({
      runId: ctx.run.id,
      stepId,
      attempt: 0,
      amountMicro: 0,
      priceVersion: 0,
      provider: ref.provider,
      model: ref.model,
      ...(ref.profile === undefined ? {} : { profile: ref.profile }),
      requestBytes: 0,
    });
    if (!r.ok)
      return {
        type: 'done',
        reason: 'error',
        error: bodyOf('out_of_budget', `the limit "${r.limit}" is reached`, { limit: r.limit }),
      };
    turn.ticket = r.id;
    return null;
  }

  async *#drain(turn: Turn): AsyncGenerator<RuntimeEvent> {
    const queue = this.#queue;
    let toolRan = false;
    for await (const e of queue.drain()) {
      if (e.type === 'text' && !e.done) turn.said += e.text;
      if (e.type === 'tool') toolRan = true;
      if (e.type === 'usage') {
        turn.usage = e.usage;
        turn.cost = e.costMicro;
      }
      if (e.type === 'done' || e.type === 'waiting') {
        // A clean finish with neither words nor a tool call is an empty answer, not a success: fail it as native
        // does (N7). A turn that used a tool did work, so it is not empty even when it added no closing words.
        if (e.type === 'done' && e.reason === 'end' && turn.said.trim() === '' && !toolRan) {
          this.#close(turn, 'failed', null);
          yield this.#emptyAnswer();
          return;
        }
        const errored = e.type === 'done' && e.reason === 'error';
        const status: 'done' | 'failed' = errored ? 'failed' : 'done';
        // The reason follows the native lane: end on a clean finish, tool_calls when the owner is awaited, none on a stop.
        const reason: EndReason | null =
          e.type === 'waiting' ? 'tool_calls' : e.type === 'done' && e.reason === 'end' ? 'end' : null;
        this.#close(turn, status, reason);
        // The present answer is complete and kept (rule from native #answered): announce it when it held text.
        if (!errored && turn.said.trim() !== '') yield { type: 'answer' };
        yield e;
        return;
      }
      yield e;
    }
    // The stream ended with no terminal frame. A stop is an interruption; anything else is a broken turn, never a
    // success — no result frame means the answer did not complete (N7).
    if (this.#cancelled) {
      this.#close(turn, 'done', null);
      if (turn.said.trim() !== '') yield { type: 'answer' };
      yield { type: 'done', reason: 'interrupted' };
      return;
    }
    this.#close(turn, 'failed', null);
    yield {
      type: 'done',
      reason: 'error',
      error: bodyOf('provider_error', 'the answer did not complete', { reason: 'no_result' }),
    };
  }

  /** The terminal for a turn that ended cleanly but said nothing (parity with native's empty-answer failure). */
  #emptyAnswer(): Terminal {
    return {
      type: 'done',
      reason: 'error',
      error: bodyOf('provider_error', 'the answer was empty', { reason: 'empty_answer' }),
    };
  }

  /** Settle the budget and store the step's answer, so a crash changes nothing of what follows from it. */
  #close(turn: Turn, status: 'done' | 'failed', reason: EndReason | null): void {
    const { ctx, stepId } = turn;
    if (turn.ticket !== null) {
      const usage: NewUsage | null =
        turn.usage === null
          ? null
          : {
              provider: turn.ref.provider,
              model: turn.ref.model,
              input: turn.usage.input,
              cachedRead: turn.usage.cachedRead,
              cacheWrite: turn.usage.cacheWrite,
              output: turn.usage.output,
              units: { plan_turn: 1 },
              requestBytes: 0,
              costMicro: 0, // owner-zero: an included plan turn is not billed (R-117e)
              estimated: true,
            };
      ctx.budget.settle(turn.ticket, usage);
      turn.ticket = null;
    }
    // Read labels afresh: a tool step inside this turn may have widened them (parity with answer.ts close).
    const labels = this.#deps.labels.read(ctx.run.threadId).labels;
    // The turn's record is its tool calls and results (N3) followed by the assistant's words. A failed turn keeps
    // neither; a turn that only waited keeps its calls, so a later session is told the tool ran even without an answer.
    const toolParts = status === 'done' ? this.#toolParts : [];
    const words = status === 'done' && turn.said.trim() !== '' ? [textPart('bot', turn.said, labels)] : [];
    const parts = [...toolParts, ...words];
    const output: Entry | null =
      parts.length > 0
        ? { role: 'assistant', parts, at: this.#deps.clock.now(), run: ctx.run.id }
        : null;
    // ref is set only when the model truly finished a turn (end or tool_calls); a bare stop leaves it null, as native does.
    const answered = status === 'done' && reason !== null;
    const next: StoredStep = {
      ...turn.step,
      input: turn.step.input.map(bare),
      ...(answered ? { ref: turn.ref } : {}),
      output,
      ...(reason === null ? {} : { reason }),
    };
    const blob = this.#deps.contexts.blob(next, labels);
    const before = turn.blob;
    try {
      ctx.endStep(stepId, { status, resultBlob: before }, (t) =>
        this.#deps.contexts.swap(t, stepId, before, blob),
      );
    } catch (e) {
      if (!(e instanceof LeaseLost)) throw e;
      return;
    }
    turn.blob = blob.sha256;
    if (this.#identity !== null) {
      this.#identity = { ...this.#identity, lastStepTold: stepId };
      this.#deps.onSession?.(this.#identity);
    }
    const spent = this.#spend.turn({ totalCostUsd: this.#turnTotalCostUsd ?? 0 });
    this.#deps.log.info('claude_plan.answer', {
      run: ctx.run.id,
      step: stepId,
      provider: turn.ref.provider,
      model: turn.ref.model,
      status,
      estimatedMicro: spent.estimatedMicro,
    });
  }

  async #userMessage(
    handover: string | null,
    turn: Turn,
    resumed: readonly Resumed[],
  ): Promise<SdkUserMessage> {
    const content: SdkUserMessage['message']['content'] = [];
    const redact = (s: string): string => this.#deps.redactor.redact(s, 'provider').text;
    if (handover !== null) content.push({ type: 'text', text: redact(handover) });
    // Tell the child what became of a call it was told was waiting: the owner has answered and the action has run.
    for (const r of resumed) {
      if (r.result.wait !== undefined) continue;
      const text = plainText(r.result.content) || '(the action is done)';
      content.push({
        type: 'text',
        text: redact(`[a tool you asked for has now run (${r.callId}): ${text}]`),
      });
    }
    for (const e of turn.step.input) {
      for (const p of e.parts) {
        const b = inWords(p);
        if (b.type === 'text') {
          if (b.text.trim() !== '') content.push({ type: 'text', text: redact(b.text) });
        } else if (b.type === 'image') {
          const img = this.#deps.image === undefined ? null : await this.#deps.image(b.blob, b.mediaType);
          if (img !== null)
            content.push({
              type: 'image',
              source: { type: 'base64', media_type: b.mediaType, data: img.base64 },
            });
          else {
            // Never drop a picture in silence (N12): tell the reader it was left out, and record why.
            this.#deps.log.info('claude_plan.picture_omitted', { run: turn.ctx.run.id, media: b.mediaType });
            content.push({ type: 'text', text: '[a picture the owner attached could not be included here]' });
          }
        }
      }
    }
    if (content.length === 0) content.push({ type: 'text', text: '(no message)' });
    return { type: 'user', message: { role: 'user', content } };
  }
}
