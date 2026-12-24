import { Registry } from '../registry.ts';
import type { Tx } from '../store/index.ts';

type Back = (t: Tx, from: number) => void;
const backs = new Registry<string, Back>('listener for the return of the owner');
/** In `wire`. Called with the time of the sign before this one, in the transaction of the first after a while. */
export const onOwnerBack = (fn: Back): void => backs.add('back', fn);
/** So long without a sign is a while. */
const AWAY_MS = 24 * 60 * 60_000;

/** A sign of the owner: a message, an answer, a decision. Work that nobody attends goes on for so long after the last. */
export function ownerActed(t: Tx, deviceId: string, now: number): void {
  const last = t
    .prepare("SELECT max(last_owner_act_at) AS at FROM devices WHERE state = 'enrolled' AND kind <> 'node'")
    .get()?.['at'];
  t.prepare('UPDATE devices SET last_owner_act_at = ? WHERE id = ?').run([now, deviceId]);
  if (typeof last === 'number' && now - last >= AWAY_MS) backs.get('back')?.(t, last);
}
