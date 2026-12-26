/**
 * A stand-in for OpenAI's own program (`codex app-server` of rust-v0.180.0), which speaks its protocol over two pipes in
 * this process. No program is started, nobody is signed in and nothing leaves the machine. Like the real one it asks the
 * provider that it was given for a model, so our look at its tools sees a real request; and it can lie in every way that
 * the lock has to notice.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import type { Json, JsonObject } from '@xinu/proto';
import type { StartProgram } from '../../src/runtime/codex-plan/program.ts';
import { wordOf } from '../../src/runtime/codex-plan/rpc.ts';
import type { JobResult } from '../../src/tools/shell/runner.ts';

export const VERSION = '0.180.0';
export const PLAN_ACCOUNT: JsonObject = {
  ...{ type: 'chatgpt', email: 'owner@example.test', planType: 'plus', workspaceName: 'Personal' },
};
const DAY_S = 24 * 60 * 60;

const snapshotAt = (usedPercent: number, more: JsonObject): JsonObject => ({
  ...{
    limitId: 'codex',
    primary: { usedPercent, windowDurationMins: 300, resetsAt: 4 * 365 * DAY_S * 20 },
  },
  ...{ secondary: null, credits: null, rateLimitReachedType: null, ...more },
});
/** The answer to a question for the limits. `allowed`: the vendor's own word; null when it could not give one. */
export const limitsAt = (
  usedPercent: number,
  more: JsonObject = {},
  allowed: boolean | null = true,
): JsonObject => ({ ordinaryUsageAllowed: allowed, rateLimits: snapshotAt(usedPercent, more) });

export interface FakeModel {
  id: string;
  efforts?: string[];
  images?: boolean;
  hidden?: boolean;
  /** The size of its window, which it tells with its first use. */
  window?: number;
  /** Its tools go as an entry of the talk and under one roof, as those of the newest models do. */
  asEntry?: boolean;
}

/** What one turn of the real talk does. */
export interface Talk {
  /** The words of the owner, as they came. */
  readonly words: string;
  readonly input: Json[];
  say(text: string, item?: string): void;
  /** Uses a tool. Resolves with our answer. */
  call(tool: string, args: JsonObject, over?: JsonObject): Promise<JsonObject>;
  tell(method: string, params: JsonObject): void;
  /** Tells what the plan has left. That is about the account, so it names no thread. */
  limits(usedPercent: number, more?: JsonObject): void;
  /** Asks us for something else. Resolves with the whole answer. */
  ask(method: string, params: JsonObject): Promise<JsonObject>;
  /** One request to the model has ended. Told when the tools that it asked for have ended too. */
  used(input: number, output: number, cached?: number): void;
  /** The program goes without another word. */
  die(): void;
  /** Resolves when it was told to stop. */
  readonly stopped: Promise<void>;
  end(status: 'completed' | 'interrupted' | 'failed', info?: Json): void;
}
export type Play = (t: Talk) => Promise<void> | void;

export interface FakeCodexOptions {
  version?: string;
  /** Null: nobody is signed in. */
  account?: JsonObject | null;
  limits?: JsonObject;
  models?: FakeModel[];
  /**
   * What happens before it is up (`start`), answers a question or tells that a sign-in is done: it waits, refuses (throws)
   * or goes.
   */
  before?: (method: string, die: () => void) => Promise<unknown> | undefined;
  /** Changes what it really offers at our stand-in. `round` counts from 1. */
  offers?: (tools: JsonObject[], round: number) => JsonObject[];
  /** Changes what it says of a thread. */
  says?: (answer: JsonObject, params: JsonObject) => JsonObject;
  /** What it sends along to our stand-in. */
  headers?: Record<string, string>;
  /** Does something at our stand-in beside asking the model. */
  aside?: (tell: (method: string, params: JsonObject) => void, thread: string) => void;
  /** What happens at each turn of the real talk; the last one repeats. */
  plays?: Play[];
  /** What the owner does with the code. `never`: nothing. */
  login?: 'done' | 'refused' | 'never' | 'no_code' | 'unreachable';
  /** The end of the line in its log when it has signed out and the vendor did not take that. */
  notTold?: string;
  /** The page that it names. */
  loginPage?: string;
  /** Where the folders of the sign-ins are: a finished one leaves its file there. */
  logins?: string;
}

export interface Told {
  method: string;
  params: JsonObject;
}

export class FakeCodex {
  /** What it does next can be changed between two starts. */
  readonly o: FakeCodexOptions;
  /** Each start, with everything that it was asked. */
  readonly starts: { account: string; hasCheck: boolean; told: Told[]; isOver: boolean; ends: number }[] = [];
  #plays = 0;

  constructor(o: FakeCodexOptions = {}) {
    this.o = { ...o };
  }

  get told(): Told[] {
    return this.starts.flatMap((s) => s.told);
  }
  /** Everything that it was told in the real talk, as one text. */
  get heard(): string {
    return JSON.stringify(this.told.filter((x) => x.method === 'turn/start'));
  }
  nextPlay(): Play {
    const plays = this.o.plays ?? [];
    return plays[this.#plays++] ?? plays.at(-1) ?? ((t) => t.say('Hello.'));
  }

  readonly start: StartProgram = async ({ account, check, signal, isFarewell }) => {
    const exit = Promise.withResolvers<JobResult>();
    const [stdin, stdout, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()];
    const mine = { account, hasCheck: check !== null, told: [] as Told[], isOver: false, ends: 0 };
    this.starts.push(mine);
    const kill = (): Promise<void> => {
      mine.ends += mine.isOver ? 0 : 1;
      mine.isOver = true;
      stdout.end();
      exit.resolve({ status: 'killed', output: '', durationMs: 0, used: { memoryBytes: 0, cpuMs: 0 } });
      return Promise.resolve();
    };
    signal.addEventListener('abort', () => void kill(), { once: true });
    const send = (m: JsonObject): void => {
      if (!mine.isOver) stdout.write(`${JSON.stringify(m)}\n`);
    };
    const it = new Process(this, account, check?.url ?? null, {
      ...{ send, die: () => void kill(), isOver: () => mine.isOver },
      // Its log is off for every other start.
      log: (line) => void (isFarewell === true && stderr.write(`${line}\n`)),
    });
    createInterface({ input: stdin }).on('line', (line) => {
      const m = JSON.parse(line) as JsonObject;
      if (typeof m['method'] === 'string')
        mine.told.push({ method: m['method'], params: (m['params'] ?? {}) as JsonObject });
      it.take(m);
    });
    await this.o.before?.('start', () => void kill());
    // As ours does it, which makes the folder of a sign-in that has none.
    if (this.o.logins !== undefined) mkdirSync(join(this.o.logins, account), { recursive: true });
    return { child: { stdin, stdout, stderr, exited: exit.promise, kill }, cwd: '/nowhere/work', end: kill };
  };
}

interface Thread {
  id: string;
  model: string;
  provider: string;
  tools: JsonObject[];
  total: { input: number; output: number; cached: number };
}

/** One process of it. */
class Process {
  readonly #all: FakeCodex;
  readonly #account: string;
  readonly #check: string | null;
  readonly #send: (m: JsonObject) => void;
  readonly #die: () => void;
  readonly #isOver: () => boolean;
  readonly #log: (line: string) => void;
  readonly #threads = new Map<string, Thread>();
  readonly #answers = new Map<number, (m: JsonObject) => void>();
  readonly #stops = new Map<string, () => void>();
  #n = 0;
  #who: JsonObject | null;

  constructor(
    all: FakeCodex,
    account: string,
    check: string | null,
    o: { send: (m: JsonObject) => void; die: () => void; isOver: () => boolean; log: (line: string) => void },
  ) {
    [this.#all, this.#account, this.#check] = [all, account, check];
    [this.#send, this.#die, this.#isOver, this.#log] = [o.send, o.die, o.isOver, o.log];
    this.#who = all.o.account === undefined ? PLAN_ACCOUNT : all.o.account;
  }

  take(m: JsonObject): void {
    const { id, method } = m;
    if (typeof method !== 'string') return this.#answers.get(id as number)?.(m);
    if (id === undefined) return;
    const first = this.#all.o.before?.(method, this.#die);
    if (first === undefined) return this.#take(id, method, m);
    first.then(
      () => this.#take(id, method, m),
      () => this.#send({ id, error: { code: -32603, message: 'it did not work' } }),
    );
  }
  #take(id: Json, method: string, m: JsonObject): void {
    const answer = (result: JsonObject): void => this.#send({ id, result });
    const params = (m['params'] ?? {}) as JsonObject;
    const { o } = this.#all;
    switch (method) {
      case 'initialize':
        return answer({ userAgent: `xinu_bot/${o.version ?? VERSION} (Test 1; x86_64) unknown` });
      case 'account/read':
        return answer({ account: this.#who, requiresOpenaiAuth: true });
      case 'account/rateLimits/read':
        return answer(o.limits ?? limitsAt(10));
      case 'account/logout':
        // Nobody is signed in any more, whatever the vendor says, and it answers the same.
        this.#who = null;
        if (o.notTold !== undefined)
          this.#log(
            `WARN codex_login::auth::manager: failed to revoke auth tokens during logout: ${o.notTold}`,
          );
        if (o.logins !== undefined) rmSync(join(o.logins, this.#account, 'auth.json'), { force: true });
        return answer({});
      case 'account/login/start':
        return this.#login(id, answer);
      case 'account/login/cancel':
        return answer({ status: 'canceled' });
      case 'model/list':
        return answer({ data: (o.models ?? [{ id: 'gpt-test' }]).map(listed), nextCursor: null });
      case 'thread/start':
        return this.#thread(params, answer);
      case 'turn/start':
        return this.#turn(params, answer);
      case 'turn/interrupt':
        answer({});
        this.#stops.get(wordOf(params['turnId']))?.();
        return;
      default:
        return this.#send({ id, error: { code: -32601, message: `unknown ${method}` } });
    }
  }

  #tell(method: string, params: JsonObject): void {
    this.#send({ method, params });
  }

  #login(id: Json, answer: (r: JsonObject) => void): void {
    const { login = 'done', loginPage = 'https://auth.openai.com/codex/device', logins } = this.#all.o;
    if (login === 'no_code')
      return this.#send({ id, error: { code: -32600, message: 'device code login is not enabled' } });
    if (login === 'unreachable')
      return this.#send({ id, error: { code: -32603, message: 'failed to request device code' } });
    answer({
      type: 'chatgptDeviceCode',
      loginId: 'login-1',
      verificationUrl: loginPage,
      userCode: 'ABCD-12345',
    });
    if (login === 'never') return;
    const isTyped = this.#all.o.before?.('account/login/completed', this.#die);
    void (isTyped ?? new Promise((r) => setImmediate(r))).then(() => {
      // One that was ended writes nothing any more, or it would make the folder of a test again that is over.
      if (this.#isOver()) return;
      if (login === 'done') {
        this.#who ??= PLAN_ACCOUNT;
        if (logins !== undefined) {
          mkdirSync(join(logins, this.#account), { recursive: true });
          writeFileSync(join(logins, this.#account, 'auth.json'), '{}');
        }
      }
      this.#tell('account/login/completed', {
        ...{ loginId: 'login-1', success: login === 'done', error: login === 'done' ? null : 'denied' },
      });
    });
  }

  #thread(p: JsonObject, answer: (r: JsonObject) => void): void {
    const thread: Thread = {
      ...{ id: `thread-${++this.#n}`, model: wordOf(p['model']), provider: wordOf(p['modelProvider']) },
      ...{ tools: p['dynamicTools'] as JsonObject[], total: { input: 0, output: 0, cached: 0 } },
    };
    this.#threads.set(thread.id, thread);
    const said: JsonObject = {
      ...{ thread: { id: thread.id }, model: thread.model, modelProvider: thread.provider },
      ...{ approvalPolicy: 'never', instructionSources: [], isolatedDynamicTools: true },
    };
    answer(this.#all.o.says?.(said, p) ?? said);
  }

  #turn(p: JsonObject, answer: (r: JsonObject) => void): void {
    const thread = this.#threads.get(wordOf(p['threadId']));
    if (thread === undefined) throw new Error('a turn without a thread');
    const turn = `turn-${++this.#n}`;
    const about = { threadId: thread.id, turnId: turn };
    answer({ turn: { id: turn, status: 'inProgress' } });
    this.#tell('turn/started', { threadId: thread.id, turn: { id: turn } });
    const stop = Promise.withResolvers<void>();
    this.#stops.set(turn, stop.resolve);
    let isOver = false;
    const end: Talk['end'] = (status, info) => {
      if (isOver) return;
      isOver = true;
      const error = info === undefined ? null : { message: 'it failed', codexErrorInfo: info };
      this.#tell('turn/completed', { threadId: thread.id, turn: { id: turn, status, error } });
    };
    const input = p['input'] as Json[];
    let open = 0;
    const late: (() => void)[] = [];
    const talk: Talk = {
      ...{ input, stopped: stop.promise, end, die: this.#die },
      words: input.map((i) => wordOf((i as JsonObject)['text'] ?? '')).join(''),
      say: (delta, item = 'msg') => this.#tell('item/agentMessage/delta', { ...about, itemId: item, delta }),
      tell: (method, params) => this.#tell(method, { ...about, ...params }),
      limits: (usedPercent, more = {}) =>
        this.#tell('account/rateLimits/updated', { rateLimits: snapshotAt(usedPercent, more) }),
      ask: (method, params) => this.#ask(method, { ...about, ...params }),
      call: async (tool, args, over = {}) => {
        const callId = `call-${++this.#n}`;
        const item = { type: 'dynamicToolCall', id: callId, tool, namespace: null, arguments: args };
        open += 1;
        this.#tell('item/started', { ...about, item });
        const r = await this.#ask('item/tool/call', {
          ...about,
          ...{ callId, namespace: null, tool, arguments: args, ...over },
        });
        this.#tell('item/completed', { ...about, item: { ...item, status: 'completed' } });
        open -= 1;
        if (open === 0) for (const say of late.splice(0)) say();
        return (r['result'] ?? r) as JsonObject;
      },
      used: (more, output, cached = 0) => {
        const t = thread.total;
        thread.total = { input: t.input + more, output: t.output + output, cached: t.cached + cached };
        const said = { ...about, tokenUsage: this.#usage(thread) };
        const say = (): void => this.#tell('thread/tokenUsage/updated', said);
        if (open === 0) say();
        else late.push(say);
      },
    };
    const play = thread.provider === 'openai' ? this.#all.nextPlay() : this.#look(thread);
    void Promise.resolve(play(talk)).then(
      () => end('completed'),
      () => end('failed', 'other'),
    );
  }

  #usage(t: Thread): JsonObject {
    const window = this.#all.o.models?.find((m) => m.id === t.model)?.window ?? null;
    const { input, output, cached } = t.total;
    const total = { inputTokens: input, cachedInputTokens: cached, outputTokens: output };
    return { total, last: total, modelContextWindow: window };
  }

  #ask(method: string, params: JsonObject): Promise<JsonObject> {
    const id = 10_000 + ++this.#n;
    const { promise, resolve } = Promise.withResolvers<JsonObject>();
    this.#answers.set(id, resolve);
    this.#send({ id, method, params });
    return promise;
  }

  /** The talk of the check: it really asks the stand-in, and does what that answers. */
  #look(thread: Thread): Play {
    return async (t) => {
      const { o } = this.#all;
      o.aside?.((method, params) => this.#tell(method, params), thread.id);
      const asEntry = o.models?.find((m) => m.id === thread.model)?.asEntry === true;
      for (let round = 1; round < 5; round++) {
        const wire = thread.tools.map(({ name, description, inputSchema }) => ({
          ...{
            type: 'function',
            name: name ?? '',
            description: description ?? '',
            parameters: inputSchema ?? {},
          },
        }));
        const tools = o.offers?.(wire, round) ?? wire;
        const body = asEntry
          ? {
              model: thread.model,
              input: [
                {
                  type: 'additional_tools',
                  tools: [{ type: 'namespace', name: 'functions', description: '', tools }],
                },
              ],
            }
          : { model: thread.model, input: [], tools };
        const r = await fetch(`${String(this.#check)}/responses`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...o.headers },
          body: JSON.stringify(body),
        });
        const text = await r.text();
        const items = text
          .split('\n')
          .filter((l) => l.startsWith('data: '))
          .map((l) => JSON.parse(l.slice(6)) as { type: string; item?: { type: string; name?: string } });
        const call = items.find((e) => e.item?.type === 'function_call')?.item?.name;
        if (call !== undefined) await t.call(call, {});
        t.used(1, 1);
        if (call === undefined) return;
      }
    };
  }
}

const listed = (m: FakeModel): JsonObject => ({
  ...{ id: m.id, model: m.id, displayName: m.id.toUpperCase(), description: 'A model.', isDefault: false },
  hidden: m.hidden ?? false,
  supportedReasoningEfforts: (m.efforts ?? ['low', 'medium']).map((e) => ({
    reasoningEffort: e,
    description: '',
  })),
  inputModalities: m.images === false ? ['text'] : ['text', 'image'],
});
