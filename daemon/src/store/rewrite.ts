import type { Json, MessageBlock } from '@xinu/proto';
import { validateEventFrame } from '@xinu/proto/validators';
import { append, eventRow } from './events.ts';
import { mirrorMessage } from './fts.ts';
import { cleanBlock, ownBlock, runFor } from './messages.ts';
import { moveInterviews, wordsOf } from './moved-places.ts';
import { putState, readState } from './owner-state.ts';
import { moveTaught } from './taught-places.ts';
import { type EventRow, type Open, cleaned, fail, json, text } from './tx.ts';

/** Changes what a stored message says: its row, its mirror, and an event for each block that is another one. */
export function rewriteMessage(o: Open, id: string, blocks: readonly MessageBlock[]): void {
  const row = o.db.prepare('SELECT thread_id, role, blocks FROM messages WHERE id = ?').get([id]);
  if (row === undefined) return fail('not_found', 'no such message');
  const old = json(row, 'blocks') as unknown as MessageBlock[];
  const isOwners = row['role'] === 'owner';
  const threadId = text(row, 'thread_id');
  const next = blocks.map((b) => (isOwners ? ownBlock(o, b) : cleanBlock(o, b, { thread: threadId })));
  // A file that went into the vault leaves its stand-in, and "Put back" gives it its place again. Nothing else becomes
  // another block (R-705, R-728).
  const isKept = (b: MessageBlock, i: number): boolean => {
    const was = old[i];
    if (b.type === was?.type) return true;
    if (!isOwners) return false;
    return b.type === 'text' ? was?.type === 'attachment' : b.type === 'attachment' && isStandIn(was);
  };
  if (next.length !== old.length || !next.every(isKept))
    fail('invalid_argument', 'a message keeps the blocks it has');
  o.db.prepare('UPDATE messages SET blocks = ? WHERE id = ?').run([JSON.stringify(next), id]);
  mirrorMessage(o.db, id, next);
  if (isOwners) {
    moveTaught(o.db, id, old, next);
    moveInterviews(o.db, id, wordsOf(old), wordsOf(next));
  }
  o.inboxTouched = true;
  for (const [blockIndex, block] of next.entries()) {
    if (JSON.stringify(block) === JSON.stringify(old[blockIndex])) continue;
    const payload = { messageId: id, blockIndex, block };
    append(o, { type: 'message.block', threadId, payload }, isOwners);
  }
}

/** A block that is one stand-in of the vault and nothing beside it. */
const isStandIn = (b: MessageBlock | undefined): boolean =>
  b?.type === 'text' &&
  b.ranges?.some((r) => r.kind === 'vault' && r.start === 0 && r.end === b.text.length) === true;
/** `held:<session>:<way>`, `denied:<way>` or `over:<way>`. */
export type ClosedAnswer = `held:${string}:${string}` | `denied:${string}` | `over:${string}`;

/**
 * What the owner says of words that came while their app was closed (R-704): they were theirs, or they were not, or their
 * talk was put away. A message with any other mark keeps it, so nothing becomes the owner's word by this that was not asked
 * about. What they have called theirs they can still take back, and nothing else.
 */
export function answerClosed(o: Open, id: string, proof: ClosedAnswer): void {
  const row = o.db
    .prepare(
      `SELECT 1 AS n FROM messages WHERE id = ?1
         AND (proof GLOB 'closed:*' OR (proof GLOB 'held:*:*' AND ?2 NOT GLOB 'held:*'))`,
    )
    .get([id, proof]);
  if (row === undefined) return fail('conflict', 'this message waits for no answer');
  o.db.prepare('UPDATE messages SET proof = ? WHERE id = ?').run([proof, id]);
}

// A vault change is noted on the message. A closed app request already has its own continuation note.
export type ReadBefore = 'words' | 'name' | 'closed';
/**
 * Gives a message of the owner to a run once more. Null in a thread that is archived, where nothing runs. `starts: false`:
 * no run begins with it, and the next one that somebody starts reads it. Whoever reads it is told when a run had it before
 * (`why`), as what that run did for it stands.
 */
export function readAgain(
  o: Open,
  id: string,
  { starts, why = 'words' }: { starts: boolean; why?: ReadBefore } = { starts: true },
): string | null {
  const row = o.db.prepare("SELECT thread_id FROM messages WHERE id = ? AND role = 'owner'").get([id]);
  if (row === undefined) return fail('not_found', 'no such message of the owner');
  const threadId = text(row, 'thread_id');
  const thread = o.db.prepare('SELECT archived_at FROM threads WHERE id = ?').get([threadId]);
  if (thread?.['archived_at'] !== null) return null;
  // SQLite reads the old `run_id` on both sides: one that no run had is only read later.
  o.db
    .prepare(
      `UPDATE messages SET run_id = NULL, read_before = iif(run_id IS NULL OR ?1 = 'closed', read_before, ?1) WHERE id = ?2`,
    )
    .run([why, id]);
  return starts ? runFor(o, threadId) : null;
}

/**
 * Takes content out of stored events. Every event stays, under its number and in the form that clients read. Gives the
 * numbers of those that changed. `holding`: only those with this text; null: whatever they hold. `threads`: of these alone.
 * What the log and the free pages of the database still hold goes with the commit. `within`: from the first of these
 * numbers to the last, one slice of long work. Then the log stays until the caller is through, and calls without it.
 */
export function rewriteEvents(
  o: Open,
  holding: string | null,
  change: (payload: Json, event: Pick<EventRow, 'type' | 'at' | 'threadId'>) => Json,
  threads?: readonly string[],
  within?: readonly [number, number],
): number[] {
  if (holding === '') fail('invalid_argument', 'name what the events hold');
  const rows = o.db
    .prepare(
      `SELECT * FROM events WHERE (?1 IS NULL OR instr(payload, ?1) > 0)
         AND (?2 IS NULL OR thread_id IN (SELECT value FROM json_each(?2)))
         AND seq BETWEEN ?3 AND ?4 ORDER BY seq`,
    )
    .all([
      ...[holding, threads === undefined ? null : JSON.stringify(threads)],
      ...(within ?? [0, Number.MAX_SAFE_INTEGER]),
    ]);
  const changed: number[] = [];
  for (const row of rows) {
    const before = eventRow(row);
    const payload = cleaned(o, change(before.payload, before), null);
    if (JSON.stringify(payload) === JSON.stringify(before.payload)) continue;
    if (!validateEventFrame({ ...before, payload }))
      fail('invalid_argument', `the event ${before.type} would have a wrong form`);
    o.db.prepare('UPDATE events SET payload = ? WHERE seq = ?').run([JSON.stringify(payload), before.seq]);
    changed.push(before.seq);
  }
  if (within === undefined) o.afterCommit.push(() => o.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'));
  return changed;
}

/**
 * A message, or the answer on a card, turned out to hold a value after it was stored, so no digest of the request that
 * brought it is kept.
 */
export function forgetBody(o: Open, id: string): void {
  o.db
    .prepare(
      `UPDATE client_ops SET body_digest = NULL WHERE (device_id, client_op_id) IN (
         SELECT device_id, client_op_id FROM messages WHERE id = ?1)
         OR (route = 'POST /cards/{id}/answer' AND json_extract(response, '$.cardId') = ?1)`,
    )
    .run([id]);
}

/** Changes what the owner has typed and not sent in these threads. */
export function rewriteUnsent(
  o: Open,
  threads: readonly string[],
  change: (value: Json, threadId: string) => Json,
): void {
  for (const threadId of threads) {
    const state = readState(o.db, `unsent:${threadId}`);
    if (state === undefined || state.value === null) continue;
    const value = change(state.value, threadId);
    if (JSON.stringify(value) === JSON.stringify(state.value)) continue;
    putState(o, { key: state.key, value, deviceId: state.deviceId });
  }
}
