import type { ErrorBody } from '@xinu/proto';
import { LeaseLost, type RunContext } from '../engine/types.ts';
import { XinuError, errorFields } from '../errors.ts';
import type {
  CanonicalMessage,
  ContentBlock,
  ContextPolicy,
  ModelControl,
  ModelInfo,
  ModelRef,
} from '../models/types.ts';
import { messageTokens, textTokens } from '../prompt/estimate.ts';
import type { Prefix } from '../prompt/types.ts';
import { hasVolatile, volatileTokens, withVolatile } from '../prompt/volatile.ts';
import type { Tx } from '../store/index.ts';
import type { Called, Resumed, ToolCall } from '../tools/types.ts';
import { type Answer, ask } from './answer.ts';
import { type CompactionParts, Compactor, cutPoint, keepWhole } from './compaction.ts';
import { callsOf, noted, sameModel, unique, withoutState } from './context.ts';
import { type Whole, fit, withoutPictures } from './fit.ts';
import { joined } from './input.ts';
import { type ContextLimits, type RunKind, contextLimits } from './limits.ts';
import { checked, contextPolicy } from './provider-check.ts';
import type { ResolveModels } from './resolve-models.ts';
import { lateNote, resultBlock, resultsFor } from './results.ts';
import type { Session } from './session.ts';
import type { AgentRuntime, RuntimeEvent, SessionHandle, SessionSpec, TurnInput } from './types.ts';

/** Of a model that the catalogue does not know. */
const UNKNOWN = {
  contextTokens: 32_000,
  maxOutputTokens: 4_000,
  capabilities: [],
  priced: false,
  efforts: [],
};
/** How far what a provider counts may lie from the estimate. */
const RATIO = { least: 0.5, most: 4 };
const NUDGE = `: your last answer was empty. Answer the owner now, or use a tool.`;
const GO_ON = `: your last answer reached its limit. Go on exactly where it stopped, without repeating anything, and come to an end soon.`;

export interface NativeParts extends CompactionParts {
  /** Its background models write what a compaction keeps. */
  resolveModels: ResolveModels;
  /** Says which entry of a chain would be asked now, and what each sign-in offers. */
  control: () => ModelControl | null;
}

/** After one of these another model may make the same step. */
const BROKE_OFF: ReadonlySet<string> = new Set([
  ...['provider_error', 'provider_capacity', 'provider_quota', 'provider_auth', 'timeout'],
]);

/** What is under way in one `send`. */
interface Turn {
  input: TurnInput;
  /** Its signal ends also when this runtime is interrupted. One object for all calls of the turn. */
  ctx: RunContext;
  kind: RunKind;
  known: ModelInfo[];
  /** The first request of the run is still to come. */
  first: boolean;
  /** What the next step adds, what it tells of, and the whole of what was cut in it. */
  next: CanonicalMessage[];
  told: ((t: Tx) => void)[];
  wholes: Whole[];
  /** The entries of the chain whose answer broke off in this round. */
  broken: ModelRef[];
  rounds: number;
  /** Set by a provider that found the context too long: its limits hold for the one compaction that follows. */
  refusedBy: ModelInfo | null;
  squeezed: boolean;
  nudged: boolean;
  continued: boolean;
}
type Done = Extract<RuntimeEvent, { type: 'done' | 'waiting' }>;

const done = (reason: 'end' | 'interrupted'): Done => ({ type: 'done', reason });
const failed = (error: ErrorBody): Done => ({ type: 'done', reason: 'error', error });
const errorBody = (e: unknown): ErrorBody =>
  e instanceof XinuError
    ? { code: e.code, message: e.message, retryable: e.retryable }
    : { code: 'provider_error', message: `the turn failed: ${errorFields(e).error}`, retryable: false };
const text = (t: string): ContentBlock => ({ type: 'text', text: t });

/** What the turn waits for, when one of these calls waits. */
function waitOf(results: readonly Called[]): Done | null {
  const r = results.find((x) => x.wait !== undefined);
  if (r?.wait === undefined) return null;
  const { needs, expiresAt } = r.wait;
  const ref = r.wait.needs === 'draft_review' ? r.wait.draftId : r.stepId;
  return { type: 'waiting', needs, stepId: r.stepId, ref, expiresAt };
}

/** Xinu Bot's own agent loop: a model, its tools, and the conversation as the rows of the store keep it. */
export class NativeRuntime implements AgentRuntime {
  readonly #p: NativeParts;
  readonly #compactor: Compactor;
  readonly #stop = new AbortController();
  /** Words of the owner that came while a turn was under way. */
  readonly #steered: string[] = [];
  readonly #ratios = new Map<string, number>();
  #spec: SessionSpec | null = null;
  #session: Session | null = null;
  #prefix: Prefix | null = null;
  #history: CanonicalMessage[] = [];
  /** The model that answered last in this run (rule 12). */
  #last: ModelRef | null = null;

  constructor(p: NativeParts) {
    this.#p = p;
    this.#compactor = new Compactor(p);
  }

  async start(spec: SessionSpec): Promise<SessionHandle> {
    this.#session = await this.#p.sessions.current(spec.threadId);
    if (this.#session?.id !== spec.sessionId) throw new XinuError('conflict', 'this session is over');
    this.#spec = spec;
    this.#prefix = spec.prefix;
    this.#history = spec.history;
    return { sessionId: spec.sessionId, resumed: spec.history.length > 0 };
  }
  steer(words: string): void {
    this.#steered.push(words);
  }
  interrupt(): void {
    this.#stop.abort();
  }
  stop(): Promise<void> {
    this.interrupt();
    return Promise.resolve();
  }

  async *send(input: TurnInput): AsyncGenerator<RuntimeEvent> {
    const ctx = { ...input.run, signal: AbortSignal.any([input.run.signal, this.#stop.signal]) };
    try {
      yield yield* this.#turn(input, ctx);
    } catch (e) {
      if (e instanceof LeaseLost || ctx.signal.aborted) {
        yield done('interrupted');
        return;
      }
      this.#p.log().error('runtime.turn', e, { run: input.runId });
      yield failed(errorBody(e));
    } finally {
      // Whatever nobody took is still unread, and comes again with the next turn.
      this.#steered.length = 0;
    }
  }

  async *#turn(input: TurnInput, ctx: RunContext): AsyncGenerator<RuntimeEvent, Done> {
    const { contexts, client, store } = this.#p;
    const { spec } = this.#here();
    const tail = await contexts.tail(spec.threadId);
    const mine = tail?.runId === ctx.run.id;
    const turn: Turn = {
      ...{ input, ctx, kind: input.attended ? 'attended' : 'unattended', known: await client().catalogue() },
      ...{ first: !mine, next: input.messages, told: [], wholes: [], broken: [], rounds: 0 },
      ...{ refusedBy: null, squeezed: false, nudged: false, continued: false },
    };
    if (tail?.step.size !== undefined && tail.step.ref !== null) this.#learn(tail.step.ref, tail.step.size);
    if (mine) this.#last ??= tail.step.ref;

    const resumed = await spec.tools.resume(ctx);
    const wait = waitOf(resumed.map((r) => r.result));
    if (wait !== null) return wait;
    this.#tell(turn, resumed);
    const calls = callsOf(this.#history.at(-1));
    if (calls.length > 0) {
      const results = resultsFor(store(), { calls, tail, run: ctx.run, resumed });
      const [head, ...rest] = turn.next;
      turn.next =
        head?.role === 'user'
          ? [{ ...head, content: [...results, ...head.content] }, ...rest]
          : [{ role: 'user', content: results }, ...turn.next];
    } else {
      // A purge has taken the calls, and what came of them is still news.
      const news = resumed.filter((r) => !r.late && r.result.wait === undefined);
      for (const r of news) turn.next = joined(turn.next, lateNote(r));
    }
    // The answer was complete, and only the end of the run is missing.
    const answered = mine && this.#history.at(-1)?.role === 'assistant' && turn.next.length === 0;
    if (answered && this.#steered.length === 0) return (await this.#ending(turn)) ?? done('end');

    for (;;) {
      if (ctx.signal.aborted) return done('interrupted');
      const { chain, info, sees } = this.#models(turn);
      const limits = await this.#room(turn, info);
      if (ctx.signal.aborted) return done('interrupted');
      const answer = yield* this.#ask(turn, { chain, limits, sees });
      if (answer.kind === 'stopped') {
        if (answer.output !== null) yield { type: 'answer' };
        return done('interrupted');
      }
      if (answer.kind === 'failed') {
        const end = yield* this.#failed(turn, chain, answer);
        if (end !== null) return end;
        continue;
      }
      const end = yield* this.#answered(turn, answer);
      if (end !== null) return end;
    }
  }

  // -- One step

  /** The models that may be asked now, the limits of the first, and whether any of them can see a picture. */
  #models({ broken, ctx, known }: Turn): { chain: ModelRef[]; info: ModelInfo; sees: boolean } {
    const { spec } = this.#here();
    const wanted = unique([...(this.#last === null ? [] : [this.#last]), ...spec.chain]);
    const chain = wanted.filter((r) => !broken.some((b) => sameModel(b, r)));
    const policy = contextPolicy(this.#p.labels.read(spec.threadId).labels, ctx.run.space);
    const open = this.#open(chain, policy);
    const infos = (open.length > 0 ? open : chain).map((r) => this.#info(known, r));
    return {
      ...{ chain, info: infos[0] ?? this.#info(known, null) },
      sees: infos.some((i) => i.capabilities.includes('images')),
    };
  }

  /** Those that would be asked now: one that cools off or may not see the context does not set the limits. */
  #open(chain: ModelRef[], policy: ContextPolicy): ModelRef[] {
    const { chain: left } = checked(this.#p.allowed(), chain, policy);
    const choices = this.#p.control()?.choices(left, policy) ?? [];
    const open = choices.flatMap((c) => (c.skipped === undefined ? [c.ref] : []));
    return open.length > 0 ? open : left;
  }
  #info(known: readonly ModelInfo[], ref: ModelRef | null): ModelInfo {
    const own = ref?.profile === undefined ? [] : (this.#p.control()?.models(ref.profile) ?? []);
    return infoOf(own, ref) ?? infoOf(known, ref) ?? { ...UNKNOWN, ...NOBODY, ...ref };
  }

  /** Makes the next request small enough, by cutting what is new and by a compaction. Limits are in estimated tokens. */
  async #room(turn: Turn, model: ModelInfo): Promise<ContextLimits> {
    const { prefix, session } = this.#here();
    const forced = turn.refusedBy !== null;
    const info = turn.refusedBy ?? model;
    turn.refusedBy = null;
    const limits = this.#estimated(contextLimits(info, turn.kind), info);
    const fixed = Object.values(prefix.tokens).reduce((n, t) => n + t, 0);
    const volatile = turn.first ? textTokens(turn.input.volatile) : 0;
    const free = Math.max(0, limits.request - fixed - volatile);
    const before = messageTokens(this.#history);
    if (before + messageTokens(turn.next) > free) {
      const { messages, wholes } = fit(turn.next, Math.max(Math.floor(free / 2), free - before));
      turn.next = messages;
      turn.wholes.push(...wholes);
    }
    const all = [...this.#history, ...turn.next];
    const size = fixed + messageTokens(all) - volatileTokens(all);
    const old = messageTokens(this.#history.slice(0, cutPoint(this.#history, limits.recent)));
    // One that could drop less than it would write is not worth its price.
    const due =
      size > (turn.first ? limits.betweenTurns : limits.withinRun) && old > limits.log + limits.owner;
    if (!forced && !due && messageTokens(all) <= free) return limits;

    const made = await this.#compactor.compact({
      ...{ ctx: turn.ctx, session, prefix, history: this.#history, next: turn.next, limits },
      ...{ begun: !turn.first, background: await this.#background(turn) },
    });
    if (made !== null) {
      this.#session = made.session;
      this.#prefix = made.session.prefix;
      this.#history = made.history;
    }
    return limits;
  }

  async #background(turn: Turn): Promise<{ chain: ModelRef[]; info: ModelInfo } | null> {
    try {
      const { run } = turn.ctx;
      const wanted = await this.#p.resolveModels('background', run);
      const policy = contextPolicy(this.#p.labels.read(run.threadId).labels, run.space);
      const [first] = this.#open(wanted, policy);
      if (first === undefined) return null;
      return { chain: checked(this.#p.allowed(), wanted, policy).chain, info: this.#info(turn.known, first) };
    } catch (e) {
      this.#p.log().error('runtime.background', e, { run: turn.ctx.run.id });
      return null;
    }
  }

  async *#ask(
    turn: Turn,
    o: { chain: ModelRef[]; limits: ContextLimits; sees: boolean },
  ): AsyncGenerator<RuntimeEvent, Answer> {
    const { input, ctx } = turn;
    const { prefix, session, spec } = this.#here();
    const volatile = turn.first ? input.volatile : '';
    return yield* ask(this.#p, {
      ...{ ctx, chain: o.chain, signal: ctx.signal },
      request: { tools: prefix.tools, system: prefix.system, maxOutputTokens: o.limits.output },
      keep: (t) => {
        // It hands over by `steer` what has come since the turn began, so that nothing is marked and not shown.
        input.take(t);
        const added = joined(turn.next, this.#steered.splice(0).map(text));
        for (const told of turn.told.splice(0)) told(t);
        keepWhole(t, this.#p.blobs(), turn.wholes.splice(0), this.#p.labels.read(spec.threadId).labels);
        const alone = volatile !== '' && !this.#history.some(hasVolatile);
        const sent = [...this.#history, ...withVolatile(added, volatile)];
        const newest = sent.length - 1;
        // The next request finds in the cache what this one has written up to its last message.
        this.#history = sent.map(({ role, content }, i) => ({
          ...{ role, content },
          ...(i === newest ? { cacheMark: true } : {}),
        }));
        turn.next = [];
        turn.first = false;
        const marked = sent.map((m, i) => (i === newest ? { ...m, cacheMark: true as const } : m));
        return {
          step: {
            ...{ v: 1, sessionId: session.id, ref: null, input: added, volatile, output: null },
            ...(alone ? { alone: true } : {}),
          },
          messages: o.sees ? marked : withoutPictures(marked),
        };
      },
    });
  }

  /** Null: the step is made again. */
  *#failed(
    turn: Turn,
    chain: ModelRef[],
    { error, ref, hadOutput, nobody, estimate }: Extract<Answer, { kind: 'failed' }>,
  ): Generator<RuntimeEvent, Done | null> {
    if (hadOutput) yield { type: 'restart' };
    const from = ref ?? chain[0];
    if (error.code === 'context_too_long' && !turn.squeezed) {
      // The estimate was too low, by at least this much (rule 13).
      turn.squeezed = true;
      turn.refusedBy = this.#info(turn.known, from ?? null);
      if (nobody === true) {
        // It fits none of them, so it is made to fit the one with the most room.
        const { run } = turn.ctx;
        const policy = contextPolicy(this.#p.labels.read(run.threadId).labels, run.space);
        for (const r of this.#open(chain, policy)) {
          const info = this.#info(turn.known, r);
          if (info.contextTokens > turn.refusedBy.contextTokens) turn.refusedBy = info;
        }
      } else if (from !== undefined)
        this.#learn(from, { estimate, reported: turn.refusedBy.contextTokens }, 'at_least');
      return null;
    }
    if (!hadOutput || from === undefined || !BROKE_OFF.has(error.code)) return failed(error);
    // An entry without a profile led to the one that broke off, and would lead there again. One of the same model
    // through another sign-in is still good.
    const led = chain.filter((r) => sameModel(r.profile === undefined ? { ...from, ...r } : r, from));
    turn.broken.push(...(led.length > 0 ? led : chain.slice(0, 1)));
    if (chain.every((r) => turn.broken.some((b) => sameModel(b, r)))) {
      if (turn.rounds > 0) return failed(error);
      turn.rounds += 1;
      turn.broken = [];
    }
    return null;
  }

  /** Runs the calls of an answer, or ends the turn. Null: there is something more to ask. */
  async *#answered(
    turn: Turn,
    { ref, output, reason, size }: Extract<Answer, { kind: 'answer' }>,
  ): AsyncGenerator<RuntimeEvent, Done | null> {
    // Another model cannot read the thoughts of the one before (rule 12).
    if (this.#last !== null && !sameModel(this.#last, ref)) this.#history = this.#history.map(withoutState);
    this.#last = ref;
    turn.broken = [];
    if (size !== undefined) this.#learn(ref, size);
    if (output !== null) this.#history = [...this.#history, output];
    if (output?.content.some((b) => b.type === 'text') === true) yield { type: 'answer' };

    const calls = callsOf(output);
    if (calls.length > 0) {
      const results = yield* this.#call(turn, calls);
      if (turn.ctx.signal.aborted) return done('interrupted');
      const wait = waitOf(results);
      if (wait !== null) return wait;
      const content = results.map((r, i) => resultBlock(calls[i]?.id ?? '', r));
      turn.next = [{ role: 'user', content }];
      return null;
    }
    if (output === null && turn.kind === 'attended') {
      if (turn.nudged) {
        const details = { reason: 'empty_answer' };
        return failed({ code: 'provider_error', message: 'the answer was empty', retryable: false, details });
      }
      turn.nudged = true;
      turn.next = [noted(NUDGE)];
      return null;
    }
    if (reason === 'length' && !turn.continued) {
      turn.continued = true;
      turn.next = [noted(GO_ON)];
      return null;
    }
    if (this.#steered.length > 0) return null;
    return this.#ending(turn);
  }

  async *#call(turn: Turn, calls: ToolCall[]): AsyncGenerator<RuntimeEvent, Called[]> {
    const { tools } = this.#here().spec;
    // The executor keeps the order; it is given all of them at once.
    const running = calls.map(({ id, name, args }) => tools.call({ id, name, args }, turn.ctx));
    const ended = Promise.allSettled(running);
    const say = (c: ToolCall, phase: 'started' | 'finished'): RuntimeEvent => ({
      ...{ type: 'tool', callId: c.id, name: c.name, phase, summary: tools.describe(c) },
    });
    for (const c of calls) yield say(c, 'started');
    try {
      const results: Called[] = [];
      for (const [i, c] of calls.entries()) {
        const result = await running[i];
        if (result === undefined) continue;
        results.push(result);
        yield say(c, 'finished');
      }
      return results;
    } finally {
      await ended;
    }
  }

  /** The last look before a turn ends. Null: there is something new to tell the model. */
  async #ending(turn: Turn): Promise<Done | null> {
    const resumed = await this.#here().spec.tools.resume(turn.ctx, { ending: true });
    this.#tell(turn, resumed);
    if (turn.next.length > 0 || this.#steered.length > 0) return null;
    return waitOf(resumed.map((r) => r.result)) ?? done('end');
  }

  /** Puts what became of calls that the model believes are waiting into the next step. */
  #tell(turn: Turn, resumed: readonly Resumed[]): void {
    for (const r of resumed) {
      if (!r.late || r.result.wait !== undefined) continue;
      turn.next = joined(turn.next, lateNote(r));
      turn.told.push((t) => r.told(t));
    }
  }

  // -- What is known

  #here(): { spec: SessionSpec; session: Session; prefix: Prefix } {
    if (this.#spec === null || this.#session === null || this.#prefix === null)
      throw new XinuError('conflict', 'the session has not started');
    return { spec: this.#spec, session: this.#session, prefix: this.#prefix };
  }

  #learn(ref: ModelRef, s: { estimate: number; reported: number }, how?: 'at_least'): void {
    if (s.estimate <= 0) return;
    const key = `${ref.provider}/${ref.model}`;
    const seen = Math.max(s.reported / s.estimate, how === 'at_least' ? (this.#ratios.get(key) ?? 1) : 0);
    this.#ratios.set(key, Math.min(RATIO.most, Math.max(RATIO.least, seen)));
  }

  /** Limits in tokens of the provider, as tokens of the estimate. */
  #estimated(l: ContextLimits, m: ModelInfo): ContextLimits {
    const ratio = this.#ratios.get(`${m.provider}/${m.model}`) ?? 1;
    const of = (n: number): number => Math.floor(n / ratio);
    return {
      ...{ output: l.output, betweenTurns: of(l.betweenTurns), withinRun: of(l.withinRun) },
      ...{ request: of(l.request), log: of(l.log), owner: of(l.owner), recent: of(l.recent) },
    };
  }
}

const NOBODY = { provider: '', model: '' };
const infoOf = (known: readonly ModelInfo[], ref: ModelRef | null): ModelInfo | undefined =>
  known.find((m) => m.provider === ref?.provider && m.model === ref.model);
