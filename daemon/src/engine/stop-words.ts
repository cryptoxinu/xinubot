import type { MessageBlock } from '@xinu/proto';
import type { Tx } from '../store/index.ts';
import { runsWhere } from './rows.ts';

/** What stops the run of a thread when it is all that the owner typed or said (R-122). Other languages go here too. */
export const STOP_WORDS = [
  ...['stop', 'stop it', 'stop that', 'cancel', 'cancel that', 'cancel it', 'wait', 'no wait', 'hold on'],
  ...['no dont', 'dont'],
] as const;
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

/** The run of the thread that this message stops. */
export function runStoppedBy(
  r: Pick<Tx, 'prepare'>,
  threadId: string,
  blocks: readonly MessageBlock[],
): string | null {
  const word = stopWordIn(blocks);
  if (word === null) return null;
  const runs = runsWhere(r, "thread_id = ? AND state IN ('queued', 'running', 'needs_owner')", [threadId]);
  const run = runs.find((x) => x.state !== 'queued') ?? runs[0];
  if (run === undefined) return null;
  if (run.state === 'needs_owner' && run.needs === 'question' && !HARD.has(word)) return null;
  return run.id;
}

/**
 * Whether the owner has stopped this run in words: such a message carries its run from the start, while any other gets
 * one only when a run reads it.
 */
export function wasToldToStop(r: Pick<Tx, 'prepare'>, runId: string, threadId: string): boolean {
  const row = r
    .prepare(
      `SELECT 1 AS n FROM events WHERE thread_id = ? AND type = 'message.created'
         AND json_extract(payload, '$.message.role') = 'owner' AND json_extract(payload, '$.message.runId') = ? LIMIT 1`,
    )
    .get([threadId, runId]);
  return row !== undefined;
}
