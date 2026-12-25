import { setClockRight } from '../engine/periods.ts';
import { Registry } from '../registry.ts';
import type { Tx } from '../store/index.ts';

type Back = (t: Tx, from: number) => void;
const backs = new Registry<string, Back>('listener for the return of the owner');
/** In `wire`. Called with the time of the sign before this one, in the transaction of the first after a while. */
export const onOwnerBack = (fn: Back): void => backs.add('back', fn);
type Right = (t: Tx) => void;
const rights = new Registry<string, Right>('listener for a clock that is right');
/** Runs in the transaction of each decision of the owner, which says that the clock is right as it is. */
export const onClockRight = (fn: Right): void => rights.add('right', fn);
/** So long without a sign is a while. */
const AWAY_MS = 24 * 60 * 60_000;
/**
 * Devices in the hand of the owner. A command line may be a script, a node only works, and one that the owner has not called
 * theirs yet may be anybody's (R-530). In a `WHERE` on `devices`.
 */
export const IN_HAND = "state = 'enrolled' AND is_owners = 1 AND kind NOT IN ('node', 'cli')";

/** A sign of the owner: a message, an answer, a decision. Work that nobody attends goes on for so long after the last. */
export function ownerActed(t: Tx, deviceId: string, now: number): void {
  const last = t.prepare(`SELECT max(last_owner_act_at) AS at FROM devices WHERE ${IN_HAND}`).get()?.['at'];
  t.prepare('UPDATE devices SET last_owner_act_at = ? WHERE id = ?').run([now, deviceId]);
  if (typeof last === 'number' && now - last >= AWAY_MS && isInHand(t, deviceId))
    backs.get('back')?.(t, last);
}

/** The same for something that they decided there: it also says that the clock is right as it is (R-156, point 4). */
export function ownerDecided(t: Tx, deviceId: string, now: number): void {
  if (isInHand(t, deviceId) && isPossible(t, now)) {
    setClockRight(t, now);
    rights.get('right')?.(t);
  }
  ownerActed(t, deviceId, now);
}

/** A Mac without power for long starts in a year before this was installed. No decision makes that the right time. */
const isPossible = (t: Tx, now: number): boolean =>
  Number(t.prepare('SELECT min(created_at) AS at FROM devices').get()?.['at'] ?? 0) <= now;

const isInHand = (t: Tx, deviceId: string): boolean =>
  t.prepare(`SELECT 1 AS n FROM devices WHERE id = ? AND ${IN_HAND}`).get([deviceId]) !== undefined;
