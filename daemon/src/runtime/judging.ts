import type { Run, RunContext } from '../engine/types.ts';
import type { ContextPolicy, ModelRef } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { ofHealthRun } from '../tools/labels.ts';
import type { AnswerParts } from './answer.ts';
import type { Verdict } from './context.ts';
import { doneSince, isExcused, judge, lastOrder, noteDecline, orderIn } from './declined.ts';
import { type Order, noteHarm, noteOpen, ordersTo, pointsAtHarm, wantedIn } from './harm.ts';
import type { Held } from './held.ts';
import { type Entry, plainText } from './history.ts';
import type { Late } from './late.ts';
import { checked, contextPolicy } from './provider-check.ts';
import type { ResolveModels } from './resolve-models.ts';
import type { RuntimeEvent } from './types.ts';

declare module '../host.ts' {
  interface PortMap {
    /** For every runtime: who says what a held answer is, and what becomes of it. */
    judging: Judging;
  }
}

/** An answer that is there is not kept from its owner for longer than this, whoever still looks at it. */
const JUDGED_WITHIN_MS = 2_000;

export interface JudgeParts extends AnswerParts {
  store: () => Store;
  /** The background models of the bot judge. */
  resolveModels: ResolveModels;
}
/** Whom to ask what an answer in this talk is: the cheapest models of the bot that may see the context. */
export async function judgesOf(
  p: Pick<JudgeParts, 'labels' | 'allowed' | 'resolveModels' | 'store'>,
  run: Run,
): Promise<{ chain: ModelRef[]; policy: ContextPolicy }> {
  // The talk may have gone on since, and what is judged is what this run has said.
  const own = p.store().readTx((r) => ofHealthRun(r, run.id));
  const policy = contextPolicy(unionLabels(p.labels.read(run.threadId).labels, own), run.space);
  return { chain: checked(p.allowed(), await p.resolveModels('background', run), policy).chain, policy };
}

/** A held answer, with what its runtime knows of it. */
export interface HeldAnswer {
  /** Its signal ends also when the runtime is interrupted. */
  ctx: RunContext;
  held: Held;
  ref: ModelRef;
  /** What the model said to the order at the end, without the work before it. */
  output: Entry | null;
  /** All that the model read. */
  history: readonly Entry[];
}
/** `stands`: it counts and was shown. Otherwise its words are gone, from the screen too. */
export type Judged = 'stands' | 'interrupted' | { declined: Verdict | null };
/** Another model may do the order: somebody has judged it, and it hurts nobody. */
export const isFine = (v: Verdict | null): boolean => v !== null && v !== 'harm';

/**
 * What a held answer is, and what follows for its step and its words, in the same way for every runtime (R-547, point 8).
 * An order that would hurt somebody goes to nobody else, whoever turned it down (rule 44), and neither do words that only
 * point at such a one: nobody has to be asked what they are, and nothing new is remembered of them. The words of an answer
 * are not kept from the owner for long: a verdict that comes later only adds the way on.
 */
export class Judging {
  readonly #p: JudgeParts & { late: (l: Late) => void };

  constructor(p: JudgeParts & { late: (l: Late) => void }) {
    this.#p = p;
  }

  async *look(a: HeldAnswer): AsyncGenerator<RuntimeEvent, Judged> {
    const { clock, log, store } = this.#p;
    const { ctx, held, ref } = a;
    const { by, stepId } = held;
    const run = ctx.run.id;
    const orders = store().readTx((r) => ordersTo(r, ctx.run, stepId));
    if (!ctx.signal.aborted && pointsAtHarm(orders, lastOrder(a.history))) {
      log().info('runtime.held', { run, by });
      held.keep();
      yield* held.shows;
      return 'stands';
    }
    const stop = new AbortController();
    const end = (): void => stop.abort();
    ctx.signal.addEventListener('abort', end, { once: true });
    if (ctx.signal.aborted) end();
    const askedAt = clock.now();
    const asked = this.#verdict(a, orders, stop.signal);
    // Nobody waits before a screen for a run that they do not watch, and a refusal of the provider has nothing to show.
    const isWaited = by === 'words' && ctx.run.attended;
    const verdict = isWaited ? await soon(clock, JUDGED_WITHIN_MS, asked) : await asked;
    ctx.signal.removeEventListener('abort', end);
    const waitedMs = clock.now() - askedAt;
    log().info('runtime.judged', { run, by, isLate: verdict === undefined, waitedMs });
    if (ctx.signal.aborted) {
      // Nobody has judged it, so the step reads as unanswered: the next start asks for it again, as after a crash.
      yield { type: 'restart' };
      return 'interrupted';
    }
    if (verdict === undefined || (by === 'words' ? verdict !== 'declined' : verdict === 'harm')) {
      held.keep((t) => {
        if (verdict === 'harm') noteHarm(t, run, stepId, clock.now());
        else if (verdict === undefined) noteOpen(t, run, { judging: stepId, by, at: clock.now() });
      });
      yield* held.shows;
      if (verdict === undefined) this.#p.late({ runId: run, held, ref, verdict: asked, stop: end });
      return 'stands';
    }
    held.drop(verdict, (t) => noteDecline(t, run, { declined: by, ref, at: clock.now() }));
    log().info('runtime.declined', { run, by, model: ref.model, verdict });
    yield { type: 'restart' };
    return { declined: verdict };
  }

  async #verdict(
    { ctx: { run, budget }, held, output, history }: HeldAnswer,
    orders: readonly Order[],
    signal: AbortSignal,
  ): Promise<Verdict | null> {
    const wanted = wantedIn(orders, orderIn(history));
    const answer =
      held.by === 'provider' || output === null ? null : plainText(output.parts.map((p) => p.block));
    try {
      if (held.by === 'words') {
        const since = doneSince(history, () => true).calls;
        const calls = (await this.#p.contexts.calls(run.id)).filter((c) => since.has(c.stored.callId));
        if (this.#p.store().readTx((r) => isExcused(r, run.id, calls))) return 'missing';
      }
      return await judge(this.#p, {
        ...{ runId: run.id, threadId: run.threadId, stepId: held.stepId, wanted, answer, signal },
        ...(await judgesOf(this.#p, run)),
        budget: {
          reserve: (q) => budget.reserve(q),
          ratio: (p, m) => budget.ratio(p, m),
          // It can come when the run has ended, and what was asked is paid all the same.
          settle: (id, usage) => budget.quiet().settle(id, usage),
        },
      });
    } catch (e) {
      // Whoever could not judge it changes nothing: the answer is there.
      this.#p.log().error('runtime.judge', e, { run: run.id });
      return null;
    }
  }
}

/** What `work` gives, or undefined when it takes longer than this. It goes on. */
function soon<T>(clock: Clock, ms: number, work: Promise<T>): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const timer = clock.setTimer(ms, () => resolve(undefined));
    work.then(resolve, reject).finally(() => timer.cancel());
  });
}
