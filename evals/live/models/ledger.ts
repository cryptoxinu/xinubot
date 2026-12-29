import type { Spending } from '../tasks/spending.ts';
import { XinuError } from '../../../daemon/src/errors.ts';

const dollars = (micro: number): string => (micro / 1_000_000).toFixed(4);

/** Holds the worst cost of each request before it leaves, and refuses the one that could pass the cap. */
export class Ledger {
  readonly capMicro: number;
  readonly #warnMicro: number;
  readonly #warn: (text: string) => void;
  readonly #held = new Map<string, number>();
  readonly #journal: Spending | undefined;
  readonly #release = new Map<string, (bill: number) => void>();
  #caseCeiling = Infinity;
  #n = 0;
  #warned = false;
  spentMicro = 0;
  /** Refusals that were taken as free, and what they cost if that is wrong. The cap counts them. */
  assumedFree = 0;
  assumedFreeMicro = 0;
  /** What was held for each request that was let through, in order. */
  readonly holds: number[] = [];
  /** A request was refused. From then on every other one is refused too. */
  full = false;

  constructor(o: { journal?: Spending; capMicro: number; warnMicro: number; warn: (text: string) => void }) {
    this.#journal = o.journal;
    this.capMicro = o.capMicro;
    this.#warnMicro = o.warnMicro;
    this.#warn = o.warn;
  }

  /** A round may start another job only after accounting even for an unanswered request. */
  get exposureMicro(): number {
    return this.spentMicro + this.assumedFreeMicro + [...this.#held.values()].reduce((a, b) => a + b, 0);
  }

  get pending(): number {
    return this.#held.size;
  }

  get requests(): number {
    return this.holds.length;
  }

  beginCase(limit: number): void {
    if (!Number.isSafeInteger(limit) || limit <= 0) throw Error('Invalid case limit');
    this.#caseCeiling = this.exposureMicro + limit;
  }
  reserve(micro: number): string {
    if (!Number.isSafeInteger(micro) || micro < 0) throw new XinuError('price_unknown', 'no worst cost');
    const cap = Math.min(this.capMicro, this.#caseCeiling);
    if (this.full || this.exposureMicro + micro > cap) {
      this.full = true;
      throw new XinuError(
        'out_of_budget',
        `the cap of ${dollars(cap)} dollars could be passed; nothing more is sent`,
      );
    }
    const ticket = `held ${++this.#n}`;
    if (this.#journal) {
      try {
        this.#release.set(ticket, this.#journal.reserve(micro));
      } catch (e) {
        this.full = true;
        throw e;
      }
    }
    this.#held.set(ticket, micro);
    this.holds.push(micro);
    return ticket;
  }

  /** For the end of a run, to hold against the invoice. */
  summary(): string {
    const free = `${this.assumedFree} refusals were taken as free; they cost ${dollars(this.assumedFreeMicro)} at most if not`;
    return `${this.requests} requests, ${dollars(this.spentMicro)} dollars at most; ${free}`;
  }

  settle(ticket: string, micro: number, assumedFreeMicro?: number, estimated = false): void {
    const hold = this.#held.get(ticket);
    if (hold === undefined || [micro, assumedFreeMicro ?? 0].some((n) => !Number.isSafeInteger(n) || n < 0)) {
      this.full = true;
      throw Error(hold === undefined ? ticket + ' was settled before' : 'invalid settlement');
    }
    const actual = micro + (assumedFreeMicro ?? 0);
    const charge = estimated && this.#journal ? Math.max(hold, actual) : actual;
    try {
      this.#release.get(ticket)?.(charge);
    } catch (e) {
      this.full = true;
      throw e;
    }
    this.#release.delete(ticket);
    this.#held.delete(ticket);
    this.spentMicro += micro + charge - actual;
    if (assumedFreeMicro !== undefined) {
      this.assumedFree += 1;
      this.assumedFreeMicro += assumedFreeMicro;
    }
    if (micro + (assumedFreeMicro ?? 0) > hold) {
      this.full = true;
      throw Error('bill exceeds its hold');
    }
    if (this.#warned || this.spentMicro < this.#warnMicro) return;
    this.#warned = true;
    this.#warn(`${dollars(this.spentMicro)} dollars are spent; the cap is ${dollars(this.capMicro)}`);
  }
}
