import type { NewUsage, Refusal, Reservation } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Cost, Prices, TokenUsage } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import { signedItem } from '../policy/signed-items.ts';
import type { Store } from '../store/index.ts';
import type { CircuitBreaker } from './breaker.ts';
import { type Told, tellOnce } from './notices.ts';
import { type Ready, type Source, Unanswered, type Used } from './providers/source.ts';
import {
  type Found,
  NotAsked,
  type Question,
  type Rung,
  type SearchOpts,
  type SearchProvider,
  type SearchResult,
  type Skip,
  SourceFailure,
} from './types.ts';

/** What `providers.yaml` of a space says of a service that is no model. */
export interface Listed {
  billing: { cap?: string; acceptedMicro?: number };
}
/** The entry in force that the owner signed, or null: a service that is not listed is never asked (rule 7). */
export function listedIn(
  store: Store,
  space: string,
  name: string,
  kind: 'search' | 'reader',
): Listed | null {
  const v = store.readTx((r) => signedItem(r, 'provider_entry', `${space}/${name}`)) as
    { kind?: unknown; billing?: Listed['billing'] } | null | undefined;
  return v?.kind === kind ? { billing: v.billing ?? {} } : null;
}

export interface MoneyParts {
  store: () => Store;
  clock: Clock;
  breaker: CircuitBreaker;
  prices: () => Pick<Prices, 'worstCase' | 'exact'>;
  budget: () => {
    reserve(r: Reservation): { ok: true; id: string } | Refusal;
    settle(id: string, usage: NewUsage | null): void;
  };
}
/** What is held for one request, and at which price. */
interface Held {
  amountMicro: number;
  priceVersion: number;
}

const dollars = (micro: number): string => `$${(Math.ceil(micro / 10_000) / 100).toFixed(2)}`;
const NOTHING: TokenUsage = { input: 0, cachedRead: 0, cacheWrite: 0, output: 0, units: {} };

/** A search service on its rung: whether the owner lists it, what it may cost, and when it needs a rest. */
export class ServiceRung implements Rung, SearchProvider {
  readonly name: string;
  readonly n: Source['rung'];
  readonly costClass: Source['costClass'];
  readonly #source: Source;
  readonly #p: MoneyParts;
  /** What was found out for a question that is about to be asked. */
  readonly #ready = new WeakMap<Question, { ready: Ready; held: Held }>();

  constructor(source: Source, p: MoneyParts) {
    this.#source = source;
    this.#p = p;
    this.name = source.name;
    this.n = source.rung;
    this.costClass = source.costClass;
  }

  /** The interface of 07-contracts, for a caller that has no ladder. */
  async search(query: string, opts: SearchOpts): Promise<SearchResult[]> {
    const space = this.#p
      .store()
      .readTx((r) => r.prepare('SELECT space FROM runs WHERE id = ?').get([opts.runId]))?.['space'];
    const q: Question = {
      ...{ runId: opts.runId, space: String(space), kind: this.#source.kind, query, words: query, opts },
    };
    const offered = await this.offers(q);
    if (offered !== true) throw new NotAsked(offered === false ? { skip: 'not offered' } : offered);
    return (await this.attempt(q, () => undefined)) as SearchResult[];
  }

  async offers(q: Question): Promise<boolean | Skip> {
    if (q.kind !== this.#source.kind) return false;
    const listed = listedIn(this.#p.store(), q.space, this.name, 'search');
    if (listed === null) return { skip: 'not listed' };
    const ready = await this.#source.ready(q);
    if ('skip' in ready) return ready;
    const rest = this.#p.breaker.look(`search:${this.name}`, ready.key);
    if (!rest.ok) return { skip: `resting: ${rest.reason}`, until: rest.until };
    const held = this.#hold(q, ready, listed);
    if ('skip' in held) return held;
    this.#ready.set(q, { ready, held });
    return true;
  }

  /** The most that this request can cost (rule 12), or why it is not made. */
  #hold(q: Question, ready: Ready, { billing }: Listed): Held | Skip {
    if (this.costClass === 'free') return { amountMicro: 0, priceVersion: 0 };
    let worst: Cost;
    try {
      worst = this.#worst(ready);
    } catch (e) {
      if (e instanceof XinuError && e.code === 'price_unknown') return { skip: 'price_unknown' };
      throw e;
    }
    const { perItem, title } = this.#source;
    const held = { amountMicro: worst.micro, priceVersion: worst.priceVersion };
    if (perItem === undefined || billing.cap === 'enforced') return held;
    const accepted = billing.acceptedMicro;
    if (accepted === undefined) {
      this.#tell('open', q, 'search_no_cap', [
        `${title} bills what it finds, and nothing caps it, so it is not asked. If up to about`,
        `${dollars(perItem.offeredMicro)} a search is fine, say so in its entry of the providers.`,
      ]);
      return { skip: 'no_cap' };
    }
    if (this.#dearest(ready) <= accepted) return { ...held, amountMicro: accepted };
    this.#tell('open', q, 'search_above', [
      `${title} billed ${dollars(this.#dearest(ready))} for one search, more than the ${dollars(accepted)} that you`,
      'accepted. It is not asked again until you accept more or remove it.',
    ]);
    return { skip: 'it billed more than was accepted' };
  }
  #worst({ bill, unitsAt, most }: Ready): Cost {
    const { prices } = this.#p;
    if (unitsAt === undefined) return prices().worstCase(bill, { ratio: null, ...most });
    const tokens = prices().worstCase(bill, { ratio: null, ...most, units: {} });
    const units = prices().worstCase(unitsAt, {
      ...{ ratio: null, requestBytes: 0, maxOutputTokens: 0, units: most.units },
    });
    return { ...tokens, micro: tokens.micro + units.micro };
  }
  #exact({ bill, unitsAt }: Ready, usage: TokenUsage): Cost {
    const { prices } = this.#p;
    if (unitsAt === undefined) return prices().exact(bill, usage);
    const tokens = prices().exact(bill, { ...usage, units: {} });
    return {
      ...tokens,
      micro: tokens.micro + prices().exact(unitsAt, { ...NOTHING, units: usage.units }).micro,
    };
  }
  #dearest({ bill: { provider } }: Ready): number {
    const row = this.#p.store().readTx((r) =>
      r
        .prepare(
          `SELECT max(cost_micro) AS n FROM usage WHERE provider = ? AND estimated = 0
               AND (json_extract(units, '$.x_post') > 0 OR json_extract(units, '$.search_call') > 0)`,
        )
        .get([provider]),
    );
    return Number(row?.['n'] ?? 0);
  }

  async attempt(q: Question, leaving: () => void): Promise<Found> {
    const there = this.#ready.get(q);
    if (there === undefined) throw new NotAsked({ skip: 'not offered' });
    const { ready, held } = there;
    const { breaker, budget } = this.#p;
    const key = `search:${this.name}`;
    const { bill, most } = ready;
    const reserved = budget().reserve({
      ...{ runId: q.runId, stepId: q.opts.stepId, attempt: 1, ...held, ...bill },
      requestBytes: most.requestBytes,
    });
    if (!reserved.ok) throw new NotAsked({ skip: `out of budget: ${reserved.limit}` });
    const release = (): void => budget().settle(reserved.id, null);
    const rest = breaker.allow(key, ready.key);
    if (!rest.ok) {
      release();
      throw new NotAsked({ skip: `resting: ${rest.reason}`, until: rest.until });
    }
    try {
      leaving();
    } catch (e) {
      breaker.unused(key);
      release();
      throw e;
    }
    if (this.costClass === 'paid')
      this.#tell('day', q, 'search_paid', [
        `This search goes to ${this.#source.title}, which bills it: up to ${dollars(held.amountMicro)}.`,
        'You are told once a day.',
      ]);
    let found: Found;
    let used: Used;
    try {
      ({ found, used } = await ready.ask(q.opts.signal));
    } catch (e) {
      // Whoever refuses a request bills nothing. Of one that broke off nobody knows.
      const unknown = !(e instanceof SourceFailure) || e instanceof Unanswered;
      if (unknown) this.#settle(reserved.id, ready, held, { usage: null });
      else release();
      if (e instanceof SourceFailure && e.outcome !== null)
        breaker.report(key, e.outcome, {
          key: ready.key,
          ...(e.retryAfterMs === undefined ? {} : { retryAfterMs: e.retryAfterMs }),
        });
      else breaker.unused(key);
      throw e;
    }
    this.#settle(reserved.id, ready, held, used);
    breaker.report(key, 'ok');
    return found;
  }

  /** What was counted, or all that was held when nobody counted. */
  #settle(id: string, ready: Ready, held: Held, { usage, statedMicro = 0 }: Used): void {
    const { units } = ready.most;
    // Without the size of the request: what the vendor read is counted too, and would pass for that of a talk.
    const about = { ...ready.bill, requestBytes: 0 };
    if (usage === null) {
      const free = this.costClass === 'free';
      const all = { ...NOTHING, units: free ? units : {}, costMicro: held.amountMicro, estimated: !free };
      return this.#p.budget().settle(id, { ...about, ...all });
    }
    const cost = this.costClass === 'free' ? { micro: 0, estimated: false } : this.#exact(ready, usage);
    this.#p.budget().settle(id, {
      ...{ ...about, input: usage.input, cachedRead: usage.cachedRead, cacheWrite: usage.cacheWrite },
      ...{ output: usage.output, units: { ...usage.units } },
      ...{ costMicro: Math.max(cost.micro, statedMicro), estimated: cost.estimated },
    });
  }
  #tell(how: 'day' | 'open', q: Question, code: Told['code'], text: string[]): void {
    const { store, clock } = this.#p;
    store().tx((t) =>
      tellOnce(t, clock, { code, provider: this.name, text: text.join(' '), runId: q.runId }, how),
    );
  }
}
