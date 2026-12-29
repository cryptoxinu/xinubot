import { readAction } from '../engine/rows.ts';
import type { Action } from '../engine/types.ts';
import type { Clock } from '../ports.ts';
import { type Store, type Tx, openOf } from '../store/index.ts';

/**
 * The one release of what a bot sends without a tap (R-164, point 7). It waits for the end of the undo time, or for whatever
 * ends that before: Undo, an edit, a pause, a stop.
 */
export class UndoTime {
  readonly #o: { store: () => Store; clock: Clock };
  readonly #waits = new Map<string, () => void>();
  constructor(o: { store: () => Store; clock: Clock }) {
    this.#o = o;
  }

  /** Told of every move of a send, in its transaction. */
  moved(t: Tx, a: Action): void {
    if (this.#waits.has(a.id)) openOf(t).afterCommit.push(() => this.#waits.get(a.id)?.());
  }

  async over(actionId: string, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const a = this.#o.store().readTx((r) => readAction(r, actionId));
      if (a.state !== 'approved' || a.undoUntil === undefined) return;
      const left = a.undoUntil - this.#o.clock.now();
      if (left <= 0) return;
      await this.#sleep(actionId, left, signal);
    }
  }

  async #sleep(actionId: string, ms: number, signal: AbortSignal): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    const timer = this.#o.clock.setTimer(ms, resolve);
    this.#waits.set(actionId, resolve);
    signal.addEventListener('abort', () => resolve(), { once: true });
    await promise;
    timer.cancel();
    this.#waits.delete(actionId);
  }
}
