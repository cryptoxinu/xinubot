import { XinuError } from '../../../daemon/src/errors.ts';

const dollars = (micro: number): string => (micro / 1_000_000).toFixed(4);

/** Holds the worst cost of each request before it leaves, and refuses the one that could pass the cap. */
export class Ledger {
  readonly capMicro: number;
  readonly #warnMicro: number;
  readonly #warn: (text: string) => void;
  readonly #held = new Map<string, number>();
  #n = 0;
  #warned = false;
  spentMicro = 0;
  /** What was held for each request that was let through, in order. */
  readonly holds: number[] = [];
  /** A request was refused. From then on every other one is refused too. */
  full = false;

  constructor(o: { capMicro: number; warnMicro: number; warn: (text: string) => void }) {
    this.capMicro = o.capMicro;
    this.#warnMicro = o.warnMicro;
    this.#warn = o.warn;
  }

  get requests(): number {
    return this.holds.length;
  }

  reserve(micro: number): string {
    const held = [...this.#held.values()].reduce((a, b) => a + b, 0);
    if (!Number.isSafeInteger(micro) || micro < 0) throw new XinuError('price_unknown', 'no worst cost');
    if (this.full || this.spentMicro + held + micro > this.capMicro) {
      this.full = true;
      throw new XinuError(
        'out_of_budget',
        `the cap of ${dollars(this.capMicro)} dollars could be passed; nothing more is sent`,
      );
    }
    const ticket = `held ${++this.#n}`;
    this.#held.set(ticket, micro);
    this.holds.push(micro);
    return ticket;
  }

  settle(ticket: string, micro: number): void {
    if (!this.#held.delete(ticket)) throw new Error(`${ticket} was settled before`);
    this.spentMicro += micro;
    if (this.#warned || this.spentMicro < this.#warnMicro) return;
    this.#warned = true;
    this.#warn(`${dollars(this.spentMicro)} dollars are spent; the cap is ${dollars(this.capMicro)}`);
  }
}
