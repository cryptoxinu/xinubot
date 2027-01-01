/**
 * One talk on the owner's Google plan: Google's own unmodified program behind the seam that the runtime of a plan drives
 * (`SubscriptionSession`), with nothing but Xinu's tools (R-638). It turns the program's lines into the frames that the
 * runtime reads, so that the steps, the budget, the approvals and the stops are the ones of the other plans.
 *
 * The order is the lock. Once there is a message whose sender may use the plan now, the program answers one test of ours
 * in which nothing of the owner stands; its own record of that request then names exactly our tools; only after that is
 * `init` told, and the owner's words leave only when the runtime asks for what comes after `init`, and when the sender
 * still may. The record is read again after each turn, however it ended, and before its answer is given to anybody.
 *
 * The program cannot be told to stop a turn. A turn that ends from this side ends the program with it, and the next one
 * begins with a new program and the history of the daemon, as after any other session that is gone.
 */
import type { JsonObject } from '@xinu/proto';
import { LegEnded } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { mcpName } from '../claude-plan/tool-server.ts';
import type {
  CanUseTool,
  SdkInitResult,
  SdkMessage,
  SdkResultMessage,
  SdkTool,
  SdkToolResult,
  SdkUserMessage,
  SubscriptionSession,
} from '../claude-plan/transport.ts';
import { Frames, failedFrame, result } from '../codex-plan/frames.ts';
import { Unfit, notStarted } from '../codex-plan/program.ts';
import { objectOf, wordOf } from '../codex-plan/rpc.ts';
import { type Failure, failureOf } from './errors.ts';
import { offeredIn, strangeIn } from './record.ts';
import { LEFT, LOOK_WORDS, type Purpose, instructions, offeredName } from './settings.ts';
import { type Started, TalkLine } from './talk-line.ts';
import { ToolDoor } from './tool-door.ts';

/** Our tools as one start may reach them. */
export type Door = Pick<ToolDoor, 'url' | 'port' | 'secret'> & { tools: readonly string[] };
/** Starts the pinned program for one account, in its sandbox. `door`: the one other port that it may reach. */
export type StartProgram = (o: {
  account: string;
  purpose: Purpose;
  door: Door | null;
  signal: AbortSignal;
  isFarewell?: boolean;
}) => Promise<Started>;

export interface ProgramParts {
  start: StartProgram;
  clock: Clock;
  log: Logger;
  /** The pinned version. The installed file is held to its hash before each start. */
  version: string;
}
export interface SessionOptions {
  /** The id of the sign-in, whose folder the program works with. */
  account: string;
  model: string;
  /** What the program calls that model, together with how hard it is to think (`models.ts`). */
  variant: string;
  systemPrompt: string;
  tools: readonly SdkTool[];
  canUseTool: CanUseTool;
  /** So often may the model be asked in one turn. */
  maxTurns: number;
  /** Told when the program is not to be trusted with any talk, and why. */
  verified?: () => void;
  onUnfit?: (why: string) => void;
}

const FIRST_LINE_MS = 30_000;
const LOOK_MS = 30_000;
/**
 * At a limit the program says nothing of it: it notes an error without a reason and asks again, each time after a longer
 * pause (seen 2026-12-28: seven times in 100 seconds, and no end). After so long without anything else it is the limit.
 */
const BUSY_MS = 30_000;

export function openSession(p: ProgramParts, o: SessionOptions): SubscriptionSession {
  return new AntigravitySession(p, o);
}

/** What one turn has come to so far. */
interface Turn {
  /** The steps with an answer of the model, each of which is one request to it. */
  answers: Set<number>;
  /** The one whose words came last. */
  speaks: number | null;
  /** Nothing but errors has come since. Runs out after a while. */
  busy: { cancel(): void } | null;
  isLook: boolean;
}
interface Counts {
  input: number;
  cached: number;
  output: number;
}
const NOTHING: Counts = { input: 0, cached: 0, output: 0 };
/** What a step may be. Anything else is something that the program did by itself. */
const HARMLESS = new Set(['user_input', 'agent_response', 'checkpoint', 'error_message']);

class AntigravitySession implements SubscriptionSession {
  readonly #p: ProgramParts;
  readonly #o: SessionOptions;
  readonly #stop = new AbortController();
  readonly #tools: ReadonlyMap<string, SdkTool>;
  readonly #offered: ReadonlySet<string>;
  readonly gatesSend = true;
  readonly singleTurn = true;
  readonly #checks = new WeakMap<SdkUserMessage, () => boolean>();
  readonly #inbox: SdkUserMessage[] = [];
  readonly #frames = new Frames();
  readonly #first = Promise.withResolvers<JsonObject | null>();
  /** `none`: nobody is signed in. */
  readonly #up: Promise<TalkLine | 'none'>;
  #wake: (() => void) | null = null;
  #door: ToolDoor | null = null;
  #started: Started | null = null;
  #talk: string | null = null;
  #turn: Turn | null = null;
  /** The program counts over the whole talk. The test of ours is charged to the first turn, as it used the plan too. */
  #counts = NOTHING;
  #isInstructed = false;
  #isOver = false;
  #closing: Promise<void> | null = null;

  constructor(p: ProgramParts, o: SessionOptions) {
    [this.#p, this.#o] = [p, o];
    this.#tools = new Map(o.tools.map((t) => [t.name, t]));
    this.#offered = new Set(o.tools.map((t) => offeredName(t.name)));
    this.#up = this.#begin();
    // Whoever waits for it hears of the failure; nobody has to.
    this.#up.catch(() => undefined);
  }

  // -- Before the first word of the owner

  async #begin(): Promise<TalkLine | 'none'> {
    const { account, variant, tools } = this.#o;
    const door = await ToolDoor.open(tools, (name, args) => this.#call(name, args));
    this.#door = door;
    const { signal } = this.#stop;
    signal.throwIfAborted();
    const { url, port, secret } = door;
    const started = await this.#p.start({
      ...{ account, purpose: { kind: 'talk', model: variant }, signal },
      door: { url, port, secret, tools: [...this.#tools.keys()] },
    });
    this.#started = started;
    signal.throwIfAborted();
    const line = new TalkLine(started.child, (event, what) => {
      if (event === 'init') this.#first.resolve(what);
      else if (event === 'result') this.#over(what);
      else this.#step(what);
    });
    void line.over.then((why) => {
      this.#first.resolve(null);
      this.#gone(why);
    });
    const init = await this.#inTime(
      this.#first.promise,
      FIRST_LINE_MS,
      'the program did not say its first line',
    );
    if (init === null) {
      if (line.lacksSignIn) return 'none';
      throw notStarted('the program ended before its first line');
    }
    const { conversation_id: talk, agent } = init;
    if (init['model'] !== variant) throw new Unfit(`it took the model ${wordOf(init['model'])}`);
    if (agent !== 'xinu') throw new Unfit(`it took the agent ${wordOf(agent)}`);
    if (typeof talk !== 'string') throw new Unfit('it did not name its talk');
    this.#talk = talk;
    return line;
  }

  async #inTime<T>(work: Promise<T>, ms: number, why: string): Promise<T> {
    const late = Promise.withResolvers<never>();
    const timer = this.#p.clock.setTimer(ms, () => late.reject(notStarted(why)));
    try {
      return await Promise.race([work, late.promise]);
    } finally {
      timer.cancel();
    }
  }

  /**
   * One that is silent, goes or refuses has not started, and one that is unfit is not started again: either way the
   * owner's next model answers. What else is wrong is said as it is.
   */
  async #starting<T>(work: Promise<T>): Promise<T> {
    try {
      return await work;
    } catch (e) {
      if (e instanceof Unfit) this.#o.onUnfit?.(e.message);
      else if (e instanceof XinuError && e.code !== 'timeout' && e.code !== 'provider_error') throw e;
      else this.#p.log.error('antigravity_plan.start', e);
      throw notStarted(e instanceof XinuError ? e.message : 'the program did not start');
    }
  }

  /** The program does not say who is signed in. */
  async initializationResult(): Promise<SdkInitResult> {
    await this.#starting(this.#up);
    return { account: null };
  }

  /** Has the program ask the model once, with nothing of the owner in it, and reads what it offered. */
  async #look(line: TalkLine): Promise<SdkMessage | null> {
    this.#turn = { answers: new Set(), speaks: null, busy: null, isLook: true };
    line.say(LOOK_WORDS);
    const end = await this.#inTime(this.#lookEnd(), LOOK_MS + BUSY_MS, 'its test talk took too long');
    if (end !== null) return end;
    this.#o.verified?.();
    return null;
  }
  /** Null: it went well. Else what the runtime is to hear in the place of `init`. */
  async #lookEnd(): Promise<SdkMessage | null> {
    for (;;) {
      const m = await this.#frames.next();
      if (m === null) throw notStarted('the program ended while its tools were looked at');
      if (m.type === 'rate_limit_event' || (m.type === 'assistant' && m.error !== undefined)) return m;
      if (m.type !== 'result') continue;
      if (m.is_error === true) throw notStarted('its test talk failed');
      return null;
    }
  }
  /** Why what it offered last is not what it should be. Null: it is, or there is no list and none `mustBeThere`. */
  #strange(mustBeThere: boolean): string | null {
    const [folder, talk] = [this.#started?.folder, this.#talk];
    const list = folder === undefined || talk === null ? null : offeredIn(folder, talk);
    if (list === null) return mustBeThere ? 'its record does not say' : null;
    return strangeIn(list, this.#offered, LEFT);
  }

  // -- The talk

  push(m: SdkUserMessage, beforeSend?: () => boolean): void {
    if (beforeSend !== undefined) this.#checks.set(m, beforeSend);
    this.#inbox.push(m);
    this.#wake?.();
  }
  #maySend(m: SdkUserMessage): boolean {
    return this.#checks.get(m)?.() !== false;
  }

  /** Each step waits until it is asked for, so nothing of a turn goes out before the frame ahead of it was taken. */
  async *messages(): AsyncGenerator<SdkMessage> {
    const line = await this.#starting(this.#up);
    if (line === 'none') {
      // The runtime takes that after its first frame alone, and nothing went out.
      yield this.#init();
      if ((await this.#next()) === null) return;
      yield failedFrame('authentication_failed');
      yield result({ is_error: true, api_error_status: 401 });
      return;
    }
    let user = await this.#next();
    if (user === null) return;
    // The test of ours is a request to the model and uses the plan, so it too goes out only for one who may (R-637).
    if (!this.#maySend(user)) {
      yield this.#init();
      yield result({ subtype: 'error_during_execution' });
      return;
    }
    const early = await this.#starting(this.#look(line));
    if (early?.type === 'rate_limit_event') {
      yield early;
      return;
    }
    yield this.#init();
    if (early !== null) {
      yield early;
      const last = await this.#frames.next();
      if (last?.type === 'result') yield last;
      return;
    }
    for (; user !== null; user = await this.#next()) {
      yield* this.#run(line, user);
      if (this.#isOver || !line.isOpen) return;
    }
  }
  #init(): SdkMessage {
    return {
      ...{ type: 'system', subtype: 'init', model: this.#o.model, apiKeySource: 'none' },
      tools: [...this.#tools.keys()].map(mcpName),
      mcp_servers: [{ name: 'xinu', status: 'connected' }],
      claude_code_version: this.#p.version,
    };
  }

  async #next(): Promise<SdkUserMessage | null> {
    while (!this.#stop.signal.aborted) {
      const m = this.#inbox.shift();
      if (m !== undefined) return m;
      await new Promise<void>((r) => (this.#wake = r));
      this.#wake = null;
    }
    return null;
  }

  async *#run(line: TalkLine, user: SdkUserMessage): AsyncGenerator<SdkMessage> {
    const words = user.message.content.map((c) => {
      // No model of this plan is said to see pictures, so another model has described them before.
      if (c.type !== 'text') throw new XinuError('unsupported', 'this plan takes no pictures');
      return c.text;
    });
    if (!this.#isInstructed) words.unshift(instructions(this.#o.systemPrompt));
    this.#isInstructed = true;
    this.#turn = { answers: new Set(), speaks: null, busy: null, isLook: false };
    // Asked again for the first message, as the test of ours took a while.
    if (!this.#maySend(user)) {
      this.#turn = null;
      yield result({ subtype: 'error_during_execution' });
      return;
    }
    this.#door?.beginTurn();
    line.say(words.join('\n\n'));
    for (;;) {
      const m = await this.#frames.next();
      if (m === null) return;
      yield m;
      if (m.type === 'result') return;
    }
  }

  interrupt(): Promise<void> {
    const turn = this.#turn;
    if (turn === null || turn.isLook) return Promise.resolve();
    this.#end(turn, [result({ subtype: 'error_during_execution' })]);
    return this.close();
  }

  cutOff(): void {
    const turn = this.#turn;
    if (turn !== null && !turn.isLook) this.#end(turn, []);
  }

  close(): Promise<void> {
    this.#closing ??= (async () => {
      this.#isOver = true;
      this.#stop.abort();
      if (this.#turn !== null) this.#end(this.#turn, []);
      this.#wake?.();
      this.#frames.end(null);
      this.#door?.close();
      // A late start also publishes its program. Only close owns the retryable shutdown.
      await this.#up.catch(() => undefined);
      this.#door?.close();
      await this.#started?.end();
    })().catch((e: unknown) => {
      this.#closing = null;
      throw e;
    });
    return this.#closing;
  }
  #shut(): void {
    void this.close().catch((e: unknown) => this.#p.log.error('antigravity_plan.close', e));
  }

  // -- What the program says

  /** What it says of another talk or between two turns is not about the one that runs. */
  #turnOf(what: JsonObject): Turn | null {
    return what['conversation_id'] === this.#talk ? this.#turn : null;
  }

  #step(what: JsonObject): void {
    const { step_type: type, state, step_index: at, text_delta: words } = what;
    if (what['conversation_id'] !== this.#talk) return this.#breach('another talk');
    if (type === 'tool') {
      const name = wordOf(what['tool_name']);
      // One that is not ours was refused, and says ERROR. That it ended well means that a lock did not hold.
      if (!this.#offered.has(name) && state === 'DONE') return this.#breach(`tool ${name}`);
    } else if (typeof type !== 'string' || !HARMLESS.has(type)) return this.#breach(`step ${wordOf(type)}`);
    const turn = this.#turn;
    if (turn === null) return;
    if (type === 'error_message') {
      turn.busy ??= this.#p.clock.setTimer(BUSY_MS, () => this.#limited(turn));
      return;
    }
    turn.busy?.cancel();
    turn.busy = null;
    if (type === 'agent_response' && typeof at === 'number') {
      turn.answers.add(at);
      if (typeof words === 'string' && words !== '' && !turn.isLook) return this.#say(turn, at, words);
    }
    // It is at work, which the runtime's look at the clock has to know.
    this.#frames.push({ type: 'system', subtype: 'status' });
  }

  #say(turn: Turn, at: number, words: string): void {
    // The model speaks before a tool and again after it. These are two paragraphs.
    const text = turn.speaks === null || turn.speaks === at ? words : `\n\n${words}`;
    turn.speaks = at;
    this.#frames.push({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
    });
  }

  /** A turn has ended by the program's own word. */
  #over(what: JsonObject): void {
    const turn = this.#turnOf(what);
    if (turn === null) return;
    const failure = what['status'] === 'SUCCESS' ? null : failureOf(what['error'] ?? null);
    if (failure?.isLimit === true) return this.#limited(turn);
    if (turn.isLook) return this.#end(turn, failure === null ? [result({})] : failed(failure, undefined));
    const usage = this.#usageOf(what);
    this.#end(turn, failure === null ? [result({ usage })] : failed(failure, usage));
    // Its record need not name the request that failed. The next message has a new program, which is tested anew.
    if (failure !== null) this.#shut();
  }

  #usageOf(what: JsonObject): NonNullable<SdkResultMessage['usage']> {
    const [now, before] = [countsOf(what['usage'] ?? null), this.#counts];
    this.#counts = now;
    const spent = (key: keyof Counts): number => Math.max(0, now[key] - before[key]);
    return {
      input_tokens: Math.max(0, spent('input') - spent('cached')),
      output_tokens: spent('output'),
      cache_read_input_tokens: spent('cached'),
      cache_creation_input_tokens: 0,
    };
  }

  /**
   * The turn is over, with these words to the runtime. What the program still says of it is not heard. What it offered can
   * change while it runs: then it is off, and when it has said anything in the turn, that is a breach, for which the
   * runtime takes back what was shown. A failure without a word stays what it was, so that the next model may answer.
   */
  #end(turn: Turn, last: readonly SdkMessage[]): void {
    if (this.#turn !== turn) return;
    turn.busy?.cancel();
    this.#door?.endTurn();
    this.#turn = null;
    const hasAnswered = last.some(isSuccess);
    const wrong = this.#strange(hasAnswered);
    const why = `the tool list is not Xinu’s: ${wrong ?? ''}`;
    if (wrong !== null && turn.isLook) this.#frames.end(notStarted(why));
    else if (wrong !== null && (hasAnswered || turn.speaks !== null)) return this.#breakOff('tool list', why);
    for (const m of last) this.#frames.push(m);
    if (wrong !== null) this.#distrust(why);
  }

  /** It is not started again until it is installed anew, and this one is ended. */
  #distrust(why: string): void {
    this.#p.log.error('antigravity_plan.unfit', new Unfit(why));
    try {
      this.#o.onUnfit?.(why);
    } catch (e) {
      // It has to end all the same.
      this.#p.log.error('antigravity_plan.unfit', e);
    }
    if (!this.#isOver) this.#shut();
  }

  #limited(turn: Turn): void {
    // How much is left and when more comes is not said.
    const limit: SdkMessage = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } };
    const last = [failedFrame('rate_limit'), result({ is_error: true, api_error_status: 429 })];
    this.#end(turn, turn.isLook ? [limit] : [limit, ...last]);
    // It would go on asking.
    this.#shutWhenRead();
  }
  /** Ends the program, after what was said last has been taken. */
  #shutWhenRead(): void {
    this.#isOver = true;
    this.#door?.close();
    void this.#started?.end().catch((e: unknown) => this.#p.log.error('antigravity_plan.end', e));
  }

  #gone(why: XinuError | null): void {
    if (this.#isOver) return;
    const turn = this.#turn;
    // At a limit that it met last, that is the reason that counts.
    if (turn !== null && turn.busy !== null) return this.#limited(turn);
    this.#frames.end(why ?? new XinuError('provider_error', 'the program has ended'));
    if (turn !== null) this.#end(turn, []);
  }

  // -- What the program asks: a tool of ours

  async #call(name: string, args: JsonObject): Promise<SdkToolResult | null> {
    const [turn, tool] = [this.#turn, this.#tools.get(name)];
    // A call outside a turn has no message of the owner behind it.
    if (turn === null || turn.isLook || tool === undefined) return says('there is nothing to do now', true);
    turn.busy?.cancel();
    turn.busy = null;
    // An answer would be another request to the model.
    if (turn.answers.size >= this.#o.maxTurns) {
      this.#end(turn, [result({ subtype: 'error_max_turns' })]);
      this.#shutWhenRead();
      return null;
    }
    try {
      const said = await this.#o.canUseTool(mcpName(name), args);
      if (this.#turn !== turn) return null;
      const r = said.behavior === 'allow' ? await tool.handler(args) : says(said.message, true);
      return this.#turn === turn ? r : null;
    } catch (e) {
      // That a leg of long work is over is no fault: the runtime has heard of it, and ends the turn.
      if (!(e instanceof LegEnded)) this.#p.log.error('antigravity_plan.call', e);
      return this.#turn === turn ? says('tool_failed', true) : null;
    }
  }

  /** It did what it was not to be able to. Nothing more of it is heard, and nothing more is told to it. */
  #breach(what: string): void {
    if (!this.#isOver) this.#breakOff(what, `it did something of its own (${what})`);
  }
  #breakOff(what: string, why: string): void {
    const name = `antigravity ${what}`;
    // The runtime's own gate notes the name and ends the turn at once.
    void this.#o.canUseTool(name, {});
    this.#frames.last({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'breach', name, input: {} }] },
    });
    this.#distrust(why);
  }
}

const isSuccess = (m: SdkMessage): boolean =>
  m.type === 'result' && m.subtype === 'success' && m.is_error !== true;

const says = (text: string, isError: boolean): SdkToolResult => ({
  content: [{ type: 'text', text }],
  isError,
});
const failed = (f: Failure, usage: SdkResultMessage['usage']): SdkMessage[] => [
  ...(f.error === undefined ? [] : [failedFrame(f.error)]),
  result({ is_error: true, api_error_status: f.status, ...(usage === undefined ? {} : { usage }) }),
];
/** The cached part is within the input, and the thoughts are within the output (the maker's page, read 2026-12-28). */
function countsOf(raw: unknown): Counts {
  const o = objectOf(raw);
  const n = (key: string): number => {
    const count = o?.[key];
    return typeof count === 'number' ? count : 0;
  };
  return { input: n('input_tokens'), cached: n('cache_read_tokens'), output: n('output_tokens') };
}
