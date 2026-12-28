import type { CallCard } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { findTalk } from './lines.ts';

type Fields = Pick<CallCard, 'way' | 'runId' | 'live' | 'agreed' | 'left' | 'hasText' | 'costs'>;

/** What the card of a call says of its talk. Before the number is dialled there is none. */
export function talkOnCard(r: Reader, callId: string): Fields {
  const x = findTalk(r, callId);
  if (x === null) return {};
  const isOpen = x.endedAt === null;
  return {
    ...(x.way === 'in' ? { way: 'in' as const } : {}),
    runId: x.runId,
    ...(isOpen && x.since !== null
      ? {
          live: {
            since: x.since,
            ...(x.needs === null ? {} : { needs: x.needs }),
            ...(x.needsUntil === null ? {} : { until: x.needsUntil }),
            ...(x.owner === null ? {} : { owner: x.owner }),
            ...(x.by === null ? {} : { by: x.by }),
            ...(x.waits ? { waits: true } : {}),
          },
        }
      : {}),
    ...(x.agreed.length === 0 ? {} : { agreed: x.agreed }),
    ...(x.left.length === 0 ? {} : { left: x.left }),
    ...(x.costs === null ? {} : { costs: x.costs }),
    ...(x.isKept ? { hasText: true } : {}),
  };
}

/**
 * How a call stands, in the place of the run that a phone follows it by. Null: this run is no call. It is read from the
 * rows each time, so a start in between changes nothing.
 */
export function followedCall(
  r: Reader,
  runId: string,
): { state: string; needs: string | null; endedAt: number | null } | null {
  const row = r
    .prepare(
      `SELECT t.needs, t.owner, t.ended_at, coalesce(c.state, i.state) AS state FROM call_talks t
       LEFT JOIN calls c ON c.action_id = t.call_id LEFT JOIN call_ins i ON i.call_id = t.call_id WHERE t.run_id = ?`,
    )
    .get([runId]);
  if (row === undefined) return null;
  const endedAt = row['ended_at'];
  if (typeof endedAt === 'number')
    return { state: row['state'] === 'done' ? 'succeeded' : 'failed', needs: null, endedAt };
  return row['needs'] === null || row['owner'] === 'on'
    ? { state: 'running', needs: null, endedAt: null }
    : { state: 'needs_owner', needs: 'call', endedAt: null };
}
