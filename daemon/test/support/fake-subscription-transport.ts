/**
 * A hermetic stand-in for the Claude Agent SDK seam (`SubscriptionTransport`). No SDK, no child process, no network: a
 * test scripts the init message and, for each pushed user message, the messages the turn emits. It records the lockdown
 * options, the pushed user messages, and the interrupt/close calls, so the runtime's behaviour can be checked
 * end to end.
 *
 * It is made to behave as the real program was measured to (spike/L39, audit round C), so the lane's real behaviour is
 * exercised rather than a convenient fiction:
 *   - nothing is emitted until the first user message is pushed; the `init` system frame comes only after it (LN-2);
 *   - `initializationResult()` answers early (before the first message) with the account;
 *   - with `persistToDisk`, a transcript is written into the settings folder unless `persistSession: false` is set, and
 *     a scratch file is written into the working folder, so the lane's persist-off + cleanup can be checked (LN-10).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  SdkAccount,
  SdkInitMessage,
  SdkInitResult,
  SdkMessage,
  SdkUserMessage,
  SubscriptionSession,
  SubscriptionTransport,
  TransportOptions,
} from '../../src/runtime/claude-plan/transport.ts';

export type TurnScript = (user: SdkUserMessage) => SdkMessage[] | Promise<SdkMessage[]>;

export interface FakeTransportOptions {
  /**
   * The init message emitted after the first message. Defaults to a plan login exposing exactly the expected tools.
   * Pass `null` to emit no init at all (a signed-out or never-ready session), so the start-up handling can be exercised.
   */
  init?: SdkInitMessage | null;
  /** Frames emitted after the first message but before the init, for out-of-order or early-terminal startup (A5). */
  preInit?: SdkMessage[];
  /** What each turn emits, given the user message that opened it. */
  onTurn: TurnScript;
  /** The account `initializationResult()` reports; a change between sessions lapses billing (LN-4). Default a stable one. */
  account?: SdkAccount | null;
  /** The account per session open, consumed one per `open()` (the last repeats): a login swap between turns (LN-4). */
  accounts?: (SdkAccount | null)[];
  /** Make `initializationResult()` reject, as a child that cannot even initialise (LN-2). */
  initFails?: boolean;
  /** Make `initializationResult()` never settle, as a login that neither answers nor errors (LN-24). */
  initHangs?: boolean;
  /** End the message stream (the child exits) right after the first turn's frames, before awaiting the next push (LN-33). */
  endsAfterTurn?: boolean;
  /** Throw from the message stream (the stream breaks) right after the first turn's frames (LN-33). */
  throwsAfterTurn?: boolean;
  /** Throw from the message stream before the `init` frame (the child dies at start-up): a raw read failure (BR8-5). */
  throwsBeforeInit?: boolean;
  /** When set, write a transcript into the settings folder (unless persistSession:false) and a scratch file into the work folder (LN-10). */
  persistToDisk?: boolean;
}

const DEFAULT_ACCOUNT: SdkAccount = { email: 'owner@example.test', organization: 'Acme' };

export class FakeSession implements SubscriptionSession {
  readonly pushed: SdkUserMessage[] = [];
  interrupts = 0;
  closed = false;
  /** What a test has it do when the turn is over for the runtime. The SDK has no such thing. */
  cutOff?: () => void;
  /** The paths this session wrote to disk when `persistToDisk` is on, so a test can check they are cleaned up (LN-10). */
  readonly wrote: string[] = [];

  readonly #init: SdkInitMessage | null;
  readonly #preInit: SdkMessage[];
  readonly #onTurn: TurnScript;
  readonly #account: SdkAccount | null;
  readonly #initFails: boolean;
  readonly #initHangs: boolean;
  readonly #endsAfterTurn: boolean;
  readonly #throwsAfterTurn: boolean;
  readonly #throwsBeforeInit: boolean;
  #waiting: ((m: SdkUserMessage | null) => void) | null = null;
  readonly #inbox: (SdkUserMessage | null)[] = [];

  constructor(
    init: SdkInitMessage | null,
    onTurn: TurnScript,
    o: {
      preInit?: SdkMessage[];
      account?: SdkAccount | null;
      initFails?: boolean;
      initHangs?: boolean;
      endsAfterTurn?: boolean;
      throwsAfterTurn?: boolean;
      throwsBeforeInit?: boolean;
      options?: TransportOptions;
      persistToDisk?: boolean;
    } = {},
  ) {
    this.#init = init;
    this.#onTurn = onTurn;
    this.#preInit = o.preInit ?? [];
    this.#account = o.account === undefined ? DEFAULT_ACCOUNT : o.account;
    this.#initFails = o.initFails ?? false;
    this.#initHangs = o.initHangs ?? false;
    this.#endsAfterTurn = o.endsAfterTurn ?? false;
    this.#throwsAfterTurn = o.throwsAfterTurn ?? false;
    this.#throwsBeforeInit = o.throwsBeforeInit ?? false;
    if (o.persistToDisk === true && o.options !== undefined) this.#persist(o.options);
  }

  /** Mimic the SDK writing the conversation to the settings folder, and the child writing in its work folder (LN-10). */
  #persist(options: TransportOptions): void {
    const work = options.cwd;
    try {
      mkdirSync(work, { recursive: true });
      const scratch = join(work, 'scratch.txt');
      writeFileSync(scratch, 'child work');
      this.wrote.push(scratch);
    } catch {
      /* the test may not give a real work dir */
    }
    if (options.persistSession === false) return; // told not to persist: no transcript (LN-10)
    const config = options.env['CLAUDE_CONFIG_DIR'];
    if (config === undefined) return;
    try {
      const dir = join(config, 'projects');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, 'session.jsonl');
      writeFileSync(file, '{"type":"user"}\n');
      this.wrote.push(file);
    } catch {
      /* the test may not give a real settings dir */
    }
  }

  async *messages(): AsyncIterable<SdkMessage> {
    // The real program sends nothing until the first user message, and only then emits the init frame (LN-2).
    const first = await this.#nextPush();
    if (first === null) return;
    // The child dies at start-up: the read throws before any `init` frame is seen (BR8-5).
    if (this.#throwsBeforeInit) throw new Error('the subscription stream broke before init');
    for (const m of this.#preInit) yield m;
    if (this.#init !== null) yield this.#init;
    for (const m of await this.#onTurn(first)) yield m;
    // The child exits, or the stream breaks, right after the first turn's frames — so a limit seen just before it is
    // not lost (LN-33). `throwsAfterTurn` wins when both are set.
    if (this.#throwsAfterTurn) throw new Error('the subscription stream broke');
    if (this.#endsAfterTurn) return;
    for (;;) {
      const user = await this.#nextPush();
      if (user === null) return;
      for (const m of await this.#onTurn(user)) yield m;
    }
  }

  initializationResult(): Promise<SdkInitResult> {
    if (this.#initFails) return Promise.reject(new Error('the runtime did not initialise'));
    if (this.#initHangs) return new Promise<SdkInitResult>(() => undefined); // never settles (LN-24)
    return Promise.resolve({ account: this.#account });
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
  readonly #account: SdkAccount | null;
  readonly #accounts: (SdkAccount | null)[] | null;
  readonly #initFails: boolean;
  readonly #initHangs: boolean;
  readonly #endsAfterTurn: boolean;
  readonly #throwsAfterTurn: boolean;
  readonly #throwsBeforeInit: boolean;
  readonly #persistToDisk: boolean;

  constructor(o: FakeTransportOptions) {
    this.#onTurn = o.onTurn;
    this.#init = o.init === undefined ? defaultInit([]) : o.init;
    this.#preInit = o.preInit ?? [];
    this.#account = o.account === undefined ? DEFAULT_ACCOUNT : o.account;
    this.#accounts = o.accounts ?? null;
    this.#initFails = o.initFails ?? false;
    this.#initHangs = o.initHangs ?? false;
    this.#endsAfterTurn = o.endsAfterTurn ?? false;
    this.#throwsAfterTurn = o.throwsAfterTurn ?? false;
    this.#throwsBeforeInit = o.throwsBeforeInit ?? false;
    this.#persistToDisk = o.persistToDisk ?? false;
  }

  open(o: TransportOptions): SubscriptionSession {
    this.lastOptions = o;
    // When a per-open account list is given, consume one per open (the last repeats): a login swap between turns (LN-4).
    const account =
      this.#accounts === null
        ? this.#account
        : (this.#accounts[this.sessions.length] ?? this.#accounts.at(-1) ?? null);
    const session = new FakeSession(this.#init, this.#onTurn, {
      preInit: this.#preInit,
      account,
      initFails: this.#initFails,
      initHangs: this.#initHangs,
      endsAfterTurn: this.#endsAfterTurn,
      throwsAfterTurn: this.#throwsAfterTurn,
      throwsBeforeInit: this.#throwsBeforeInit,
      options: o,
      persistToDisk: this.#persistToDisk,
    });
    this.sessions.push(session);
    return session;
  }
}

/** The pinned Claude Code program version the fake init frames report; matches `programVersion` in sdk-pins.json. */
export const FAKE_PROGRAM_VERSION = '2.1.358';

/** A plan-login init message that exposes exactly the given Xinu tool names (already `mcp__xinu__*`). */
export function defaultInit(tools: string[], model = 'claude-sonnet-5-6'): SdkInitMessage {
  return {
    type: 'system',
    subtype: 'init',
    apiKeySource: 'none',
    model,
    tools,
    mcp_servers: [{ name: 'xinu', status: 'connected' }],
    claude_code_version: FAKE_PROGRAM_VERSION,
  };
}
