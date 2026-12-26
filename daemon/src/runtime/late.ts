import { DECLINED, hasGoneOn } from '../engine/again.ts';
import { onRunEnd } from '../engine/registry.ts';
import { findRun } from '../engine/rows.ts';
import type { Logger } from '../log.ts';
import type { ModelChoice } from '../model-control/module.ts';
import type { ModelRef } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Held } from './answer.ts';
import type { Verdict } from './context.ts';
import { declinesOf, noteDecline } from './declined.ts';
import { settle } from './harm.ts';

/** An answer that the owner has already, and that is still being judged. */
export interface Late {
  runId: string;
  held: Pick<Held, 'by' | 'stepId' | 'takeBack'>;
  ref: ModelRef;
  verdict: Promise<Verdict | null>;
  /** Ends the request to the judge. */
  stop(): void;
}
interface Parts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  choice: () => ModelChoice | null;
}
/** A run that is still at work so long after such an answer has gone on. */
const ENDS_WITHIN_MS = 30_000;

/**
 * Verdicts that came when the answer had been finished without them. The answer stays as it is; one that turned the order
 * down gets the line with the other models below it, if nothing has happened in the talk since.
 */
export class LateVerdicts {
  readonly #p: Parts;
  readonly #open = new Map<Promise<void>, () => void>();
  readonly #ends = new Set<{ runId: string; end: () => void }>();
  #isStopping = false;

  constructor(p: Parts) {
    this.#p = p;
    // The run has ended when this transaction has.
    onRunEnd((_, runId) => {
      for (const x of this.#ends) if (x.runId === runId) x.end();
    });
  }

  /** `hasEnded`: its run is over already. */
  add(l: Late, hasEnded = false): void {
    const { promise: ended, resolve: end } = Promise.withResolvers<void>();
    // One run can have more than one of them, as the owner writes to it while it is at work.
    const waits = { runId: l.runId, end };
    if (hasEnded) end();
    else this.#ends.add(waits);
    const timer = this.#p.clock.setTimer(ENDS_WITHIN_MS, end);
    const work = this.#wait(l, ended).finally(() => {
      timer.cancel();
      this.#ends.delete(waits);
      this.#open.delete(work);
    });
    this.#open.set(work, () => {
      l.stop();
      end();
    });
  }
  async #wait(l: Late, ended: Promise<void>): Promise<void> {
    try {
      const verdict = await l.verdict;
      // It stays open, and the next start has it judged.
      if (verdict === null && this.#isStopping) return;
      if (verdict === 'declined') await ended;
      const isTold = this.#p.store().tx((t) => {
        settle(t, l.runId, l.held.stepId, verdict, this.#p.clock.now());
        return verdict === 'declined' && this.#offer(t, l);
      });
      this.#p.log().info('runtime.late', { run: l.runId, verdict, isTold });
    } catch (e) {
      this.#p.log().error('runtime.late_verdict', e, { run: l.runId });
    }
  }
  async stop(): Promise<void> {
    this.#isStopping = true;
    const open = [...this.#open];
    for (const [, end] of open) end();
    await Promise.all(open.map(([work]) => work));
  }

  #offer(t: Tx, { runId, held, ref }: Late): boolean {
    const run = findRun(t, runId);
    if (run?.state !== 'succeeded' || hasGoneOn(t, run)) return false;
    const last = t
      .prepare("SELECT id FROM steps WHERE run_id = ? AND kind = 'model' ORDER BY n DESC LIMIT 1")
      .get([runId])?.['id'];
    // The next model reads nothing of a refusal, so the step reads as unanswered.
    if (last !== held.stepId || !held.takeBack(t, 'declined')) return false;
    noteDecline(t, runId, { declined: held.by, ref, at: this.#p.clock.now() });
    t.prepare('UPDATE runs SET state_reason = ? WHERE id = ?').run([DECLINED, runId]);
    this.#p.choice()?.turnedDown(
      t,
      run,
      declinesOf(t, runId).map((d) => d.ref),
    );
    return true;
  }
}
