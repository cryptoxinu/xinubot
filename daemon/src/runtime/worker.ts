import type { ErrorBody, Labels } from '@xinu/proto';
import { isLost, lostText, offerAgain, takesUp } from '../engine/again.ts';
import { automationWork } from '../engine/module.ts';
import { keepNamed, namedIn, unheardOf } from '../engine/unheard.ts';
import { isBelow } from '../engine/links.ts';
import { PLAN_BUSY, PLAN_QUOTA, quotaRetry } from '../engine/plan-busy.ts';
import { notePlanAsked } from '../engine/plans-asked.ts';
import { findRun, isOwnersTurn } from '../engine/rows.ts';
import type { AutomationWork, ResumedBy, Run, RunContext, RunOutcome, RunWorker } from '../engine/types.ts';
import { LeaseLost, LegEnded, type Legs, type LimitName, PROVIDER } from '../engine/types.ts';
import { putNotice } from '../engine/health.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError, errorFields } from '../errors.ts';
import type { DeltaSink } from '../gateway/ports.ts';
import { listed, speaksFor } from '../model-control/labels.ts';
import type { ModelChoice } from '../model-control/module.ts';
import type { IdPrefix } from '../ids.ts';
import type { AllowedChain, ModelRef } from '../models/types.ts';
import { automationForbidsTools } from '../policy/settings.ts';
import { NO_RULES } from '../prompt/built-in-sources.ts';
import { clockLine, volatileTexts } from '../prompt/volatile.ts';
import type { Tx } from '../store/index.ts';
import type { AnsweredBy } from '../store/messages.ts';
import { IS_CHECKPOINT } from '../store/purge.ts';
import { unionLabels } from '../store/tx.ts';
import { restoredAt } from '../restore/restored.ts';
import type { Executor } from '../tools/executor.ts';
import {
  HEALTH,
  NONE,
  holdsEarlierHealth,
  holdsHealth,
  ofHealthRun,
  withoutHealth,
} from '../tools/labels.ts';
import type { LabelStore } from '../tools/types.ts';
import type { Answers } from '../model-control/types.ts';
import { besideOf } from './beside.ts';
import type { Checkpoints } from './checkpoint.ts';
import { type Contexts, type Tail, hasExpired, isGone, withoutOthers } from './context.ts';
import { DECLINED, isTurnedDown, turnedDown } from './declined.ts';
import {
  type Entry,
  type Part,
  UNKNOWN,
  askedFirst,
  has,
  labelsOf,
  noted,
  textPart,
  userEntry,
} from './history.ts';
import {
  type Unread,
  againNote,
  askedIn,
  entriesFromRows,
  heardStranger,
  leftForLater,
  leftOver,
  orderAgain,
  stoppedNote,
  taskOf,
  unread,
  workedFrom,
} from './input.ts';
import { entriesBefore, openingOfFork } from './forked.ts';
import { type OpeningParts, openingAfter } from './opening.ts';
import { Progress, WAITING_FOR_MODEL } from './progress.ts';
import { HEALTH_STAYS, contextPolicy } from './provider-check.ts';
import type { ModelScope, PickModels, Picked } from './resolve-models.ts';
import { type MakeRuntime, runtimes } from './runtimes.ts';
import type { Citations } from '../web/citations.ts';
import { Screen } from './screen.ts';
import type { Opening, Session, SessionReason } from './session.ts';
import type { CodeWorks } from './code-work.ts';
import type { TurnHandlers } from './turn-handlers.ts';
import type { AgentRuntime, RuntimeEvent, WhoAnswered } from './types.ts';

/** So long after its last request a conversation starts afresh (rule 35). */
const QUIET_MS = 30 * 60_000;

export interface WorkerParts extends OpeningParts {
  executor: Executor;
  contexts: Contexts;
  checkpoints: Checkpoints;
  handlers: TurnHandlers;
  /** Work that was learned before and needs no model (R-381). */
  codeWorks: Pick<CodeWorks, 'run'>;
  need: (module: string) => Promise<'ready' | 'off'>;
  whyOff: (module: string) => string | undefined;
  /** The code of what switched it off. */
  codeOff: (module: string) => ErrorBody['code'] | undefined;
  deltas: () => DeltaSink | null;
  isClosed?: (threadId: string) => boolean;
  pickModels: PickModels;
  /** Tells the owner when another model answers than theirs. */
  choice: () => ModelChoice | null;
  newId: (p: IdPrefix) => string;
  citations?: () => Pick<Citations, 'load' | 'render'> | null;
  /** An answer as the owner's rules for the work of its run want it (L89b). */
  mended?: (r: Pick<Tx, 'prepare'>, runId: string, text: string) => string;
  /**
   * Shortens an over-long history with L05's compactor before the plan (`runtime`) lane starts, so the child's handover
   * carries summarized notes rather than a mere char-cut (N25/LN-17). Only the plan lane is compacted here; the native
   * lane compacts inside its own loop. Returns the new session and history, or null to keep what was loaded. Absent in
   * builds (and tests) that do not wire it.
   */
  compact?: (
    ctx: RunContext,
    session: Session,
    history: Entry[],
  ) => Promise<{ session: Session; history: Entry[] } | null>;
  /**
   * On the lane `runtime`: which model of which of the owner's plans is to answer this run now, and what makes its
   * runtime. Null: none of a plan does, and the run goes on on the lane `native`. Without this the runtime that is
   * registered for the lane is used.
   */
  plan?: (run: Run, chain: readonly ModelRef[], isNext: boolean) => PlanWay | null;
  /** The one filter, to know whether a model may read numbers from Apple Health (R-642). */
  allowed?: () => AllowedChain;
  /** What code says of the numbers that a run has asked for, when no model may go on with them. */
  healthWords?: () => ((r: Pick<Tx, 'prepare'>, run: Run) => string) | null;
  /** No model answers this work of the owner's but a plan that it cannot have now: until when it waits for that (R-718). */
  waitsForPlan?: (run: Run) => { until: number } | null;
  /** Whether there is such a plan, without beginning the wait. */
  wouldWaitForPlan?: (run: Run) => boolean;
  /** Every account of one company that this run could ask is at its limit: what is said then, and when one is back. */
  allHeld?: (run: Run) => { message: string; at?: number } | null;
  /** Whether this model of a plan has turned something down, so that its program is not asked in this run (L42e). */
  passesOver?: (run: Run, ref: ModelRef, chain: readonly ModelRef[]) => boolean;
  /**
   * Why these models may not do this work, or a part of it, for a bot that is kept to one agent. `answers`: what they
   * were chosen for. Null: nothing is in the way.
   */
  astray?: (run: Run, refs: readonly ModelRef[], answers?: Answers) => string | null;
}
/** What a conversation is loaded for. */
interface Loading {
  /** The firing of an automation, which begins anew. */
  work: AutomationWork | null;
  /** The messages that the run answers. */
  mine: readonly string[];
  /** The model that is asked first. */
  first?: ModelRef;
}
/** One model of a plan, and the program that runs it. */
export interface PlanWay {
  ref: ModelRef;
  make: MakeRuntime;
}

/** Runs the turns of a run on the runtime of its lane, and shows and stores what comes of them. */
export class Worker implements RunWorker {
  readonly #p: WorkerParts;

  constructor(p: WorkerParts) {
    this.#p = p;
  }

  async execute(ctx: RunContext): Promise<RunOutcome> {
    const { run } = ctx;
    // What another run began is read by that run, and by the owner who opens it.
    const screen = run.attended || run.link !== undefined ? new Screen(this.#p, ctx) : null;
    try {
      if (await this.#p.handlers.first(ctx)) return { state: 'succeeded' };
      for (let again = false; ; again = true) {
        // From rows, so that a crash in between leads to the same place.
        const waits = ctx.legs === undefined ? null : await this.#between(ctx, ctx.legs, screen);
        if (waits !== null) return waits;
        try {
          const byCode = again ? null : await this.#p.codeWorks.run(ctx);
          if (byCode !== null) return byCode;
          return await this.#execute(ctx, screen, again);
        } catch (e) {
          if (!(e instanceof LegEnded) || ctx.legs === undefined) throw e;
        }
      }
    } catch (e) {
      if (e instanceof LegEnded) throw e;
      if (e instanceof LeaseLost || ctx.signal.aborted) return { state: 'failed', reason: 'interrupted' };
      this.#p.log().error('runtime.run', e, { run: run.id });
      const known = e instanceof XinuError;
      return this.#ended(ctx, screen, {
        // Without the bots every turn breaks somewhere, and the model is not to blame for it.
        code: known ? e.code : (this.#p.codeOff('bots') ?? 'provider_error'),
        message: known ? e.message : errorFields(e).error,
        retryable: false,
        ...(known && e.details !== undefined ? { details: e.details } : {}),
      });
    }
  }

  /**
   * When a leg is over: its checkpoint, and then the next leg with a session of its own (L87). Null: a leg is open. Else
   * the work waits for the owner.
   */
  async #between(ctx: RunContext, legs: Legs, screen: Screen | null): Promise<RunOutcome | null> {
    const over = legs.closed();
    if (over === null) return null;
    screen?.end();
    const { checkpoints, labels, sessions } = this.#p;
    const { run } = ctx;
    const { session, history } = await this.#talk(ctx, { work: null, mine: [] });
    const asked = askedFirst(
      history.filter((e) => e.run === run.id && e.role === 'user' && !has(e, 'result')),
    );
    const volatile = await this.#volatile(run, asked === undefined ? [] : [asked]);
    const at = {
      ...{ ctx, legs, session, history, volatile },
      answered: (a: WhoAnswered) =>
        this.#answered(ctx, { type: 'answered', ...a, seen: false, background: true }, null),
    };
    if (over.digest === undefined) await checkpoints.write(at, over.leg);
    if (ctx.signal.aborted) throw new LeaseLost();
    const opening = await checkpoints.opening(at, over.leg);
    return legs.next((t) => {
      labels.add(t, run.threadId, labelsOf(opening.entries), '');
      const { threadId } = run;
      const { prefix } = session;
      sessions.open(t, {
        ...{ threadId, reason: 'compaction', prefix, labels: labels.read(threadId).labels, opening },
      });
    });
  }

  /** The session in force with its conversation, or one made anew when a purge has taken a part of that. */
  async #talk(ctx: RunContext, o: Loading): Promise<{ session: Session; history: Entry[] }> {
    const { contexts } = this.#p;
    const { id } = ctx.run;
    const session = await this.#session(ctx, o);
    try {
      return this.#marked(ctx, { session, history: await contexts.load(session, id, o.mine) });
    } catch (e) {
      if (!isGone(e)) throw e;
      const next = await this.#open(ctx, 'purge', { before: hasExpired(e) ? session : null, mine: o.mine });
      return this.#marked(ctx, { session: next, history: await contexts.load(next, id, o.mine) });
    }
  }

  /**
   * Whether one of these was for one model alone when a run took it, and the name leads nowhere by now. An order that is
   * taken up again is for that one also when it has answered a part of it before.
   */
  #hasLostNamed(run: Run, ids: readonly string[]): boolean {
    const isForOne = this.#forOne(run);
    return this.#p.store().readTx((r) => {
      const kept = takesUp(run) ? namedIn(r, run.rootId).filter((id) => ids.includes(id)) : [];
      return [...unheardOf(r, ids), ...kept].some((id) => !isForOne(r, id));
    });
  }
  /** The messages that a run answers now, and of an order that it takes up again those of the run that had it first. */
  #mineOf(run: Run, { answers }: Picked): string[] {
    const ids = answers?.ids ?? [];
    if (!takesUp(run)) return ids;
    const asked = this.#p.store().readTx((r) => askedIn(r, run.rootId));
    return [...new Set([...ids, ...asked.map((m) => m.id)])];
  }

  /** The thread lets go of this label with each message of the owner's, and has it again when its talk still holds a number. */
  #marked<T extends { history: Entry[] }>(ctx: RunContext, talk: T): T {
    const { labels } = this.#p;
    const { threadId } = ctx.run;
    const own = labelsOf(talk.history);
    if (holdsHealth(own) && !holdsHealth(labels.read(threadId).labels))
      ctx.commit((t) => labels.add(t, threadId, { ...NONE, private: true, privateSources: [HEALTH] }, ''));
    return talk;
  }
  #holdsHealth({ threadId }: Run): boolean {
    return holdsHealth(this.#p.labels.read(threadId).labels);
  }

  /** `again`: a leg of this worker's went before. */
  async #execute(ctx: RunContext, screen: Screen | null, again: boolean): Promise<RunOutcome> {
    const { run } = ctx;
    const { contexts, need, whyOff, pickModels, clock, log } = this.#p;
    if (runtimes.get(run.lane) === undefined && this.#p.plan === undefined)
      throw new XinuError('unsupported', 'this build has no such runtime');
    if ((await need('models')) === 'off')
      throw new XinuError('provider_error', whyOff('models') ?? 'The models are switched off.');
    // A word of the owner that ends a wait is what the run goes on with, and it has a choice of its own.
    const isNext = !again && ctx.resumed?.by === 'owner_message';
    const talk = await pickModels(roleOf(run), { ...scopeOf(run), itself: true, isNext });
    // Whom they named for an answer looks at its pictures too.
    const vision: Picked =
      talk.isNamed === true
        ? { chain: [], wanted: [] }
        : await pickModels('vision', { ...scopeOf(run), isNext });
    // Written down before anything can go wrong, as nobody else reads those words when that one never answers (R-736).
    const named = talk.isNamed === true ? (talk.answers?.ids ?? []) : [];
    if (named.length > 0) ctx.commit((t) => keepNamed(t, run.id, named));
    // What waits for a run of its own stays unread, also when this one ends before it has asked anybody.
    const waiting = this.#leftBy(run, talk.answers);
    if (waiting.length > 0) ctx.commit((t) => ctx.leaveInputs(t, waiting));
    // The bot is kept to an agent that cannot be had: the owner is told, and nobody else is asked (R-736).
    if (talk.chain.length === 0 && talk.why !== undefined)
      throw new XinuError('provider_not_allowed', talk.why, { bot: run.bot });
    if (talk.isNamed !== true && this.#hasLostNamed(run, talk.answers?.ids ?? []))
      throw new XinuError('provider_not_allowed', NAMED_IS_GONE, { bot: run.bot });
    // Without them a mark stays a mark, and that is no reason not to answer.
    await this.#p
      .citations?.()
      ?.load(run.id)
      .catch((e: unknown) => log().error('runtime.citations', e));

    const work = this.#p.store().readTx((r) => (run.parentId === undefined ? automationWork(r, run) : null));
    const mine = this.#mineOf(run, talk);
    const [first] = talk.chain;
    let { session, history } = await this.#talk(ctx, {
      work,
      mine,
      ...(first === undefined ? {} : { first }),
    });
    if (ctx.resumed?.by === 'crash' && !again) screen?.repair(await contexts.said(run.id));

    // Before the plan lane starts, shorten a history that has grown too long, so the child's handover carries
    // summarized notes rather than a raw char-cut (N25/LN-17, LN-27). A compaction session inherits the old one's
    // `fromSeq`, so unread input the reader later picks up is unaffected. Null keeps what was loaded.
    // An answer by one that was named is shortened by nobody else: what does not fit is cut when it is handed over.
    if (run.lane === 'runtime' && talk.isNamed !== true && this.#p.compact !== undefined) {
      const made = await this.#p.compact(ctx, session, history);
      if (made !== null) ({ session, history } = made);
    }

    // Read first: what cannot be read ends the run here, and the progress has a timer that only `finally` stops.
    const last = await contexts.tail(run.threadId);
    // The firing before it is no conversation that this one goes on with.
    const tail = work !== null && last?.runId !== run.id ? null : last;
    const progress = new Progress(clock, log, (line) =>
      ctx.commit((t) =>
        t.append({ type: 'step.progress', threadId: run.threadId, payload: { runId: run.id, ...line } }),
      ),
    );
    // One steer hook for the run; the lane in flight registers its reader here, so a fallback to native re-points it
    // rather than leaving the stopped plan reader to receive steers (LN-6).
    let look: () => void = () => undefined;
    ctx.onSteer(() => look());
    const setReader = (fn: () => void): void => {
      look = fn;
    };
    try {
      const shared = { session, vision, isNext, tail, progress, setReader };
      const wayOf = (): PlanWay | null => {
        const way = run.lane === 'runtime' ? (this.#p.plan?.(run, talk.chain, isNext) ?? null) : null;
        // It is chosen anew, and nobody else is asked than the one that was named.
        const isOther = talk.isNamed === true && way !== null && !talk.chain.some((r) => isSame(r, way.ref));
        return isOther ? null : way;
      };
      const reload = (): Promise<Entry[]> =>
        contexts.load(session, run.id, mine).catch((e: unknown) => {
          log().error('runtime.fallback_reload', e);
          return history;
        });
      // True only when a plan has already stored this run's step, so the owner's message stands once in the reloaded
      // history. When it ended before that (a hung start, a changed account, a hold before the start), `begins: true`
      // would make `Inbox.next` skip `leftOver` and the note that a run was stopped, and the owner's words would be lost.
      // Asked after each reload (LN-38).
      const isStored = async (): Promise<boolean> => (await contexts.tail(run.threadId))?.runId === run.id;
      let way = wayOf();
      const lane = way === null && this.#p.plan !== undefined ? 'native' : run.lane;
      /** One whose model has turned something down is not asked in this run, whichever vendor's plan it is of. */
      const drive = (
        on: 'native' | 'runtime',
        o: { history: Entry[]; begins: boolean },
      ): Promise<RunOutcome | { fellBack: ErrorBody }> => {
        const asked = way?.ref ?? talk.chain[0];
        if (on === 'runtime' && asked !== undefined && this.#p.passesOver?.(run, asked, talk.chain) === true)
          return Promise.resolve({ fellBack: turnedDown([asked]) });
        // Before its program is started: one that never becomes ready has been asked too, and who comes next is compared
        // with it (R-148).
        const { provider, profile } = asked ?? {};
        if (on === 'runtime' && provider !== undefined && profile !== undefined)
          ctx.commit((t) => notePlanAsked(t, run.id, { provider, profile, at: clock.now() }));
        return this.#driveLane(ctx, screen, on, { ...shared, ...o, talk, way, fallback: on === 'runtime' });
      };
      let driven = await drive(lane, { history, begins: tail?.runId === run.id });
      // One plan has reached its limit, and the owner's next model is one of another vendor's plan: that one is asked in
      // the same way. Each plan has one try, so this ends. After an order was turned down it is up to the native lane.
      for (const tried = new Set<string>(); 'fellBack' in driven && way !== null;) {
        tried.add(signInOf(way.ref));
        // Nor is one asked when the talk holds a number from Apple Health.
        const isOver = isTurnedDown(driven.fellBack) || this.#holdsHealth(run);
        const next = isOver ? null : wayOf();
        if (next === null || tried.has(signInOf(next.ref))) break;
        log().info('runtime.fell_back_to_plan', { run: run.id, reason: driven.fellBack.message });
        way = next;
        driven = await drive('runtime', { history: await reload(), begins: await isStored() });
      }
      if (!('fellBack' in driven)) return driven;
      // LN-6: the plan lane met a limit before anything was shown and before any tool ran. The runtime has already
      // held the sign-in at the breaker, so rather than losing the message, continue the SAME run on the native lane —
      // which is breaker-aware and so passes the held plan sign-in over to the owner's next model. A step of the plan lane
      // has recorded the owner's message already (LN-29), so the history is loaded again, and the message stands in it
      // once, not a second time from `leftOver` (LN-6). When no next model can answer, the native lane reports the
      // reason.
      log().info('runtime.fell_back_to_native', {
        run: run.id,
        from: run.lane,
        reason: driven.fellBack.message,
      });
      const fell = await this.#driveLane(ctx, screen, 'native', {
        ...shared,
        history: await reload(),
        talk,
        way: null,
        begins: await isStored(),
        fallback: false,
        // After an order was turned down the native lane says itself how it ends, as it knows by whom.
        ...(isTurnedDown(driven.fellBack) ? {} : { fellBackFrom: this.#heldWords(run, driven.fellBack) }),
      });
      // The native lane never returns `fellBack` (fallback: false), so this is always a real outcome.
      return 'fellBack' in fell ? this.#ended(ctx, screen, driven.fellBack) : fell;
    } finally {
      progress.stop();
    }
  }

  /** One of several accounts says only its own time. With all of them full the owner hears which is back first (R-148). */
  #heldWords(run: Run, error: ErrorBody): ErrorBody {
    const all = error.code === 'provider_quota' ? (this.#p.allHeld?.(run) ?? null) : null;
    if (all === null) return error;
    const resetsAt = all.at === undefined ? {} : { resetsAt: all.at };
    return { ...error, message: all.message, details: { ...error.details, ownText: true, ...resetsAt } };
  }

  /**
   * Drives the turns of one lane to an end on a prepared session and chain, showing and storing what comes of them.
   * Returns the run's outcome — or, only on the plan lane with `fallback` set, `fellBack` carrying the plan limit when
   * a turn met a limit before anything of it was shown to the owner and before it ran any tool: the signal to continue the
   * same run on the native lane with the next model (LN-6).
   */
  async #driveLane(
    ctx: RunContext,
    screen: Screen | null,
    lane: 'native' | 'runtime',
    o: {
      session: Session;
      history: Entry[];
      talk: Picked;
      vision: Picked;
      /** It goes on with what has come since, and no more with what it has read. */
      isNext: boolean;
      tail: Tail | null;
      progress: Progress;
      begins: boolean;
      fallback: boolean;
      /** Only on the native fallback: the plan lane's own error, shown if this lane fails without asking any model. */
      fellBackFrom?: ErrorBody;
      setReader: (look: () => void) => void;
      /** Only on the lane `runtime`: the model of a plan that is to answer. */
      way: PlanWay | null;
    },
  ): Promise<RunOutcome | { fellBack: ErrorBody }> {
    const { run } = ctx;
    const { executor } = this.#p;
    const chain = chainFrom(o.way, o.talk.chain);
    const [first] = chain;
    const effort =
      first !== undefined && o.talk.wanted.some((ref) => speaksFor(ref, first)) ? o.talk.effort : undefined;
    const make = o.way?.make ?? runtimes.get(lane);
    if (make === undefined) throw new XinuError('unsupported', 'this build has no such runtime');
    const runtime = make(chain[0]);
    const interrupt = (): void => runtime.interrupt();
    ctx.signal.addEventListener('abort', interrupt, { once: true });
    const reader = new Inbox(this.#p, ctx, runtime, {
      ...{ tail: o.tail, from: o.session.fromSeq },
      ...{ laterOf: this.#laterThan(run, o.talk.answers), isForOne: this.#forOne(run) },
      ...{ mine: this.#mineOf(run, o.talk), isNamed: o.talk.isNamed === true },
    });
    o.setReader(() => reader.look());
    /** Whether anything of an earlier turn or of this one has reached the owner, or any tool ran. */
    let hasActed = false;
    try {
      const tools = executor.as({ progress: (summary) => o.progress.tell({ tool: '', summary }) });
      await runtime.start({
        ...{ threadId: run.threadId, sessionId: o.session.id, bot: run.bot, space: run.space },
        ...{ prefix: o.session.prefix, history: o.history, chain, tools },
        ...(effort === undefined ? {} : { effort }),
        ...(o.vision.chain.length === 0 ? {} : { vision: o.vision.chain }),
        ...(o.talk.isNamed === true ? { isAlone: true as const } : {}),
        ...(o.isNext ? { isNext: true as const } : {}),
      });
      if (ctx.signal.aborted) return { state: 'failed', reason: 'interrupted' };
      let begun = o.begins;
      for (;;) {
        const input = goesOnFrom(lane, begun, reader.next(begun));
        // A purge can have taken them from a run at work, and its rules hold to its end.
        const there = begun && o.history.some((e) => e.run === run.id && has(e, 'volatile'));
        const volatile = there ? [] : await this.#volatile(run, input);
        // The last look before anything leaves: whom the plans gave can be another one than whom the run was given, and
        // either of the two bots can have changed since (R-736).
        const { answers } = o.talk;
        const astray = this.#p.astray?.(run, chain, answers) ?? null;
        if (astray !== null) throw new XinuError('provider_not_allowed', astray, { bot: run.bot });
        const turn = runtime.send({
          ...{ runId: run.id, volatile, input, attended: run.attended, run: ctx },
          look: () => reader.look(),
          take: (t) => reader.take(t),
          astray: (ref) => this.#p.astray?.(run, [ref], answers) ?? null,
        });
        // The same of this turn alone: a limit after either cannot be cleanly restarted. A turn before it has ended and is
        // in the history, so a message that came meanwhile still goes to the next model.
        const activity = { any: false };
        const end = await this.#show(turn, screen, o.progress, {
          activity,
          isOver: () => o.way !== null && this.#hasNumber(run) && !this.#mayRead(o.way.ref, run),
          answered: (e) => this.#answered(ctx, e, { talk: o.talk, vision: o.vision }),
          by: (e) => this.#by(ctx, e, o.talk),
          asksAgain: (e) => this.#asksAgain(run, e),
        });
        hasActed ||= activity.any;
        // The plan runtime emits no `answered` event of its own. When its model was not already first of the chain
        // (BR8-1: a held model stood ahead of it), the choice bookkeeping would otherwise never learn which model
        // answered, so record it here once the turn has ended well.
        const way = o.way;
        if (way !== null && !isFirst(way, o.talk.chain) && end.type === 'done' && end.reason === 'end')
          await this.#answered(
            ctx,
            { ...{ type: 'answered', ref: way.ref }, ...{ passed: [], seen: false } },
            { talk: o.talk, vision: o.vision },
          );
        if (end.type === 'waiting')
          return { state: 'needs_owner', needs: end.needs, ref: end.ref, until: end.expiresAt };
        if (end.reason === 'interrupted') return { state: 'failed', reason: 'interrupted' };
        if (end.reason === 'error') {
          const err = end.error ?? { code: 'provider_error', message: '', retryable: false };
          // Long work goes on with the next model wherever it stands: its steps say what is done already (LN-29).
          if (o.fallback && isPlanLimit(err) && (!activity.any || this.#isLong(run)))
            return { fellBack: err };
          // An order that the plan's model turned down goes on likewise, whatever was shown and done: its words are gone,
          // and the work stands in the rows (L42e, rule 44).
          if (o.fallback && isTurnedDown(err)) return { fellBack: err };
          // It has asked for a number from Apple Health, which it may not read: a model on this host goes on (R-642).
          if (o.fallback && this.#mayNotRead(run, err)) return { fellBack: err };
          if (isTurnedDown(err))
            return this.#turnedDown(ctx, screen, err.details?.['refs'] as unknown as ModelRef[]);
          // On the native fallback, when no model could be asked (nothing reached the owner), the plan's own error is
          // the true cause and carries the limit and its reset in the owner's zone; show it, not the generic native
          // "this build cannot run it" (LN-6). But when the next model itself has a lost sign-in (a revoked key,
          // `provider_auth`), show THAT instead: hiding it behind the plan's "limit reached" would leave the owner with
          // a dead second model and no sign-in card for days (LN-36). The owner's own spending limit is the same: an
          // `out_of_budget` refusal of the next model must reach the owner so raising the limit resumes this very run,
          // not be masked by the plan's quota error, which would fail it terminally (BR8-4).
          // A leave that gives no turn is no such cause, so what the next model said counts, unless there was none (R-718).
          const isSaid =
            err.code === 'provider_auth' ||
            err.code === 'out_of_budget' ||
            (o.fellBackFrom !== undefined && isLeaveRefusal(o.fellBackFrom) && !NOBODY.has(err.code));
          if (o.fellBackFrom !== undefined && !hasActed && !isSaid && !this.#mayNotRead(run, err))
            return this.#ended(ctx, screen, o.fellBackFrom);
          return this.#ended(ctx, screen, err);
        }
        begun = true;
        // A message that came with the last word of the answer still belongs to this run (rule 26). One that is for
        // another choice of model is left, and the engine begins a run for it (R-736).
        if (reader.waiting()) continue;
        return { state: this.#hasSpoken(run) ? 'succeeded' : 'nothing_to_do' };
      }
    } finally {
      ctx.signal.removeEventListener('abort', interrupt);
      await runtime.stop();
    }
  }

  /** Whether a message says itself who is to answer it. It is asked at every look, and a message does not change. */
  #forOne(run: Run): ForOne {
    const known = new Map<string, boolean>();
    return (r, id) => {
      const said = known.get(id) ?? this.#p.choice()?.isForOne(r, id, run.space) ?? false;
      known.set(id, said);
      return said;
    };
  }
  /**
   * Which of the messages that wait are not for this run (R-736). One that says itself who is to answer it has a run of its
   * own, with nothing that was said before it or after it.
   */
  #laterThan(run: Run, answers: Picked['answers']): LaterOf {
    if (answers === undefined) return () => [];
    const isForOne = this.#forOne(run);
    return (r, waiting) => leftForLater(waiting, answers.ids, (id) => isForOne(r, id));
  }
  #leftBy(run: Run, answers: Picked['answers']): string[] {
    return this.#p.store().readTx((r) => {
      const waiting = unread(r, run, undefined).flatMap((u) => (u.isMessage === true ? [u.id] : []));
      return this.#laterThan(run, answers)(r, waiting);
    });
  }

  /** Passes on what a turn tells, and gives its last event. */
  async #show(
    turn: AsyncIterable<RuntimeEvent>,
    screen: Screen | null,
    progress: Progress,
    tell: {
      activity: { any: boolean };
      /** The model asked for a number from Apple Health and may not have it, so another one says the answer (R-642). */
      isOver: () => boolean;
      answered: (e: Extract<RuntimeEvent, { type: 'answered' }>) => Promise<void>;
      by: (e: Extract<RuntimeEvent, { type: 'answer' }>) => AnsweredBy | undefined;
      /** The run gets its answer anew by itself. */
      asksAgain: (e: ErrorBody) => boolean;
    },
  ): Promise<Extract<RuntimeEvent, { type: 'done' | 'waiting' }>> {
    const working = new Map<string, { tool: string; summary: string }>();
    let isOver = false;
    for await (const e of turn) {
      switch (e.type) {
        case 'text':
          // Any word reaching the turn means it did visible work, so a later limit cannot be silently restarted (LN-6).
          if (e.text !== '') tell.activity.any = true;
          if (screen === null || isOver) break;
          progress.heard();
          screen.text(e.index, e.text, e.done, e.held);
          break;
        case 'restart':
          screen?.restart();
          break;
        case 'answer':
          if (!isOver) screen?.end(tell.by(e));
          break;
        case 'answered':
          await tell.answered(e);
          break;
        case 'tool':
          if (e.phase === 'started') {
            tell.activity.any = true; // a tool ran: its side effects make a restart on another lane unsafe (LN-6)
            working.set(e.callId, { tool: e.name, summary: e.summary });
            progress.tell({ tool: e.name, summary: e.summary });
          } else {
            working.delete(e.callId);
            isOver ||= tell.isOver();
            progress.now([...working.values()].at(-1) ?? { tool: '', summary: WAITING_FOR_MODEL });
          }
          break;
        case 'usage':
          break; // the budget has stored it already
        case 'waiting':
        case 'done':
          // What broke off goes when the whole answer comes later, or its words would stand twice.
          if (e.type === 'done' && e.error !== undefined && tell.asksAgain(e.error)) screen?.restart();
          else screen?.end();
          return e;
      }
    }
    throw new XinuError('provider_error', 'the turn had no end');
  }

  /** What the message keeps of who gave it. An answer never fails for the lack of that. */
  #by(
    ctx: RunContext,
    { ref, passed = [] }: Extract<RuntimeEvent, { type: 'answer' }>,
    { chain, automatic }: Picked,
  ): AnsweredBy | undefined {
    if (ref === undefined) return undefined;
    try {
      return this.#p.choice()?.answeredBy({ ref, passed, chain, ...(automatic && { automatic }) });
    } catch (e) {
      this.#p.log().error('runtime.answered_by', e, { run: ctx.run.id });
      return undefined;
    }
  }

  /** It is told or kept when it was not the model that the owner chose. The answer stands, whatever becomes of that. */
  async #answered(
    ctx: RunContext,
    { ref, passed, seen, background }: Extract<RuntimeEvent, { type: 'answered' }>,
    picked: { talk: Picked; vision: Picked } | null,
  ): Promise<void> {
    try {
      const own = seen && (picked?.vision.wanted.length ?? 0) > 0 ? 'vision' : roleOf(ctx.run);
      const role = background === true ? 'background' : own;
      const { wanted } =
        background === true || picked === null
          ? await this.#p.pickModels('background', ctx.run)
          : own === 'vision'
            ? picked.vision
            : picked.talk;
      this.#p.choice()?.answered(ctx, { role, ref, wanted, passed });
    } catch (e) {
      if (e instanceof LeaseLost || ctx.signal.aborted) throw e;
      this.#p.log().error('runtime.stand_in', e, { run: ctx.run.id });
    }
  }

  /** A talk with a number from Apple Health, and nobody who may read it. */
  #mayNotRead(run: Run, { code }: ErrorBody): boolean {
    return code === 'provider_not_allowed' && this.#holdsHealth(run);
  }
  /** The model that was at it with such a number is out of reach, and no other may take its place. */
  #isLeftAlone(run: Run, { code }: ErrorBody): boolean {
    return OUT_OF_REACH.has(code) && this.#hasNumber(run);
  }
  /** Whether this run itself had such a number before it. */
  #hasNumber({ id }: Run): boolean {
    return this.#p.store().readTx((r) => holdsHealth(ofHealthRun(r, id)));
  }
  /** Code answers in the place of a model: with the numbers as they are, and why nobody says more (R-642). */
  #plainNumbers(ctx: RunContext, screen: Screen | null): RunOutcome {
    const { run } = ctx;
    const { labels } = this.#p.labels.read(run.threadId);
    screen?.end();
    ctx.commit((t) => {
      const text = this.#p.healthWords?.()?.(t, run) ?? HEALTH_STAYS;
      if (screen === null) putNotice(t, { code: 'health_numbers', text, runId: run.id, labels });
      else
        t.putMessage({
          ...{ threadId: run.threadId, runId: run.id, role: 'bot', source: 'bot', origin: 'system' },
          blocks: [{ type: 'text', text }],
        });
    });
    return { state: 'succeeded' };
  }

  /** How a run ends that could not do its work. The owner of an attended one reads why. */
  #ended(ctx: RunContext, screen: Screen | null, error: ErrorBody): RunOutcome {
    const { run } = ctx;
    const { code, message, details } = error;
    if (this.#mayNotRead(run, error) || this.#isLeftAlone(run, error)) return this.#plainNumbers(ctx, screen);
    if (code === 'out_of_budget' && typeof details?.['limit'] === 'string')
      return { state: 'out_of_budget', limit: details['limit'] as LimitName };
    // The owner has let it use a plan, and nothing else can go on in its place: it waits for that one (R-718).
    if (waitsForReset(run, error))
      return {
        state: 'needs_owner',
        needs: 'limit',
        ref: PLAN_QUOTA,
        until: quotaRetry(this.#p.clock.now(), details?.['resetsAt']),
      };
    const waits = hasNobody(error) ? (this.#p.waitsForPlan?.(run) ?? null) : null;
    if (waits !== null) return { state: 'needs_owner', needs: 'limit', ref: PLAN_BUSY, until: waits.until };
    // The owner of what has only begun is told at once, for they may look at it.
    if (this.#waitsForModel(run, error)) {
      if (!this.#isLong(run) && ctx.resumed?.by !== 'limit')
        screen?.say(`${details?.['ownText'] === true ? message : (WAITS[code] ?? WAITS_NOW)} ${BY_ITSELF}`);
      const at = details?.['resetsAt'];
      const until = typeof at === 'number' && at > this.#p.clock.now() ? at : null;
      return { state: 'needs_owner', needs: 'limit', ref: PROVIDER, until };
    }
    const reason = details?.['reason'];
    if (isLost(reason)) {
      let isOffered = false;
      ctx.commit((t) => {
        isOffered = offerAgain(t, run, reason);
      });
      if (!isOffered) screen?.say(lostText(reason));
      return { state: 'failed', reason };
    }
    // `ownText`: the runtime wrote an owner-facing sentence truer than the generic one for this code — the plan lane's
    // "the plan limit is reached" / "needs bought credits" instead of the native "credit used up" (audit LN-20).
    const own =
      code === 'provider_not_allowed' ||
      details?.['maxChars'] !== undefined ||
      details?.['ownText'] === true ||
      reason === NO_RULES;
    screen?.say(own ? message : (TOLD[code] ?? FAILED));
    return { state: 'failed', reason: typeof reason === 'string' ? reason : code };
  }

  /**
   * Nothing that was ordered ends with a lost line or a plan that is used up: it waits, and tries again by itself (R-707).
   * What works below another run says so to that one. A request that was lost on its way may be billed, so short work is
   * not sent again unasked.
   */
  #waitsForModel(run: Run, { code, details, retryable }: ErrorBody): boolean {
    const isAway = (AWAY.has(code) && !isFinal(details)) || (code === 'provider_error' && retryable);
    return isAway && (this.#isLong(run) || !(isBelow(run) || isLost(details?.['reason'])));
  }

  /** Whether `#ended` lets the run wait and answer anew, so that the words of the answer that broke off have to go. */
  #asksAgain(run: Run, error: ErrorBody): boolean {
    if (this.#waitsForModel(run, error)) return true;
    if (this.#mayNotRead(run, error) || this.#isLeftAlone(run, error)) return false;
    return waitsForReset(run, error) || (hasNobody(error) && this.#p.wouldWaitForPlan?.(run) === true);
  }

  /** Work in legs that has come so far that its owner may be gone. */
  #isLong({ id, leg }: Run): boolean {
    if (leg === undefined) return false;
    if (leg > 1) return true;
    const calls = "SELECT count(*) AS n FROM steps WHERE run_id = ? AND kind = 'tool'";
    return Number(this.#p.store().readTx((r) => r.prepare(calls).get([id]))?.['n']) >= LONG_CALLS;
  }

  /** One line with the names of the models, and the others to try it with. */
  #turnedDown(ctx: RunContext, screen: Screen | null, refs: readonly ModelRef[]): RunOutcome {
    const choice = this.#p.choice();
    if (choice !== null) ctx.commit((t) => choice.turnedDown(t, ctx.run, refs));
    else if (!this.#hasTold(ctx.run)) screen?.say(`${listed(refs.map((r) => r.model))} turned this down.`);
    return { state: 'failed', reason: DECLINED };
  }

  /** A crash after that line comes here once more. */
  #hasTold({ id }: Run): boolean {
    // What long work wrote down between two legs is no such line.
    const sql = `SELECT 1 AS n FROM messages WHERE run_id = ? AND role = 'system' AND source = 'system'
      AND NOT ${IS_CHECKPOINT} LIMIT 1`;
    return this.#p.store().readTx((r) => r.prepare(sql).get([id])) !== undefined;
  }
  /** Whether anybody has something of this run to read. The owner of an attended one has watched it. */
  #hasSpoken(run: Run): boolean {
    if (run.attended && run.link === undefined) return true;
    return this.#p.store().readTx((r) => {
      const card = r.prepare('SELECT 1 AS n FROM cards WHERE run_id = ? LIMIT 1').get([run.id]);
      if (card !== undefined || run.link === undefined) return card !== undefined;
      const said = "SELECT 1 AS n FROM messages WHERE run_id = ? AND thread_id = ? AND role = 'bot' LIMIT 1";
      return r.prepare(said).get([run.id, run.threadId]) !== undefined;
    });
  }

  // -- Which session

  async #session(ctx: RunContext, { work, mine, first }: Loading): Promise<Session> {
    const anew = { before: null, mine };
    if (work !== null && !this.#hasBegun(ctx.run)) return this.#open(ctx, 'reset', { ...anew, work });
    let current: Session | null;
    try {
      current = await this.#p.sessions.current(ctx.run.threadId);
    } catch (e) {
      if (!isGone(e)) throw e;
      return this.#open(ctx, 'purge', anew);
    }
    if (current === null) return this.#open(ctx, 'new', anew);
    // A handoff can arrive in a thread with a prefix built for other work.
    if (current.prefix.tools.length > 0 && this.#p.store().readTx((r) => automationForbidsTools(r, ctx.run)))
      return this.#open(ctx, 'reset', anew);
    // Its steps hold what a stranger wrote as the owner's words, so it begins again from the messages.
    const { id } = current;
    if (this.#p.store().readTx((r) => heardStranger(r, ctx.run, id))) return this.#open(ctx, 'purge', anew);
    // Nor may another model than one of this host read on in it once a number from Apple Health stands there (R-642).
    if (first !== undefined && !this.#mayRead(first, ctx.run))
      if (this.#p.store().readTx((r) => holdsEarlierHealth(r, ctx.run, id)))
        return this.#open(ctx, 'purge', anew);
    return this.#isOfBefore(current) || this.#needsFreshPrefix(ctx.run, current)
      ? this.#open(ctx, 'idle', { before: current, mine })
      : current;
  }

  /** Whether this model is one that numbers from Apple Health may go to now. */
  #mayRead(ref: ModelRef, { space }: Run): boolean {
    const policy = contextPolicy({ ...NONE, private: true, privateSources: [HEALTH] }, space);
    return (this.#p.allowed?.()([ref], policy).length ?? 0) > 0;
  }

  /** A restore ends every session: the files and the tools that its prefix names may be others now (L34, rule 24). */
  #isOfBefore(session: Session): boolean {
    const at = this.#p.store().readTx(restoredAt);
    return at > 0 && session.startedAt <= at;
  }

  #hasBegun({ id }: Run): boolean {
    const step = 'SELECT 1 AS n FROM steps WHERE run_id = ? LIMIT 1';
    return this.#p.store().readTx((r) => r.prepare(step).get([id])) !== undefined;
  }

  /** The owner writes after a quiet time or after a run that could not use tools. */
  #needsFreshPrefix(run: Run, session: Session): boolean {
    // One that takes an order up again needs all that was done for it.
    if (run.source !== 'owner' || takesUp(run)) return false;
    return this.#p.store().readTx((r) => {
      const begun = r.prepare('SELECT 1 AS n FROM steps WHERE run_id = ? LIMIT 1').get([run.id]);
      const other = r
        .prepare(
          `SELECT 1 AS n FROM runs WHERE thread_id = ? AND id <> ? AND state IN ('queued', 'running', 'needs_owner') LIMIT 1`,
        )
        .get([run.threadId, run.id]);
      if (begun !== undefined || other !== undefined) return false;
      const last = r
        .prepare(
          'SELECT run_id, ifnull(ended_at, started_at) AS at FROM steps WHERE session_id = ? ORDER BY id DESC LIMIT 1',
        )
        .get([session.id]);
      if (session.prefix.tools.length === 0 && last !== undefined) {
        const before = findRun(r, String(last['run_id']));
        if (before !== null && automationForbidsTools(r, before)) return true;
      }
      return typeof last?.['at'] === 'number' && run.createdAt - last['at'] > QUIET_MS;
    });
  }

  /** `work`: a firing of an automation knows nothing of the one before but what was saved, and has no label of it. */
  async #open(
    ctx: RunContext,
    reason: SessionReason,
    {
      before,
      mine,
      work = null,
    }: { before: Session | null; mine: readonly string[]; work?: AutomationWork | null },
  ): Promise<Session> {
    const { sessions, labels } = this.#p;
    const { id: runId, threadId, bot, space } = ctx.run;
    // The blobs of the old one can go at any time before the new one stands.
    const old = reason === 'new' || work !== null ? null : await this.#before(ctx.run, before, mine);
    const { prefix, labels: fixed } = await sessions.build(bot, space, ctx.run);
    const opening =
      old === null
        ? openingOfFork(this.#p, threadId)
        : await openingAfter(this.#p, { threadId, runId, ...old });
    const carried = unionLabels(
      work?.labels ?? (opening === null ? labels.read(threadId).labels : labelsOf(opening.entries)),
      fixed,
    );
    let session: Session | null = null;
    ctx.commit((t) => {
      if (opening !== null || work !== null) labels.startSession(t, threadId, carried);
      labels.add(t, threadId, fixed, '');
      session = sessions.open(t, {
        ...{ threadId, reason: old?.gone ?? reason, prefix, labels: carried },
        ...(opening === null ? {} : { opening }),
      });
    });
    if (session === null) throw new LeaseLost();
    return session;
  }

  /**
   * The conversation that a new session follows: its steps, or the messages when a purge has taken a part of it or its
   * time was over. `gone`: which reason that gives the new session.
   */
  async #before(
    { id, threadId }: Run,
    session: Session | null,
    mine: readonly string[],
  ): Promise<{ entries: Entry[]; earlier: Opening | null; about: Labels; gone?: SessionReason }> {
    const { contexts, labels, sessions, store } = this.#p;
    let old: Session | null = null;
    if (session !== null)
      try {
        const entries = await contexts.load(session, id, mine);
        return { entries, earlier: session.opening, about: NONE };
      } catch (e) {
        if (!isGone(e)) throw e;
        // What it began with was made from what came before it, and still says that.
        if (hasExpired(e)) old = session;
      }
    // Which step had which labels is not known any more.
    const about = withoutHealth(labels.read(threadId).labels);
    const upTo = (await contexts.tail(threadId))?.step.through ?? 0;
    const after = sessions.fromSeq(threadId);
    const since =
      old === null ? {} : { since: { at: old.startedAt, wholeRuns: old.reason !== 'compaction' } };
    const rows = store().readTx((r) => [
      // What the first session of a talk that goes on from another one had begun with.
      ...(old === null && after === 0 ? (entriesBefore(r, threadId) ?? []) : []),
      ...entriesFromRows(r, { threadId, after, upTo, about, mine, ...since }),
    ]);
    if (old === null) return { entries: rows, earlier: null, about, gone: 'purge' };
    const begun = old.opening?.entries ?? [];
    const kept = store()
      .readTx((r) => withoutOthers(r, begun, mine))
      .filter((e) => !holdsHealth(labelsOf([e])));
    const entries = [...kept, ...rows];
    const isWhole = kept.length === (old.opening?.entries.length ?? 0);
    return { entries, earlier: isWhole ? old.opening : null, about, gone: 'idle' };
  }

  /** What changes from run to run, as it is sent on every step of this one. */
  async #volatile(run: Run, input: readonly Entry[]): Promise<Part[]> {
    const { clock, store, sources, redactor } = this.#p;
    const now = clockLine(clock.now(), store().readTx(ownerZone));
    const order = store().readTx((r) => orderAgain(r, run));
    const about = { runId: run.id, input: [...order, ...input] };
    const { labels = UNKNOWN, ...given } = await sources().volatile(about);
    // What a module gives goes to the disk with the step, so it is cleaned like everything that does.
    return [
      ...volatileTexts({ now, ...given }).map(({ kind, text }) =>
        textPart(kind, redactor().redact(text, 'store', { thread: run.threadId }).text, labels),
      ),
      ...store().readTx((r) => besideOf(r, run)),
    ];
  }
}

/**
 * Whether a plan-lane error is a reached plan limit — the budget reserve was refused (`out_of_budget`), or the vendor
 * reported the included plan exhausted or in need of bought credits (`provider_quota` with the lane's own wording).
 * These are the errors that a fall to the owner's next model forestalls (LN-6); any other error is shown as it is. A leave
 * that gives this turn nothing is one of them: its share is used up, it was taken back, or the owner is on the plan (R-637).
 */
function isPlanLimit(err: ErrorBody): boolean {
  if (err.code === 'out_of_budget' || isLeaveRefusal(err)) return true;
  return (
    (err.code === 'provider_quota' ||
      (err.code === 'provider_auth' && loginChanged(err.details?.['reason']))) &&
    err.details?.['ownText'] === true
  );
}

const loginChanged = (reason: unknown): boolean => reason === 'plan_signed_out' || reason === 'plan_changed';

const isLeaveRefusal = (err: ErrorBody): boolean =>
  err.code === 'provider_not_allowed' && err.details?.['leave'] !== undefined;
/** None of the models of a run may or can answer it, now or a moment later. */
const NOBODY: ReadonlySet<string> = new Set([
  ...['provider_not_allowed', 'unsupported', 'provider_auth', 'price_unknown'],
]);
const hasNobody = ({ code, details }: ErrorBody): boolean =>
  NOBODY.has(code) && !loginChanged(details?.['reason']);
/** A plan has passed on what no later try of it mends, so without a next model the run ends (R-707, R-714). */
const isFinal = (details: ErrorBody['details']): boolean => details?.['isFinal'] === true;
/** Its plan has reached the limit of the vendor, and it waits for the reset. A turn of the owner's waits for its model. */
const waitsForReset = (run: Run, { code, details }: ErrorBody): boolean =>
  code === 'provider_quota' && details?.['ownText'] === true && !isFinal(details) && !isOwnersTurn(run);

const signInOf = (r: ModelRef): string => `${r.provider}/${r.profile ?? ''}`;
const isSame = (a: ModelRef, b: ModelRef): boolean => signInOf(a) === signInOf(b) && a.model === b.model;
const isFirst = (way: PlanWay, [first]: readonly ModelRef[]): boolean =>
  first !== undefined && isSame(first, way.ref);
/** A runtime of a plan asks the first of its chain. */
const chainFrom = (way: PlanWay | null, chain: ModelRef[]): ModelRef[] =>
  way === null || isFirst(way, chain) ? chain : [way.ref, ...chain.filter((r) => !isSame(r, way.ref))];

/** The model that a run talks with: the one of its bot, or for a child that was given the small one, that. */
const scopeOf = ({ id, bot, threadId, space }: Run): ModelScope => ({ id, bot, threadId, space });
const roleOf = (run: Run): 'background' | 'talk' => (run.tier === 'background' ? 'background' : 'talk');

/** So many calls make work long that is still in its first leg. */
const LONG_CALLS = 10;
/** The provider does not answer now, and may later. */
const AWAY: ReadonlySet<string> = new Set(['provider_capacity', 'provider_quota', 'timeout']);
const OUT_OF_REACH: ReadonlySet<string> = new Set([...AWAY, 'provider_error', 'provider_auth']);
const GOES_ON =
  ': your work on this goes on from the record above. Do what comes next in it, and nothing that is done a second time.';
/** On the subscription a turn begins with a message, also when nothing has come and the work only goes on. */
const goesOnFrom = (lane: Run['lane'], begun: boolean, input: Entry[]): Entry[] =>
  lane === 'runtime' && begun && input.length === 0 ? [userEntry(noted('told', GOES_ON, NONE))] : input;

const FAILED = 'This could not be finished, because the model did not answer as it should.';
const TOLD: Readonly<Partial<Record<ErrorBody['code'], string>>> = {
  context_too_long:
    'This could not be finished: there is more to read than the model can take, even shortened.',
  provider_capacity: 'This could not be finished, because no model can be reached now.',
  provider_auth: 'This could not be finished, because the sign-in of the provider is no longer good.',
  provider_quota: 'This could not be finished, because the credit at the provider is used up.',
  price_unknown: 'This could not be finished, because the price of the model is not known.',
  unsupported: 'This could not be finished, because this build cannot run it.',
  disk_low:
    'This could not be finished, because the disk of the Mac that Xinu Bot runs on is nearly full. Make some room there, then ask again.',
};

const NAMED_IS_GONE =
  'The model that you asked for by its name is not there any more. Nobody else was asked. Send it again without the name, or name another.';
const WAITS_NOW = 'No model can be reached now.';
const WAITS: Readonly<Partial<Record<ErrorBody['code'], string>>> = {
  provider_quota: 'The credit at the provider is used up.',
};
const BY_ITSELF = 'This goes on by itself as soon as one answers.';

/** Of the messages that wait, in their order, those that are for the next run. */
type LaterOf = (r: Pick<Tx, 'prepare'>, waiting: readonly string[]) => string[];
type ForOne = (r: Pick<Tx, 'prepare'>, messageId: string) => boolean;
/** Hands the runtime what has come for a run, and marks it read when the runtime has kept it. */
class Inbox {
  readonly #p: { store: WorkerParts['store']; labels: LabelStore };
  readonly #run: Run;
  readonly #ctx: RunContext;
  readonly #by: ResumedBy | undefined;
  readonly #runtime: AgentRuntime;
  /** The newest step of the conversation when the run was taken up, and the event with which that begins. */
  readonly #old: { tail: Tail | null; from: number };
  readonly #laterOf: LaterOf;
  readonly #isForOne: ForOne;
  readonly #mine: readonly string[];
  /** Those are for the model that it was given for them, and for nobody else. */
  readonly #isNamed: boolean;
  /** What the runtime has and nobody has marked yet. */
  #given = new Set<string>();
  /** The next step is the first of the run. */
  #begins = false;

  constructor(
    p: Pick<WorkerParts, 'store' | 'labels'>,
    ctx: RunContext,
    runtime: AgentRuntime,
    o: {
      tail: Tail | null;
      from: number;
      laterOf: LaterOf;
      isForOne: ForOne;
      mine: readonly string[];
      isNamed: boolean;
    },
  ) {
    this.#p = p;
    this.#ctx = ctx;
    this.#run = ctx.run;
    this.#by = ctx.resumed?.by;
    this.#runtime = runtime;
    this.#old = { tail: o.tail, from: o.from };
    this.#laterOf = o.laterOf;
    this.#isForOne = o.isForOne;
    this.#mine = o.mine;
    this.#isNamed = o.isNamed;
  }

  /** What is for this run. `later`: the messages that are not. */
  #all(r: Pick<Tx, 'prepare'>): { own: Unread[]; later: string[] } {
    const all = unread(r, this.#run, this.#by);
    const later = this.#laterOf(
      r,
      all.flatMap((u) => (u.isMessage === true ? [u.id] : [])),
    );
    return { own: all.filter((u) => !later.includes(u.id)), later };
  }
  #unread(r: Pick<Tx, 'prepare'>): Unread[] {
    return this.#all(r).own;
  }
  waiting(): boolean {
    return !this.#ctx.signal.aborted && this.#p.store().readTx((r) => this.#unread(r)).length > 0;
  }

  /** What stands at the start of a turn, as one message. What is for one model alone is one of its own, and says so. */
  next(begun: boolean): Entry[] {
    const { found, first } = this.#p.store().readTx((r) => ({
      found: this.#unread(r),
      first: begun ? [] : this.#first(r),
    }));
    this.#given = new Set(found.map((u) => u.id));
    this.#begins = !begun;
    const asked = found.flatMap((u) => u.parts);
    const named = this.#isNamed ? this.#mine[0] : undefined;
    const mark = named === undefined ? {} : { named };
    const entries = found.some((u) => u.id === named)
      ? [userEntry(...first), { ...userEntry(...asked), ...mark }]
      : [{ ...userEntry(...first, ...asked), ...mark }];
    return entries.filter((e) => e.parts.length > 0);
  }
  /** What a run begins with: what was stopped before it, words of the owner that were left over, its task or its order. */
  #first(r: Pick<Tx, 'prepare'>): Part[] {
    const { tail, from } = this.#old;
    const { threadId } = this.#run;
    const after = Math.max(from, tail?.step.through ?? 0);
    // What it has taken itself before it began anew is its own, and so is an order that the owner has it take up again.
    const own = [this.#run.id, ...(takesUp(this.#run) ? [this.#run.rootId] : [])];
    return [
      ...(tail?.stopped === true ? [stoppedNote()] : []),
      ...leftOver(r, {
        ...{ threadId, after, since: Math.max(from, workedFrom(r, threadId, tail?.runId)) },
        isForOther: ({ id, runId }) => !own.includes(runId) && this.#isForOne(r, id),
        mine: this.#mine,
      }),
      ...(this.#run.source === 'owner' ? [] : taskOf(r, this.#run)),
      ...(takesUp(this.#run) ? [againNote()] : []),
    ];
  }

  /** Something came while a turn is under way. */
  look(): void {
    this.#steer(this.#p.store().readTx((r) => this.#unread(r)));
  }
  #steer(found: readonly Unread[]): void {
    for (const u of found) {
      if (this.#given.has(u.id)) continue;
      this.#given.add(u.id);
      this.#runtime.steer(u.parts);
    }
  }

  /** Inside the transaction that keeps the step which carries it. */
  take(t: Tx): void {
    const { own, later } = this.#all(t);
    this.#steer(own);
    this.#ctx.takeInputs(t, later);
    this.#given.clear();
    if (this.#begins) this.#fromAbove(t);
    this.#begins = false;
  }
  /** The thread of a child knows the sources of what marks it from above. */
  #fromAbove(t: Tx): void {
    const { parentId, threadId, link } = this.#run;
    if (parentId === undefined || link === 'handoff') return;
    const parent = t.prepare('SELECT thread_id FROM runs WHERE id = ?').get([parentId]);
    if (parent !== undefined) this.#p.labels.inherit(t, threadId, String(parent['thread_id']));
  }
}
