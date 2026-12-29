import type { OffersRefused } from '../../scheduler/registries.ts';
import type { Tx } from '../../store/index.ts';

/** "Do not offer again" ends the subject at any hour, for as long as the owner keeps the part. */
function refuseHabit(t: Tx, about: string, now: number): void {
  const [part = '', act = ''] = about.split(':');
  t.prepare('UPDATE house_habits SET refused_at = ? WHERE part_id = ? AND act = ?').run([now, part, act]);
}
/** What the scheduler is given of it. */
export const HABITS_REFUSED: OffersRefused = { house: refuseHabit };
