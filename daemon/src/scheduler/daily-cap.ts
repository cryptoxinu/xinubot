import { countingTime, periodAt } from '../engine/periods.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { type Automation, type AutomationId, runsADay } from './automation.ts';
import type { StoredHolds } from './holds.ts';
import { stateAccount } from './occurrences.ts';
import type { Fired } from './outcomes.ts';

/** Why a firing that came after the last run of a day has none. */
export const DAILY_LIMIT = 'daily_limit';
const TOLD = 'automation_daily_limit';
const LEFT_OUT = 'left_out';

/**
 * The runs of a model that this automation began today, whoever started them. One that a hold took back before it began is
 * none. Behind a clock that was put back a little, those of the day that it shows count with those of the day that had come.
 */
function begunToday(r: Reader, { bot, slug }: AutomationId, now: number): number {
  const { from } = periodAt(r, 'day', now);
  const { to } = periodAt(r, 'day', countingTime(r, now));
  const row = r
    .prepare(
      `SELECT count(*) AS n FROM runs
       WHERE bot = ? AND automation = ? AND source = 'automation' AND root_id = id AND created_at >= ? AND created_at < ?
         AND NOT (state = 'cancelled' AND state_reason IS 'held' AND generation = 0)`,
    )
    .get([bot, slug, from, to]);
  return Number(row?.['n']);
}
/** It has had all the runs that a day gives it. */
export function hadItsDay(r: Reader, id: AutomationId, a: Pick<Automation, 'trigger'>, now: number): boolean {
  const most = runsADay(a.trigger);
  return most !== Infinity && begunToday(r, id, now) >= most;
}
export function dayWords(a: Pick<Automation, 'trigger'>): string {
  const most = runsADay(a.trigger);
  return `has had its ${most === 1 ? 'one run' : `${most} runs`} for today.`;
}

const isOpen = (r: Reader, card: string): boolean =>
  r.prepare("SELECT 1 AS n FROM cards WHERE id = ? AND state = 'open'").get([card]) !== undefined;

interface LeftOut {
  day: string;
  n: number;
  card: string | null;
}
/** Code counts what comes after the last run of a day, and one line for each day says how many there were. */
export function countLeftOut(
  t: Tx,
  holds: Pick<StoredHolds, 'tell'>,
  { s, a, all }: Fired,
  now: number,
): void {
  const { name: day } = periodAt(t, 'day', countingTime(t, now));
  const at = [stateAccount(s), LEFT_OUT];
  const row = t.prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?').get(at);
  const last = row === undefined ? null : (JSON.parse(String(row['position'])) as LeftOut);
  const today = last?.day === day ? last : null;
  const n = (today?.n ?? 0) + all.length;
  const came = n === 1 ? 'One more notice came' : `${n} more notices came`;
  const text = `“${a.name}” ${dayWords(a)} ${came}, and no model looked at ${n === 1 ? 'it' : 'them'}.`;
  let card = today?.card ?? null;
  if (today === null) card = holds.tell(t, s, TOLD, text);
  // Once the owner has put the line away, nothing more is said that day.
  else if (card !== null && isOpen(t, card))
    t.updateCard(card, { body: { code: TOLD, text, actions: ['open', 'ack'] } });
  const next: LeftOut = { day, n, card };
  t.prepare(
    `INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (account_id, stream) DO UPDATE SET position = excluded.position`,
  ).run([...at, JSON.stringify(next), now]);
}
