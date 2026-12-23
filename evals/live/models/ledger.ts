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
  requests = 0;
  /** A request was refused; nothing more is begun. */
  full = false;

  constructor(o: { capMicro: number; warnMicro: number; warn: (text: string) => void }) {
    this.capMicro = o.capMicro;
    this.#warnMicro = o.warnMicro;
    this.#warn = o.warn;
  }

  reserve(micro: number): string {
    const held = [...this.#held.values()].reduce((a, b) => a + b, 0);
    if (!Number.isSafeInteger(micro) || micro < 0) throw new XinuError('price_unknown', 'no worst cost');
    if (this.spentMicro + held + micro > this.capMicro) {
      this.full = true;
      throw new XinuError('out_of_budget', `the cap of ${dollars(this.capMicro)} dollars could be passed`);
    }
    const ticket = `held ${++this.#n}`;
    this.#held.set(ticket, micro);
    this.requests += 1;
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
