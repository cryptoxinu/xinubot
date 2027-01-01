import type { MessageBlock } from '@xinu/proto';
import { type Reader, atReset, findRun } from '../../engine/rows.ts';
import { namedIn, unheardOf } from '../../engine/unheard.ts';
import { readAsk } from '../../model-control/ask.ts';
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
/**
 * Those of these messages whose words a run may give to its model, in an answer of a tool too: all but what the owner said
 * for one model alone that has not answered it (R-736). `work`: the runs at work, whose own messages count in any case. What
 * still waits is for no run yet, so its words alone say that it is for somebody; while none of these runs has begun, the
 * newest of it is what they are to begin with.
 */
export function openTo(r: Reader, work: readonly string[], ids: readonly string[]): Set<string> {
  const rows = r
    .prepare(
      // A run that has written down no name has nothing that is shut.
      `SELECT m.id, m.blocks, m.run_id FROM messages m LEFT JOIN runs x ON x.id = m.run_id
       WHERE m.id IN (SELECT value FROM json_each(?)) AND (m.run_id IS NULL OR x.named <> '[]') ORDER BY m.n DESC`,
    )
    .all([JSON.stringify(ids)])
    .map((m) => ({ id: String(m['id']), blocks: String(m['blocks']), runId: m['run_id'] }));
  const isTheirs = (m: { runId: unknown }): boolean => work.some((id) => id === m.runId);
  const unheard = unheardOf(
    r,
    rows.filter((m) => !isTheirs(m)).map((m) => m.id),
  );
  const waiting = rows.filter((m) => m.runId === null);
  const isAtWork = work.some((id) => (findRun(r, id)?.state ?? 'queued') !== 'queued');
  const taken = new Set(work.flatMap((id) => namedIn(r, id)));
  if (work.length > 0 && !isAtWork && waiting[0] !== undefined) taken.add(waiting[0].id);
  const isForAnother = (m: (typeof rows)[number]): boolean =>
    !taken.has(m.id) && readAsk(ownWords(JSON.parse(m.blocks) as MessageBlock[])).model !== undefined;
  const shut = new Set([...unheard, ...waiting.filter(isForAnother).map((m) => m.id)]);
  return new Set(ids.filter((id) => !shut.has(id)));
}
/** A run and the one that its work began with. */
export const workOf = (r: Reader, runId: string): string[] => [runId, findRun(r, runId)?.rootId ?? runId];

/** `talk`: what was said there since it was last emptied. */
type Where = { runs: readonly string[] } | { talk: string } | { thread: string };

/**
 * The messages that the owner wrote themself, the newest last. `most`: only so many of the newest. `work`: these are the
 * runs at work, and what is not open to them (`openTo`) is then left out: whoever gives these words to a model names its
 * runs here.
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
  const found = r
    .prepare(
      `SELECT m.id, m.blocks, m.created_at, m.device_id, m.run_id FROM messages m JOIN devices d ON d.id = m.device_id
       WHERE ${which} AND ${THEIR_MESSAGE}
         AND (?3 = 0 OR m.proof IS NULL OR m.proof GLOB 'session:*' OR m.proof GLOB 'held:*')
         AND (?4 = 0 OR m.id NOT IN (${HIDDEN}))
       ORDER BY m.n DESC LIMIT ?2`,
    )
    .all([value, most, openOnly ? 1 : 0, visibleOnly ? 1 : 0])
    .reverse()
    .map((m) => {
      const blocks = JSON.parse(String(m['blocks'])) as MessageBlock[];
      return {
        ...{ id: String(m['id']), blocks, text: ownWords(blocks), at: Number(m['created_at']) },
        ...{ deviceId: String(m['device_id']), runId: m['run_id'] === null ? null : String(m['run_id']) },
      };
    });
  if (work === undefined) return found;
  const open = openTo(
    r,
    work,
    found.map((m) => m.id),
  );
  return found.filter((m) => open.has(m.id));
}
