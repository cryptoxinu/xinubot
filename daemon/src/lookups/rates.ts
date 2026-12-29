import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { ToolContext, ToolResult, WaitEnd } from '../tools/types.ts';
import type { LookupDesk } from './desk.ts';
import { type AskParts, CANNOT, answered, askFirst } from './first-ask.ts';
import { askerOf } from './parts.ts';
import { SERVICES } from './services.ts';

declare module '../host.ts' {
  interface PortMap {
    /** What one currency is worth in another today, for a sum that the owner wants in one. */
    dayRates: RatesPort;
  }
}

/** The rates of one day, as the bank gives them. Texts of digits, so that whoever counts with them loses none. */
export interface DayRates {
  /** `2026-12-28`: the last day on which the bank gave some. */
  day: string;
  /** How much of each currency one euro is, the euro itself too. */
  perEuro: Readonly<Record<string, string>>;
}
/** `why`: there are none, in one line for the owner. */
export type RatesFound = { rates: DayRates } | { why: string };
export interface RatesPort {
  /** `wait`: the owner is asked once whether the bank may be asked. The call then comes again with `end`. */
  today(
    ctx: ToolContext,
    call: { tool: string; operation: string; end?: WaitEnd },
  ): Promise<RatesFound | { wait: ToolResult }>;
}

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** The bank gives new ones on each working day, in the afternoon. */
const FRESH_MS = 3 * HOUR;
const KEPT_MS = 4 * DAY;
/** Over the longest holidays there are none for five days. Older ones are not those of today. */
const MOST_DAYS = 7;
const FEWEST = 10;

/**
 * The daily list of the bank: one day, and a currency with its rate on each line. Only that is read, a code of three letters
 * and digits, so no word of the answer goes any further.
 */
export function readRates(answer: unknown): DayRates {
  const text = typeof answer === 'string' ? answer : '';
  const days = [...text.matchAll(/<Cube time=(["'])(\d{4}-\d\d-\d\d)\1\s*>/g)].map((m) => m[2] ?? '');
  const rates = [
    ...text.matchAll(/<Cube currency=(["'])([A-Z]{3})\1\s+rate=(["'])(\d{1,9}(?:\.\d{1,9})?)\3\s*\/>/g),
  ].map((m) => [m[2] ?? '', m[4] ?? ''] as const);
  const [day] = days;
  const isWhole =
    new Set(rates.map(([code]) => code)).size === rates.length && rates.every(([, rate]) => Number(rate) > 0);
  if (day === undefined || days.length > 1 || Number.isNaN(Date.parse(day)))
    throw new TypeError('the list is not of one day');
  if (rates.length < FEWEST || !isWhole) throw new TypeError('the list has no rates');
  return { day, perEuro: { EUR: '1', ...Object.fromEntries(rates) } };
}

/** The bank is asked for the list that everybody gets. It hears neither an amount nor a currency (CHANGES 2176). */
export function ratesPort(p: AskParts & { desk: LookupDesk }): RatesPort {
  const { asks } = SERVICES.rates;
  const whyOf = ({ notYet = '' }: ToolResult): { why: string } => ({
    why: CANNOT[notYet]?.what ?? `You have not said whether I may ask ${asks} for the rates.`,
  });
  return {
    async today(ctx, { end, ...call }) {
      if (end === undefined) {
        const first = askFirst(p, { service: 'rates', ...call }, ctx);
        if (first !== null) return first.wait === undefined ? whyOf(first) : { wait: first };
      } else {
        const said = answered(p, 'rates', ctx, end);
        if ('stop' in said) return whyOf(said.stop);
      }
      let rates: DayRates;
      try {
        const { value } = await p.desk.ask({
          ...{ service: 'rates', row: 'rates', values: {}, ...askerOf(p, ctx) },
          ...{ freshMs: FRESH_MS, keepMs: KEPT_MS, isText: true },
          read: (answer) => readRates(answer) as unknown as JsonObject,
        });
        rates = value as unknown as DayRates;
      } catch (e) {
        if (ctx.signal.aborted || !(e instanceof XinuError)) throw e;
        return { why: `${asks} does not answer at the moment, so there is no rate of today.` };
      }
      const age = (ctx.clock.now() - Date.parse(rates.day)) / DAY;
      return age > MOST_DAYS + 1 || age < -1
        ? { why: `The newest rates of ${asks} are of ${rates.day}, and that is not today's rate.` }
        : { rates };
    },
  };
}
