import type { LinkSpend } from '@xinu/proto';

const GB = 1_000_000_000;
/** What our relay may send in a month before the way over it ends, and what the owner adds with one tap (R-363). */
export const LIMIT = 20 * GB;
export const STEP = 10 * GB;
/** What passes beyond the limit while the owner is asked, when nothing else may carry them. */
export const GRACE = GB;
/** The relay's own limit, as long as it has not said another. */
export const MOST = 40 * GB;
/** Prices of 2026-12-25: a GB that goes out, and the relay's memory for a month. */
const CENTS_A_GB = 5;
const CENTS_AT_REST = 90;
const DAY_MS = 86_400_000;

/** The bytes of one month at our relay. `more`: what the owner allowed beyond the limit, for this month alone. */
export interface Month {
  month: string;
  bytes: number;
  most: number;
  more: number;
}

/** The month of a time, by UTC, as the relay counts and its platform bills. */
export const monthOf = (at: number): string => new Date(at).toISOString().slice(0, 7);

export const emptyMonth = (at: number, most = MOST): Month => ({
  month: monthOf(at),
  bytes: 0,
  most,
  more: 0,
});

export const limitOf = (m: Month): number => Math.min(LIMIT + m.more, m.most);
export const isSpent = (m: Month): boolean => m.bytes >= limitOf(m);

/** The day on which the bill comes in the month that runs, or in the next. A 31st is the last day of a shorter month. */
export function nextBill(day: number, now: number): number {
  const d = new Date(now);
  const on = (ahead: number): number => {
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + ahead + 1, 0)).getUTCDate();
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + ahead, Math.min(day, last));
  };
  return on(0) >= now - DAY_MS ? on(0) : on(1);
}

/**
 * What the month costs when it goes on like this. The first day counts as a whole one, or an hour with a file would
 * promise a fortune; and nothing passes beyond the limit.
 */
export function spendOf(m: Month, now: number): LinkSpend {
  const limit = limitOf(m);
  const [year = 0, month = 1] = m.month.split('-').map(Number);
  const from = Date.UTC(year, month - 1, 1);
  const whole = Date.UTC(year, month, 1) - from;
  const gone = Math.min(whole, Math.max(DAY_MS, now - from));
  const pace = Math.max(m.bytes, Math.min(limit, (m.bytes * whole) / gone));
  const more = Math.min(STEP, Math.max(0, m.most - limit));
  return {
    ...{ month: m.month, bytes: m.bytes, limit, most: m.most },
    cents: CENTS_AT_REST + Math.round((pace / GB) * CENTS_A_GB),
    moreCents: Math.ceil((more / GB) * CENTS_A_GB),
  };
}
