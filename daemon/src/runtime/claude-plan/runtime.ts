/**
 * `ClaudePlanRuntime` implements `AgentRuntime` by driving Claude Code through the Claude Agent SDK seam. It locks the
 * session down, offers only Xinu's tools through the in-process MCP server, checks the init tool list and the
 * subscription source, streams text, maps usage, and surfaces the plan-limit, approval, private-result and sign-in
 * signals the engine and L40 act on (R-147).
 */
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock, Redactor } from '../../ports.ts';
import type {
  AgentRuntime,
  DoneReason,
  PolicyEngine,
  RunRef,
  RuntimeEvent,
  SessionHandle,
  SessionSpec,
  ToolExecutor,
  TurnInput,
  TurnUsage,
} from './contracts.ts';
import { admit, type AdmitDeps, type TurnFacts } from './admission.ts';
import { toolGate } from './gate.ts';
import { lockdown } from './lockdown.ts';
import { TurnSpend } from './spend.ts';
import { buildToolServer } from './tool-server.ts';
import type {
  SdkMessage,
  SdkRateLimitEvent,
  SdkResultMessage,
  SdkUserMessage,
  SubscriptionSession,
  SubscriptionTransport,
} from './transport.ts';

type LimitInfo = SdkRateLimitEvent['rate_limit_info'];

export interface RuntimeDeps {
  transport: SubscriptionTransport;
  executor: ToolExecutor;
  policy: PolicyEngine;
  redactor: Redactor;
  clock: Clock;
  log: Logger;
  baseEnv: Readonly<Record<string, string | undefined>>;
  maxTurns: number;
  executable?: string | undefined;
  /** How long to wait for the init frame before giving up on a session that never becomes ready (A5). Default 10s. */
  startupMs?: number | undefined;
  /** What makes a turn admissible on the subscription: provider, space policy and live billing (A4, A7). */
  admit: AdmitDeps;
}

/**
 * The events of ONE turn. A fresh queue is made for each `send`, so an event is never routed to a past or future turn
 * (A9). `finish()` ends the consumer's loop even when no `done` event arrived (EOF or stop), so a reader is never
 * stranded on a stream that stopped producing frames.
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
  /** End the stream without a `done` event (EOF, stop): the consumer's loop returns once it has drained what is here. */
  finish(): void {
    this.#ended = true;
    const wake = this.#wake;
    this.#wake = null;
    wake?.();
  }
  async *untilDone(): AsyncIterable<RuntimeEvent> {
    for (;;) {
      const next = this.#items.shift();
      if (next !== undefined) {
        yield next;
        if (next.kind === 'done') return;
        continue;
      }
      if (this.#ended) return;
      await new Promise<void>((resolve) => (this.#wake = resolve));
    }
  }
}

const emptyUsage = (): TurnUsage => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  estimatedCostUsd: 0,
  byModel: {},
});

function mapUsage(r: SdkResultMessage): TurnUsage {
  const u = r.usage;
  const byModel: TurnUsage['byModel'] = {};
  for (const [model, m] of Object.entries(r.modelUsage ?? {})) {
    byModel[model] = {
      inputTokens: m.inputTokens,
      outputTokens: m.outputTokens,
      estimatedCostUsd: m.costUSD,
    };
  }
  return {
    inputTokens: u?.input_tokens ?? 0,
    outputTokens: u?.output_tokens ?? 0,
    cacheReadTokens: u?.cache_read_input_tokens ?? 0,
    cacheWriteTokens: u?.cache_creation_input_tokens ?? 0,
    estimatedCostUsd: r.total_cost_usd ?? 0,
    byModel,
  };
}

/** HTTP status of a failed API request to a done reason: sign-in (401/403), quota (429), capacity (503/529). */
function errorReason(status: number | null): DoneReason {
  if (status === 401 || status === 403) return 'needs_sign_in';
  if (status === 429) return 'provider_quota';
  if (status === 503 || status === 529) return 'provider_capacity';
  return 'provider_error';
}

export class ClaudePlanRuntime implements AgentRuntime {
  readonly #deps: RuntimeDeps;
  #session: SubscriptionSession | null = null;
  #expected: Set<string> = new Set();
  #queue = new EventQueue();
  #reader: Promise<void> | null = null;
  #run: RunRef | null = null;
  #turnActive = false;
  // Per-turn flags, reset at the start of each send().
  #pendingApproval: string | null = null;
  #privateWithheld = false;
  #bypass: string | null = null;
  #toollistBroken = false;
  #cancelled = false;
  /** Set when the session can no longer be trusted (tool list changed mid-session): the reader ends and closes it once. */
  #broken = false;
  /** The last rejected rate/plan limit of this turn, kept so its reset time reaches the terminal event (A6). */
  #limit: LimitInfo | null = null;
  #spec: SessionSpec | null = null;
  /** The running cumulative total, so each turn books its own delta, not the raw total (A7). */
  readonly #spend = new TurnSpend();

  constructor(deps: RuntimeDeps) {
    this.#deps = deps;
  }

  /** The facts admission reads for this turn, from the bound run and the session spec. */
  #factsFor(spec: SessionSpec, run: RunRef): TurnFacts {
    const provider = this.#deps.admit.subscriptionProvider;
    return {
      attended: run.attended,
      parentId: run.parentId,
      provider,
      refs: [{ provider, model: spec.model }],
      // L04 supplies the true data class at merge; until then a private context is treated as the strictest.
      policy: {
        spaces: spec.labels.spaces,
        dataClass: spec.labels.private ? 'restricted' : 'personal',
        private: spec.labels.private,
      },
    };
  }

  /** Binds the run that every tool call is charged to; set by the module before `start`. */
  bind(run: RunRef): void {
    this.#run = run;
  }

  async start(spec: SessionSpec): Promise<SessionHandle> {
    if (this.#run === null) throw new XinuError('invalid_argument', 'claude-plan runtime has no bound run');
    const run = this.#run;
    // R-147: decide the turn may run on the plan before anything starts; a refusal keeps the lane off (fall back native).
    const decision = admit(this.#factsFor(spec, run), this.#deps.admit);
    if (!decision.ok) throw new XinuError('unsupported', `claude-plan refused the turn: ${decision.reason}`);
    this.#spec = spec;
    const { server, expected } = buildToolServer(this.#deps.executor.toolset(spec.bot), {
      run: () => run,
      executor: this.#deps.executor,
      redactor: this.#deps.redactor,
      mayTrain: spec.trains !== 'no',
      signal: new AbortController().signal,
      onToolEvent: (e) => this.#queue.push({ kind: 'tool', tool: e.tool, status: e.status }),
      onNeedsApproval: (actionId) => (this.#pendingApproval = actionId),
      onPrivateWithheld: () => (this.#privateWithheld = true),
    });
    this.#expected = new Set(expected);
    const gate = toolGate({
      expected: this.#expected,
      onBypass: (name) => {
        this.#bypass = name;
      },
    });
    const options = lockdown(spec, {
      server,
      canUseTool: gate,
      maxTurns: this.#deps.maxTurns,
      baseEnv: this.#deps.baseEnv,
      executable: this.#deps.executable,
    });
    const session = this.#deps.transport.open(options);
    this.#session = session;
    // Verify the init message before any prompt; on any failure close the session, never leave it open (A8).
    try {
      const iterator = session.messages()[Symbol.asyncIterator]();
      const init = await this.#readInit(iterator);
      this.#verifyInit(init, spec.model);
      this.#reader = this.#readLoop(iterator);
      return { sessionId: spec.threadId };
    } catch (e) {
      this.#session = null;
      await session.close().catch(() => undefined);
      throw e;
    }
  }

  /**
   * Read until the init frame, under a deadline so a session that never becomes ready (e.g. signed out) does not hang
   * startup (A5). A result or EOF before init means the login is not ready and the session is refused.
   */
  async #readInit(iterator: AsyncIterator<SdkMessage>): Promise<Extract<SdkMessage, { subtype: 'init' }>> {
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
        if (msg.type === 'result') {
          throw new XinuError('provider_error', 'the runtime produced a result before it was ready');
        }
        if (msg.type === 'system' && msg.subtype === 'init') return msg;
      }
    } finally {
      cancelTimer();
    }
  }

  #verifyInit(init: Extract<SdkMessage, { subtype: 'init' }>, requestedModel: string): void {
    if (init.apiKeySource !== 'none') {
      // A key would draw from a key, not the plan, and risk a surprise bill (R-147).
      throw new XinuError('unsupported', 'claude-plan requires a subscription login, not an API key');
    }
    const xinu = init.mcp_servers.find((s) => s.name === 'xinu');
    if (xinu?.status !== 'connected') {
      throw new XinuError('unsupported', 'the Xinu tool server did not connect');
    }
    if (init.model !== requestedModel) {
      // The owner's chosen model must be the one that answers; a silent substitution is refused (A5).
      throw new XinuError(
        'unsupported',
        `the runtime chose ${init.model}, not the requested ${requestedModel}`,
      );
    }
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
          this.#queue.finish(); // EOF: never leave a drain waiting on a stream that ended
          return;
        }
        const msg = step.value;
        this.#onMessage(msg);
        if (this.#broken) {
          // A tool list that changed mid-session: close once and stop reading, so no later send reuses this session.
          const session = this.#session;
          this.#session = null;
          this.#queue.finish();
          await session?.close().catch(() => undefined);
          return;
        }
      }
    } catch (e) {
      this.#deps.log.error('claude_plan.reader', e);
      this.#queue.push({ kind: 'done', reason: 'provider_error' });
      this.#queue.finish();
    }
  }

  #onMessage(msg: SdkMessage): void {
    switch (msg.type) {
      case 'system':
        // Only a re-announced init carries the tool list; a compaction or status frame does not (A6).
        if (msg.subtype !== 'init') return;
        if (!this.#toollistMatches(msg.tools)) {
          this.#toollistBroken = true;
          this.#broken = true; // the session is no longer trustworthy; the reader will close it
          this.#queue.push({
            kind: 'notice',
            code: 'claude_plan_toollist',
            text: 'tool list changed mid-session',
          });
          this.#queue.push({ kind: 'done', reason: 'provider_error' });
        }
        return;
      case 'rate_limit_event':
        this.#onRateLimit(msg.rate_limit_info);
        return;
      case 'stream_event': {
        const delta = msg.event.delta;
        if (
          msg.event.type === 'content_block_delta' &&
          delta?.type === 'text_delta' &&
          delta.text !== undefined
        ) {
          this.#queue.push({ kind: 'text', text: delta.text });
        }
        return;
      }
      case 'assistant':
        return; // Text arrives via stream_event; tool_use is handled by the gate/handler callbacks.
      case 'result': {
        const usage = mapUsage(msg);
        // The reported total is cumulative across the query() call; bill this turn its delta only (A7).
        usage.estimatedCostUsd =
          this.#spend.turn({ totalCostUsd: msg.total_cost_usd ?? 0 }).estimatedMicro / 1_000_000;
        this.#queue.push({ kind: 'usage', usage });
        this.#emitDone(msg);
        return;
      }
    }
  }

  /** A rate/plan limit: a rejection is kept for the terminal event; a warning is surfaced but does not end the turn. */
  #onRateLimit(info: LimitInfo): void {
    if (info.status === 'rejected') {
      this.#limit = info;
      return;
    }
    if (info.status === 'allowed_warning') {
      this.#queue.push({
        kind: 'notice',
        code: 'claude_plan_limit_warning',
        text:
          info.overageEnabled === true
            ? 'approaching the plan limit; paid overage is on'
            : 'approaching the plan limit',
      });
    }
  }

  /** Emit usage's terminal pair: a reset notice when a limit gave one, then the mapped done reason. */
  #emitDone(r: SdkResultMessage): void {
    const reason = this.#doneReason(r);
    if (reason === 'provider_quota' && this.#limit?.resetsAt !== undefined) {
      this.#queue.push({
        kind: 'notice',
        code: 'claude_plan_limit',
        text: `plan limit reached; resets ${new Date(this.#limit.resetsAt).toISOString()}`,
      });
    }
    this.#queue.push({ kind: 'done', reason });
  }

  #toollistMatches(tools: string[]): boolean {
    const got = new Set(tools);
    if (got.size !== this.#expected.size) return false;
    for (const t of this.#expected) if (!got.has(t)) return false;
    return true;
  }

  /**
   * Map the documented result to a done reason. A failed API request ends the turn with `subtype: 'success'` and
   * `is_error: true`, so the error is read from `is_error`/`api_error_status`, never taken for a success (A6). A rejected
   * rate/plan limit (its own event, or an is_error 429 result) is `provider_quota`.
   */
  #doneReason(r: SdkResultMessage): DoneReason {
    if (this.#toollistBroken || this.#bypass !== null) return 'provider_error';
    if (this.#privateWithheld) return 'provider_not_allowed';
    if (this.#pendingApproval !== null) return 'needs_approval';
    if (this.#cancelled) return 'cancelled';
    if (this.#limit?.status === 'rejected') return 'provider_quota';
    if (r.is_error === true) return errorReason(r.api_error_status ?? null);
    if (r.subtype === 'success') return 'succeeded';
    return 'provider_error'; // error_max_turns, error_during_execution, error_max_budget_usd, ...
  }

  send(input: TurnInput): AsyncIterable<RuntimeEvent> {
    const session = this.#session;
    if (session === null) throw new XinuError('conflict', 'send before start');
    // One turn at a time: an event is never routed to a turn that has not been drained (A9).
    if (this.#turnActive) throw new XinuError('conflict', 'a turn is already in flight');
    // Attendance, the space policy and the billing status can change between turns, so admission runs again (A4).
    if (this.#run !== null && this.#spec !== null) {
      const decision = admit(this.#factsFor(this.#spec, this.#run), this.#deps.admit);
      if (!decision.ok) return refusalTurn(`claude-plan refused the turn: ${decision.reason}`);
    }
    this.#turnActive = true;
    this.#queue = new EventQueue(); // a fresh queue per turn, so nothing leaks across turns
    this.#pendingApproval = null;
    this.#privateWithheld = false;
    this.#bypass = null;
    this.#toollistBroken = false;
    this.#cancelled = false;
    this.#limit = null;
    const queue = this.#queue;
    // Redact every outbound text part before it leaves the daemon (A4).
    session.push(toUserMessage(input, this.#deps.redactor));
    return this.#drainTurn(queue);
  }

  async *#drainTurn(queue: EventQueue): AsyncIterable<RuntimeEvent> {
    try {
      for await (const e of queue.untilDone()) yield e;
    } finally {
      this.#turnActive = false;
    }
  }

  steer(text: string): void {
    const session = this.#session;
    if (session === null) return;
    this.#cancelled = true;
    const redactor = this.#deps.redactor;
    void session
      .interrupt()
      .then(() => session.push(toUserMessage({ parts: [{ kind: 'text', text }] }, redactor)));
  }

  interrupt(): void {
    this.#cancelled = true;
    void this.#session?.interrupt();
  }

  async stop(): Promise<void> {
    const session = this.#session;
    this.#session = null;
    this.#queue.finish(); // let any in-flight drain return even if the stream never produced a terminal frame
    await session?.close();
    await this.#reader?.catch(() => undefined);
  }
}

function toUserMessage(input: TurnInput, redactor: Redactor): SdkUserMessage {
  return {
    type: 'user',
    message: {
      role: 'user',
      content: input.parts.map((p) =>
        p.kind === 'text'
          ? { type: 'text' as const, text: redactor.redact(p.text, 'provider').text }
          : {
              type: 'image' as const,
              source: { type: 'base64' as const, media_type: p.mediaType, data: p.base64 },
            },
      ),
    },
  };
}

/** A standalone one-turn stream that only refuses: a notice then a provider_not_allowed done, nothing sent to the SDK. */
async function* refusalTurn(reason: string): AsyncIterable<RuntimeEvent> {
  await Promise.resolve(); // keep this an async iterable for the one-turn drain, without touching the session
  yield { kind: 'notice', code: 'claude_plan_not_admitted', text: reason };
  yield { kind: 'done', reason: 'provider_not_allowed' };
}

export { emptyUsage };
