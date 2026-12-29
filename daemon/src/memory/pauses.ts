import type { Tx } from '../store/index.ts';
import type { Ledger } from './ledger.ts';
import type { Said } from './pass/apply.ts';
import { type Day, withIsoDays } from './dates.ts';
import { HIDDEN } from './tombstones.ts';
import type { Reader } from './types.ts';

export const PAUSE = 'medication_pause';

/** The first day back. Accept only a complete date or duration, never part of "until Friday or Monday". */
export function backOn(words: string, today: Day): Day | null {
  const end = words.trim().replace(/[.!]+$/u, '');
  const duration = /^for (\d{1,3}) (days?|weeks?|months?)$/iu.exec(end);
  if (duration) {
    const unit = duration[2]?.toLowerCase().replace(/s$/, '');
    const n = Number(duration[1]);
    if (!n) return null;
    return Temporal.PlainDate.from(today)
      .add(unit === 'day' ? { days: n } : unit === 'week' ? { weeks: n } : { months: n })
      .toString();
  }
  const when = /^(?:until|till)\s+(.+)$/iu.exec(end)?.[1];
  if (!when) return null;
  const day = withIsoDays(
    /^(?:mon|tues|wednes|thurs|fri|satur|sun)day$/iu.test(when) ? 'next ' + when : when,
    today,
  );
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(day) || day <= today) return null;
  try {
    return Temporal.PlainDate.from(day).toString();
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

/**
 * An early return ends the pause today. Record it against the owner's new message so forgetting
 * that message restores the previous end. Each confirmation stands even if an earlier one goes.
 */
export function recordPause(t: Tx, ledger: Ledger, target: string, m: Said, until?: Day): void {
  const from = ledger.dayOf(t, m.at);
  if (until === undefined) {
    const prior = t
      .prepare(
        `SELECT 1 FROM memory_audit WHERE op = ? AND target = ?
         AND after ->> '$.at' < ? AND after ->> '$.until' > ? LIMIT 1`,
      )
      .get([PAUSE, target, m.at, from]);
    if (prior === undefined) return;
  }
  const after = JSON.stringify({ from, at: m.at, until: until ?? from, source: m.id });
  ledger.audit(t, { op: PAUSE, target, after, origin: 'owner', runId: m.runId });
}

/** The dose stays on its original row. A pause expires without a timer and never transfers to a replacement. */
export function duringPause(r: Reader, id: string, value: string, today: Day, at?: number): string {
  const line = r
    .prepare(
      `SELECT after ->> '$.until' AS until_day FROM memory_audit WHERE target = ? AND op = ?
         AND after ->> '$.from' <= ? AND after ->> '$.at' <= ? AND after ->> '$.source' NOT IN (${HIDDEN})
       ORDER BY after ->> '$.at' DESC, rowid DESC LIMIT 1`,
    )
    .get([id, PAUSE, today, at ?? Number.MAX_SAFE_INTEGER]);
  const until = line?.['until_day'];
  return typeof until === 'string' && today < until ? 'Paused until ' + until + ' — ' + value : value;
}
