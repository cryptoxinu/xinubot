import type { HealthComponent } from '@xinu/proto';
import { findRow } from '../../connections/rows.ts';
import { nameOf } from '../../connections/words.ts';
import { type Reader, isPaused } from '../../engine/rows.ts';
import { watching } from '../../scheduler/triggers/rows.ts';
import { startsWork } from './access.ts';
import { LIST_LIMIT } from './index.ts';
import { oldestLook } from './source.ts';

// How far the reading of new messages is behind, for `GET /health` (rule 6). Without a socket the conversations are read in
// turn, so what the owner wants to know is when the one was read whose turn is longest ago.

const MINUTE = 60_000;
/** Of the largest workspace that is read, 2000 conversations at 40 in a minute, one round takes 50 minutes. */
const LATE_MS = 60 * MINUTE;

const many = (n: number, one: string): string => (n === 1 ? `the last ${one}` : `the last ${n} ${one}s`);
function within(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / MINUTE));
  return minutes < 60 ? many(minutes, 'minute') : many(Math.ceil(minutes / 60), 'hour');
}

/** One row for each account where somebody waits for new messages. What does not work or stands still has its own words. */
export function readingHealth(r: Reader, now: number): HealthComponent[] {
  if (isPaused(r)) return [];
  const oldest = new Map<string, number>();
  const incomplete = new Set<string>();
  for (const { source, accountId, state } of watching(r)) {
    if (source !== 'message:slack' || accountId === null || state === null) continue;
    if ((JSON.parse(state) as { incomplete?: boolean }).incomplete) incomplete.add(accountId);
    const at = oldestLook(state);
    if (at !== null) oldest.set(accountId, Math.min(at, oldest.get(accountId) ?? at));
  }
  const rows = [...oldest].flatMap(([id, at]) => {
    const a = findRow(r, id);
    return a === null || a.state !== 'ok' || a.paused || startsWork(r, id) === null ? [] : [{ a, at }];
  });
  return rows.map(({ a, at }) => {
    const isLate = now - at > LATE_MS;
    const read = `Watched conversations were checked within ${within(now - at)}.`;
    const limits = 'Replies in older threads can be late, and those in threads over 14 days old do not start work.';
    return {
      ...{ component: `reading/${a.id}`, state: isLate || incomplete.has(a.id) ? 'degraded' : 'ok' },
      title: `New messages in ${nameOf(a)}${rows.length === 1 ? '' : `, ${a.label}`}`,
      detail: [isLate ? `${read} A new message may start its work late.` : read, limits, ...(incomplete.has(a.id) ? [LIST_LIMIT] : [])].join(' '),
    };
  });
}
