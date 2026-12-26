import { COUNTED } from '../engine/nights.ts';
import type { ActionPurge } from '../engine/types.ts';
import { periodAt } from '../engine/periods.ts';
import { dayStart, monthOf, ownerZone } from '../engine/zone.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { BlobStore, Store } from '../store/index.ts';
import type { ToolRegistry } from '../tools/types.ts';

export const DAY_MS = 24 * 60 * 60_000;
const DETAIL_DAYS = 30;
/** In `meta`: when the last night was. */
const LAST = 'retention_at';
/** The night before is this long ago, or something is wrong with the clock, or the daemon was off. */
const LEAST_MS = DAY_MS / 2;
const MOST_MS = 3 * DAY_MS;

export interface NightParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  blobs: () => BlobStore;
  actionPurge: () => ActionPurge;
  tools: () => Pick<ToolRegistry, 'all'>;
  /** The daemon stops: nothing more begins. What is left is done the next night. */
  stopping: () => boolean;
}

export interface Night extends NightParts {
  now: number;
  last: number;
  zone: string;
  /**
   * The detail of what ended before this goes: thirty days, and never a part of the month that is running or of the days
   * that the usage shows, so that both are still counted from the rows. The month is the one of the night before, as the
   * clock can be ahead by a few days now.
   */
  before: number;
}

/**
 * Null: nothing may go now. A clock that is ahead for a minute would make everything old, the usage of today among it,
 * and then no limit would hold. So a night counts only when the one before was about a day ago by the same clock; any
 * other notes its time and ends, and one that comes twice does not even do that.
 */
export function nightOf(p: NightParts): Night | null {
  const now = p.clock.now();
  const { zone, last, month } = p.store().readTx((r) => {
    const at = Number(r.prepare('SELECT value FROM meta WHERE key = ?').get([LAST])?.['value'] ?? -Infinity);
    // The month as the limits count it can have begun before that of the zone the owner is in now.
    return { zone: ownerZone(r), last: at, month: at > now ? 0 : periodAt(r, 'month', Math.max(at, 0)).from };
  });
  if (last > now || now - last > MOST_MS) {
    noteNight(p, now);
    return null;
  }
  if (now - last < LEAST_MS) return null;
  const before = Math.min(dayStart(now, zone, -DETAIL_DAYS), monthOf(last, zone).from, month);
  return { ...p, now, last, zone, before };
}

/** `counted`: the night before, once this one has counted. One that does not count takes back what lies ahead of it. */
export function noteNight(p: Pick<NightParts, 'store'>, at: number, counted?: number): void {
  p.store().tx((t) => {
    const put = t.prepare(
      `INSERT INTO meta (key, value, created_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    );
    put.run([LAST, String(at), at]);
    if (counted !== undefined) put.run([COUNTED, String(counted), at]);
    else
      t.prepare('UPDATE meta SET value = ?1 WHERE key = ?2 AND CAST(value AS INTEGER) > ?1').run([
        at,
        COUNTED,
      ]);
  });
}

/** What is so many days old, and was there the night before. */
export const agedBefore = (n: Night, days: number): number => Math.min(n.now - days * DAY_MS, n.last);
