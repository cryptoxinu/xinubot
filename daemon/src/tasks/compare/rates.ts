import file from '../../../../recipes/sites/rates.json' with { type: 'json' };
import type { Day } from '../../memory/dates.ts';
import type { Clock } from '../../ports.ts';
import type { Http } from '../../web/http.ts';
import { type Money, times } from './money.ts';

/** The reference rates of one day: how much of a currency one of the base is worth. */
export interface Rates {
  bank: string;
  base: string;
  day: Day;
  rates: ReadonlyMap<string, number>;
}
/** Rates as the row of a run keeps them, so that the same comparison comes out of the same rows later. */
export type KeptRates = Omit<Rates, 'rates'> & { rates: Record<string, number> };
export const keptRates = (x: Rates, currencies: readonly string[]): KeptRates => ({
  ...x,
  rates: Object.fromEntries([...x.rates].filter(([currency]) => currencies.includes(currency))),
});
/** What the bank publishes: one day, and a line for each currency. Null: it is something else. */
export function ratesIn(xml: string): Omit<Rates, 'bank' | 'base'> | null {
  const day = /<Cube time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1];
  const rates = new Map(
    [...xml.matchAll(/<Cube currency=['"]([A-Z]{3})['"] rate=['"](\d+(?:\.\d+)?)['"]\s*\/>/g)].flatMap(
      (m) => {
        const rate = Number(m[2]);
        return rate > 0 ? [[m[1] ?? '', rate] as const] : [];
      },
    ),
  );
  return day === undefined || rates.size === 0 ? null : { day, rates };
}
/** A sum in another currency, by the rates of a day. It orders rows and is never the total of one (rule 109). */
export function inCurrency(
  m: Money,
  to: string,
  { base, rates }: Pick<Rates, 'base' | 'rates'>,
): Money | null {
  if (m.currency === to) return m;
  const of = (currency: string): number | undefined => (currency === base ? 1 : rates.get(currency));
  const [from, into] = [of(m.currency), of(to)];
  return from === undefined || into === undefined
    ? null
    : { amount: times(m.amount, into / from), currency: to };
}

const MAX_BYTES = 256 * 1024;
const LIMIT_MS = 10_000;

/** One public file of a central bank, asked for at most once a day, and only when two currencies are compared. */
export class DayRates {
  readonly #p: { clock: Clock; http: () => Pick<Http, 'ask'>; failed: (e: unknown) => void };
  #asked: Day | null = null;
  #last: Rates | null = null;

  constructor(p: { clock: Clock; http: () => Pick<Http, 'ask'>; failed: (e: unknown) => void }) {
    this.#p = p;
  }
  /** Those of today or of the day before. Null: there are none, and then nothing is compared across currencies. */
  async of(today: Day, o: { runId: string; signal: AbortSignal }): Promise<Rates | null> {
    if (this.#asked !== today) {
      this.#asked = today;
      try {
        const got = await this.#p.http().ask({
          ...{ url: new URL(file.address), signal: o.signal, totalMs: LIMIT_MS, maxBytes: MAX_BYTES },
          asker: { credentialId: 'reference_rates', runId: o.runId },
        });
        const read = got.status === 200 ? ratesIn(got.body.toString('utf8')) : null;
        if (read !== null) this.#last = { bank: file.bank, base: file.base, ...read };
      } catch (e) {
        this.#p.failed(e);
      }
    }
    const last = this.#last;
    const yesterday = Temporal.PlainDate.from(today).subtract({ days: 1 }).toString();
    return last !== null && (last.day === today || last.day === yesterday) ? last : null;
  }
}
