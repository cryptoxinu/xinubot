import { type Decimal, ZERO, add, compare, magnitude, negate, scaled } from '../../documents/decimal.ts';
import { digitsOf } from '../../trackers/values.ts';
import type { Figure } from './cells.ts';

/** Amounts by their currency. The empty one: nobody says what it counts. */
type Sums = Map<string, Decimal>;
const plus = (sums: Sums, { size, currency = '' }: Figure): void => {
  sums.set(currency, add(sums.get(currency) ?? ZERO, size));
};
/** Adds up what a file adds up itself, as it goes. */
export class Sum {
  readonly all: Sums = new Map();
  #since: Sums = new Map();
  /** What was rounded in each line may differ from the sum by half of the last digit for each. */
  readonly #isRounded: boolean;
  #lines = 0;
  constructor(isRounded: boolean) {
    this.#isRounded = isRounded;
  }
  add(f: Figure): void {
    plus(this.all, f);
    plus(this.#since, f);
    this.#lines++;
  }
  /** Null: it holds several currencies, so nobody can say. */
  isRight(stated: Figure): boolean | null {
    const sums = [this.all, this.#since];
    const fits = sums.some((s) => {
      const [only] = s.values();
      const own = s.size === 1 ? only : s.get(stated.currency ?? '');
      return own !== undefined && this.#isSame(own, stated);
    });
    return fits ? true : this.all.size > 1 ? null : false;
  }
  /** Whether it is the sum of the whole file. */
  isWhole(stated: Figure): boolean {
    const [own] = this.all.values();
    return this.all.size === 1 && own !== undefined && this.#isSame(own, stated);
  }
  /** Behind a total the next part begins. */
  next(): void {
    this.#since = new Map();
  }
  #isSame(own: Decimal, { size, currency }: Figure): boolean {
    const off = magnitude(add(own, negate(size)));
    const places = digitsOf(currency ?? [...this.all.keys()].find((k) => k !== '') ?? 'EUR');
    const room = this.#isRounded ? scaled({ c: BigInt(this.#lines) * 5n, e: 0 }, places + 1) : ZERO;
    return compare(off, room) <= 0;
  }
}
