/**
 * One start of OpenAI's program, from its first line to its end: who it is, who is signed in, what the plan has left, and
 * the look at the tools that it really offers. The engine and the sign-in both work through it.
 */
import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { ServerChild } from '../../tools/shell/runner.ts';
import { CHECK_WORDS, CheckModel } from './check.ts';
import { Limits } from './limits.ts';
import { AppServerLine, objectOf, wordOf } from './rpc.ts';
import { CHECK, type DynamicTool, WHO, threadOf, wrongThread } from './settings.ts';

/** A process of it, however it was put up. */
export interface Started {
  child: ServerChild;
  /** Its empty working folder, as it knows it. */
  cwd: string;
  /** Ends it with everything that it wrote for this one start. */
  end(): Promise<void>;
}
/**
 * Starts the pinned program for one account, in its sandbox. `check`: the one other port that it may reach. `isFarewell`:
 * it is to end the sign-in, and its log then says whether the vendor has heard of it.
 */
export type StartProgram = (o: {
  account: string;
  check: { url: string; port: number } | null;
  signal: AbortSignal;
  isFarewell?: boolean;
}) => Promise<Started>;

export interface ProgramParts {
  start: StartProgram;
  clock: Clock;
  log: Logger;
  /** The pinned version, which the program must name itself. */
  version: string;
}

export type Account =
  | { kind: 'none' }
  | { kind: 'plan'; plan: string; email?: string; workspace?: string }
  /** A key or a cloud: it would be billed, and no plan is behind it. */
  | { kind: 'other'; what: string };

/** Takes part in what the program says. `request` answers whether it was meant. */
export interface Listener {
  notice(method: string, params: JsonObject): void;
  request(id: Json, method: string, params: JsonObject): boolean;
}

/** What an entry of a talk may be. Anything else is something that the program did by itself. */
const HARMLESS = new Set(['userMessage', 'agentMessage', 'reasoning', 'contextCompaction']);
const CHECK_MS = 30_000;

/** The name of what an entry did beside our tools; null when it is nothing of the kind. */
export function strangerIn(item: Json, ours: ReadonlySet<string>): string | null {
  const i = objectOf(item);
  const type = i?.['type'];
  if (i === null || typeof type !== 'string') return 'nameless';
  if (HARMLESS.has(type)) return null;
  if (type !== 'dynamicToolCall') return type;
  const { tool, namespace = null } = i;
  return typeof tool === 'string' && ours.has(tool) && namespace === null ? null : `tool ${wordOf(tool)}`;
}

export class Program {
  readonly line: AppServerLine;
  readonly limits = new Limits();
  readonly cwd: string;
  account: Account = { kind: 'none' };
  readonly #p: ProgramParts;
  readonly #started: Started;
  readonly #check: CheckModel | null;
  readonly #listeners = new Set<Listener>();
  /** What nobody here asked for. */
  onStray: (what: string) => void = () => undefined;

  private constructor(p: ProgramParts, started: Started, check: CheckModel | null) {
    [this.#p, this.#started, this.#check, this.cwd] = [p, started, check, started.cwd];
    this.line = new AppServerLine(started.child, p.clock, {
      onNotice: (method, params) => {
        if (method === 'account/rateLimits/updated') this.limits.update(params);
        for (const l of this.#listeners) l.notice(method, params);
      },
      onRequest: (id, method, params) => {
        for (const l of this.#listeners) if (l.request(id, method, params)) return;
        this.line.refuse(id);
        this.onStray(method);
      },
    });
  }

  /** Up and known: it is the pinned version, and says who is signed in. */
  static async start(
    p: ProgramParts,
    o: { account: string; canCheck: boolean; signal: AbortSignal },
  ): Promise<Program> {
    const check = o.canCheck ? await CheckModel.open() : null;
    let program: Program | null = null;
    try {
      const at = check === null ? null : { url: check.url, port: check.port };
      const started = await p.start({ account: o.account, check: at, signal: o.signal });
      program = new Program(p, started, check);
      await program.#greet();
      return program;
    } catch (e) {
      await program?.end();
      check?.close();
      throw e;
    }
  }

  get isUp(): boolean {
    return this.line.isOpen;
  }

  listen(l: Listener): () => void {
    this.#listeners.add(l);
    return () => void this.#listeners.delete(l);
  }

  async end(): Promise<void> {
    this.line.close();
    this.#listeners.clear();
    this.#check?.close();
    await this.#started.end();
  }

  async #greet(): Promise<void> {
    const { userAgent } = await this.line.ask('initialize', WHO);
    // `<who asks>/<version> (<system>) …`
    const version = typeof userAgent === 'string' ? /^[^/]+\/(\S+)/.exec(userAgent)?.[1] : undefined;
    if (version !== this.#p.version)
      throw new XinuError(
        'unsupported',
        `the program is ${version ?? 'of an unknown version'}, not the pinned ${this.#p.version}`,
      );
    this.line.tell('initialized');
    await this.readAccount();
  }

  async readAccount(): Promise<Account> {
    const { account = null } = await this.line.ask('account/read', { refreshToken: false });
    this.account = accountOf(account);
    return this.account;
  }

  /** Asks what the plan has left. The vendor may be out of reach: then what was known stands, or nothing is known. */
  async readLimits(timeoutMs: number): Promise<void> {
    try {
      this.limits.read(await this.line.ask('account/rateLimits/read', {}, timeoutMs));
    } catch (e) {
      this.#p.log.info('codex_plan.limits', { why: e instanceof Error ? e.name : 'unknown' });
    }
  }

  /**
   * Reads at our own stand-in what the program offers this model, over two rounds with a call of ours between them.
   * Throws `Unfit` when it is anything but `tools`, and another error when the look did not come to its end. Returns the
   * size of the model's window, which the program tells along the way.
   */
  async look(model: string, tools: readonly DynamicTool[]): Promise<{ contextTokens: number | null }> {
    const check = this.#check;
    if (check === null) throw new XinuError('conflict', 'this start of the program has no stand-in');
    const ours = new Set(tools.map((t) => t.name));
    const calls = tools[0]?.name ?? null;
    check.begin(calls);
    const over = Promise.withResolvers<XinuError | null>();
    let thread: string | null = null;
    let contextTokens: number | null = null;
    const leave = this.listen({
      notice: (method, params) => {
        if (thread === null || params['threadId'] !== thread) return;
        const stranger =
          method.startsWith('item/') && 'item' in params ? strangerIn(params['item'] ?? null, ours) : null;
        if (stranger !== null) over.resolve(unsaid(`it did something of its own (${stranger})`));
        if (method === 'thread/tokenUsage/updated') {
          const window = objectOf(params['tokenUsage'])?.['modelContextWindow'];
          if (typeof window === 'number') contextTokens = window;
        }
        if (method === 'turn/completed')
          over.resolve(
            objectOf(params['turn'])?.['status'] === 'completed' ? null : notStarted('its test talk failed'),
          );
      },
      request: (id, method, params) => {
        if (method !== 'item/tool/call' || thread === null || params['threadId'] !== thread) return false;
        if (params['tool'] !== calls || (params['namespace'] ?? null) !== null)
          over.resolve(unsaid(`it called ${wordOf(params['tool'])} by itself`));
        this.line.answer(id, { contentItems: [{ type: 'inputText', text: 'All right.' }], success: true });
        return true;
      },
    });
    void this.line.over.then(() =>
      over.resolve(notStarted('the program ended while its tools were looked at')),
    );
    const timer = this.#p.clock.setTimer(CHECK_MS, () =>
      over.resolve(notStarted('its test talk took too long')),
    );
    try {
      const terms = { model, provider: CHECK, cwd: this.cwd, tools } as const;
      const r = await this.line.ask('thread/start', threadOf({ ...terms, instructions: CHECK_WORDS }));
      const wrong = wrongThread(r, terms);
      if (wrong !== null) throw new Unfit(wrong);
      thread = threadIdOf(r);
      await this.line.ask('turn/start', { threadId: thread, input: [textInput(CHECK_WORDS)] });
      const why = await over.promise;
      const { rounds, hadSignIn } = check.seen;
      const bad = rounds.find((names) => !isExactly(names, ours));
      if (bad !== undefined) {
        this.#p.log.error('codex_plan.toollist', new Unfit('the tool list is another'), {
          extra: bad.filter((n) => !ours.has(n)).join(','),
          missing: [...ours].filter((n) => !bad.includes(n)).join(','),
        });
        throw new Unfit('the program offers a tool list other than Xinu’s');
      }
      if (hadSignIn) throw new Unfit('the program sent its sign-in to an address that must not get it');
      if (why !== null) throw why;
      if (rounds.length !== (calls === null ? 1 : 2))
        throw unsaid('the program did not ask as often as it should');
      return { contextTokens };
    } finally {
      timer.cancel();
      leave();
    }
  }
}

/** Each of ours once, and nothing else. */
const isExactly = (names: readonly string[], ours: ReadonlySet<string>): boolean =>
  names.length === ours.size && new Set(names).size === names.length && names.every((n) => ours.has(n));

export const textInput = (text: string): JsonObject => ({ type: 'text', text, text_elements: [] });

export function threadIdOf(r: JsonObject): string {
  const id = objectOf(r['thread'])?.['id'];
  if (typeof id !== 'string') throw notStarted('the program did not name its thread');
  return id;
}

/** It did not come so far that anything could be asked. It rests for a moment, and the owner's next model answers. */
export const notStarted = (why: string): XinuError =>
  new XinuError('unsupported', why, { startTimeout: true });
/** It offers, confirms or does something else than it should. No talk begins with it, whatever comes after. */
export class Unfit extends XinuError {
  constructor(why: string) {
    super('tool_failed', why);
  }
}
const unsaid = (why: string): Unfit => new Unfit(`the tool list could not be checked: ${why}`);

function accountOf(raw: Json): Account {
  const a = objectOf(raw);
  if (a === null) return { kind: 'none' };
  if (a['type'] !== 'chatgpt') return { kind: 'other', what: wordOf(a['type']) };
  const { email, planType, workspaceName } = a;
  return {
    ...{ kind: 'plan', plan: typeof planType === 'string' ? planType : 'unknown' },
    ...(typeof email === 'string' ? { email } : {}),
    ...(typeof workspaceName === 'string' ? { workspace: workspaceName } : {}),
  };
}
