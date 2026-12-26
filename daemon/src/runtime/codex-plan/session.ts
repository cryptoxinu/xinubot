/**
 * One child session of a talk on the owner's ChatGPT plan: OpenAI's own program behind the seam that the runtime of a
 * plan drives (`SubscriptionSession`). It turns the program's protocol into the frames that the runtime reads, so that
 * the steps, the budget, the approvals, the stops and the limits are the ones that the Claude plan has.
 *
 * The order is the lock. The program is up, its tools are looked at and its real thread has confirmed that it has only
 * ours, all before `init` is told; and the owner's words leave only when the runtime asks for what comes after `init`,
 * which it does when its own check of that frame has passed.
 */
import type { Json, JsonObject } from '@xinu/proto';
import { LegEnded } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type {
  CanUseTool,
  SdkInitResult,
  SdkMessage,
  SdkResultMessage,
  SdkTool,
  SdkUserMessage,
  SubscriptionSession,
} from '../claude-plan/transport.ts';
import { mcpName } from '../claude-plan/tool-server.ts';
import { failureOf } from './errors.ts';
import type { Room } from './limits.ts';
import {
  Program,
  type ProgramParts,
  Unfit,
  notStarted,
  strangerIn,
  textInput,
  threadIdOf,
} from './program.ts';
import { objectOf, wordOf } from './rpc.ts';
import { OPENAI, threadOf, wrongThread } from './settings.ts';

export interface SessionOptions {
  /** The id of the sign-in, whose folder the program works with. */
  account: string;
  model: string;
  systemPrompt: string;
  tools: readonly SdkTool[];
  canUseTool: CanUseTool;
  /** So often may the model be asked in one turn. */
  maxTurns: number;
  /** Told whenever the program has said what the plan has left. */
  onRoom?: (room: Room) => void;
  /** Told when the program is not to be trusted with any talk, and why. */
  onUnfit?: (why: string) => void;
}

const LIMITS_MS = 8_000;
/** The program tries again by itself when the vendor says "too many". After so long without a sign of life it has not helped. */
const BUSY_MS = 60_000;

export function openSession(p: ProgramParts, o: SessionOptions): SubscriptionSession {
  return new CodexSession(p, o);
}

/** What the program has told and nobody has read yet. */
class Frames {
  readonly #items: SdkMessage[] = [];
  #wake: (() => void) | null = null;
  #end: { why: Error | null } | null = null;
  push(m: SdkMessage): void {
    if (this.#end !== null) return;
    this.#items.push(m);
    this.#wake?.();
  }
  end(why: Error | null): void {
    this.#end ??= { why };
    this.#wake?.();
  }
  /** This one comes next and nothing after it. What was still waiting to be read is dropped. */
  last(m: SdkMessage): void {
    if (this.#end !== null) return;
    this.#items.splice(0, Infinity, m);
    this.end(null);
  }
  /** Null: nothing more comes. */
  async next(): Promise<SdkMessage | null> {
    for (;;) {
      const m = this.#items.shift();
      if (m !== undefined) return m;
      if (this.#end !== null) {
        if (this.#end.why !== null) throw this.#end.why;
        return null;
      }
      await new Promise<void>((r) => (this.#wake = r));
      this.#wake = null;
    }
  }
}

/** What one turn has come to so far. */
interface Turn {
  id: string | null;
  /** The words that have come, by the entry that they belong to. */
  said: Map<string, string>;
  /** How many of its requests asked for a tool. However many one asks for, it counts once. */
  rounds: number;
  /** Tools of ours that run for it now. */
  open: number;
  /** The model has asked for a tool, so another request follows: `now` in this round, `next` when that is over. */
  goesOn: 'now' | 'next' | null;
  /** The program counts over the whole thread. */
  before: Counts;
  /** Why this side has ended it. */
  ended: 'turns' | null;
  /** The vendor has said "too many", and nothing has come since. Runs out after a while. */
  busy: { cancel(): void } | null;
}
interface Counts {
  input: number;
  cached: number;
  written: number;
  output: number;
}
const NOTHING: Counts = { input: 0, cached: 0, written: 0, output: 0 };

class CodexSession implements SubscriptionSession {
  readonly #p: ProgramParts;
  readonly #o: SessionOptions;
  readonly #stop = new AbortController();
  readonly #tools: ReadonlyMap<string, SdkTool>;
  readonly #ours: ReadonlySet<string>;
  readonly #inbox: SdkUserMessage[] = [];
  #wake: (() => void) | null = null;
  readonly #up: Promise<Program>;
  #program: Program | null = null;
  /** Of the thread of the talk. The one of the look at the tools is none of this one's. */
  #thread: string | null = null;
  #turn: Turn | null = null;
  #counts: Counts = NOTHING;
  readonly #calls = new Set<string>();
  /** The turns that ended here before the program said so. */
  readonly #past = new Set<string>();
  #frames = new Frames();
  #isBroken = false;
  #closing: Promise<void> | null = null;

  constructor(p: ProgramParts, o: SessionOptions) {
    [this.#p, this.#o] = [p, o];
    this.#tools = new Map(o.tools.map((t) => [t.name, t]));
    this.#ours = new Set(this.#tools.keys());
    this.#up = this.#begin();
    // Whoever waits for it hears of the failure; nobody has to.
    this.#up.catch(() => undefined);
  }

  async #begin(): Promise<Program> {
    const { account } = this.#o;
    const program = await Program.start(this.#p, { account, canCheck: true, signal: this.#stop.signal });
    if (this.#stop.signal.aborted) {
      await program.end();
      throw new XinuError('provider_error', 'the session was closed');
    }
    this.#program = program;
    program.onStray = (method) => this.#breach(`request ${method}`);
    program.listen({
      notice: (method, params) => this.#notice(method, params),
      request: (id, method, params) => this.#request(id, method, params),
    });
    void program.line.over.then((why) => {
      // It went without its last word. When a limit was what it had met, that is the reason that counts.
      const turn = this.#turn;
      if (turn !== null && (turn.busy !== null || this.#room(program).left === 'none'))
        this.#limited(turn, false);
      // What it had used until then is told all the same.
      else if (turn !== null)
        this.#frames.push(result({ is_error: true, api_error_status: null, usage: this.#usageOf(turn) }));
      this.#frames.end(why ?? new XinuError('provider_error', 'the program has ended'));
    });
    return program;
  }

  /**
   * For all that comes before the words of the owner. One that is silent, goes or refuses has not started, and one that
   * is unfit is not started again: either way their next model answers. What else is wrong is said as it is.
   */
  async #starting<T>(work: Promise<T>): Promise<T> {
    try {
      return await work;
    } catch (e) {
      if (e instanceof Unfit) this.#o.onUnfit?.(e.message);
      else if (e instanceof XinuError && e.code !== 'timeout' && e.code !== 'provider_error') throw e;
      else this.#p.log.error('codex_plan.start', e);
      throw notStarted(e instanceof XinuError ? e.message : 'the program did not start');
    }
  }

  async initializationResult(): Promise<SdkInitResult> {
    const { account } = await this.#starting(this.#up);
    if (account.kind !== 'plan') return { account: null };
    const { email, workspace } = account;
    return {
      account: {
        ...(email === undefined ? {} : { email }),
        ...(workspace === undefined ? {} : { organization: workspace }),
      },
    };
  }

  push(m: SdkUserMessage): void {
    this.#inbox.push(m);
    this.#wake?.();
  }

  /** Each step waits until it is asked for, so nothing of a turn goes out before the frame ahead of it was taken. */
  async *messages(): AsyncGenerator<SdkMessage> {
    const program = await this.#starting(this.#up);
    if (program.account.kind === 'plan') {
      await program.readLimits(LIMITS_MS);
      const room = this.#room(program);
      if (room.left === 'none') {
        yield limitFrame(room);
        return;
      }
      // It could be the bought credits that answer. The next model does, and in a moment this one is asked again.
      if (room.left === 'unknown') throw notStarted('the program did not say what the plan has left');
    }
    if (program.account.kind === 'other')
      throw new XinuError('unsupported', 'the program is signed in with a key and not with a ChatGPT plan');
    yield await this.#starting(this.#ready(program));
    for (;;) {
      const user = await this.#next();
      if (user === null) return;
      yield* this.#run(program, user);
      if (!program.isUp) return;
    }
  }

  /** Looks at the tools, opens the thread of the talk, and says what is there. */
  async #ready(program: Program): Promise<SdkMessage> {
    const { model, systemPrompt, tools } = this.#o;
    const offered = tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
    await program.look(model, offered);
    const terms = { model, provider: OPENAI, cwd: program.cwd, tools: offered } as const;
    const r = await program.line.ask('thread/start', threadOf({ ...terms, instructions: systemPrompt }));
    const wrong = wrongThread(r, terms);
    if (wrong !== null) throw new Unfit(wrong);
    this.#thread = threadIdOf(r);
    return this.#init(model);
  }
  #init(model: string): SdkMessage {
    return {
      ...{ type: 'system', subtype: 'init', model, apiKeySource: 'none' },
      tools: [...this.#ours].map(mcpName),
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

  #room(program: Program): Room {
    const room = program.limits.room(this.#o.model);
    this.#o.onRoom?.(room);
    return room;
  }

  // -- One turn

  async *#run(program: Program, user: SdkUserMessage): AsyncGenerator<SdkMessage> {
    if (program.account.kind === 'none') {
      yield failedFrame('authentication_failed');
      yield result({ is_error: true, api_error_status: 401 });
      return;
    }
    const room = this.#room(program);
    if (room.left !== 'some') {
      yield limitFrame(room);
      yield result({ is_error: true, api_error_status: 429 });
      return;
    }
    this.#turn = {
      ...{ id: null, said: new Map(), rounds: 0, open: 0, goesOn: null },
      ...{ before: this.#counts, ended: null, busy: null },
    };
    const { content } = user.message;
    const input = content.map((c) =>
      c.type === 'text'
        ? textInput(c.text)
        : { type: 'image', url: `data:${c.source.media_type};base64,${c.source.data}` },
    );
    const started = await program.line.ask('turn/start', { threadId: this.#thread, input });
    const id = objectOf(started['turn'])?.['id'];
    if (typeof id === 'string' && this.#turn !== null) this.#turn.id ??= id;
    for (;;) {
      const m = await this.#frames.next();
      if (m === null) return;
      if (m.type === 'result') this.#turn = null;
      yield m;
      if (m.type === 'result') return;
    }
  }

  async interrupt(): Promise<void> {
    const [program, id] = [this.#program, this.#turn?.id];
    if (program === null || id == null) return;
    await program.line.ask('turn/interrupt', { threadId: this.#thread, turnId: id });
  }

  close(): Promise<void> {
    this.#closing ??= (async () => {
      this.#stop.abort();
      if (this.#turn !== null) this.#alive(this.#turn);
      this.#wake?.();
      this.#frames.end(null);
      await this.#program?.end();
      // One that is still on its way up ends itself when it is there.
      await this.#up.catch(() => undefined);
    })().catch((e: unknown) => {
      this.#closing = null;
      throw e;
    });
    return this.#closing;
  }

  // -- What the program says

  #notice(method: string, params: JsonObject): void {
    // It is about the account, so it names no thread.
    if (method === 'account/rateLimits/updated') return this.#left();
    // Whatever it does without a thread of ours in it is about itself.
    if (this.#thread === null || params['threadId'] !== this.#thread) return;
    if ('item' in params) {
      const stranger = strangerIn(params['item'] ?? null, this.#ours);
      if (stranger !== null) return this.#breach(stranger);
    }
    const turn = this.#turn;
    if (turn === null) return;
    // What a turn that this side has ended still says is not about this one.
    const about = objectOf(params['turn'] ?? null)?.['id'] ?? params['turnId'];
    if (typeof about === 'string') {
      if (this.#past.has(about)) return;
      turn.id ??= about;
    }
    if (method !== 'error') this.#alive(turn);
    // The next request has begun to answer.
    if (method === 'item/started' && turn.goesOn === 'next') turn.goesOn = null;
    switch (method) {
      case 'item/agentMessage/delta':
        if (typeof params['delta'] === 'string') this.#say(turn, wordOf(params['itemId']), params['delta']);
        return;
      case 'item/completed': {
        const item = objectOf(params['item']);
        if (item?.['type'] === 'agentMessage' && typeof item['text'] === 'string')
          this.#whole(turn, wordOf(item['id']), item['text']);
        break;
      }
      case 'thread/tokenUsage/updated':
        // It comes when a request has ended, and the tools that it asked for too.
        turn.goesOn = turn.goesOn === 'now' ? 'next' : null;
        this.#counts = countsOf(objectOf(params['tokenUsage'])?.['total'] ?? null);
        break;
      case 'error': {
        // Told ahead of the end of the turn, or while the program tries again. A limit is not waited out.
        const failure = failureOf(objectOf(params['error'])?.['codexErrorInfo'] ?? null);
        if (failure.isLimit) return this.#limited(turn);
        if (failure.error === 'rate_limit')
          turn.busy ??= this.#p.clock.setTimer(BUSY_MS, () => this.#limited(turn));
        break;
      }
      case 'model/rerouted':
        // Another model than the owner's would answer. The runtime holds each `init` to what was asked for.
        this.#frames.push(this.#init(wordOf(params['toModel'])));
        return;
      case 'turn/completed':
        return this.#over(turn, objectOf(params['turn']) ?? {});
      default:
        break;
    }
    // It is at work, which the runtime's look at the clock has to know.
    this.#frames.push({ type: 'system', subtype: 'status' });
  }

  /**
   * What the plan has left has changed. A turn that has all it asked for is let end, also when that was the last of the
   * plan, and a tool that runs is let finish. One that would ask the model again ends here. The request that may have
   * left a moment ago cannot be called back.
   */
  #left(): void {
    const [program, turn] = [this.#program, this.#turn];
    if (program === null) return;
    const { left } = this.#room(program);
    if (turn !== null && turn.goesOn !== null && turn.open === 0 && left !== 'some') this.#limited(turn);
  }

  #say(turn: Turn, item: string, words: string): void {
    if (words === '') return;
    // The model speaks before a tool and again after it. These are two paragraphs.
    const before = turn.said.get(item);
    const text = turn.said.size > 0 && before === undefined ? `\n\n${words}` : words;
    turn.said.set(item, `${before ?? ''}${words}`);
    this.#frames.push({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
    });
  }

  /** The whole text of an entry, which can hold more than came piece by piece. */
  #whole(turn: Turn, item: string, text: string): void {
    const before = turn.said.get(item) ?? '';
    if (text.startsWith(before)) return this.#say(turn, item, text.slice(before.length));
    // The owner has read the other words already.
    this.#p.log.info('codex_plan.other_words', { came: before.length, whole: text.length });
  }

  #alive(turn: Turn): void {
    turn.busy?.cancel();
    turn.busy = null;
  }

  /**
   * The plan has no more for this turn, however that was learned: from the vendor's refusal, from what the plan has left,
   * or from a program that stopped in the middle of it. It ends here and always in the same way, so that the owner's next
   * model is asked. What the program still says of this turn is not heard.
   */
  #limited(turn: Turn, isUp = true): void {
    if (this.#turn !== turn) return;
    this.#alive(turn);
    this.#turn = null;
    if (turn.id !== null) this.#past.add(turn.id);
    this.#frames.push(limitFrame(this.#program === null ? null : this.#room(this.#program)));
    this.#frames.push(failedFrame('rate_limit'));
    this.#frames.push(result({ is_error: true, api_error_status: 429, usage: this.#usageOf(turn) }));
    if (isUp) this.#halt(turn);
  }

  #usageOf(turn: Turn): NonNullable<SdkResultMessage['usage']> {
    const now = this.#counts;
    const spent = (key: keyof Counts): number => Math.max(0, now[key] - turn.before[key]);
    return {
      input_tokens: Math.max(0, spent('input') - spent('cached') - spent('written')),
      output_tokens: spent('output'),
      cache_read_input_tokens: spent('cached'),
      cache_creation_input_tokens: spent('written'),
    };
  }

  #over(turn: Turn, end: JsonObject): void {
    const usage = this.#usageOf(turn);
    if (turn.ended === 'turns') return this.#frames.push(result({ subtype: 'error_max_turns', usage }));
    if (end['status'] === 'completed') return this.#frames.push(result({ usage }));
    if (end['status'] === 'interrupted')
      return this.#frames.push(result({ subtype: 'error_during_execution', usage }));
    const failure = failureOf(objectOf(end['error'])?.['codexErrorInfo'] ?? null);
    if (failure.isLimit) return this.#limited(turn);
    if (failure.error !== undefined) this.#frames.push(failedFrame(failure.error));
    this.#frames.push(result({ is_error: true, api_error_status: failure.status, usage }));
  }

  // -- What the program asks

  #request(id: Json, method: string, params: JsonObject): boolean {
    if (method !== 'item/tool/call') return false;
    if (this.#thread === null || params['threadId'] !== this.#thread) return false;
    void this.#call(id, params).catch((e: unknown) => this.#p.log.error('codex_plan.call', e));
    return true;
  }

  async #call(
    id: Json,
    { tool: name, namespace = null, arguments: args, callId, turnId }: JsonObject,
  ): Promise<void> {
    const program = this.#program;
    const turn = this.#turn;
    const tool = typeof name === 'string' ? this.#tools.get(name) : undefined;
    if (program === null) return;
    if (tool === undefined || namespace !== null) return this.#breach(`tool ${wordOf(name)}`);
    // The other of two calls that came at once, when the first has ended the turn at the limit.
    if (typeof turnId === 'string' && this.#past.has(turnId)) return;
    // A call outside a turn has no message of the owner behind it, and one that comes twice must not run twice.
    if (turn !== null) turn.id ??= typeof turnId === 'string' ? turnId : null;
    if (turn === null || turn.id !== turnId || typeof callId !== 'string' || this.#calls.has(callId))
      return this.#breach(`call ${tool.name} out of turn`);
    this.#calls.add(callId);
    this.#alive(turn);
    if (turn.ended !== null) return;
    if (turn.goesOn !== 'now') turn.rounds += 1;
    turn.goesOn = 'now';
    // The use of this request is told after its tools, and an answer to one would be another request.
    if (turn.rounds >= this.#o.maxTurns) {
      turn.ended = 'turns';
      return this.#halt(turn);
    }
    if (!this.#mayGoOn(program, turn)) return;
    turn.open += 1;
    const said = await this.#use(tool, objectOf(args ?? null)).catch((e: unknown) => {
      // That a leg of long work is over is no fault: the runtime has heard of it, and ends the turn.
      if (!(e instanceof LegEnded)) this.#p.log.error('codex_plan.call', e);
      return answer('tool_failed', false);
    });
    turn.open -= 1;
    // The answer is what lets the program ask the model again, and the plan may have run out while the tool worked.
    if (this.#turn === turn && this.#mayGoOn(program, turn)) program.line.answer(id, said);
  }
  async #use(tool: SdkTool, input: JsonObject | null): Promise<JsonObject> {
    if (input === null) return answer('the arguments must be one object', false);
    const said = await this.#o.canUseTool(mcpName(tool.name), input);
    if (said.behavior !== 'allow') return answer(said.message, false);
    const r = await tool.handler(input);
    return answer(r.content.map((c) => c.text).join('\n'), r.isError !== true);
  }

  /**
   * Whether the plan includes another request. The vendor would go on with bought credits, and the owner has signed that
   * this sign-in uses its plan alone. When not, the turn ends with the last tool that runs for it.
   */
  #mayGoOn(program: Program, turn: Turn): boolean {
    if (this.#room(program).left === 'some') return true;
    if (turn.open === 0) this.#limited(turn);
    return false;
  }

  /** Ends the turn from this side. Its call gets no answer, so the model is not asked again. */
  #halt(turn: Turn): void {
    const program = this.#program;
    if (program === null || turn.id === null) return;
    const params = { threadId: this.#thread, turnId: turn.id };
    void program.line.ask('turn/interrupt', params).catch((e: unknown) => {
      this.#p.log.error('codex_plan.interrupt', e);
      void this.close().catch((why: unknown) => this.#p.log.error('codex_plan.close', why));
    });
  }

  /** It did what it was not to be able to. Nothing more of it is heard, and nothing more is told to it. */
  #breach(what: string): void {
    if (this.#isBroken) return;
    this.#isBroken = true;
    const name = `codex ${what}`;
    this.#p.log.error('codex_plan.breach', new Unfit('the program broke its lockdown'), { what });
    // The runtime's own gate notes the name and ends the turn at once.
    void this.#o.canUseTool(name, {});
    this.#frames.last({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'breach', name, input: {} }] },
    });
    void this.close().catch((e: unknown) => this.#p.log.error('codex_plan.close', e));
  }
}

const answer = (text: string, success: boolean): JsonObject => ({
  contentItems: [{ type: 'inputText', text }],
  success,
});
const result = (o: Partial<SdkResultMessage>): SdkResultMessage => ({
  type: 'result',
  subtype: 'success',
  ...o,
});
const failedFrame = (
  error: NonNullable<Extract<SdkMessage, { type: 'assistant' }>['error']>,
): SdkMessage => ({
  ...{ type: 'assistant', message: { content: [] } },
  error,
});
/** With a time only when the plan is used up. After any other refusal it is asked again in a while. */
const limitFrame = (room: Room | null): SdkMessage => ({
  type: 'rate_limit_event',
  rate_limit_info: {
    status: 'rejected',
    ...(room?.goesOnAt === undefined ? {} : { resetsAt: room.goesOnAt }),
  },
});
function countsOf(raw: Json): Counts {
  const o = objectOf(raw);
  const n = (key: string): number => {
    const count = o?.[key];
    return typeof count === 'number' ? count : 0;
  };
  return {
    ...{ input: n('inputTokens'), cached: n('cachedInputTokens') },
    ...{ written: n('cacheWriteInputTokens'), output: n('outputTokens') },
  };
}
