/**
 * A hermetic stand-in for the Claude Agent SDK seam (`SubscriptionTransport`). No SDK, no child process, no network: a
 * test scripts the init message and, for each pushed user message, the messages the turn emits. It records the lockdown
 * options, the pushed user messages, and the interrupt/setModel/close calls, so the runtime's behaviour can be checked
 * end to end.
 */
import type {
  SdkInitMessage,
  SdkMessage,
  SdkUserMessage,
  SubscriptionSession,
  SubscriptionTransport,
  TransportOptions,
} from '../../src/runtime/claude-plan/transport.ts';

export type TurnScript = (user: SdkUserMessage) => SdkMessage[] | Promise<SdkMessage[]>;

export interface FakeTransportOptions {
  /**
   * The init message emitted before any turn. Defaults to a plan login exposing exactly the expected tools. Pass `null`
   * to emit no init at all (a signed-out or never-ready session), so the runtime's startup handling can be exercised.
   */
  init?: SdkInitMessage | null;
  /** Frames emitted before the init, for testing out-of-order or early-terminal startup (A5). */
  preInit?: SdkMessage[];
  /** What each turn emits, given the user message that opened it. */
  onTurn: TurnScript;
}

export class FakeSession implements SubscriptionSession {
  readonly pushed: SdkUserMessage[] = [];
  interrupts = 0;
  setModelCalls: (string | undefined)[] = [];
  closed = false;

  readonly #init: SdkInitMessage | null;
  readonly #preInit: SdkMessage[];
  readonly #onTurn: TurnScript;
  #waiting: ((m: SdkUserMessage | null) => void) | null = null;
  readonly #inbox: (SdkUserMessage | null)[] = [];

  constructor(init: SdkInitMessage | null, onTurn: TurnScript, preInit: SdkMessage[] = []) {
    this.#init = init;
    this.#onTurn = onTurn;
    this.#preInit = preInit;
  }

  async *messages(): AsyncIterable<SdkMessage> {
    for (const m of this.#preInit) yield m;
    if (this.#init !== null) yield this.#init;
    for (;;) {
      const user = await this.#nextPush();
      if (user === null) return;
      for (const m of await this.#onTurn(user)) yield m;
    }
  }

  #nextPush(): Promise<SdkUserMessage | null> {
    const queued = this.#inbox.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    return new Promise((resolve) => (this.#waiting = resolve));
  }

  push(m: SdkUserMessage): void {
    this.pushed.push(m);
    this.#deliver(m);
  }

  #deliver(m: SdkUserMessage | null): void {
    const w = this.#waiting;
    if (w !== null) {
      this.#waiting = null;
      w(m);
    } else {
      this.#inbox.push(m);
    }
  }

  interrupt(): Promise<void> {
    this.interrupts += 1;
    return Promise.resolve();
  }

  setModel(model: string | undefined): Promise<void> {
    this.setModelCalls.push(model);
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closed = true;
    this.#deliver(null);
    return Promise.resolve();
  }
}

export class FakeTransport implements SubscriptionTransport {
  lastOptions: TransportOptions | null = null;
  readonly sessions: FakeSession[] = [];

  readonly #init: SdkInitMessage | null;
  readonly #preInit: SdkMessage[];
  readonly #onTurn: TurnScript;

  constructor(o: FakeTransportOptions) {
    this.#onTurn = o.onTurn;
    this.#init = o.init === undefined ? defaultInit([]) : o.init;
    this.#preInit = o.preInit ?? [];
  }

  open(o: TransportOptions): SubscriptionSession {
    this.lastOptions = o;
    const session = new FakeSession(this.#init, this.#onTurn, this.#preInit);
    this.sessions.push(session);
    return session;
  }
}

/** A plan-login init message that exposes exactly the given Xinu tool names (already `mcp__xinu__*`). */
export function defaultInit(tools: string[], model = 'claude-sonnet-5-6'): SdkInitMessage {
  return {
    type: 'system',
    subtype: 'init',
    apiKeySource: 'none',
    model,
    tools,
    mcp_servers: [{ name: 'xinu', status: 'connected' }],
  };
}
