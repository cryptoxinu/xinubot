import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import type { Tx } from '../store/index.ts';

/** New free things that a bot may make by itself in a day of the owner (rule 61). The next one asks. */
export const FREE_A_DAY = 20;
const STREAM = 'free_made';

interface Made {
  day: string;
  n: number;
}
/** So many it has made today. Those that are gone again count too. */
export function freeMade(r: Reader, bot: string, now: number): number {
  const row = r
    .prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?')
    .get([`bot:${bot}`, STREAM]);
  if (row === undefined) return 0;
  const { day, n } = JSON.parse(String(row['position'])) as Made;
  return day === dayOf(now, ownerZone(r)).name ? n : 0;
}
/** For reminders, automations and systems alike, in the transaction that makes one. */
export function countFree(t: Tx, bot: string, now: number): void {
  const made: Made = { day: dayOf(now, ownerZone(t)).name, n: freeMade(t, bot, now) + 1 };
  t.prepare(
    `INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (account_id, stream) DO UPDATE SET position = excluded.position`,
  ).run([`bot:${bot}`, STREAM, JSON.stringify(made), now]);
}
