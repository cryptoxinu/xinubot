import type { ReleaseEntry } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { nextLocal, ownerZone } from '../engine/zone.ts';

/** Between these hours of the owner an update that they have signed for "tonight" may be put in place (R-568). */
export const NIGHT_FROM = 2;
export const NIGHT_TO = 6;
const MINUTE = 60_000;
/** So long after the last sign of life all counts as quiet. */
const QUIET_MS = 10 * MINUTE;
/** The word of the owner counts for a day. What begins at the very end of it would not come through. */
const LAST_MS = 23 * 60 * MINUTE;

/** An update that waits for the night. Xinu Host has the owner's word for it already. */
export interface Night {
  release: ReleaseEntry;
  from: number;
  until: number;
}

/** The night after this moment, or what is left of the one that it lies in. */
export function nightAfter(r: Reader, at: number): Pick<Night, 'from' | 'until'> {
  const zone = ownerZone(r);
  const [from, until] = [nextLocal(at, zone, NIGHT_FROM, 0), nextLocal(at, zone, NIGHT_TO, 0)];
  // The next beginning comes after the next end: it is night now.
  return { from: from > until ? at : from, until: Math.min(until, at + LAST_MS) };
}

/** Somebody is on the telephone with the bot, or about to be. */
export const CALLS_UNDER_WAY = `SELECT
  (SELECT count(*) FROM calls WHERE state IN ('signed', 'checked', 'dialling', 'connected'))
  + (SELECT count(*) FROM call_ins WHERE state IN ('taken', 'connected')) AS n`;

/** No bot works, nobody is on the telephone, no owner sits at the computer of one, nothing is on its way out, and nobody has written for a while. */
export function isQuiet(r: Reader, now: number): boolean {
  const busy = r
    .prepare(
      `SELECT 1 AS n WHERE EXISTS (SELECT 1 FROM runs WHERE state = 'running'
           OR state = 'needs_owner' AND needs = 'owner_takeover')
         OR EXISTS (SELECT 1 FROM file_jobs WHERE ended_at IS NULL AND state = 'running')
         OR EXISTS (SELECT 1 FROM actions WHERE state = 'dispatched')
         OR (${CALLS_UNDER_WAY}) > 0`,
    )
    .get([]);
  if (busy !== undefined) return false;
  const last = r.prepare('SELECT created_at AS at FROM messages ORDER BY n DESC LIMIT 1').get([])?.['at'];
  return typeof last !== 'number' || last > now || now - last >= QUIET_MS;
}
