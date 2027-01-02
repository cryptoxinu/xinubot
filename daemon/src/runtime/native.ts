import type { ErrorBody } from '@xinu/proto';
import { BROKE, SILENT } from '../engine/again.ts';
import type { Reader } from '../engine/rows.ts';
import { LeaseLost, LegEnded, type Run, type RunContext } from '../engine/types.ts';
import { XinuError, errorFields } from '../errors.ts';
import type { Lost } from '../models/errors.ts';
import type { ContextPolicy, ModelControl, ModelInfo, ModelRef, Skipped } from '../models/types.ts';
import { PER_REQUEST, type Pictures } from '../pictures/types.ts';
import { automationForbidsTools } from '../policy/settings.ts';
import { prefixTokens } from '../prompt/estimate.ts';
import type { Prefix } from '../prompt/types.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { refOf } from '../tools/outcome.ts';
import type { Called, Resumed, ToolCall } from '../tools/types.ts';
import { type Answer, ask } from './answer.ts';
import { type CompactionParts, Compactor, afterNotes, cutPoint, keepWhole } from './compaction.ts';
import {
  declinedBefore,
  declinedHere,
  declinesOf,
  doneSince,
  isSameModel,
  turnedDown,
  turnsDown,
  wishIn,
} from './declined.ts';
import type { Held } from './held.ts';
import { type Judging, isFine } from './judging.ts';
import { type StoredStep, goesOn, isAnsweredByCode, marked, sameModel, unique } from './context.ts';
import { type Whole, fit, leastTokens } from './fit.ts';
import {
  type Entry,
  type Part,
  beginsRun,
  callsOf,
  fromOwner,
  has,
  joined,
  labelsOf,
  labelsOfParts,
  noted,
  plainText,
  resultPart,
  splitResults,
  tokensOf,
  userEntry,
  withVolatile,
  withoutState,
} from './history.ts';
import { type ContextLimits, type RunKind, contextLimits } from './limits.ts';
import { PictureReader } from './picture-reader.ts';
import { hasPicture, picturesIn, readAs, seenNow, seenOnce, withLines, withoutPictures } from './pictures.ts';
import { checked, contextPolicy, openNow } from './provider-check.ts';
import type { ResolveModels } from './resolve-models.ts';
import { readTo } from './input.ts';
import { linkedInput } from './linked-input.ts';
import { lateNote, resultsFor } from './results.ts';
import type { Session } from './session.ts';
import type {
  AgentRuntime,
  RuntimeEvent,
  SessionHandle,
  SessionSpec,
  TurnInput,
  WhoAnswered,
} from './types.ts';

/** Of a model that the catalogue does not know. */
export const UNKNOWN = {
  contextTokens: 32_000,
  maxOutputTokens: 4_000,
  capabilities: [],
  priced: false,
  efforts: [],
};
/** How far what a provider counts may lie from the estimate. */
const RATIO = { least: 0.5, most: 4 };
const ASKS_ON = {
  nudge: ': your last answer was empty. Answer the owner now, or use a tool.',
  go_on:
    ': your last answer reached its limit. Go on exactly where it stopped, without repeating anything, and come to an end soon.',
} as const;

export interface NativeParts extends CompactionParts {
  /** Its background models write what a compaction keeps. */
  resolveModels: ResolveModels;
  /** Says which entry of a chain would be asked now, and what each sign-in offers. */
  control: () => ModelControl | null;
  /** L48. Without it a picture is a file that nobody reads. */
  pictures: () => Pictures | null;
  /** When the owner last chose the model that a run begins with; 0 when they never did. */
  chosenAt: (r: Reader, run: Run) => number;
  /** What becomes of an answer that may turn the order down. */
  judging: Judging;
  /** The models of this host itself that this bot may have, for a talk with numbers from Apple Health (R-642). */
  ownModels?: (bot: string) => ModelRef[];
  /** Whether the bot may ask this model at all: one that is kept to an agent asks no other (R-736). */
  mayAsk?: (bot: string, ref: ModelRef) => boolean;
}

/** Of the size that a provider refused, what its model counts as taking from then on (rule 13). */
const AFTER_REFUSAL = 0.75;
/** Of the room for a message, what the owner is told, as another may be made of longer characters. */
const TOLD_ROOM = 0.9;
/** Characters. With less than this the message is not what is too long. */
const LEAST_ROOM = 200;
/** Without the owner's own words in front, notes and the recent end get no more than what is left. */
const START = ['log', 'owner', 'recent'] as const;

/** After one of these another model may make the same step. */
const BROKE_OFF: ReadonlySet<string> = new Set([
  ...['provider_error', 'provider_capacity', 'provider_quota', 'provider_auth', 'timeout'],
]);
/** After one of these the models that need a shorter context are asked. */
const PASSES_ON: ReadonlySet<string> = new Set([
  ...BROKE_OFF,
  ...['price_unknown', 'unsupported', 'provider_not_allowed'],
]);

/** With one of these a lost request is what the owner has to know; any other tells more by itself. */
const MAY_BE_LOST: ReadonlySet<string> = new Set(['provider_error', 'provider_capacity', 'timeout']);

/** What may be asked next: `chain` can take the context as it is, `later` only a shorter one. */
interface Step {
  chain: ModelRef[];
  later: ModelRef[];
  limits: ContextLimits;
  /** All of them can see a picture. */
  sees: boolean;
}
/** What is under way in one `send`. */
interface Turn {
  input: TurnInput;
  /** Its signal ends also when this runtime is interrupted. One object for all calls of the turn. */
  ctx: RunContext;
  kind: RunKind;
  known: ModelInfo[];
  /** The first request of the run is still to come. */
  first: boolean;
  /** The time, the rules and what is recalled, until a step has kept them. */
  volatile: readonly Part[];
  /** What the next step adds, what it tells of, and the whole of what was cut in it. */
  next: Entry[];
  told: ((t: Tx) => void)[];
  wholes: Whole[];
  /** The entries of the chain whose answer broke off in this round. */
  broken: ModelRef[];
  /** Those that cannot take this step, however much of it is shortened. */
  small: ModelRef[];
  /** Who answered in the background since the last step. */
  beside: WhoAnswered[];
  /** New pictures that code has read, and those of them that a model has to see. */
  read: Set<string>;
  shown: Set<string>;
  rounds: number;
  /** In this step a request has no whole answer, and with `isPaid` one of those may be billed. */
  lost: Lost | null;
  isPaid: boolean;
}
type Done = Extract<RuntimeEvent, { type: 'done' | 'waiting' }>;

const done = (reason: 'end' | 'interrupted'): Done => ({ type: 'done', reason });
const failed = (error: ErrorBody): Done => ({ type: 'done', reason: 'error', error });
const errorBody = (e: unknown): ErrorBody =>
  e instanceof XinuError
    ? {
        ...{ code: e.code, message: e.message, retryable: e.retryable },
        // Keep the error's details (e.g. the limit an out_of_budget refusal names), as the plan lane does: the worker
        // needs them to tell a budget wait from a terminal failure (BR8-4).
        ...(e.details !== undefined ? { details: e.details } : {}),
      }
    : { code: 'provider_error', message: `the turn failed: ${errorFields(e).error}`, retryable: false };

/** What the turn waits for, when one of these calls waits. */
function waitOf(results: readonly Called[]): Done | null {
  const r = results.find((x) => x.wait !== undefined);
  if (r?.wait === undefined) return null;
  const { needs, expiresAt } = r.wait;
  return { type: 'waiting', needs, stepId: r.stepId, ref: refOf(r.stepId, r.wait), expiresAt };
}

/** Xinu Bot's own agent loop: a model, its tools, and the conversation as the rows of the store keep it. */
export class NativeRuntime implements AgentRuntime {
  readonly #p: NativeParts;
  readonly #compactor: Compactor;
  readonly #reader: PictureReader;
  readonly #stop = new AbortController();
  /** What the owner sent while a turn was under way. */
  readonly #steered: Part[] = [];
  readonly #ratios = new Map<string, number>();
  #spec: SessionSpec | null = null;
  #session: Session | null = null;
  #prefix: Prefix | null = null;
  #history: Entry[] = [];
  /** Notes of pictures that stand in the history since the last step was kept. */
  #notes: Record<string, string> = {};
  /** The entry up to which a provider has the conversation, as it has answered a request that was marked there. */
  #cached = -1;
  /** The model that answered last in this run (rule 12). */
  #last: ModelRef | null = null;
  /** Windows that refusals have taught, by model, in its own tokens. They hold for the run. */
  readonly #windows = new Map<string, number>();
  /** Refused twice as too long: not asked again in this run. */
  readonly #refused: ModelRef[] = [];
  /** Those that have turned the order down (R-547): not asked again in this run, through no sign-in. */
  #declined: ModelRef[] = [];
  /** The same of the runs before, whose order this one takes up again. */
  #before: ModelRef[] = [];
  /** Those that turned something else down in this talk: asked last. */
  #touchy: ModelRef[] = [];

  constructor(p: NativeParts) {
    this.#p = p;
    this.#compactor = new Compactor(p);
    this.#reader = new PictureReader(p);
  }

  async start(spec: SessionSpec): Promise<SessionHandle> {
    this.#session = await this.#p.sessions.current(spec.threadId);
    if (this.#session?.id !== spec.sessionId) throw new XinuError('conflict', 'this session is over');
    this.#spec = spec;
    this.#prefix = spec.prefix;
    // The plan lane keeps a call and its result in one assistant entry; the native lane keeps the result in a user
    // entry right behind the call. On a takeover (fallback to the next model) split them so finished work is read as
    // answered, not as not started (LN-29).
    this.#history = splitResults(spec.history);
    this.#cached = this.#history.findIndex((e) => e.mark === true);
    return { sessionId: spec.sessionId, resumed: spec.history.length > 0 };
  }
  steer(parts: Part[]): void {
    this.#steered.push(...parts);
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
      // Not the end of the work: whoever runs it in legs begins the next one.
      if (e instanceof LegEnded) throw e;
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
      ...{
        first: !mine,
        volatile: input.volatile,
        next: input.input,
        told: [],
        wholes: [],
        broken: [],
        small: [],
        beside: [],
        read: new Set(),
        shown: new Set(),
        rounds: 0,
        lost: null,
        isPaid: false,
      },
    };
    if (tail?.step.size !== undefined && tail.step.ref !== null) this.#learn(tail.step.ref, tail.step.size);
    [this.#before, this.#touchy] = store().readTx((r) => [
      declinedBefore(r, ctx.run),
      declinedHere(r, ctx.run, this.#p.chosenAt(r, ctx.run)),
    ]);
    if (mine) {
      // The owner can have kept the bot to another agent since.
      const { ref } = tail.step;
      const isOfChoice = ref !== null && spec.chain.some((r) => speaksFor(r, ref) || sameModel(r, ref));
      const isOpen =
        ref !== null &&
        this.#p.mayAsk?.(spec.bot, ref) !== false &&
        (isOfChoice || (spec.isAlone !== true && spec.isNext !== true));
      this.#last ??= isOpen ? ref : null;
      this.#declined = store().readTx((r) => declinesOf(r, ctx.run.id).map((d) => d.ref));
      // The process ended between the refusal and what follows from it. An order that nobody could judge goes nowhere.
      const { declined } = tail.step;
      if (declined !== undefined && !(isFine(declined.verdict) && this.#mayGoOn(turn)))
        return this.#turnedDown();
    }
    // Whoever was to be told of it may not have been, when the process ended right after the answer.
    if (mine && tail.step.ref !== null)
      yield { type: 'answered', ref: tail.step.ref, passed: [], seen: this.#sees(turn, tail.step.ref) };

    const resumed = await spec.tools.resume(ctx);
    const wait = waitOf(resumed.map((r) => r.result));
    if (wait !== null) return wait;
    this.#tell(turn, resumed);
    const calls = callsOf(this.#history.at(-1));
    if (calls.length > 0) {
      const results = [...resultsFor(store(), { calls, tail, resumed }), ...this.#aside(turn, calls.length)];
      const [head, ...rest] = turn.next;
      turn.next =
        head?.role === 'user'
          ? [{ ...head, parts: [...results, ...head.parts] }, ...rest]
          : [userEntry(...results), ...turn.next];
    } else {
      // A purge has taken the calls, and what came of them is still news.
      const news = resumed.filter((r) => !r.late && r.result.wait === undefined);
      for (const r of news) turn.next = joined(turn.next, lateNote(r));
    }
    // The answer was complete, and what follows from it is still to come: another question, or the end of the run.
    if (mine && calls.length === 0 && tail.step.ref !== null) {
      const end = await this.#follow(turn, tail.step);
      if (end !== null) return end;
    }

    for (;;) {
      if (ctx.signal.aborted) return done('interrupted');
      const step = await this.#prepare(turn);
      if (ctx.signal.aborted) return done('interrupted');
      for (const a of turn.beside.splice(0)) yield { type: 'answered', ...a, seen: false, background: true };
      if ('type' in step) return step;
      const answer = yield* this.#ask(turn, step);
      if (answer.kind === 'stopped') {
        if (answer.output !== null) yield { type: 'answer' };
        return done('interrupted');
      }
      if (answer.kind === 'failed') {
        const end = yield* this.#failed(turn, step, answer);
        // When nobody can be asked after a refusal, the owner reads of the refusal.
        const isAfter = this.#declined.length > 0 && !this.#hasWorked() && PASSES_ON.has(answer.error.code);
        if (end !== null) return isAfter ? this.#turnedDown() : end;
        continue;
      }
      if (answer.held !== undefined) {
        const end = yield* this.#judged(turn, answer.held, answer);
        if (end === 'again') continue;
        if (end !== null) return end;
      }
      const end = yield* this.#answered(turn, answer);
      if (end !== null) return end;
    }
  }

  // -- One step

  /**
   * Makes the context fit the first model that would be asked (rules 12, 28). Others stand behind it only when they
   * would take the same request; the rest wait for a compaction of their own, so nobody is asked to find out.
   */
  async #prepare(turn: Turn): Promise<Step | Done> {
    const { spec } = this.#here();
    const compacted = new Set<string>();
    this.#picturesSeen();
    for (;;) {
      turn.input.look();
      turn.next = withLines(joined(turn.next, this.#steered.splice(0)), this.#p.store);
      await this.#readPictures(turn);
      if (turn.ctx.signal.aborted) return done('interrupted');
      const shows = [...this.#history, ...turn.next].some(hasPicture);
      const sees = (r: ModelRef): boolean => this.#canSee(turn, r);
      const chosen = shows ? (spec.vision ?? []) : [];
      const policy = this.#policy(turn);
      // With a number from Apple Health only a model on this host may go on, also one that nobody has put into a chain.
      const own = this.#ownFor(policy);
      const wanted = unique([...chosen, ...(this.#last === null ? [] : [this.#last]), ...spec.chain, ...own]);
      const passed = [...turn.broken, ...turn.small, ...this.#refused];
      const open = wanted.filter((r) => !passed.some((b) => sameModel(b, r)) && !this.#hasDeclined(r));
      const rest = [...open.filter((r) => !this.#isTouchy(r)), ...open.filter((r) => this.#isTouchy(r))];
      // A new picture goes to a model that can see it, when there is one.
      const chain = shows ? [...rest.filter(sees), ...rest.filter((r) => !sees(r))] : rest;
      const left = checked(this.#p.allowed(), chain, policy).chain;
      const [now] = this.#open(chain, policy);
      const at = left.findIndex((r) => now !== undefined && speaksFor(r, now));
      const first = left[at];
      if (now === undefined || first === undefined) {
        if (turn.small.length > 0) return this.#tooLong(turn);
        // Nobody may see it: the request is refused with the names of the spaces, and none leaves.
        const limits = this.#limits(turn, this.#info(turn.known, null));
        return { chain, later: [], limits, sees: false };
      }
      if (shows && (await this.#lookBefore(turn, sees(now) ? left.filter(sees) : null, policy))) continue;
      const info = this.#info(turn.known, now);
      const key = nameOf(first);
      const room = await this.#room(turn, info, !compacted.has(key));
      if (turn.ctx.signal.aborted) return done('interrupted');
      if (room === 'compacted') {
        // With other labels others may be allowed.
        compacted.add(key);
        continue;
      }
      if (room === 'too_small') {
        turn.small.push(first);
        continue;
      }
      const limits = this.#limits(turn, info);
      const infos = left.map((r) => this.#info(turn.known, r));
      const same = (r: ModelRef): boolean => !shows || sees(r) === sees(now);
      const takes = (i: number): boolean =>
        i === at || (same(left[i] ?? first) && this.#takes(turn, infos[i] ?? info, limits.output));
      const end = left.findIndex((_, i) => i > at && !takes(i));
      const fits = left.map((_, i) => (end < 0 || i < end) && takes(i));
      return {
        ...{ chain: left.filter((_, i) => fits[i]), later: left.filter((_, i) => !fits[i]), limits },
        sees: sees(now),
      };
    }
  }

  /** Has code read the pictures that are new. Those that no model has to see stand there as their words from now on. */
  async #readPictures(turn: Turn): Promise<void> {
    const pictures = this.#p.pictures();
    const { run, signal } = turn.ctx;
    const fresh = picturesIn([...this.#history.filter((e) => e.seen !== true), ...turn.next]).filter(
      ({ blob }) => !turn.read.has(blob),
    );
    if (fresh.length > 0 && pictures !== null)
      for (const blob of await pictures.admit(fresh, this.#place(turn), signal)) turn.shown.add(blob);
    for (const { blob } of fresh) turn.read.add(blob);
    if (fresh.length > 0 && pictures === null)
      this.#p.log().info('runtime.pictures_off', { run: run.id, pictures: fresh.length });
    turn.next = this.#asRead(turn, turn.next);
  }
  #place({ ctx: { run } }: Turn): { threadId: string; space: string; runId: string } {
    return { threadId: this.#here().spec.threadId, space: run.space, runId: run.id };
  }
  /** With the note of each picture that no request is to show. */
  #asRead(turn: Turn, entries: readonly Entry[]): Entry[] {
    const note = this.#p.pictures() === null ? null : (blob: string) => this.#noteOf(blob);
    return readAs(entries, (blob) => note !== null && turn.shown.has(blob), note);
  }
  #noteOf(blob: string): string | undefined {
    return this.#p.noteOf(blob, this.#here().spec.threadId);
  }

  /**
   * What has to be looked at before this request goes out (rule 15): the pictures that are too many for it, and all of
   * them when who answers sees none. `seers`: the models of this conversation that see, or null. True when something
   * has changed, so that the step is made again.
   */
  async #lookBefore(turn: Turn, seers: ModelRef[] | null, policy: ContextPolicy): Promise<boolean> {
    const pictures = this.#p.pictures();
    const all = [...this.#history, ...turn.next];
    const open = picturesIn(all)
      .map(({ blob }) => blob)
      .filter((blob) => turn.shown.has(blob));
    if (pictures === null || open.length === 0) return false;
    const place = this.#place(turn);
    const before = seers === null ? open : open.slice(0, -PER_REQUEST);
    if (before.length > 0) {
      const { isAlone } = this.#here().spec;
      const chain =
        seers ??
        (isAlone === true
          ? { none: 'no_model' as const }
          : await pictures.seeing(policy, { ...place, bot: turn.ctx.run.bot }));
      if ('none' in chain) for (const blob of before) pictures.described(blob, place, { state: chain.none });
      else
        await this.#reader.look(pictures, {
          ...{ ctx: turn.ctx, sessionId: this.#here().session.id, place, blobs: before, entries: all, chain },
          astray: turn.input.astray,
          answered: (a) => void turn.beside.push(a),
        });
      for (const blob of before) turn.shown.delete(blob);
    } else {
      const granted = pictures.claim(open, place, 'turn');
      if (granted.size === open.length) return false;
      for (const blob of open) if (!granted.has(blob)) turn.shown.delete(blob);
    }
    turn.next = this.#asRead(turn, turn.next);
    return true;
  }

  #canSee(turn: Turn, r: ModelRef): boolean {
    return this.#info(turn.known, r).capabilities.includes('images');
  }
  /** Whether this model sees a picture of the conversation. */
  #sees(turn: Turn, r: ModelRef): boolean {
    return this.#history.some(hasPicture) && this.#canSee(turn, r);
  }
  /** Those that were left in this step before the client was asked. */
  #left(turn: Turn, seen: boolean): Skipped[] {
    const all = (refs: readonly ModelRef[], why: Skipped['why'], detail: string): Skipped[] =>
      refs.map((ref) => ({ ref, why, detail }));
    const blind = seen ? this.#here().spec.chain.filter((r) => !this.#canSee(turn, r)) : [];
    return [
      ...all([...this.#declined, ...this.#touchy], 'declined', 'it turned the order down'),
      ...all(turn.broken, 'failed', 'its answer broke off'),
      ...all([...turn.small, ...this.#refused], 'too_long', 'the talk is too long for it'),
      ...all(blind, 'unsupported', 'it reads no pictures'),
    ];
  }

  /** From now on the text of each picture that a model has answered to stands in its place. */
  #picturesSeen(): void {
    this.#history = seenOnce(this.#history, (blob) => {
      const note = this.#notes[blob] ?? this.#noteOf(blob);
      if (note !== undefined) this.#notes[blob] = note;
      return note;
    });
  }

  /** What a model must be allowed to see: the conversation, and what the next request adds to it (rule 7). */
  #policy(turn: Turn): ContextPolicy {
    const { labels } = this.#p.labels.read(this.#here().spec.threadId);
    const added = unionLabels(labelsOf(turn.next), labelsOfParts([...turn.volatile, ...this.#steered]));
    return contextPolicy(unionLabels(labels, added), turn.ctx.run.space);
  }

  /** The models of this host, for a context that no other may see. They need not be in the chain of the bot (R-642). */
  #ownFor(policy: ContextPolicy): ModelRef[] {
    return policy.health && this.#here().spec.isAlone !== true
      ? (this.#p.ownModels?.(this.#here().spec.bot) ?? [])
      : [];
  }

  /** Those that would be asked now: one that cools off or may not see the context does not set the limits. */
  #open(chain: ModelRef[], policy: ContextPolicy): ModelRef[] {
    return openNow(this.#p, chain, policy);
  }
  /** What is known of a model, with the window that its refusals have taught. */
  #info(known: readonly ModelInfo[], ref: ModelRef | null): ModelInfo {
    const own = ref?.profile === undefined ? [] : (this.#p.control()?.models(ref.profile) ?? []);
    const info = infoOf(own, ref) ?? infoOf(known, ref) ?? { ...UNKNOWN, ...NOBODY, ...ref };
    const taught = this.#windows.get(modelKey(info)) ?? Infinity;
    return { ...info, contextTokens: Math.min(info.contextTokens, taught) };
  }
  /** Limits in tokens of the provider, as tokens of the estimate. */
  #limits(turn: Turn, m: ModelInfo): ContextLimits {
    const ratio = this.#ratios.get(modelKey(m)) ?? 1;
    const l = contextLimits(m, turn.kind, prefixTokens(this.#here().prefix) * ratio);
    const of = (n: number): number => Math.floor(n / ratio);
    return {
      ...{ output: l.output, betweenTurns: of(l.betweenTurns), withinRun: of(l.withinRun) },
      ...{ request: of(l.request), log: of(l.log), owner: of(l.owner), recent: of(l.recent) },
    };
  }

  /** What the next request takes, and what this model may be given. */
  #measure(turn: Turn, info: ModelInfo, next: readonly Entry[] = turn.next) {
    const { prefix } = this.#here();
    const limits = this.#limits(turn, info);
    const fixed = prefixTokens(prefix);
    const volatile = tokensOf(withVolatile([], turn.volatile));
    const free = Math.max(0, limits.request - fixed - volatile);
    const all = [...this.#history, ...next];
    const history = afterNotes(this.#history);
    const old = tokensOf(history.slice(0, cutPoint(history, limits.recent)));
    const full = turn.first ? limits.betweenTurns : limits.withinRun;
    // A compaction that could drop less than it would write is not worth its price.
    const due = fixed + tokensOf(all, 'volatile', 'rules') > full && old > limits.log + limits.owner;
    return { limits, free, due, fits: tokensOf(all) <= free };
  }
  #takes(turn: Turn, info: ModelInfo, output: number): boolean {
    const { limits, due, fits } = this.#measure(turn, info);
    return fits && !due && limits.output >= output;
  }

  /** Makes the next request small enough for this model, by cutting what is new and by one compaction. */
  async #room(turn: Turn, info: ModelInfo, mayCompact: boolean): Promise<'fits' | 'compacted' | 'too_small'> {
    const { prefix, session } = this.#here();
    const { limits, free } = this.#measure(turn, info);
    const asked = turn.first ? undefined : this.#history.findLast(beginsRun);
    // What stays whatever is done: the owner's words of this run.
    const least = leastTokens(turn.next) + leastTokens(asked === undefined ? [] : [asked]);
    if (least > free) return 'too_small';
    const target = Math.max(Math.floor(free / 2), free - tokensOf(this.#history));
    const { entries: next, wholes } = fit(turn.next, target);
    const { due, fits } = this.#measure(turn, info, next);
    if (fits && (!due || !mayCompact)) {
      turn.next = next;
      turn.wholes.push(...wholes);
      return 'fits';
    }
    if (!mayCompact) return 'too_small';

    // Beside a long message of the owner the start of the new session is smaller.
    const start = START.reduce((n, k) => n + limits[k], 0);
    const share = Math.min(1, Math.max(0, free - tokensOf(next)) / Math.max(1, start));
    const smaller = Object.fromEntries(START.map((k) => [k, Math.floor(limits[k] * share)]));
    const made = await this.#compactor.compact({
      ...{ ctx: turn.ctx, session, prefix, history: this.#history, next },
      ...{ limits: { ...limits, ...smaller } },
      ...{ begun: !turn.first, background: await this.#background(turn) },
      answered: ({ ref, passed }) => void turn.beside.push({ ref, passed }),
    });
    if (made !== null) {
      this.#session = made.session;
      this.#prefix = made.session.prefix;
      this.#history = made.history;
      this.#cached = -1;
      this.#notes = {};
    }
    return 'compacted';
  }

  /** The end when the owner's own words fit no model that may be asked. They count as read, as the owner is told. */
  #tooLong(turn: Turn): Done {
    const code = 'context_too_long';
    // Also what came while the run was at work: unread, it would be refused once more by a run of its own.
    if (turn.first || turn.next.some((e) => fromOwner(e) || has(e, 'tapped')))
      turn.ctx.commit((t) => turn.input.take(t));
    // A window that a refusal has taught is no size to tell the owner.
    const known = turn.small.filter((r) => !this.#windows.has(modelKey(r)));
    if (known.length === 0) return failed({ code, message: 'no model has the room', retryable: false });
    const own = tokensOf(turn.next);
    const blocks = turn.next.flatMap((e) => e.parts.map((p) => p.block));
    const letters = plainText(blocks).length;
    const room = Math.max(...known.map((r) => this.#measure(turn, this.#info(turn.known, r)).free));
    const maxChars = roundDown((room * TOLD_ROOM * letters) / Math.max(1, own));
    // The texts that stand before every message fill the window alone, so no shorter message would help.
    if (maxChars < LEAST_ROOM) {
      const names = [...new Set(known.map((r) => r.model))].join(' and ');
      const message = `What this bot is told before every message is too long for ${names}, whatever you write. Choose a model that reads more at once, or shorten the bot's instructions, rules or memory.`;
      return failed({ code, message, retryable: false, details: { ownText: true } });
    }
    const message = `This message is too long for the models that are allowed here. It may have at most about ${maxChars.toLocaleString('en-US')} characters.`;
    return failed({ code, message, retryable: false, details: { maxChars } });
  }

  async #background(turn: Turn): Promise<{ chain: ModelRef[]; info: ModelInfo } | null> {
    try {
      const { run } = turn.ctx;
      const policy = this.#policy(turn);
      const { isAlone, chain: named } = this.#here().spec;
      // What was asked of one model goes to no other, for a note of it neither (R-736).
      const wanted =
        isAlone === true
          ? named
          : [...(await this.#p.resolveModels('background', run)), ...this.#ownFor(policy)];
      const [first] = this.#open(wanted, policy);
      if (first === undefined) return null;
      return { chain: checked(this.#p.allowed(), wanted, policy).chain, info: this.#info(turn.known, first) };
    } catch (e) {
      this.#p.log().error('runtime.background', e, { run: turn.ctx.run.id });
      return null;
    }
  }

  async *#ask(turn: Turn, o: Step): AsyncGenerator<RuntimeEvent, Answer> {
    const { input, ctx } = turn;
    const { prefix, session, spec } = this.#here();
    return yield* ask(this.#p, {
      ...{ ctx, chain: o.chain, left: turn.broken, astray: input.astray, signal: ctx.signal },
      holds: (output, reason) => {
        const { done } = doneSince(this.#history, (c) => spec.tools.reads(c));
        return turnsDown(output, reason, { order: wishIn(this.#history), done });
      },
      request: {
        tools: prefix.tools,
        system: prefix.system,
        maxOutputTokens: o.limits.output,
        ...(spec.effort === undefined ? {} : { effort: spec.effort }),
      },
      keep: (t, stepId) => {
        // It hands over by `steer` what has come since the turn began, so that nothing is marked and not shown.
        input.take(t);
        const now = { at: this.#p.clock.now(), run: ctx.run.id };
        // A picture that came in this moment was not read, so no model sees it now.
        const all = withLines(joined(turn.next, this.#steered.splice(0)), this.#p.store);
        const news = this.#asRead(turn, all);
        const added = withVolatile(news, turn.volatile).map((e) => ({ ...e, ...now }));
        for (const told of turn.told.splice(0)) told(t);
        const labels = unionLabels(this.#p.labels.read(spec.threadId).labels, labelsOf(added));
        const wholes = turn.wholes.splice(0);
        keepWhole(t, this.#p.blobs(), wholes, { holder: stepId, threadId: spec.threadId, labels });
        const alone = turn.volatile.length > 0 && !this.#history.some((e) => has(e, 'volatile'));
        this.#history = [...this.#history, ...added];
        const notes = this.#notes;
        this.#notes = {};
        turn.next = [];
        turn.volatile = [];
        turn.first = false;
        const end = this.#history.length - 1;
        const entries = marked(this.#history, this.#cached, end);
        return {
          step: {
            ...{ v: 2, sessionId: session.id, ref: null, input: added, output: null },
            through: readTo(t, ctx.run.id),
            ...(alone ? { alone: true } : {}),
            ...(Object.keys(notes).length === 0 ? {} : { notes }),
            ...(wholes.length === 0 ? {} : { holds: wholes.map((w) => w.sha256) }),
          },
          entries: o.sees
            ? seenNow(this.#asRead(turn, entries))
            : withoutPictures(entries, (b) => this.#noteOf(b)),
        };
      },
    });
  }

  /** Null: the step is made again. */
  *#failed(
    turn: Turn,
    { chain, later }: Step,
    { error, ref, hadOutput, nobody, estimate, lost, paid = [] }: Extract<Answer, { kind: 'failed' }>,
  ): Generator<RuntimeEvent, Done | null> {
    if (hadOutput) yield { type: 'restart' };
    turn.lost = lost ?? turn.lost;
    turn.isPaid ||= paid.length > 0;
    const from = ref ?? chain[0];
    if (from === undefined) return failed(error);
    if (error.code === 'context_too_long') {
      this.#teach(nobody === true ? chain : [from], estimate);
      return this.#anyLeft(turn) ? null : failed(error);
    }
    if (!hadOutput) {
      // The client has tried those that would take this request. The others get a shorter one.
      if (later.length === 0 || !PASSES_ON.has(error.code)) return this.#given(turn, error);
      turn.broken.push(...chain);
      return null;
    }
    if (!BROKE_OFF.has(error.code)) return failed(error);
    // An entry without a profile led to the one that broke off, and would lead there again. One of the same model
    // through another sign-in is still good.
    const led = chain.filter((r) => speaksFor(r, from));
    turn.broken.push(...(led.length > 0 ? led : chain.slice(0, 1)), ...paid);
    if ([...chain, ...later].every((r) => turn.broken.some((b) => sameModel(b, r)))) {
      // What may be billed is not sent a second time unless the owner says so.
      if (turn.rounds > 0 || turn.isPaid) return this.#given(turn, error);
      turn.rounds += 1;
      turn.broken = [];
    }
    return null;
  }

  /** Nobody is left for the step. Where a request was lost on the way, the owner is told that and may try again. */
  #given({ lost }: Turn, error: ErrorBody): Done {
    if (lost === null || !MAY_BE_LOST.has(error.code)) return failed(error);
    return failed({ ...error, details: { ...error.details, reason: lost === 'silent' ? SILENT : BROKE } });
  }

  /** A model that finds a request too long gets a shorter one once, and after a second refusal none (rule 13). */
  #teach(refs: readonly ModelRef[], estimate: number): void {
    for (const r of refs) {
      const key = modelKey(r);
      if (this.#windows.has(key)) this.#refused.push(r);
      const size = estimate * (this.#ratios.get(key) ?? 1);
      this.#windows.set(key, Math.floor(Math.min(this.#windows.get(key) ?? Infinity, size) * AFTER_REFUSAL));
    }
  }
  /** Whether any model that may see the context has not refused it twice. */
  #anyLeft(turn: Turn): boolean {
    const { spec } = this.#here();
    const policy = this.#policy(turn);
    const wanted = [...(this.#last === null ? [] : [this.#last]), ...spec.chain, ...this.#ownFor(policy)];
    const chain = unique(wanted).filter(
      (r) => !this.#refused.some((x) => sameModel(x, r)) && !this.#hasDeclined(r),
    );
    return checked(this.#p.allowed(), chain, policy).chain.length > 0;
  }

  // -- A model that turns the order down (R-547, point 8)

  /**
   * Null: the answer counts. `again`: the same step goes to the next model that has not turned it down, until none of the
   * owner's chain is left, and that reads nothing of the refusal.
   */
  async *#judged(
    turn: Turn,
    held: Held,
    { ref, output }: Extract<Answer, { kind: 'answer' }>,
  ): AsyncGenerator<RuntimeEvent, Done | 'again' | null> {
    const it = yield* this.#p.judging.look({ ctx: turn.ctx, held, ref, output, history: this.#history });
    if (it === 'stands') return null;
    if (it === 'interrupted') return done('interrupted');
    this.#declined.push(ref);
    return isFine(it.declined) && this.#mayGoOn(turn) ? 'again' : this.#turnedDown();
  }
  #isTouchy(r: ModelRef): boolean {
    return this.#touchy.some((d) => isSameModel(d, r));
  }
  #hasDeclined(r: ModelRef): boolean {
    return [...this.#before, ...this.#declined].some((d) => isSameModel(d, r));
  }
  /** Whether another model has answered in this run since. */
  #hasWorked(): boolean {
    return this.#last !== null && !this.#hasDeclined(this.#last);
  }
  /** Only when somebody of the chain is left who can be asked now. */
  #mayGoOn(turn: Turn): boolean {
    const policy = this.#policy(turn);
    const rest = [...this.#here().spec.chain, ...this.#ownFor(policy)].filter((r) => !this.#hasDeclined(r));
    const { chain } = checked(this.#p.allowed(), rest, policy);
    const choices = this.#p.control()?.choices(chain, policy);
    return choices === undefined ? chain.length > 0 : choices.some((c) => c.skipped === undefined);
  }
  #turnedDown(): Done {
    return failed(turnedDown(this.#declined));
  }

  /** Runs the calls of an answer, or ends the turn. Null: there is something more to ask. */
  async *#answered(
    turn: Turn,
    { ref, output, reason, size, passed }: Extract<Answer, { kind: 'answer' }>,
  ): AsyncGenerator<RuntimeEvent, Done | null> {
    const seen = this.#sees(turn, ref);
    const answered: Extract<RuntimeEvent, { type: 'answered' }> = {
      ...{ type: 'answered', ref, seen, passed: [...this.#left(turn, seen), ...passed] },
    };
    // Another model cannot read the thoughts of the one before (rule 12).
    if (this.#last !== null && !sameModel(this.#last, ref)) this.#history = this.#history.map(withoutState);
    this.#last = ref;
    turn.broken = [];
    [turn.lost, turn.isPaid] = [null, false];
    turn.small = [];
    if (size !== undefined) this.#learn(ref, size);
    // A provider has it now up to where the request had its last mark, and no picture of it is shown again.
    const [end, picture] = [this.#history.length - 1, this.#history.findIndex(hasPicture)];
    this.#cached = picture < 0 ? end : Math.min(end, picture - 1);
    if (picture >= 0) {
      if (seen) this.#sawPictures(turn, ref, output);
      this.#history = this.#history.map((e) => ({ ...e, seen: true }));
    }
    if (output !== null) this.#history = [...this.#history, output];
    if (output?.parts.some((p) => p.block.type === 'text') === true)
      yield { type: 'answer', ref, passed: answered.passed };
    yield answered;

    const calls = callsOf(output);
    if (calls.length > 0) {
      // An unsolicited call must not even look up a deferred tool on a server.
      if (this.#p.store().readTx((r) => automationForbidsTools(r, turn.ctx.run)))
        return failed({ code: 'policy_blocked', message: 'This automation has no tools.', retryable: false });
      const results = yield* this.#call(turn, calls);
      if (turn.ctx.signal.aborted) return done('interrupted');
      const wait = waitOf(results);
      if (wait !== null) return wait;
      const parts = results.map((r, i) => resultPart(calls[i]?.id ?? '', r));
      // Code has told the owner what came of each of them. The next turn reads the results from their rows.
      const isOver = results.length === calls.length && results.every((r) => r.ends === true);
      if (isOver) turn.input.look();
      const end = isOver && this.#steered.length === 0 ? await this.#ending(turn) : null;
      if (end !== null) return end;
      turn.next = [userEntry(...parts, ...this.#aside(turn, calls.length)), ...turn.next];
      return null;
    }
    return this.#follow(turn, { output, reason });
  }

  /** What was said to a request with pictures is kept as said of them. */
  #sawPictures(turn: Turn, by: ModelRef, output: Entry | null): void {
    const text = plainText((output?.parts ?? []).map((p) => p.block).filter((b) => b.type === 'text')).trim();
    for (const { blob } of picturesIn(this.#history))
      if (turn.shown.has(blob))
        this.#p.pictures()?.described(blob, this.#place(turn), {
          ...{ state: 'shown', by },
          ...(text === '' ? {} : { text }),
        });
  }

  /** A word of code beside what these calls have brought. After a crash it is worked out again and is the same. */
  #aside({ ctx }: Turn, calls: number): Part[] {
    const line = this.#p.store().readTx((r) => linkedInput()?.aside(r, ctx.run, calls)) ?? null;
    return line === null ? [] : [line];
  }

  /** What comes after an answer without calls, whether it has just come or a crash came after it. Null: more to ask. */
  async #follow(turn: Turn, step: Pick<StoredStep, 'output' | 'reason'>): Promise<Done | null> {
    const asked = this.#history.findLast((e) => e.role === 'user');
    const speaks =
      turn.kind === 'attended' &&
      !(step.output === null && this.#p.store().readTx((r) => isAnsweredByCode(r, turn.ctx.run.id)));
    const next = goesOn(step, asked, speaks);
    if (next === 'empty') {
      const details = { reason: 'empty_answer' };
      return failed({ code: 'provider_error', message: 'the answer was empty', retryable: false, details });
    }
    if (next !== null) {
      turn.next = [userEntry(noted(next, ASKS_ON[next], NONE), ...turn.next.flatMap((e) => e.parts))];
      return null;
    }
    if (turn.next.length > 0 || this.#steered.length > 0) return null;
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

  #learn(ref: ModelRef, s: { estimate: number; reported: number }): void {
    if (s.estimate <= 0) return;
    this.#ratios.set(modelKey(ref), Math.min(RATIO.most, Math.max(RATIO.least, s.reported / s.estimate)));
  }
}

const modelKey = (r: Pick<ModelRef, 'provider' | 'model'>): string => `${r.provider}/${r.model}`;
const nameOf = (r: ModelRef): string => JSON.stringify([r.provider, r.model, r.profile]);
/** An entry without a profile speaks for every sign-in of its provider. */
const speaksFor = (entry: ModelRef, r: ModelRef): boolean =>
  sameModel(entry.profile === undefined ? { ...r, ...entry } : entry, r);
/** Two figures are enough for the owner. */
const roundDown = (n: number): number => {
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, n))) - 1);
  return Math.floor(n / unit) * unit;
};
export const NOBODY = { provider: '', model: '' };
export const infoOf = (known: readonly ModelInfo[], ref: ModelRef | null): ModelInfo | undefined =>
  known.find((m) => m.provider === ref?.provider && m.model === ref.model);
