import { type Reader, meta } from '../engine/rows.ts';
import { setMeta } from '../bots/home-log.ts';
import type { Tx } from '../store/index.ts';

const KEY = 'skill_uses';
const DAY_MS = 86_400_000;
const DAYS = 30;
/** After this nobody asks any more when a skill was used last. */
const FORGOTTEN_MS = 400 * DAY_MS;

export interface Uses {
  /** How often in the last 30 days. */
  count: number;
  lastAt: number;
}
type Kept = Record<string, { days: Record<string, number>; last: number }>;

function kept(r: Reader): Kept {
  const text = meta(r, KEY);
  return text === null ? {} : (JSON.parse(text) as Kept);
}
const dayOf = (at: number): number => Math.floor(at / DAY_MS);
const recent = (days: Record<string, number>, now: number): [string, number][] =>
  Object.entries(days).filter(([day]) => Number(day) > dayOf(now) - DAYS);

/** Counts one loading. One row holds them all, a number for each skill and day. */
export function noteUse(t: Tx, key: string, now: number): void {
  const all = Object.fromEntries(
    Object.entries(kept(t))
      .filter(([, u]) => u.last > now - FORGOTTEN_MS)
      .map(([k, u]) => [k, { ...u, days: Object.fromEntries(recent(u.days, now)) }]),
  );
  const { days = {} } = all[key] ?? {};
  const today = String(dayOf(now));
  setMeta(
    t,
    KEY,
    JSON.stringify({ ...all, [key]: { days: { ...days, [today]: (days[today] ?? 0) + 1 }, last: now } }),
    now,
  );
}

export const usesOf = (r: Reader, now: number): ReadonlyMap<string, Uses> =>
  new Map(
    Object.entries(kept(r)).map(([key, { days, last }]) => [
      key,
      { count: recent(days, now).reduce((n, [, x]) => n + x, 0), lastAt: last },
    ]),
  );
