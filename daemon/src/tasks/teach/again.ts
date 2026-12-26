import type { Reader } from '../../engine/rows.ts';
import { digests, putTombstone } from '../../memory/tombstones.ts';
import type { Tx } from '../../store/index.ts';
import type { TaskJson } from '../schema/types.ts';

const AGAIN_MS = 90 * 86_400_000;
/** Whether the bot may save this by itself: not when the owner took the same back in the last 90 days. */
export function mayPickUp(
  r: Reader,
  bot: string,
  task: Pick<TaskJson, 'name' | 'when'>,
  now: number,
): boolean {
  const digest = digests(r);
  const [name, when] = [digest(`${bot}\n${task.name}`), digest(`${bot}\n${task.when}`)];
  return (
    r
      .prepare(
        `SELECT 1 FROM tombstones t WHERE t.kind = 'task' AND t.created_at > ? AND (
           EXISTS (SELECT 1 FROM json_each(t.match, '$.keyDigests') WHERE value = ?)
           OR EXISTS (SELECT 1 FROM json_each(t.match, '$.valueDigests') WHERE value = ?)) LIMIT 1`,
      )
      .get([now - AGAIN_MS, name, when]) === undefined
  );
}

/** The owner took back what the bot had saved by itself. The tombstone holds digests, and no word of it. */
export function notAgain(t: Tx, bot: string, task: TaskJson, o: { id: string; at: number }): void {
  const digest = digests(t);
  putTombstone(t, {
    ...{ id: o.id, kind: 'task', reason: '', mode: 'suppress', at: o.at },
    match: {
      refs: [],
      keyDigests: [digest(`${bot}\n${task.name}`)],
      valueDigests: [digest(`${bot}\n${task.when}`)],
    },
  });
}
