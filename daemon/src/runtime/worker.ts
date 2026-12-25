import type { ErrorBody, Labels } from '@xinu/proto';
import { takesUp } from '../engine/again.ts';
import type { ResumedBy, Run, RunContext, RunOutcome, RunWorker } from '../engine/types.ts';
import { LeaseLost, LegEnded, type LimitName } from '../engine/types.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError, errorFields } from '../errors.ts';
import type { DeltaSink } from '../gateway/ports.ts';
import type { ModelChoice } from '../model-control/module.ts';
import type { IdPrefix } from '../ids.ts';
import type { ModelRef } from '../models/types.ts';
import { NO_RULES } from '../prompt/built-in-sources.ts';
import { clockLine, volatileTexts } from '../prompt/volatile.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { restoredAt } from '../restore/restored.ts';
import type { Executor } from '../tools/executor.ts';
import { NONE } from '../tools/labels.ts';
import type { LabelStore } from '../tools/types.ts';
import { type Contexts, type Tail, hasExpired, isGone } from './context.ts';
import { DECLINED } from './declined.ts';
import { type Entry, type Part, UNKNOWN, has, labelsOf, textPart, userEntry } from './history.ts';
import {
  type Unread,
  againNote,
  entriesFromRows,
  heardStranger,
  leftOver,
  orderAgain,
  stoppedNote,
  taskOf,
  unread,
} from './input.ts';
import { type OpeningParts, openingAfter } from './opening.ts';
import { Progress, WAITING_FOR_MODEL } from './progress.ts';
import type { PickModels, Picked } from './resolve-models.ts';
import { runtimes } from './runtimes.ts';
import type { Citations } from '../web/citations.ts';
import { Screen } from './screen.ts';
import type { Opening, Session, SessionReason } from './session.ts';
import type { TurnHandlers } from './turn-handlers.ts';
import type { AgentRuntime, RuntimeEvent } from './types.ts';

/** So long after its last request a conversation starts afresh (rule 35). */
const QUIET_MS = 30 * 60_000;

export interface WorkerParts extends OpeningParts {
  executor: Executor;
  contexts: Contexts;
  handlers: TurnHandlers;
  need: (module: string) => Promise<'ready' | 'off'>;
  whyOff: (module: string) => string | undefined;
  deltas: () => DeltaSink | null;
  pickModels: PickModels;
  /** Tells the owner when another model answers than theirs. */
  choice: () => ModelChoice | null;
  newId: (p: IdPrefix) => string;
  citations?: () => Pick<Citations, 'load' | 'render'> | null;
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
      return await this.#execute(ctx, screen);
    } catch (e) {
      if (e instanceof LegEnded) throw e;
      if (e instanceof LeaseLost || ctx.signal.aborted) return { state: 'failed', reason: 'interrupted' };
      this.#p.log().error('runtime.run', e, { run: run.id });
      const known = e instanceof XinuError;
      return this.#ended(screen, {
        code: known ? e.code : 'provider_error',
        message: known ? e.message : errorFields(e).error,
        retryable: false,
        ...(known && e.details !== undefined ? { details: e.details } : {}),
      });
    }
  }

  async #execute(ctx: RunContext, screen: Screen | null): Promise<RunOutcome> {
    const { run } = ctx;
    const { contexts, need, whyOff, pickModels, executor, clock, log } = this.#p;
    const make = runtimes.get(run.lane);
    if (make === undefined) throw new XinuError('unsupported', 'this build has no such runtime');
    if ((await need('models')) === 'off')
      throw new XinuError('provider_error', whyOff('models') ?? 'The models are switched off.');
    const [talk, vision] = [await pickModels(roleOf(run), run), await pickModels('vision', run)];
    const { chain } = talk;
    // Without them a mark stays a mark, and that is no reason not to answer.
    await this.#p
      .citations?.()
      ?.load(run.id)
      .catch((e: unknown) => log().error('runtime.citations', e));

    let session = await this.#session(ctx);
    const history = await contexts.load(session, run.id).catch(async (e: unknown) => {
      if (!isGone(e)) throw e;
      session = await this.#open(ctx, 'purge', hasExpired(e) ? session : null);
      return contexts.load(session, run.id);
    });
    if (ctx.resumed?.by === 'crash') screen?.repair(await contexts.said(run.id));

    const progress = new Progress(clock, log, (line) =>
      ctx.commit((t) =>
        t.append({ type: 'step.progress', threadId: run.threadId, payload: { runId: run.id, ...line } }),
      ),
    );
    const runtime = make();
    const interrupt = (): void => runtime.interrupt();
    ctx.signal.addEventListener('abort', interrupt, { once: true });
    const tail = await contexts.tail(run.threadId);
    const reader = new Inbox(this.#p, ctx, runtime, { tail, from: session.fromSeq });
    ctx.onSteer(() => reader.look());
    try {
      const tools = executor.as({ progress: (summary) => progress.tell({ tool: '', summary }) });
      await runtime.start({
        ...{ threadId: run.threadId, sessionId: session.id, bot: run.bot, space: run.space },
        ...{ prefix: session.prefix, history, chain, tools },
        ...(vision.chain.length === 0 ? {} : { vision: vision.chain }),
      });
      if (ctx.signal.aborted) return { state: 'failed', reason: 'interrupted' };
      let begun = tail?.runId === run.id;
      for (;;) {
        const input = reader.next(begun);
        // A purge can have taken them from a run at work, and its rules hold to its end.
        const there = begun && history.some((e) => e.run === run.id && has(e, 'volatile'));
        const volatile = there ? [] : await this.#volatile(run, input);
        const turn = runtime.send({
          ...{ runId: run.id, volatile, input, attended: run.attended, run: ctx },
          look: () => reader.look(),
          take: (t) => reader.take(t),
        });
        const end = await this.#show(turn, screen, progress, (e) => this.#answered(ctx, e, { talk, vision }));
        if (end.type === 'waiting')
          return { state: 'needs_owner', needs: end.needs, ref: end.ref, until: end.expiresAt };
        if (end.reason === 'interrupted') return { state: 'failed', reason: 'interrupted' };
        if (end.reason === 'error' && end.error?.details?.['reason'] === DECLINED)
          return this.#turnedDown(ctx, screen, end.error.details['refs'] as unknown as ModelRef[]);
        if (end.reason === 'error')
          return this.#ended(screen, end.error ?? { code: 'provider_error', message: '', retryable: false });
        begun = true;
        // A message that came with the last word of the answer still belongs to this run (rule 26).
        if (reader.waiting()) continue;
        return { state: this.#hasSpoken(run) ? 'succeeded' : 'nothing_to_do' };
      }
    } finally {
      progress.stop();
      ctx.signal.removeEventListener('abort', interrupt);
      await runtime.stop();
    }
  }

  /** Passes on what a turn tells, and gives its last event. */
  async #show(
    turn: AsyncIterable<RuntimeEvent>,
    screen: Screen | null,
    progress: Progress,
    answered: (e: Extract<RuntimeEvent, { type: 'answered' }>) => Promise<void>,
  ): Promise<Extract<RuntimeEvent, { type: 'done' | 'waiting' }>> {
    const working = new Map<string, { tool: string; summary: string }>();
    for await (const e of turn) {
      switch (e.type) {
        case 'text':
          if (screen === null) break;
          progress.heard();
          screen.text(e.index, e.text, e.done, e.held);
          break;
        case 'restart':
          screen?.restart();
          break;
        case 'answer':
          screen?.end();
          break;
        case 'answered':
          await answered(e);
          break;
        case 'tool':
          if (e.phase === 'started') {
            working.set(e.callId, { tool: e.name, summary: e.summary });
            progress.tell({ tool: e.name, summary: e.summary });
          } else {
            working.delete(e.callId);
            progress.now([...working.values()].at(-1) ?? { tool: '', summary: WAITING_FOR_MODEL });
          }
          break;
        case 'usage':
          break; // the budget has stored it already
        case 'waiting':
        case 'done':
          screen?.end();
          return e;
      }
    }
    throw new XinuError('provider_error', 'the turn had no end');
  }

  /** It is told or kept when it was not the model that the owner chose. The answer stands, whatever becomes of that. */
  async #answered(
    ctx: RunContext,
    { ref, passed, seen, background }: Extract<RuntimeEvent, { type: 'answered' }>,
    { talk, vision }: { talk: Picked; vision: Picked },
  ): Promise<void> {
    try {
      const own = seen && vision.wanted.length > 0 ? 'vision' : roleOf(ctx.run);
      const role = background === true ? 'background' : own;
      const { wanted } =
        background === true
          ? await this.#p.pickModels('background', ctx.run)
          : own === 'vision'
            ? vision
            : talk;
      this.#p.choice()?.answered(ctx, { role, ref, wanted, passed });
    } catch (e) {
      if (e instanceof LeaseLost || ctx.signal.aborted) throw e;
      this.#p.log().error('runtime.stand_in', e, { run: ctx.run.id });
    }
  }

  /** How a run ends that could not do its work. The owner of an attended one reads why. */
  #ended(screen: Screen | null, { code, message, details }: ErrorBody): RunOutcome {
    if (code === 'out_of_budget' && typeof details?.['limit'] === 'string')
      return { state: 'out_of_budget', limit: details['limit'] as LimitName };
    const reason = details?.['reason'];
    const own = code === 'provider_not_allowed' || details?.['maxChars'] !== undefined || reason === NO_RULES;
    screen?.say(own ? message : (TOLD[code] ?? FAILED));
    return { state: 'failed', reason: typeof reason === 'string' ? reason : code };
  }

  /** One line with the names of the models, and the others to try it with. */
  #turnedDown(ctx: RunContext, screen: Screen | null, refs: readonly ModelRef[]): RunOutcome {
    const choice = this.#p.choice();
    if (choice !== null) ctx.commit((t) => choice.turnedDown(t, ctx.run, refs));
    else if (!this.#hasTold(ctx.run))
      screen?.say(`${refs.map((r) => r.model).join(' and ')} turned this down.`);
    return { state: 'failed', reason: DECLINED };
  }

  /** A crash after that line comes here once more. */
  #hasTold({ id }: Run): boolean {
    const sql =
      "SELECT 1 AS n FROM messages WHERE run_id = ? AND role = 'system' AND source = 'system' LIMIT 1";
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

  async #session(ctx: RunContext): Promise<Session> {
    let current: Session | null;
    try {
      current = await this.#p.sessions.current(ctx.run.threadId);
    } catch (e) {
      if (!isGone(e)) throw e;
      return this.#open(ctx, 'purge', null);
    }
    if (current === null) return this.#open(ctx, 'new', null);
    // Its steps hold what a stranger wrote as the owner's words, so it begins again from the messages.
    const { startedAt } = current;
    if (this.#p.store().readTx((r) => heardStranger(r, ctx.run.threadId, startedAt)))
      return this.#open(ctx, 'purge', null);
    return this.#isOfBefore(current) || this.#wasQuiet(ctx.run, current)
      ? this.#open(ctx, 'idle', current)
      : current;
  }

  /** A restore ends every session: the files and the tools that its prefix names may be others now (L34, rule 24). */
  #isOfBefore(session: Session): boolean {
    const at = this.#p.store().readTx(restoredAt);
    return at > 0 && session.startedAt <= at;
  }

  /** The owner writes again after a quiet time, and nothing else is under way in the thread. */
  #wasQuiet(run: Run, session: Session): boolean {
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
          'SELECT ifnull(ended_at, started_at) AS at FROM steps WHERE session_id = ? ORDER BY id DESC LIMIT 1',
        )
        .get([session.id])?.['at'];
      return typeof last === 'number' && run.createdAt - last > QUIET_MS;
    });
  }

  async #open(ctx: RunContext, reason: SessionReason, before: Session | null): Promise<Session> {
    const { sessions, labels } = this.#p;
    const { id: runId, threadId, bot, space } = ctx.run;
    // The blobs of the old one can go at any time before the new one stands.
    const old = reason === 'new' ? null : await this.#before(ctx.run, before);
    const { prefix, labels: fixed } = await sessions.build(bot, space);
    const opening = old === null ? null : await openingAfter(this.#p, { threadId, runId, ...old });
    const carried = unionLabels(
      opening === null ? labels.read(threadId).labels : labelsOf(opening.entries),
      fixed,
    );
    let session: Session | null = null;
    ctx.commit((t) => {
      if (opening !== null) labels.startSession(t, threadId, carried);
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
  ): Promise<{ entries: Entry[]; earlier: Opening | null; about: Labels; gone?: SessionReason }> {
    const { contexts, labels, sessions, store } = this.#p;
    let old: Session | null = null;
    if (session !== null)
      try {
        const entries = await contexts.load(session, id);
        return { entries, earlier: session.opening, about: NONE };
      } catch (e) {
        if (!isGone(e)) throw e;
        // What it began with was made from what came before it, and still says that.
        if (hasExpired(e)) old = session;
      }
    // Which step had which labels is not known any more.
    const about = labels.read(threadId).labels;
    const upTo = (await contexts.tail(threadId))?.step.through ?? 0;
    const after = sessions.fromSeq(threadId);
    const since =
      old === null ? {} : { since: { at: old.startedAt, wholeRuns: old.reason !== 'compaction' } };
    const rows = store().readTx((r) => entriesFromRows(r, { threadId, after, upTo, about, ...since }));
    if (old === null) return { entries: rows, earlier: null, about, gone: 'purge' };
    const entries = [...(old.opening?.entries ?? []), ...rows];
    return { entries, earlier: old.opening, about, gone: 'idle' };
  }

  /** What changes from run to run, as it is sent on every step of this one. */
  async #volatile(run: Run, input: readonly Entry[]): Promise<Part[]> {
    const { clock, store, sources, redactor } = this.#p;
    const now = clockLine(clock.now(), store().readTx(ownerZone));
    const order = store().readTx((r) => orderAgain(r, run));
    const about = { runId: run.id, input: [...order, ...input] };
    const { labels = UNKNOWN, ...given } = await sources().volatile(about);
    // What a module gives goes to the disk with the step, so it is cleaned like everything that does.
    return volatileTexts({ now, ...given }).map(({ kind, text }) =>
      textPart(kind, redactor().redact(text, 'store').text, labels),
    );
  }
}

/** The model that a run talks with: the one of its bot, or for a child that was given the small one, that. */
const roleOf = (run: Run): 'background' | 'talk' => (run.tier === 'background' ? 'background' : 'talk');

const FAILED = 'This could not be finished, because the model did not answer as it should.';
const TOLD: Readonly<Partial<Record<ErrorBody['code'], string>>> = {
  context_too_long:
    'This could not be finished: there is more to read than the model can take, even shortened.',
  provider_capacity: 'This could not be finished, because no model can be reached now.',
  provider_auth: 'This could not be finished, because the sign-in of the provider is no longer good.',
  provider_quota: 'This could not be finished, because the credit at the provider is used up.',
  price_unknown: 'This could not be finished, because the price of the model is not known.',
  unsupported: 'This could not be finished, because this build cannot run it.',
};

/** Hands the runtime what has come for a run, and marks it read when the runtime has kept it. */
class Inbox {
  readonly #p: { store: WorkerParts['store']; labels: LabelStore };
  readonly #run: Run;
  readonly #ctx: RunContext;
  readonly #by: ResumedBy | undefined;
  readonly #runtime: AgentRuntime;
  /** The newest step of the conversation when the run was taken up, and the event with which that begins. */
  readonly #old: { tail: Tail | null; from: number };
  /** What the runtime has and nobody has marked yet. */
  #given = new Set<string>();
  /** The next step is the first of the run. */
  #begins = false;

  constructor(
    p: Pick<WorkerParts, 'store' | 'labels'>,
    ctx: RunContext,
    runtime: AgentRuntime,
    old: { tail: Tail | null; from: number },
  ) {
    this.#p = p;
    this.#ctx = ctx;
    this.#run = ctx.run;
    this.#by = ctx.resumed?.by;
    this.#runtime = runtime;
    this.#old = old;
  }

  #unread(r: Pick<Tx, 'prepare'>): Unread[] {
    return unread(r, this.#run, this.#by);
  }
  waiting(): boolean {
    return !this.#ctx.signal.aborted && this.#p.store().readTx((r) => this.#unread(r)).length > 0;
  }

  /** What stands at the start of a turn, as one message. */
  next(begun: boolean): Entry[] {
    const { found, first } = this.#p.store().readTx((r) => ({
      found: this.#unread(r),
      first: begun ? [] : this.#first(r),
    }));
    this.#given = new Set(found.map((u) => u.id));
    this.#begins = !begun;
    const parts = [...first, ...found.flatMap((u) => u.parts)];
    return parts.length === 0 ? [] : [userEntry(...parts)];
  }
  /** What a run begins with: what was stopped before it, words of the owner that were left over, its task or its order. */
  #first(r: Pick<Tx, 'prepare'>): Part[] {
    const { tail, from } = this.#old;
    const after = Math.max(from, tail?.step.through ?? 0);
    return [
      ...(tail?.stopped === true ? [stoppedNote()] : []),
      ...leftOver(r, { threadId: this.#run.threadId, after }),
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
    this.#steer(this.#unread(t));
    this.#ctx.takeInputs(t);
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
