import type { MessageBlock } from '@xinu/proto';
import { type Reader, atReset } from '../../engine/rows.ts';
import { FOR_ONE_ELSE } from '../../engine/unheard.ts';
import { HIDDEN } from '../tombstones.ts';
import { ownWords } from './own-words.ts';

// Whose words these are is answered here and nowhere else (R-700, R-713).

/** A phone or Mac that the owner has called theirs. A command line is no such device: any program can write there (R-264). */
export const THEIR_DEVICE = "d.kind IN ('phone', 'mac') AND d.is_owners = 1";
/**
 * In SQL: the owner wrote this message `m` themself, on a device `d` of theirs. A tap on a view stands there as a message
 * too, and its words are those of a program (R-414).
 */
export const THEIR_MESSAGE = `m.role = 'owner' AND m.source = 'owner' AND ${THEIR_DEVICE}`;

export interface OwnMessage {
  id: string;
  blocks: MessageBlock[];
  /** What they typed or spoke, without what they pasted, quoted or forwarded. */
  text: string;
  at: number;
  deviceId: string;
  runId: string | null;
}
/** `talk`: what was said there since it was last emptied. */
type Where = { runs: readonly string[] } | { talk: string } | { thread: string };

/**
 * The messages that the owner wrote themself, the newest last. `most`: only so many of the newest. `work`: these are the
 * runs at work, whose own messages count in any case. What was said elsewhere for one model alone, which has never
 * answered it, is then left out (R-736): whoever gives these words to a model names its runs here.
 */
export function theirMessages(
  r: Reader,
  where: Where,
  {
    most = -1,
    openOnly = false,
    visibleOnly = false,
    work,
  }: { most?: number; openOnly?: boolean; visibleOnly?: boolean; work?: readonly string[] } = {},
): OwnMessage[] {
  const [which, value] =
    'runs' in where
      ? ['m.run_id IN (SELECT value FROM json_each(?1))', JSON.stringify(where.runs)]
      : 'talk' in where
        ? [`m.thread_id = ?1 AND m.n > ${atReset('?1')}`, where.talk]
        : ['m.thread_id = ?1', where.thread];
  return r
    .prepare(
      `SELECT m.id, m.blocks, m.created_at, m.device_id, m.run_id FROM messages m JOIN devices d ON d.id = m.device_id
       WHERE ${which} AND ${THEIR_MESSAGE}
         AND (?3 = 0 OR m.proof IS NULL OR m.proof GLOB 'session:*' OR m.proof GLOB 'held:*')
         AND (?4 = 0 OR m.id NOT IN (${HIDDEN}))
         AND (?5 IS NULL OR m.run_id IN (SELECT value FROM json_each(?5)) OR NOT ${FOR_ONE_ELSE})
       ORDER BY m.n DESC LIMIT ?2`,
    )
    .all([
      ...[value, most, openOnly ? 1 : 0, visibleOnly ? 1 : 0],
      work === undefined ? null : JSON.stringify(work),
    ])
    .reverse()
    .map((m) => {
      const blocks = JSON.parse(String(m['blocks'])) as MessageBlock[];
      return {
        ...{ id: String(m['id']), blocks, text: ownWords(blocks), at: Number(m['created_at']) },
        ...{ deviceId: String(m['device_id']), runId: m['run_id'] === null ? null : String(m['run_id']) },
      };
    });
}
