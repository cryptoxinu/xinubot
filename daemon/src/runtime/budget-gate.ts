import type { Budget, Refusal } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { AttemptGate, Bill, ModelRef } from '../models/types.ts';

/**
 * Connects the requests of one run to its budget (L04 asks for one object for each run). The last refusal is kept, as an
 * error of the client has no room for it.
 */
export class BudgetGate implements AttemptGate {
  readonly #budget: Pick<Budget, 'reserve' | 'settle' | 'ratio'>;
  readonly #tickets = new Map<string, { ref: ModelRef; requestBytes: number }>();
  /** The step that asks now, and why its last request was refused. */
  step = { runId: '', stepId: '' };
  refusal: Refusal | null = null;
  /** Told of every request of this step that goes out, the second try as well. */
  leaves: (() => void) | null = null;
  /** Why this model may not do the work of this run any more, and the last time that this was so (R-736). */
  astray: ((ref: ModelRef) => string | null) | null = null;
  strayed: string | null = null;

  constructor(budget: Pick<Budget, 'reserve' | 'settle' | 'ratio'>) {
    this.#budget = budget;
  }

  ratio(ref: ModelRef): number | null {
    return this.#budget.ratio(ref.provider, ref.model);
  }
  before({ ref, attempt, requestBytes, worstCaseMicro, priceVersion }: Attempt): Promise<string> {
    const r = this.#budget.reserve({
      ...{ ...this.step, ...ref, attempt, amountMicro: worstCaseMicro, priceVersion, requestBytes },
    });
    if (!r.ok) {
      this.refusal = r;
      // Carry the limit's name in the details, as the plan lane does: the worker maps an out_of_budget refusal to a
      // wait the owner can lift only when it names which limit was reached (BR8-4).
      return Promise.reject(
        new XinuError('out_of_budget', `the limit "${r.limit}" is reached`, { limit: r.limit }),
      );
    }
    this.#tickets.set(r.id, { ref, requestBytes });
    this.leaves?.();
    return Promise.resolve(r.id);
  }
  leaving(ref: ModelRef): void {
    this.strayed = this.astray?.(ref) ?? null;
    if (this.strayed !== null) throw new XinuError('provider_not_allowed', this.strayed);
  }
  // Async, so that what the budget throws reaches the client as a settlement that failed.
  async after(ticket: string, r: Bill | null): Promise<void> {
    const t = this.#tickets.get(ticket);
    this.#tickets.delete(ticket);
    if (r === null || t === undefined) {
      this.#budget.settle(ticket, null);
      return Promise.resolve();
    }
    const { input, cachedRead, cacheWrite, output, units } = r.usage;
    this.#budget.settle(ticket, {
      ...{ provider: t.ref.provider, model: t.ref.model, requestBytes: t.requestBytes },
      ...{ input, cachedRead, cacheWrite, output, units: { ...units } },
      ...{ costMicro: r.costMicro, estimated: r.estimated },
      ...(r.assumedFreeMicro === undefined ? {} : { assumedFreeMicro: r.assumedFreeMicro }),
    });
    return Promise.resolve();
  }
}
type Attempt = Parameters<AttemptGate['before']>[0];
