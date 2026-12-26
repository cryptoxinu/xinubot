import { DAILY_CAP } from '../attention/gate.ts';
import type { Decisions } from '../attention/log.ts';
import { quietUntil } from '../attention/quiet.ts';
import { type Reader, isPaused } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { morningCard } from './attention.ts';
import type { Parts } from './parts.ts';
import { reminderParams } from './reminder-job.ts';
import { judge } from './right.ts';
import { automationsWhere, occurrencesWhere } from './rows.ts';

/**
 * The earliest time at which a push is certain (rule 47): that of the morning card, or of a reminder. What a check, a hold,
 * a changed file or a full day could still stop is left out. Null: nothing is certain.
 */
export function nextExpected(p: Parts, r: Reader, decisions: Decisions): number | null {
  if (isPaused(r)) return null;
  const now = p.clock.now();
  const today = dayOf(now, ownerZone(r));
  const isFull = decisions.spoken(r, today) >= DAILY_CAP;
  const times: number[] = [];
  /** What is not the owner's own waits for the end of the quiet hours, and falls away on a full day. */
  const add = (at: number, isTheirs: boolean): void => {
    const due = Math.max(at, now);
    const told = isTheirs ? due : (quietUntil(r, due) ?? due);
    if (isTheirs || !isFull || told >= today.to) times.push(told);
  };
  const morning = morningCard(p, r)?.nextDueAt;
  if (typeof morning === 'number') add(morning, false);
  for (const s of automationsWhere(r, "enabled = 1 AND holds = '[]' AND substr(slug, 1, 2) = 'r-'")) {
    const j = judge(p, r, s, { isExtra: true });
    if (!j.ok) continue;
    const { unless, doneWhen } = reminderParams(j.a.job?.params ?? {});
    if (unless !== undefined || doneWhen !== undefined) continue;
    const waits = occurrencesWhere(r, "bot = ? AND automation = ? AND state = 'due'", [s.bot, s.slug]);
    for (const at of [s.nextDueAt, ...waits.map((o) => o.dueAt)])
      if (at !== null) add(at, s.provenance === 'user');
  }
  return times.length === 0 ? null : Math.min(...times);
}
