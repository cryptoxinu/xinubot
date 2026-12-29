import type { Budget } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { Cost, Prices } from '../../models/types.ts';
import { type Units, type XOperation, type XRequest, X_PRICE, unitsOf } from './table.ts';

/** For whose work a request is paid. */
export interface Payer {
  runId: string;
  stepId: string;
}
export interface MeterParts {
  prices: () => Pick<Prices, 'worstCase' | 'exact'>;
  budget: () => Pick<Budget, 'reserve' | 'settle' | 'beside'>;
}
/** What is held for one request that has not left yet. Exactly one of the three ends it; a second one changes nothing. */
export interface Held {
  /** X has answered with so much. */
  spent(units: Units): void;
  /** Nothing left, or X has refused it, and bills nothing for that. */
  nothing(): void;
  /** Nobody knows what X made of it, so the most that it can cost is taken as spent. */
  unknown(): void;
}

const NO_TOKENS = { input: 0, cachedRead: 0, cacheWrite: 0, output: 0 } as const;
/** In words for the owner: what X would bill, where its price is not known. */
const WHAT: Readonly<Record<XOperation, string>> = {
  ...{
    who: 'reading who is signed in',
    mine: 'reading your posts',
    replies: 'reading the posts that name you',
  },
  ...{
    conversation: 'reading a conversation',
    post: 'a post',
    answer: 'an answer',
    correction: 'a correction',
  },
  ...{ look: 'reading a post again', media: 'uploading a picture', media_note: 'describing a picture' },
  delete_own: 'taking a post back',
};
export const priceUnknown = (op: string): XinuError =>
  new XinuError(
    'price_unknown',
    `Nobody has said what X charges for ${Object.hasOwn(WHAT, op) ? WHAT[op as XOperation] : 'this'}, so X was not asked`,
  );

/** Reserves the price of every single request to X before it leaves (R-070, R-117). */
export class Meter {
  readonly #p: MeterParts;
  constructor(p: MeterParts) {
    this.#p = p;
  }

  /** What it can cost at most, in micro-dollars. Throws `price_unknown`. */
  most(q: XRequest): number {
    return this.#worst(q).cost.micro;
  }

  /** For what no run can count. Throws `price_unknown`. */
  uncounted(q: XRequest): Held {
    this.most(q);
    return { spent: () => undefined, nothing: () => undefined, unknown: () => undefined };
  }

  /**
   * `beside`: the run may have ended by now, as when the owner sends a draft an hour later. It still counts under each of
   * its limits, and a limit that is reached lets nothing through. `isTheirs`: the owner does it with their own hand and has
   * read what it costs, so it is counted, and no limit stops it.
   */
  hold(by: Payer, q: XRequest, o: { beside?: boolean; isTheirs?: boolean } = {}): Held {
    const { units, cost } = this.#worst(q);
    const budget = o.beside === true ? this.#p.budget().beside() : this.#p.budget();
    const held = budget.reserve({
      ...{
        runId: by.runId,
        stepId: by.stepId,
        attempt: 1,
        amountMicro: o.isTheirs === true ? 0 : cost.micro,
      },
      ...{ priceVersion: cost.priceVersion, ...X_PRICE, requestBytes: 0 },
    });
    if (!held.ok)
      throw new XinuError(
        'out_of_budget',
        `X would charge up to ${dollars(cost.micro)} for this, more than your limit leaves, so X was not asked`,
        { limit: held.limit },
      );
    const about = { ...X_PRICE, ...NO_TOKENS, requestBytes: 0 };
    const all = { ...about, units: { ...units }, costMicro: cost.micro, estimated: true };
    return {
      nothing: () => budget.settle(held.id, null),
      unknown: () => budget.settle(held.id, all),
      spent: (got) => {
        const bill = this.#exact(got);
        budget.settle(
          held.id,
          bill === null
            ? all
            : { ...about, units: { ...got }, costMicro: bill.micro, estimated: bill.estimated },
        );
      },
    };
  }
  /** Null: the price has gone while X answered, so the most that was held counts. */
  #exact(units: Units): Cost | null {
    try {
      return this.#p.prices().exact(X_PRICE, { ...NO_TOKENS, units });
    } catch (e) {
      if (e instanceof XinuError && e.code === 'price_unknown') return null;
      throw e;
    }
  }

  #worst(q: XRequest): { units: Units; cost: Cost } {
    const units = unitsOf(q);
    if (units === null) throw priceUnknown(q.op);
    try {
      const most = { ratio: null, requestBytes: 0, maxOutputTokens: 0, units };
      return { units, cost: this.#p.prices().worstCase(X_PRICE, most) };
    } catch (e) {
      throw e instanceof XinuError && e.code === 'price_unknown' ? priceUnknown(q.op) : e;
    }
  }
}

/** Rounded up to the cent. */
export const dollars = (micro: number): string => `$${(Math.ceil(micro / 10_000) / 100).toFixed(2)}`;
