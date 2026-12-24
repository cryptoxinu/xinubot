import { dayOf, ownerZone } from '../engine/zone.ts';
import { putNotice } from '../engine/health.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';

export interface Told {
  code: 'search_paid' | 'search_no_cap' | 'search_above' | 'search_key';
  provider: string;
  text: string;
  runId?: string;
}

/** Tells the owner once: `day`, once for each provider and day of theirs, `open`, once while the card is not answered. */
export function tellOnce(t: Tx, clock: Clock, n: Told, how: 'day' | 'open'): void {
  const code = `${n.code}.${n.provider}`;
  const since = how === 'day' ? dayOf(clock.now(), ownerZone(t)).from : 0;
  const there = t
    .prepare(
      `SELECT 1 AS n FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = ? AND created_at >= ?
         ${how === 'open' ? "AND state = 'open'" : ''} LIMIT 1`,
    )
    .get([code, since]);
  if (there !== undefined) return;
  const run =
    n.runId === undefined ? undefined : t.prepare('SELECT thread_id FROM runs WHERE id = ?').get([n.runId]);
  putNotice(t, {
    ...{ code, text: n.text },
    ...(n.runId === undefined || run === undefined
      ? {}
      : { runId: n.runId, threadId: String(run['thread_id']) }),
  });
}
