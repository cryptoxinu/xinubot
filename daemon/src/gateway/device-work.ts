import type { DeviceWork, MessageBlock } from '@xinu/proto';
import { isActive, runsWhere } from '../engine/rows.ts';
import type { SqlDriver } from '../store/index.ts';
import { runsOf } from './devices.ts';
import { Visibility } from './private.ts';

/** As much of a message as a line of the list can take. */
const TITLE_LENGTH = 80;

/**
 * What is not over yet and has heard a word of this device, or will: one that it wrote counts as read only with the step
 * that it led to. Of work and what that work gave to others, the work alone is named. A talk that is private to another
 * device than the one that asks goes without its name (rule 34).
 */
export function workOf(r: Pick<SqlDriver, 'prepare'>, deviceId: string, asks: string): DeviceWork[] {
  const active = runsWhere(
    r,
    `id IN (SELECT value FROM json_each(?1)) OR (source = 'owner' AND parent_id IS NULL
       AND state IN ('queued', 'running') AND thread_id IN (
         SELECT thread_id FROM messages WHERE role = 'owner' AND run_id IS NULL AND device_id = ?2))`,
    [JSON.stringify(runsOf(r, [deviceId])), deviceId],
  ).filter((run) => isActive(run.state));
  const ids = new Set(active.map((run) => run.id));
  const sees = new Visibility(r, asks);
  const title = r.prepare('SELECT title FROM threads WHERE id = ?');
  const last = r.prepare(
    "SELECT blocks FROM messages WHERE thread_id = ? AND device_id = ? AND role = 'owner' ORDER BY id DESC LIMIT 1",
  );
  const nameOf = (threadId: string): string => {
    const given = String(title.get([threadId])?.['title'] ?? '').trim();
    return given === '' ? beginningOf(last.get([threadId, deviceId])?.['blocks']) : given;
  };
  return active
    .filter((run) => run.parentId === undefined || !ids.has(run.parentId))
    .map(({ bot, threadId }) =>
      sees.thread(threadId) ? { bot, threadId, title: nameOf(threadId) } : { bot },
    );
}

/** The first words of a message, on one line. Empty when it has none. */
function beginningOf(blocks: unknown): string {
  const text = (JSON.parse(typeof blocks === 'string' ? blocks : '[]') as MessageBlock[])
    .flatMap((b) => (b.type === 'text' ? [b.text] : []))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  const letters = Array.from(text);
  return letters.length <= TITLE_LENGTH ? text : `${letters.slice(0, TITLE_LENGTH).join('').trimEnd()}…`;
}
