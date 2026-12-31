import { setClockRight } from '../engine/periods.ts';
import { isPossible, noteWrongClock } from '../engine/wrong-clock.ts';
import { Registry } from '../registry.ts';
import type { Tx } from '../store/index.ts';

type Back = (t: Tx, from: number) => void;
const backs = new Registry<string, Back>('listener for the return of the owner');
/** In `wire`. Called with the time of the sign before this one, in the transaction of the first after a while. */
export const onOwnerBack = (fn: Back): void => backs.add('back', fn);
type Right = (t: Tx) => void;
const rights = new Registry<string, Right>('listener for a clock that is right');
/** In `wire`. Runs in the transaction in which the owner says that the clock is right as it is. */
export const onClockRight = (fn: Right): void => rights.add('right', fn);
/** `undo`: the button on a card. `takeover`: a run whose computer they took. */
export interface Press {
  kind: 'undo' | 'takeover';
  /** The card, or the run. */
  ref: string;
  deviceId: string;
}
const presses = new Registry<string, (t: Tx, p: Press) => void>('listener for a press of the owner');
/** In `wire`. What it writes holds together with what the press did, or not at all. */
export const onOwnerPress = (fn: (t: Tx, p: Press) => void): void => presses.add('press', fn);
export const ownerPressed = (t: Tx, p: Press): void => presses.get('press')?.(t, p);
/** So long without a sign is a while. */
const AWAY_MS = 24 * 60 * 60_000;
/**
 * Devices in the hand of the owner. A command line may be a script, a node only works, and one that the owner has not called
 * theirs yet may be anybody's (R-530). In a `WHERE` on `devices`.
 */
export const IN_HAND = "state = 'enrolled' AND is_owners = 1 AND kind NOT IN ('node', 'cli')";

/** Whether a message came from a device in the hand of the owner. */
export const isInTheirHand = (r: Pick<Tx, 'prepare'>, messageId: string): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM devices WHERE ${IN_HAND} AND id = (SELECT device_id FROM messages WHERE id = ?)`,
    )
    .get([messageId]) !== undefined;

/** When the last sign of the owner came. */
export function lastOwnerAct(r: Pick<Tx, 'prepare'>): number | null {
  const at = r.prepare(`SELECT max(last_owner_act_at) AS at FROM devices WHERE ${IN_HAND}`).get()?.['at'];
  return typeof at === 'number' ? at : null;
}

/** A sign of the owner: a message, an answer, a decision. Work that nobody attends goes on for so long after the last. */
export function ownerActed(t: Tx, deviceId: string, now: number): void {
  const last = lastOwnerAct(t);
  t.prepare('UPDATE devices SET last_owner_act_at = ? WHERE id = ?').run([now, deviceId]);
  if (last !== null && now - last >= AWAY_MS && isInHand(t, deviceId)) backs.get('back')?.(t, last);
}

/**
 * The owner said OK to the notice about the clock. Nothing else moves the time back: a clock that is behind for a while
 * would otherwise open a day anew and bring what has come already (R-156, point 4). Where that OK is worth nothing, the
 * notice comes again.
 */
export function clockConfirmed(t: Tx, deviceId: string, now: number): void {
  if (isInHand(t, deviceId) && isPossible(t, now)) {
    setClockRight(t, now);
    rights.get('right')?.(t);
  }
  noteWrongClock(t, now);
}

const isInHand = (t: Tx, deviceId: string): boolean =>
  t.prepare(`SELECT 1 AS n FROM devices WHERE id = ? AND ${IN_HAND}`).get([deviceId]) !== undefined;
