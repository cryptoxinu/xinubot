import type { Tx } from '../store/index.ts';
import { putNotice } from './health.ts';
import { isSetBack } from './periods.ts';
import { meta } from './rows.ts';

export const CLOCK_WRONG = 'clock_wrong';
const KEY = 'clock_notice';

/** Tells the owner once that work without them waits, for the clock shows a time that has been already (rule 26). */
export function noteWrongClock(t: Tx, now: number): void {
  // Each time that it is wrong there is another latest time.
  const since = meta(t, 'trusted_time');
  if (!isSetBack(t, now) || since === null || meta(t, KEY) === since) return;
  const card = putNotice(t, {
    code: CLOCK_WRONG,
    text: 'The clock of this Mac was wrong, so work that goes on without you waits. Is the time right now? Then tap OK, and it goes on.',
  });
  if (card === null) return;
  t.prepare(
    `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run([KEY, since, now]);
}
