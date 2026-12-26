import type { Json, Labels, ThreadRecord } from '@xinu/proto';
import type { Row } from './driver.ts';
import { append } from './events.ts';
import { type Open, fail } from './tx.ts';

/** A talk as clients see it. */
export const threadRecord = (r: Row): ThreadRecord => ({
  ...{ id: String(r['id']), bot: String(r['bot']), space: String(r['space']), title: String(r['title']) },
  ...{
    sessionNo: Number(r['session_no']),
    labels: JSON.parse(String(r['labels'])) as Json as unknown as Labels,
  },
  createdAt: Number(r['created_at']),
  ...(r['model_choice'] === 'writing' ? { modelChoice: 'writing' } : {}),
  ...(typeof r['private_to'] === 'string' ? { privateTo: r['private_to'] } : {}),
  ...(typeof r['archived_at'] === 'number' ? { archivedAt: r['archived_at'] } : {}),
  ...(typeof r['pinned_at'] === 'number' ? { pinnedAt: r['pinned_at'] } : {}),
  ...(typeof r['asleep_until'] === 'number' ? { asleepUntil: r['asleep_until'] } : {}),
  ...forkedFrom(r),
});

/** What a talk goes on from, as the apps are told of it. */
const forkedFrom = (r: Row): Pick<ThreadRecord, 'forkedFrom'> =>
  typeof r['forked_from'] !== 'string'
    ? {}
    : {
        forkedFrom: {
          ...{ threadId: r['forked_from'], messageId: String(r['forked_message']) },
          seq: Number(r['forked_seq']),
        },
      };

/** Puts a talk back into the list, whether it was put away or sleeps, and tells the apps. */
export function bringBack(o: Open, threadId: string): void {
  const { changes } = o.db
    .prepare(
      `UPDATE threads SET archived_at = NULL, asleep_until = NULL
       WHERE id = ? AND (archived_at IS NOT NULL OR asleep_until IS NOT NULL)`,
    )
    .run([threadId]);
  if (changes === 0) return;
  const row = o.db.prepare('SELECT * FROM threads WHERE id = ?').get([threadId]);
  if (row === undefined) return fail('not_found', 'no such thread');
  append(o, { type: 'thread.updated', threadId, payload: { thread: threadRecord(row) } });
}
