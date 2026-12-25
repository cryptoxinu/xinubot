import type { Tx } from '../store/index.ts';
import { type Reader, meta } from './rows.ts';
import { type Period, dayOf, monthOf, ownerZone } from './zone.ts';

const TRUSTED = 'trusted_time';
export type PeriodKind = 'day' | 'month';

export interface StoredPeriod extends Period {
  /** The data was restored meanwhile, so what was spent and counted in it is not known. */
  unsure: boolean;
}

/** The latest time that was ever written down. Behind it, the clock was set back. */
const trustedTime = (r: Reader): number => Number(meta(r, TRUSTED) ?? 0);
/** The time by which money and uses are counted. A clock that was set back stands still until it has caught up. */
export const countingTime = (r: Reader, now: number): number => Math.max(now, trustedTime(r));

/** Whether the clock shows a time that has been already: what depends on the time waits (R-156, point 4). */
export const isSetBack = (r: Reader, now: number, by: number): boolean => now + by < trustedTime(r);

const compute = (kind: PeriodKind, at: number, zone: string): Period =>
  kind === 'day' ? dayOf(at, zone) : monthOf(at, zone);

/**
 * The owner's day or month at that time, as it was fixed when it opened. One that is not written down yet begins where the
 * last one ended, and never takes the name of one that has been: a change of the time zone gives no day twice.
 */
export function periodAt(r: Reader, kind: PeriodKind, at: number): StoredPeriod {
  const there = r
    .prepare('SELECT name, opens, closes, unsure FROM periods WHERE kind = ? AND opens <= ? AND closes > ?')
    .get([kind, at, at]);
  if (there !== undefined)
    return {
      ...{ name: String(there['name']), from: Number(there['opens']), to: Number(there['closes']) },
      unsure: there['unsure'] === 1,
    };
  const zone = ownerZone(r);
  const before = r
    .prepare('SELECT name, closes FROM periods WHERE kind = ? AND closes <= ? ORDER BY closes DESC LIMIT 1')
    .get([kind, at]);
  const local = compute(kind, at, zone);
  const isOver = before !== undefined && local.name <= String(before['name']);
  const next = isOver ? compute(kind, local.to, zone) : local;
  const ended = Number(before?.['closes'] ?? 0);
  const from = isOver ? ended : Math.max(next.from, ended);
  const after = r
    .prepare('SELECT min(opens) AS opens FROM periods WHERE kind = ? AND opens > ?')
    .get([kind, at])?.['opens'];
  const to = typeof after === 'number' ? Math.min(next.to, after) : next.to;
  return { name: next.name, from, to, unsure: false };
}

/** Writes the time down, and the periods in which it lies. In every transaction that spends or counts something. */
export function openPeriods(t: Tx, now: number): { at: number; day: StoredPeriod; month: StoredPeriod } {
  const at = countingTime(t, now);
  if (at > trustedTime(t))
    t.prepare(
      `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).run([TRUSTED, String(at), at]);
  const open = (kind: PeriodKind): StoredPeriod => {
    const p = periodAt(t, kind, at);
    t.prepare(
      `INSERT INTO periods (kind, name, opens, closes, unsure, created_at) VALUES (?, ?, ?, ?, 0, ?)
       ON CONFLICT (kind, opens) DO NOTHING`,
    ).run([kind, p.name, p.from, p.to, at]);
    return p;
  };
  return { at, day: open('day'), month: open('month') };
}

/** After a restore: nobody knows what the periods of now have seen, so they count as used up until somebody says more. */
export function doubtPeriods(t: Tx, now: number): void {
  const { at } = openPeriods(t, now);
  t.prepare('UPDATE periods SET unsure = 1 WHERE opens <= ? AND closes > ?').run([at, at]);
}
/** The month counts again, with what this database knows of it. The day does not, until it ends. */
export function trustMonth(t: Tx): void {
  t.prepare("UPDATE periods SET unsure = 0 WHERE unsure = 1 AND kind = 'month'").run([]);
}
