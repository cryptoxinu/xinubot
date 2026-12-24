import type { ErrorBody, Labels, MessageBlock } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import type { ResumedBy, Run, RunContext, RunOutcome, RunWorker } from '../engine/types.ts';
import { LeaseLost, type LimitName } from '../engine/types.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError, errorFields } from '../errors.ts';
import type { IdPrefix } from '../ids.ts';
import type { CanonicalMessage } from '../models/types.ts';
import { clockLine, volatileBlock } from '../prompt/volatile.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import type { Executor } from '../tools/executor.ts';
import { NONE } from '../tools/labels.ts';
import { type Contexts, isGone } from './context.ts';
import { type Unread, neverShown, ownerContent, ownerLabels, unread } from './input.ts';
import { type OpeningParts, openingAfter } from './opening.ts';
import { Progress, WAITING_FOR_MODEL } from './progress.ts';
import type { ResolveModels } from './resolve-models.ts';
import { runtimes } from './runtimes.ts';
import { type DeltaSink, Screen } from './screen.ts';
import type { Opening, Session, SessionReason } from './session.ts';
import type { AgentRuntime, RuntimeEvent } from './types.ts';

/** So long after its last request a conversation starts afresh (rule 35). */
const QUIET_MS = 30 * 60_000;
/** Recall keeps to its own 150 ms. This is no wait for it, only the end of one by a module that hangs. */
const RECALL_MS = 5_000;

export interface WorkerParts extends OpeningParts {
  executor: Executor;
  contexts: Contexts;
  need: (module: string) => Promise<'ready' | 'off'>;
  whyOff: (module: string) => string | undefined;
  deltas: () => DeltaSink | null;
  resolveModels: ResolveModels;
  newId: (p: IdPrefix) => string;
}

type Volatile = { text: string; labels: Labels };
const NOTHING: Volatile = { text: '', labels: NONE };

/** Runs the turns of a run on the runtime of its lane, and shows and stores what comes of them. */
export class Worker implements RunWorker {
  readonly #p: WorkerParts;

  constructor(p: WorkerParts) {
    this.#p = p;
  }

  async execute(ctx: RunContext): Promise<RunOutcome> {
    const { run } = ctx;
    const screen = run.attended ? new Screen(this.#p, ctx) : null;
    try {
      return await this.#execute(ctx, screen);
    } catch (e) {
      if (e instanceof LeaseLost || ctx.signal.aborted) return { state: 'failed', reason: 'interrupted' };
      this.#p.log().error('runtime.run', e, { run: run.id });
      const known = e instanceof XinuError;
      return this.#ended(screen, {
        code: known ? e.code : 'provider_error',
        message: known ? e.message : errorFields(e).error,
        retryable: false,
      });
    }
  }

  async #execute(ctx: RunContext, screen: Screen | null): Promise<RunOutcome> {
    const { run } = ctx;
    const { contexts, need, whyOff, resolveModels, executor, clock, log } = this.#p;
    const make = runtimes.get(run.lane);
    if (make === undefined) throw new XinuError('unsupported', 'this build has no such runtime');
    if ((await need('models')) === 'off')
      throw new XinuError('provider_error', whyOff('models') ?? 'The models are switched off.');
    const chain = await resolveModels('talk', run);

    let session = await this.#session(ctx);
    const history = await contexts.load(session, run.id).catch(async (e: unknown) => {
      if (!isGone(e)) throw e;
      session = await this.#open(ctx, 'purge', null);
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
    // The notes of a session that began later hold what was said before it.
    const from = session.reason === 'new' ? 0 : session.startedAt;
    const reader = new Inbox(this.#p, ctx, runtime, from);
    ctx.onSteer(() => reader.look());
    try {
      const tools = executor.as({ progress: (summary) => progress.tell({ tool: '', summary }) });
      await runtime.start({
        ...{ threadId: run.threadId, sessionId: session.id, bot: run.bot, space: run.space },
        ...{ prefix: session.prefix, history, chain, tools },
      });
      if (ctx.signal.aborted) return { state: 'failed', reason: 'interrupted' };
      let begun = (await contexts.tail(run.threadId))?.runId === run.id;
      for (;;) {
        const input = reader.next(begun);
        const volatile = begun ? NOTHING : await this.#volatile(run, input);
        reader.also = volatile.labels;
        const turn = runtime.send({
          ...{ runId: run.id, volatile: volatile.text, messages: input, attended: run.attended, run: ctx },
          take: (t) => reader.take(t),
        });
        const end = await this.#show(turn, screen, progress);
        if (end.type === 'waiting')
          return { state: 'needs_owner', needs: end.needs, ref: end.ref, until: end.expiresAt };
        if (end.reason === 'interrupted') return { state: 'failed', reason: 'interrupted' };
        if (end.reason === 'error')
          return this.#ended(screen, end.error ?? { code: 'provider_error', message: '', retryable: false });
        begun = true;
        // A message that came with the last word of the answer still belongs to this run (rule 26).
        if (reader.waiting()) continue;
        return { state: run.attended || this.#madeCard(run) ? 'succeeded' : 'nothing_to_do' };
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
  ): Promise<Extract<RuntimeEvent, { type: 'done' | 'waiting' }>> {
    const working = new Map<string, { tool: string; summary: string }>();
    for await (const e of turn) {
      switch (e.type) {
        case 'text':
          if (screen === null) break;
          progress.heard();
          screen.text(e.index, e.text, e.done);
          break;
        case 'restart':
          screen?.again();
          break;
        case 'answer':
          screen?.end();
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

  /** How a run ends that could not do its work. The owner of an attended one reads why. */
  #ended(screen: Screen | null, { code, message, details }: ErrorBody): RunOutcome {
    if (code === 'out_of_budget' && typeof details?.['limit'] === 'string')
      return { state: 'out_of_budget', limit: details['limit'] as LimitName };
    const own = code === 'provider_not_allowed' || details?.['maxChars'] !== undefined;
    screen?.say(own ? message : (TOLD[code] ?? FAILED));
    const reason = details?.['reason'];
    return { state: 'failed', reason: typeof reason === 'string' ? reason : code };
  }

  #madeCard(run: Run): boolean {
    return (
      this.#p
        .store()
        .readTx((r) => r.prepare('SELECT 1 AS n FROM cards WHERE run_id = ? LIMIT 1').get([run.id])) !==
      undefined
    );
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
    return this.#wasQuiet(ctx.run, current) ? this.#open(ctx, 'idle', current) : current;
  }

  /** The owner writes again after a quiet time, and nothing else is under way in the thread. */
  #wasQuiet(run: Run, session: Session): boolean {
    if (run.source !== 'owner') return false;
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
          `SELECT max(ifnull(s.ended_at, s.started_at)) AS at FROM steps s JOIN runs r ON r.id = s.run_id
           WHERE r.thread_id = ? AND s.kind = 'model' AND s.created_at >= ?`,
        )
        .get([run.threadId, session.startedAt])?.['at'];
      return typeof last === 'number' && run.createdAt - last > QUIET_MS;
    });
  }

  async #open(ctx: RunContext, reason: SessionReason, before: Session | null): Promise<Session> {
    const { sessions, labels, contexts } = this.#p;
    const { id: runId, threadId, bot, space } = ctx.run;
    const prefix = await sessions.build(bot, space);
    let after: { opening: Opening; labels: Labels } | null = null;
    if (reason !== 'new') {
      const begun = (await contexts.tail(threadId))?.runId === runId;
      after = await openingAfter(this.#p, { threadId, runId, before, begun });
    }
    let session: Session | null = null;
    ctx.commit((t) => {
      if (after !== null) labels.startSession(t, threadId, after.labels);
      const carried = after?.labels ?? labels.read(threadId).labels;
      session = sessions.open(t, {
        ...{ threadId, reason, prefix, labels: carried },
        ...(after === null ? {} : { opening: after.opening }),
      });
    });
    if (session === null) throw new LeaseLost();
    return session;
  }

  async #volatile(run: Run, input: CanonicalMessage[]): Promise<Volatile> {
    const { clock, store, sources, log, redactor } = this.#p;
    const now = clockLine(clock.now(), store().readTx(ownerZone));
    try {
      const late = (): Error => new XinuError('timeout', 'recall took too long');
      const asked = sources().volatile({ runId: run.id, input });
      const { recall, openLoops, labels } = await withDeadline(clock, RECALL_MS, asked, late);
      // What a module gives goes to the disk with the step, so it is cleaned like everything that does.
      return { text: redactor().redact(volatileBlock({ now, recall, openLoops }), 'store').text, labels };
    } catch (e) {
      log().error('runtime.volatile', e, { run: run.id });
      return { text: volatileBlock({ now, recall: '', openLoops: '' }), labels: NONE };
    }
  }
}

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
  readonly #p: Pick<WorkerParts, 'store' | 'labels'>;
  readonly #run: Run;
  readonly #ctx: RunContext;
  readonly #by: ResumedBy | undefined;
  readonly #runtime: AgentRuntime;
  readonly #from: number;
  /** What the runtime has and nobody has marked yet. */
  #given = new Set<string>();
  /** The labels of whatever else goes with the first request. */
  also: Labels = NONE;

  constructor(
    p: Pick<WorkerParts, 'store' | 'labels'>,
    ctx: RunContext,
    runtime: AgentRuntime,
    from: number,
  ) {
    this.#from = from;
    this.#p = p;
    this.#ctx = ctx;
    this.#run = ctx.run;
    this.#by = ctx.resumed?.by;
    this.#runtime = runtime;
  }

  #unread(r: Pick<Tx, 'prepare'>): Unread[] {
    return unread(r, this.#run, this.#by);
  }
  waiting(): boolean {
    return !this.#ctx.signal.aborted && this.#p.store().readTx((r) => this.#unread(r)).length > 0;
  }

  /** What stands at the start of a turn, as one message. */
  next(begun: boolean): CanonicalMessage[] {
    const { unread: found, task } = this.#p.store().readTx((r) => ({
      unread: this.#unread(r),
      task: begun ? [] : this.#asked(r),
    }));
    this.#given = new Set(found.map((u) => u.id));
    this.#task = task.reduce((l, u) => unionLabels(l, u.labels), NONE);
    this.#begins = !begun;
    const content = [...task, ...found].flatMap((u) => u.content);
    return content.length === 0 ? [] : [{ role: 'user', content }];
  }
  #task: Labels = NONE;
  /** The next step is the first of the run. */
  #begins = false;
  /** What else a run begins with: words of the owner that were left over, or its task. */
  #asked(r: Pick<Tx, 'prepare'>): Unread[] {
    const { id, threadId, source } = this.#run;
    return source === 'owner'
      ? neverShown(r, { threadId, runId: id, from: this.#from })
      : taskOf(r, this.#run);
  }

  /** Something came while a turn is under way. */
  look(): void {
    this.#steer(this.#p.store().readTx((r) => this.#unread(r)));
  }
  #steer(found: readonly Unread[]): void {
    for (const u of found) {
      if (this.#given.has(u.id)) continue;
      this.#given.add(u.id);
      this.#runtime.steer(u.content);
    }
  }

  /** Inside the transaction that keeps the step which carries it. */
  take(t: Tx): void {
    const found = this.#unread(t);
    this.#steer(found);
    this.#ctx.takeInputs(t);
    this.#given.clear();
    const labels = [this.also, this.#task, ...found.map((u) => u.labels)].reduce(unionLabels, NONE);
    this.also = NONE;
    this.#task = NONE;
    const step = t
      .prepare('SELECT id FROM steps WHERE run_id = ? ORDER BY n DESC LIMIT 1')
      .get([this.#run.id])?.['id'];
    if (typeof step !== 'string') return;
    if (this.#begins) this.#fromAbove(t, step);
    this.#begins = false;
    this.#p.labels.add(t, this.#run.threadId, labels, step);
    // What the model says now can come from all of it.
    t.prepare('UPDATE steps SET labels = (SELECT labels FROM threads WHERE id = ?) WHERE id = ?').run([
      ...[this.#run.threadId, step],
    ]);
  }
  /** A child was told what to do by a run that had read things: whatever marked that context marks this one. */
  #fromAbove(t: Tx, step: string): void {
    const { parentId, threadId } = this.#run;
    if (parentId === undefined) return;
    const parent = t.prepare('SELECT thread_id FROM runs WHERE id = ?').get([parentId]);
    if (parent !== undefined) this.#p.labels.inherit(t, threadId, String(parent['thread_id']));
    // Its thread may have been reset since.
    const read = t.prepare('SELECT labels FROM steps WHERE run_id = ?').all([parentId]);
    const labels = read.map((s) => JSON.parse(String(s['labels'])) as Labels).reduce(unionLabels, NONE);
    this.#p.labels.add(t, threadId, labels, step);
  }
}

/** What a run of an automation or of another bot is asked to do: the messages that were written for it. */
function taskOf(r: Pick<Tx, 'prepare'>, run: Run): Unread[] {
  return r
    .prepare(
      `SELECT id, blocks, origin FROM messages
       WHERE run_id = ? AND role IN ('system', 'peer') AND source IN ('automation', 'bot') ORDER BY id`,
    )
    .all([run.id])
    .map((m) => {
      const blocks = JSON.parse(String(m['blocks'])) as MessageBlock[];
      const strange = m['origin'] === 'untrusted' || m['origin'] === 'imported';
      const labels = unionLabels(ownerLabels(blocks), { ...NONE, untrusted: strange });
      return { id: String(m['id']), content: ownerContent(blocks), labels };
    });
}
