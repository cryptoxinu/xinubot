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
import { toolGate } from './gate.ts';
import { lockdown } from './lockdown.ts';
import { buildToolServer } from './tool-server.ts';
import type {
  SdkMessage,
  SdkResultMessage,
  SdkUserMessage,
  SubscriptionSession,
  SubscriptionTransport,
} from './transport.ts';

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
}

class EventQueue {
  readonly #items: RuntimeEvent[] = [];
  #wake: (() => void) | null = null;
  push(e: RuntimeEvent): void {
    this.#items.push(e);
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

export class ClaudePlanRuntime implements AgentRuntime {
  readonly #deps: RuntimeDeps;
  #session: SubscriptionSession | null = null;
  #expected: Set<string> = new Set();
  #queue = new EventQueue();
  #reader: Promise<void> | null = null;
  #run: RunRef | null = null;
  // Per-turn flags, reset at the start of each send().
  #pendingApproval: string | null = null;
  #privateWithheld = false;
  #bypass: string | null = null;
  #toollistBroken = false;
  #cancelled = false;

  constructor(deps: RuntimeDeps) {
    this.#deps = deps;
  }

  /** Binds the run that every tool call is charged to; set by the module before `start`. */
  bind(run: RunRef): void {
    this.#run = run;
  }

  async start(spec: SessionSpec): Promise<SessionHandle> {
    if (this.#run === null) throw new XinuError('invalid_argument', 'claude-plan runtime has no bound run');
    const run = this.#run;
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
    const iterator = session.messages()[Symbol.asyncIterator]();
    // Read until the init message and verify it before any prompt (R-147 rules 4, 7, and the subscription check).
    for (;;) {
      const step = await iterator.next();
      if (step.done === true) throw new XinuError('provider_error', 'the runtime ended before it was ready');
      const msg = step.value;
      if (msg.type === 'system' && msg.subtype === 'init') {
        this.#verifyInit(msg.apiKeySource, msg.tools);
        break;
      }
    }
    this.#reader = this.#readLoop(iterator);
    return { sessionId: spec.threadId };
  }

  #verifyInit(apiKeySource: string, tools: string[]): void {
    if (apiKeySource !== 'none') {
      // A key would draw from a key, not the plan, and risk a surprise bill (R-147).
      throw new XinuError('unsupported', 'claude-plan requires a subscription login, not an API key');
    }
    const got = new Set(tools);
    const extra = tools.filter((t) => !this.#expected.has(t));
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
        if (step.done === true) return;
        const msg = step.value;
        this.#onMessage(msg);
      }
    } catch (e) {
      this.#deps.log.error('claude_plan.reader', e);
      this.#queue.push({ kind: 'done', reason: 'provider_error' });
    }
  }

  #onMessage(msg: SdkMessage): void {
    switch (msg.type) {
      case 'system':
        // A mid-session tool-list change stops the turn (rule 7).
        if (!this.#toollistMatches(msg.tools)) {
          this.#toollistBroken = true;
          this.#queue.push({
            kind: 'notice',
            code: 'claude_plan_toollist',
            text: 'tool list changed mid-session',
          });
          this.#queue.push({ kind: 'done', reason: 'provider_error' });
        }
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
      case 'result':
        this.#queue.push({ kind: 'usage', usage: mapUsage(msg) });
        this.#queue.push({ kind: 'done', reason: this.#doneReason(msg) });
        return;
    }
  }

  #toollistMatches(tools: string[]): boolean {
    const got = new Set(tools);
    if (got.size !== this.#expected.size) return false;
    for (const t of this.#expected) if (!got.has(t)) return false;
    return true;
  }

  #doneReason(r: SdkResultMessage): DoneReason {
    if (this.#toollistBroken || this.#bypass !== null) return 'provider_error';
    if (this.#privateWithheld) return 'provider_not_allowed';
    if (this.#pendingApproval !== null) return 'needs_approval';
    if (this.#cancelled) return 'cancelled';
    if (r.authError === true) return 'needs_sign_in';
    if (r.limit !== undefined) return 'provider_quota';
    if (r.subtype === 'success') return 'succeeded';
    return 'provider_error';
  }

  send(input: TurnInput): AsyncIterable<RuntimeEvent> {
    const session = this.#session;
    if (session === null) throw new XinuError('conflict', 'send before start');
    this.#pendingApproval = null;
    this.#privateWithheld = false;
    this.#bypass = null;
    this.#toollistBroken = false;
    this.#cancelled = false;
    session.push(toUserMessage(input));
    return this.#queue.untilDone();
  }

  steer(text: string): void {
    const session = this.#session;
    if (session === null) return;
    this.#cancelled = true;
    void session.interrupt().then(() => session.push(toUserMessage({ parts: [{ kind: 'text', text }] })));
  }

  interrupt(): void {
    this.#cancelled = true;
    void this.#session?.interrupt();
  }

  async stop(): Promise<void> {
    const session = this.#session;
    this.#session = null;
    await session?.close();
    await this.#reader?.catch(() => undefined);
  }
}

function toUserMessage(input: TurnInput): SdkUserMessage {
  return {
    type: 'user',
    message: {
      role: 'user',
      content: input.parts.map((p) =>
        p.kind === 'text'
          ? { type: 'text' as const, text: p.text }
          : {
              type: 'image' as const,
              source: { type: 'base64' as const, media_type: p.mediaType, data: p.base64 },
            },
      ),
    },
  };
}

export { emptyUsage };
