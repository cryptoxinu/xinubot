import type { Json, MessageBlock } from '@xinu/proto';
import { validateEventFrame } from '@xinu/proto/validators';
import { append, eventRow } from './events.ts';
import { mirrorMessage } from './fts.ts';
import { cleanBlock, ownBlock, runFor } from './messages.ts';
import { putState, readState } from './owner-state.ts';
import { type Open, cleaned, fail, json, text } from './tx.ts';

/** Changes what a stored message says: its row, its mirror, and an event for each block that is another one. */
export function rewriteMessage(o: Open, id: string, blocks: readonly MessageBlock[]): void {
  const row = o.db.prepare('SELECT thread_id, role, blocks FROM messages WHERE id = ?').get([id]);
  if (row === undefined) return fail('not_found', 'no such message');
  const old = json(row, 'blocks') as unknown as MessageBlock[];
  const next = blocks.map((b) => (row['role'] === 'owner' ? ownBlock(o, b) : cleanBlock(o, b)));
  if (next.length !== old.length || next.some((b, i) => b.type !== old[i]?.type))
    fail('invalid_argument', 'a message keeps the blocks it has');
  o.db.prepare('UPDATE messages SET blocks = ? WHERE id = ?').run([JSON.stringify(next), id]);
  mirrorMessage(o.db, id, next);
  o.inboxTouched = true;
  for (const [blockIndex, block] of next.entries()) {
    if (JSON.stringify(block) === JSON.stringify(old[blockIndex])) continue;
    const payload = { messageId: id, blockIndex, block };
    append(o, { type: 'message.block', threadId: text(row, 'thread_id'), payload });
  }
}

/** Gives a message of the owner to a run once more. Null in a thread that is archived, where nothing runs. */
export function readAgain(o: Open, id: string): string | null {
  const row = o.db.prepare("SELECT thread_id FROM messages WHERE id = ? AND role = 'owner'").get([id]);
  if (row === undefined) return fail('not_found', 'no such message of the owner');
  const threadId = text(row, 'thread_id');
  const thread = o.db.prepare('SELECT archived_at FROM threads WHERE id = ?').get([threadId]);
  if (thread?.['archived_at'] !== null) return null;
  o.db.prepare('UPDATE messages SET run_id = NULL WHERE id = ?').run([id]);
  return runFor(o, threadId);
}

/**
 * Takes content out of stored events. Every event stays, under its number and in the form that clients read. Gives the
 * numbers of those that changed. `threads`: of these alone. What the log and the free pages of the database still hold goes with the commit.
 */
export function rewriteEvents(
  o: Open,
  holding: string,
  change: (payload: Json) => Json,
  threads?: readonly string[],
): number[] {
  if (holding === '') fail('invalid_argument', 'name what the events hold');
  const rows = o.db
    .prepare(
      `SELECT * FROM events WHERE instr(payload, ?1) > 0
         AND (?2 IS NULL OR thread_id IN (SELECT value FROM json_each(?2))) ORDER BY seq`,
    )
    .all([holding, threads === undefined ? null : JSON.stringify(threads)]);
  const changed: number[] = [];
  for (const row of rows) {
    const before = eventRow(row);
    const payload = cleaned(o, change(before.payload));
    if (JSON.stringify(payload) === JSON.stringify(before.payload)) continue;
    if (!validateEventFrame({ ...before, payload }))
      fail('invalid_argument', `the event ${before.type} would have a wrong form`);
    o.db.prepare('UPDATE events SET payload = ? WHERE seq = ?').run([JSON.stringify(payload), before.seq]);
    changed.push(before.seq);
  }
  o.afterCommit.push(() => o.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'));
  return changed;
}

/** A message turned out to hold a value after it was stored, so no digest of the request that brought it is kept. */
export function forgetBody(o: Open, messageId: string): void {
  o.db
    .prepare(
      `UPDATE client_ops SET body_digest = NULL WHERE (device_id, client_op_id) IN (
         SELECT device_id, client_op_id FROM messages WHERE id = ?)`,
    )
    .run([messageId]);
}

/** Changes what the owner has typed and not sent in these threads, where it holds this text. */
export function rewriteUnsent(
  o: Open,
  threads: readonly string[],
  holding: string,
  change: (value: Json) => Json,
): void {
  for (const threadId of threads) {
    const state = readState(o.db, `unsent:${threadId}`);
    if (state === undefined || state.value === null || !JSON.stringify(state.value).includes(holding))
      continue;
    putState(o, { key: state.key, value: change(state.value), deviceId: state.deviceId });
  }
}
