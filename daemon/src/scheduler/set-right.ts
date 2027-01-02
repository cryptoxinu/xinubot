import { WRONG_MS } from '../engine/periods.ts';
import { ownerZone } from '../engine/zone.ts';
import type { Tx } from '../store/index.ts';
import { isTimed } from './automation.ts';
import { inForce } from './holds.ts';
import { nextFiring } from './missed.ts';
import { setNext } from './occurrences.ts';
import type { Parts } from './parts.ts';
import { timesOf } from './registries.ts';
import { announce, findAutomation, patchStored } from './rows.ts';

/**
 * The clock was far ahead and is right again. What it brought before its time is brought once more when that comes, and
 * whatever is timed goes on from now, not from a day that never was. True when anything had to be put right.
 */
export function setTimesRight(p: Parts, t: Tx): boolean {
  const now = p.clock.now();
  const rows = t
    .prepare(
      // Those of one that is gone, too: the notice about the clock stands for as long as there is any.
      'SELECT id, bot, automation, due_at FROM occurrences WHERE created_at > ?',
    )
    .all([now + WRONG_MS]);
  for (const row of rows) {
    const id = String(row['id']);
    const isEarly = Number(row['due_at']) > now;
    // Its key names a time that is still to come, and has to be free then.
    if (isEarly) {
      t.prepare(
        `UPDATE occurrences SET trigger_key = 'early:' || id, reason = 'clock',
           state = CASE state WHEN 'due' THEN 'skipped' ELSE state END WHERE id = ?`,
      ).run([id]);
      for (const card of openReminders(t, id)) t.updateCard(card, { state: 'superseded' });
    }
    t.prepare(
      `UPDATE occurrences SET created_at = ?1, due_at = min(due_at, ?1), started_at = min(started_at, ?1),
         ended_at = CASE WHEN state IN ('due', 'running') THEN NULL ELSE ?1 END WHERE id = ?2`,
    ).run([now, id]);
  }
  const owner = ownerZone(t);
  const ids = new Map(rows.map((x) => [`${String(x['bot'])}/${String(x['automation'])}`, x] as const));
  for (const x of ids.values()) {
    const s = findAutomation(t, { bot: String(x['bot']), slug: String(x['automation']) });
    const a = s === null ? null : inForce(p, t, s);
    if (s === null || a === null || !isTimed(a.trigger)) continue;
    const next = nextFiring(timesOf(a, a.trigger), owner, now);
    // A single one that was over with that firing is not over. What the owner switched off has its next time still.
    const isOverByIt = !s.enabled && s.nextDueAt === null && next !== null && a.trigger.kind === 'once';
    if (!s.enabled && !isOverByIt) continue;
    setNext(t, s, a, next);
    if (isOverByIt) patchStored(t, s, { enabled: true });
    announce(t, s);
  }
  return rows.length > 0;
}

const openReminders = (t: Tx, occurrence: string): string[] =>
  t
    .prepare(
      `SELECT c.id FROM deliveries d JOIN cards c ON c.id = d.card_id
       WHERE d.occurrence_id = ? AND c.state = 'open' AND c.kind = 'reminder'`,
    )
    .all([occurrence])
    .map((row) => String(row['id']));
