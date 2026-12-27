import { defineFaultPoints, faultAt } from '../../engine/fault.ts';
import { unlessStopped } from '../../tools/limits.ts';
import type { OnlinePlace } from './source.ts';

FAULT: defineFaultPoints('L45c', ['online_waits']);

/**
 * One piece of work on a file at a time, whichever run it is of, and first come, first served. Two edits that both looked
 * before either went out would else write over each other.
 */
export class Alone {
  readonly #last = new Map<string, Promise<void>>();

  /** `work` hears whether it had to wait, as what was read before that may not hold any more. */
  async on<T>(
    { account, fileId }: OnlinePlace,
    signal: AbortSignal,
    work: (hasWaited: boolean) => Promise<T>,
  ): Promise<T> {
    const key = `${account}/${fileId}`;
    const before = this.#last.get(key);
    const mine = Promise.withResolvers<void>();
    const end = Promise.all([before, mine.promise]).then(() => undefined);
    this.#last.set(key, end);
    void end.then(() => {
      if (this.#last.get(key) === end) this.#last.delete(key);
    });
    try {
      if (before !== undefined) {
        FAULT: await faultAt('online_waits');
        await unlessStopped(before, signal);
      }
      return await work(before !== undefined);
    } finally {
      mine.resolve();
    }
  }
}
