import type { Tx } from '../../store/index.ts';

/** "Do not offer again" ends the subject at any hour, for as long as the owner keeps the part. */
export function refuseHabit(t: Tx, about: string, now: number): void {
  const [part = '', act = ''] = about.split(':');
  t.prepare('UPDATE house_habits SET refused_at = ? WHERE part_id = ? AND act = ?').run([now, part, act]);
}
