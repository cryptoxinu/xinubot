import type { Reader } from '../../../engine/rows.ts';
import { OVER } from '../../../scheduler/rows.ts';
import type { Tx } from '../../../store/index.ts';
import { blankOlder, blankThese, dropOlder } from './store.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Looked at each minute, so with none to keep no word is here for an hour (rule 19). */
const WORDS_MS = HOUR - 2 * MINUTE;
/** So long every automation has the time to find a message before the end of another one lets its words go. */
const FOUND_MS = MINUTE;

/** By the days of each account. With none, the words go when their firing is over, and the bare row after a day. */
export function expire(t: Tx, a: { id: string; keepDays: number }, now: number): void {
  if (a.keepDays > 0) return dropOlder(t, a.id, now - a.keepDays * DAY);
  dropOlder(t, a.id, now - DAY);
  blankOlder(t, a.id, now - WORDS_MS);
  blankThese(t, a.id, workedOff(t, a.id, now));
}

/** The messages, as `<chat>:<id>`, that have started something, all of which is over. */
function workedOff(r: Reader, account: string, now: number): string[] {
  const start = `telegram:${account}:`;
  const isOver = new Map<string, boolean>();
  // One that was put together with others is over when the one that stands for them is.
  for (const x of r
    .prepare(
      `SELECT o.trigger_key, o.created_at, ifnull(p.state, o.state) AS state
       FROM occurrences o LEFT JOIN occurrences p ON p.id = o.folded_into
       WHERE o.created_at > ? AND instr(o.trigger_key, ?) > 0`,
    )
    .all([now - DAY, start])) {
    const key = String(x['trigger_key']);
    const name = key.slice(key.indexOf(start) + start.length);
    const isDone = OVER.some((s) => s === x['state']) && Number(x['created_at']) <= now - FOUND_MS;
    isOver.set(name, (isOver.get(name) ?? true) && isDone);
  }
  return [...isOver].flatMap(([name, is]) => (is ? [name] : []));
}
