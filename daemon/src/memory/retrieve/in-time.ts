import type { Clock } from '../../ports.ts';

/** So many of the last questions count. */
const QUESTIONS = 20;
/** So many in a row in time, and it is well again: an owner who asks little need not ask ten times to see it. */
const BACK = 5;
const LASTS_MS = 10 * 60_000;

export const TOO_LATE =
  'Memory finds by words alone for now, and misses what was said in other words: the part that also finds by meaning answers too late. Mostly this Mac is too busy, so close what you do not need on it. This line goes away by itself once answers come in time again.';

/**
 * Whether the questions to memory get their vector in time. One that comes too late stops nothing, so without this
 * nobody would hear that recall has gone on by words alone for days. A slow moment is no news.
 */
export class InTime {
  readonly #p: { clock: Clock; report: (why: string | null) => void };
  #last: boolean[] = [];
  /** Since when more than half of them came too late. */
  #since: number | null = null;
  #isTold = false;

  constructor(p: { clock: Clock; report: (why: string | null) => void }) {
    this.#p = p;
  }

  /** Called for each question that wanted a vector while the embedder was up. */
  saw(cameInTime: boolean): void {
    this.#last = [...this.#last, cameInTime].slice(-QUESTIONS);
    const late = this.#last.filter((x) => !x).length;
    const isBack = this.#isTold && !this.#last.slice(-BACK).includes(false);
    if (isBack || this.#last.length < QUESTIONS || late <= QUESTIONS / 2) {
      // What was late before is over, and must not count against the next slow moment.
      if (isBack) this.#last = [];
      this.#since = null;
      if (this.#isTold) this.#p.report(null);
      this.#isTold = false;
      return;
    }
    const now = this.#p.clock.elapsed();
    this.#since ??= now;
    if (cameInTime || this.#isTold || now - this.#since < LASTS_MS) return;
    this.#p.report(TOO_LATE);
    this.#isTold = true;
  }
}
