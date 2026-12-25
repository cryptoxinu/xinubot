import type { MessageBlock } from '@xinu/proto';
import { STOP_WORDS } from '@xinu/proto/stop-words';
import type { Tx } from '../store/index.ts';
import { leftAtWork } from './links.ts';
import { runsWhere } from './rows.ts';

/** These stop also a run that has asked something. The softer ones are then the answer. */
const HARD: ReadonlySet<string> = new Set(['stop', 'cancel']);

const plain = (text: string): string =>
  text
    .toLowerCase()
    .replaceAll(/[\p{P}\p{S}]/gu, '')
    .replaceAll(/\s+/g, ' ')
    .trim();

/** The stop word that this message is, or null. Words that were pasted or quoted are not the owner's. */
export function stopWordIn(blocks: readonly MessageBlock[]): string | null {
  const [block, ...more] = blocks;
  if (block?.type !== 'text' || more.length > 0) return null;
  if (block.inputKind !== 'typed' && block.inputKind !== 'spoken') return null;
  if ((block.ranges ?? []).some((r) => r.kind === 'pasted' || r.kind === 'quoted')) return null;
  const words = plain(block.text);
  return (STOP_WORDS as readonly string[]).includes(words) ? words : null;
}

const NOT_THIS: ReadonlySet<string> = new Set([
  'not this',
  'not that',
  'not this one',
  'not this task',
  'wrong task',
]);
/** "Not this" stops a run that has taken a task of the owner which they did not mean, and no other run (L89a, rule 20). */
function taskStoppedBy(
  r: Pick<Tx, 'prepare'>,
  threadId: string,
  blocks: readonly MessageBlock[],
): string | null {
  const [block, ...more] = blocks;
  const isOwn = block?.type === 'text' && (block.inputKind === 'typed' || block.inputKind === 'spoken');
  if (!isOwn || more.length > 0 || !NOT_THIS.has(plain(block.text))) return null;
  const run = runsWhere(r, "thread_id = ? AND state IN ('running', 'needs_owner')", [threadId])[0];
  const works = r.prepare('SELECT 1 AS n FROM task_runs WHERE run_id = ? LIMIT 1').get([run?.id ?? '']);
  return works === undefined ? null : (run?.id ?? null);
}

/**
 * The run of the thread that this message stops. When none is at work, the newest one that has left something at work: a
 * hard word ends what all the others have left as well (R-524).
 */
export function runStoppedBy(
  r: Pick<Tx, 'prepare'>,
  threadId: string,
  blocks: readonly MessageBlock[],
): string | null {
  const word = stopWordIn(blocks);
  if (word === null) return taskStoppedBy(r, threadId, blocks);
  const runs = runsWhere(r, "thread_id = ? AND state IN ('queued', 'running', 'needs_owner')", [threadId]);
  const run = runs.find((x) => x.state !== 'queued') ?? runs[0];
  if (run === undefined) return HARD.has(word) ? (leftAtWork(r, threadId).at(-1)?.id ?? null) : null;
  if (run.state === 'needs_owner' && run.needs === 'question' && !HARD.has(word)) return null;
  return run.id;
}

export interface StopMessage {
  /** Its event. */
  seq: number;
  at: number;
  /** One of the words that end all that the thread has left at work. */
  hard: boolean;
}
/** Such a message carries its run from the start, while any other gets one only when a run reads it. */
const STOPPING = `SELECT seq, json_extract(payload, '$.message.createdAt') AS at,
    json_extract(payload, '$.message.blocks') AS blocks
  FROM events WHERE thread_id = ? AND type = 'message.created' AND json_extract(payload, '$.message.role') = 'owner'`;
const stopOf = (row: Record<string, unknown>): StopMessage => ({
  ...{ seq: Number(row['seq']), at: Number(row['at']) },
  hard: HARD.has(stopWordIn(JSON.parse(String(row['blocks'])) as MessageBlock[]) ?? ''),
});
/** The message with which the owner stopped this run, the last one of several, or null. */
export function stopMessage(r: Pick<Tx, 'prepare'>, runId: string, threadId: string): StopMessage | null {
  const row = r
    .prepare(`${STOPPING} AND json_extract(payload, '$.message.runId') = ? ORDER BY seq DESC LIMIT 1`)
    .get([threadId, runId]);
  return row === undefined ? null : stopOf(row);
}
/** Whether the owner has ended all work of this thread since then. */
export const stoppedAllSince = (r: Pick<Tx, 'prepare'>, threadId: string, at: number): boolean =>
  r
    .prepare(`${STOPPING} AND json_extract(payload, '$.message.runId') IS NOT NULL AND at >= ?`)
    .all([threadId, at])
    .some((row) => stopOf(row).hard);
