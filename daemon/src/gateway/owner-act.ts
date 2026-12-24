import type { Tx } from '../store/index.ts';

/** A sign of the owner: a message, an answer, a decision. Work that nobody attends goes on for so long after the last. */
export function ownerActed(t: Tx, deviceId: string, now: number): void {
  t.prepare('UPDATE devices SET last_owner_act_at = ? WHERE id = ?').run([now, deviceId]);
}
