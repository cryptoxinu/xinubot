import type { Logger } from '../log.ts';
import type { Chain, Target } from './chain.ts';
import type { PriceBook, Quote } from './prices.ts';
import { quietLog } from './quiet-log.ts';
import type { AttemptGate, Bill, Cost, ModelRef, ModelRequest, Skipped } from './types.ts';

/** The entry may not be asked any more. */
export class Passed extends Error {
  readonly skipped: Skipped;
  constructor(skipped: Skipped) {
    super('passed over');
    this.skipped = skipped;
  }
}
/** What the request was made with is not what is in force now. It has to be made anew. */
export class Changed extends Passed {}
/** A cost of this run could not be written down. */
export class Unsettled extends Error {}

/** One request, as it was made: from which settings, and with which life of the cache. */
export interface Made {
  target: Omit<Target, 'key'>;
  req: ModelRequest;
  attempt: number;
  size: { requestBytes: number; images: number; maxOutputTokens: number };
  /** The life of the cache that the request itself asks for. */
  cacheTtl: ModelRequest['cacheTtl'];
}

/** Everything that decides what a request says, where it goes and which key it carries. */
function settingsOf({ ref, profile, entry }: Omit<Target, 'key'>): string {
  return JSON.stringify([ref, profile, { ...entry, verified: null, priced: null }]);
}

interface DeskOptions {
  chain: Pick<Chain, 'look'>;
  prices: Pick<PriceBook, 'quote'>;
  log: () => Logger;
}

/** Gives out the tickets, and remembers the runs of which a cost could not be written down. They ask nobody again. */
export class TicketDesk {
  readonly #o: DeskOptions;
  readonly #failed = new WeakSet<AttemptGate>();

  constructor(o: DeskOptions) {
    this.#o = { ...o, log: quietLog(o.log) };
  }

  broken(gate: AttemptGate): boolean {
    return this.#failed.has(gate);
  }

  /** Asks the budget. Whoever gets the ticket has to settle it. */
  async take(made: Made): Promise<Ticket> {
    const { req, target, attempt, size, cacheTtl } = made;
    const { attempts: gate } = req;
    const { ref } = target;
    if (this.broken(gate)) throw new Unsettled();
    const quote = this.#o.prices.quote(ref, cacheTtl);
    // Nothing is learned from a request of which no token was counted.
    const held = quote.worst({
      ...size,
      requestBytes: size.requestBytes + (gate.frameBytes ?? 0),
      ratio: gate.ratio(ref) || null,
    });
    const { micro: worstCaseMicro, priceVersion } = held;
    const { requestBytes } = size;
    const id = await gate.before({ ref, attempt, requestBytes, worstCaseMicro, priceVersion });
    return new Ticket({ id, made, quote, held, stands: () => this.#stands(made, quote) }, (e) => {
      this.#failed.add(gate);
      this.#log(ref, id, e);
    });
  }

  #log({ provider, model }: ModelRef, ticket: string, e: unknown): void {
    this.#o.log().error('models.settle', e, { provider, model, ticket });
  }

  /** Throws when the request may not leave as it is. */
  #stands({ req, target }: Made, quote: Quote): void {
    const { ref } = target;
    if (this.broken(req.attempts)) throw new Unsettled();
    req.attempts.leaving?.(ref);
    const now = this.#o.chain.look(ref, req.policy, req);
    if ('why' in now) throw new Passed(now);
    if (settingsOf(now) !== settingsOf(target))
      throw new Changed({ ref, why: 'failed', detail: 'its settings were changed' });
    if (!quote.stands()) throw new Changed({ ref, why: 'price', detail: 'its price does not stay the same' });
  }
}

interface TicketParts {
  id: string;
  made: Made;
  quote: Quote;
  held: Cost;
  stands: () => void;
}

/**
 * The right to send one request, from the yes of the budget on. It is settled once, by whichever comes first: the end of
 * the answer, a failure, the caller who goes, or a request that does not leave.
 */
export class Ticket {
  readonly #o: TicketParts;
  readonly #failed: (e: unknown) => void;
  #settled: Promise<boolean> | null = null;
  /** What was written down. */
  bill: Bill | null = null;

  constructor(o: TicketParts, failed: (e: unknown) => void) {
    this.#o = o;
    this.#failed = failed;
  }

  get quote(): Quote {
    return this.#o.quote;
  }
  get held(): Cost {
    return this.#o.held;
  }

  /** Throws when the run may not pay any more, or when anything that the request was made with has changed. */
  check(): void {
    this.#o.stands();
  }

  /**
   * The first call decides on the bill, null for a request that did not leave; every other one waits for the same end.
   * False when it could not be written down: the hold then stays, and the run asks nobody again. `told` runs when that is
   * decided; it can change nothing any more.
   */
  settle(bill: () => Bill | null, told: (bill: Bill | null) => void = () => undefined): Promise<boolean> {
    if (this.#settled !== null) return this.#settled;
    // Set before anything is written: the writing itself can end the request, and that asks here again.
    const { promise, resolve } = Promise.withResolvers<boolean>();
    this.#settled = promise;
    void this.#write(bill)
      .catch(() => false)
      .then((ok) => {
        resolve(ok);
        told(this.bill);
      })
      .catch(() => undefined);
    return promise;
  }

  async #write(bill: () => Bill | null): Promise<boolean> {
    try {
      this.bill = bill();
      await this.#o.made.req.attempts.after(this.#o.id, this.bill);
      return true;
    } catch (e) {
      this.#failed(e);
      return false;
    }
  }
}
