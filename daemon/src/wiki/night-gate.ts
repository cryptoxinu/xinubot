import { dayOf } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { AttemptGate, Bill, ModelRef } from '../models/types.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Reader } from './types.ts';
import { NIGHT_CALLS, NIGHT_MICRO } from './types.ts';

export interface Night {
  calls: number;
  micro: number;
}
export const nightOf = (r: Reader, day: string): Night => {
  const x = r.prepare('SELECT calls, micro FROM wiki_nights WHERE day = ?').get([day]);
  return { calls: Number(x?.['calls'] ?? 0), micro: Number(x?.['micro'] ?? 0) };
};
const add = (t: Tx, day: string, calls: number, micro: number, now: number): void =>
  void t
    .prepare(
      `INSERT INTO wiki_nights (day, calls, micro, created_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (day) DO UPDATE SET calls = max(0, calls + ?2), micro = max(0, micro + ?3)`,
    )
    .run([day, calls, micro, now]);

interface NightGateParts {
  store: () => Store;
  now: () => number;
  zone: (r: Reader) => string;
  behind: AttemptGate;
}
/**
 * The allowance of one date of the owner, for both spaces (rule 16). The gate behind it is the budget of the engine. A stop
 * between the two halves of a request leaves the most that it can have cost.
 */
export class NightGate implements AttemptGate {
  readonly #p: NightGateParts;
  readonly #tickets = new Map<string, { day: string; held: number }>();
  /**
   * Why the last request did not go out. `spent`: this night has had its share. `dear`: this one alone costs more than what
   * is left of it. `budget`: the limits of the engine, by the name of the limit where it has one.
   */
  why: { is: 'spent' | 'dear' } | { is: 'budget'; limit: string | null } | null = null;

  constructor(p: NightGateParts) {
    this.#p = p;
  }

  /** Counted as everywhere else: by what the last requests to this model came to. */
  ratio(ref: ModelRef): number | null {
    return this.#p.behind.ratio(ref);
  }
  async before(a: Parameters<AttemptGate['before']>[0]): Promise<string> {
    const { store, now, zone, behind } = this.#p;
    const held = a.worstCaseMicro;
    const { day, no } = store().tx((t) => {
      const today = dayOf(now(), zone(t)).name;
      const { calls, micro } = nightOf(t, today);
      if (calls >= NIGHT_CALLS || micro >= NIGHT_MICRO) return { day: today, no: 'spent' as const };
      if (micro + held > NIGHT_MICRO) return { day: today, no: 'dear' as const };
      add(t, today, 1, held, now());
      return { day: today, no: null };
    });
    this.why = no === null ? null : { is: no };
    if (no !== null)
      throw new XinuError('out_of_budget', 'the wiki has no share left of this night for it', {
        limit: 'wiki_night',
      });
    try {
      const ticket = await behind.before(a);
      this.#tickets.set(ticket, { day, held });
      return ticket;
    } catch (e) {
      const limit = e instanceof XinuError ? e.details?.['limit'] : undefined;
      this.why = { is: 'budget', limit: typeof limit === 'string' ? limit : null };
      store().tx((t) => {
        add(t, day, -1, -held, now());
      });
      throw e;
    }
  }
  async after(ticket: string, bill: Bill | null): Promise<void> {
    const { store, now, behind } = this.#p;
    const t = this.#tickets.get(ticket);
    this.#tickets.delete(ticket);
    await behind.after(ticket, bill);
    if (t === undefined) return;
    store().tx((x) => {
      if (bill === null) add(x, t.day, -1, -t.held, now());
      else add(x, t.day, 0, bill.costMicro - t.held, now());
    });
  }
}
