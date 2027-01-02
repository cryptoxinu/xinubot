import { defineFaultPoints, faultAt } from '../../engine/fault.ts';
import { unlessStopped } from '../../tools/limits.ts';

/** A file at a service, whichever account it is opened by. `suite`: null where nobody can say any more whose service it was. */
export interface AtService {
  suite: string | null;
  fileId: string;
}

FAULT: defineFaultPoints('L45c', ['online_waits']);

/**
 * One piece of work on a file at a time, whichever run and whichever account it is of, and first come, first served. Two
 * edits that both looked before either went out would else write over each other.
 */
export class Alone {
  readonly #last = new Map<string, Promise<void>>();

  /** `work` hears whether it had to wait, as what was read before that may not hold any more. */
  async on<T>(
    { suite, fileId }: AtService,
    signal: AbortSignal,
    work: (hasWaited: boolean) => Promise<T>,
  ): Promise<T> {
    const key = `${suite ?? ''}/${fileId}`;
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
