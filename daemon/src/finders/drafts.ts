import type { Host } from '../host.ts';
import { threadRecord } from '../store/thread-record.ts';
import type { Tx } from '../store/index.ts';

/**
 * Takes back the talk in which a draft was begun: its work ends, what was written and not sent is put away, and so is the talk.
 * One in which the owner has said something themself, or out of which something went, is theirs and stays.
 */
export function takeBackDraft(t: Tx, h: Host, threadId: string): void {
  const said = t
    .prepare("SELECT count(*) AS n FROM messages WHERE thread_id = ? AND role = 'owner'")
    .get([threadId])?.['n'];
  const ids = t
    .prepare('SELECT id FROM drafts WHERE thread_id = ?')
    .all([threadId])
    .map((x) => String(x['id']));
  const book = h.optional('drafts');
  const all = book === null ? [] : ids.map((id) => book.read(t, id));
  if (
    Number(said) > 1 ||
    all.some((d) => d.state === 'sending' || d.state === 'sent' || d.state === 'handed_off')
  )
    return;
  for (const d of all) {
    if (book === null || (d.state !== 'open' && d.state !== 'prepared')) continue;
    const now = book.changes(t, d, 'discard');
    const { d: put, body } = book.save(t, { ...now, state: 'discarded' }, { card: 'later' });
    const card = t.prepare('SELECT state FROM cards WHERE id = ?').get([put.cardId]);
    if (card?.['state'] === 'open') t.updateCard(put.cardId, { body, state: 'dismissed' });
  }
  const runs = t
    .prepare("SELECT id FROM runs WHERE thread_id = ? AND state IN ('queued', 'running', 'needs_owner')")
    .all([threadId])
    .map((x) => String(x['id']));
  h.port('engine').stopRunsOf(t, { devices: [], runs, by: 'finders' });
  t.prepare('UPDATE threads SET archived_at = ? WHERE id = ? AND archived_at IS NULL').run([
    h.clock.now(),
    threadId,
  ]);
  const thread = threadRecord(t.prepare('SELECT * FROM threads WHERE id = ?').get([threadId]) ?? {});
  t.append({ type: 'thread.updated', threadId, payload: { thread } });
}
