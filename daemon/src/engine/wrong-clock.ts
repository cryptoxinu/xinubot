import { Registry } from '../registry.ts';
import type { Tx } from '../store/index.ts';
import { putNotice } from './health.ts';
import { WRONG_MS, isSetBack, trustedTime } from './periods.ts';
import type { Reader } from './rows.ts';
import { ownerZone } from './zone.ts';

export const CLOCK_WRONG = 'clock_wrong';

type Latest = (r: Reader) => number;
const written = new Registry<string, Latest>('times that a part has written down');
/**
 * In `wire`, for a part that plans by the clock without spending: the latest time at which it wrote something down. What it
 * planned from there comes at a wrong time until the owner has said that the clock is right.
 */
export const registerWritten = (part: string, latest: Latest): void => written.add(part, latest);
const latestWritten = (r: Reader): number =>
  Math.max(0, ...written.keys().map((part) => written.get(part)?.(r) ?? 0));

/** A Mac without power for long starts in a year before this was installed. Nobody can make that the right time. */
export const isPossible = (r: Reader, now: number): boolean =>
  Number(r.prepare('SELECT min(created_at) AS at FROM devices').get()?.['at'] ?? 0) <= now;

/**
 * Keeps the notice about the clock as it has to be: one is open for as long as a time was written down that lies ahead of the
 * clock by more than an hour, and none otherwise. Its OK is the only thing that moves the time back (SEC-130), so without
 * it the owner could not get out of there.
 */
export function noteWrongClock(t: Tx, now: number): void {
  const waits = isSetBack(t, now);
  const planned = latestWritten(t);
  const isPlannedLate = planned > now + WRONG_MS;
  const open = openNotice(t);
  if (!waits && !isPlannedLate) {
    if (open !== null) t.updateCard(open.id, { state: 'superseded' });
    return;
  }
  const latest = Math.max(waits ? trustedTime(t) : 0, isPlannedLate ? planned : 0);
  const text = wordsFor(t, { now, latest, waits, isPlannedLate });
  if (open === null) putNotice(t, { code: CLOCK_WRONG, text });
  else if (open.text !== text) t.updateCard(open.id, { body: { code: CLOCK_WRONG, text, actions: ['ack'] } });
}

function openNotice(r: Reader): { id: string; text: string } | null {
  const row = r
    .prepare(
      `SELECT id, json_extract(body, '$.text') AS text FROM cards
       WHERE state = 'open' AND kind = 'notice' AND json_extract(body, '$.code') = ? ORDER BY +rowid DESC LIMIT 1`,
    )
    .get([CLOCK_WRONG]);
  return row === undefined ? null : { id: String(row['id']), text: String(row['text']) };
}

/** It stays the same while the clock goes on, so that it is written once. */
function wordsFor(
  r: Reader,
  o: { now: number; latest: number; waits: boolean; isPlannedLate: boolean },
): string {
  const time = new Intl.DateTimeFormat('en-GB', {
    ...{ day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' },
    ...{ hourCycle: 'h23', timeZone: ownerZone(r) },
  }).format(o.latest);
  const stops = [
    ...(o.waits ? ['work that goes on without you waits'] : []),
    ...(o.isPlannedLate ? ['reminders and work that repeat may stay away until then'] : []),
  ].join(', and ');
  const what = `The clock of this Mac was wrong, or it is wrong now: it has shown ${time} already, and now it shows an earlier time. Until this is answered, ${stops}.`;
  return isPossible(r, o.now)
    ? `${what} Does the Mac show the right time now? Then tap OK, and all of it goes on. If not, set its clock first.`
    : `${what} It shows a time before Xinu Bot was installed, so set its clock first. OK changes nothing before that.`;
}
