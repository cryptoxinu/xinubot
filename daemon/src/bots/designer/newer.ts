import { onActionState } from '../../engine/registry.ts';
import type { EngineSignals } from '../../engine/types.ts';

/**
 * Once a corrected draft is asked for, the one before it can no longer be signed (rule 27): in the transaction that asks,
 * so two sheets for one bot are never open in a chat. In `wire`.
 */
export function onlyTheNewest(o: { signals: () => Pick<EngineSignals, 'replaced'> }): void {
  onActionState('bot_admin', 'create', (t, a, from) => {
    if (from !== null) return;
    const older = t
      .prepare(
        `SELECT a.id FROM actions a JOIN runs r ON r.id = a.run_id
         WHERE a.tool = 'bot_admin' AND a.operation = 'create' AND a.state = 'proposed' AND a.id <> ?1
           AND r.thread_id = (SELECT thread_id FROM runs WHERE id = ?2)
           AND json_extract(a.target, '$.slug') = ?3`,
      )
      .all([a.id, a.runId, a.target['slug'] as string]);
    for (const { id } of older) o.signals().replaced(t, String(id));
  });
}
