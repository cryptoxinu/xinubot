import type { MessageBlock } from '@xinu/proto';
import { type Reader, atReset, readRun } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import { FOR_ONE_ELSE } from '../engine/unheard.ts';
import { THEIR_MESSAGE } from '../memory/pass/own-messages.ts';
import { ownWords } from '../memory/pass/own-words.ts';
import { isHeardOpenly } from './heard.ts';
import { isFromOwner } from './steps.ts';

// Who said it (R-700, R-708): the one function that answers whether words are the owner's own.

export interface Said {
  id: string;
  text: string;
  at: number;
  deviceId: string;
  /** Something that they pasted, quoted or forwarded stood in it, too, and is left out here. */
  isCut: boolean;
  /** It is of this work, and not of the talk before it. */
  isHere: boolean;
  /** They said it in their open app. With the lock off nothing is proved, and it is their word all the same. */
  isProved: boolean;
}
/** So far back in the talk "send it" may point. */
export const BACK_MS = 24 * 60 * 60_000;
export const MOST_SAID = 10;

type Row = ReturnType<ReturnType<Reader['prepare']>['all']>[number];
const blocksOf = (m: Row): MessageBlock[] => JSON.parse(String(m['blocks'])) as MessageBlock[];
const textOf = (m: Row): string => ownWords(blocksOf(m)).trim();
const plainOf = (m: Row): string =>
  blocksOf(m)
    .flatMap((b) => (b.type === 'text' ? [b.text] : []))
    .join('\n')
    .trim();
const isClosed = (m: Row): boolean => /^(?:closed|denied|over):/.test(String(m['proof']));

/**
 * The messages of this work, and of a day before it in its talk, oldest first. Who reads an order is a model, so of those
 * before it none that was for another one alone, which has never answered it (R-736).
 */
const rowsOf = (r: Reader, run: Run, now: number): Row[] =>
  r
    .prepare(
      `SELECT m.id, m.blocks, m.proof, m.created_at, m.device_id, m.run_id IN (?1, ?2) AS here,
         (m.proof GLOB 'session:*' OR m.proof GLOB 'held:*') AS proven, d.state = 'enrolled' AND ${THEIR_MESSAGE} AS theirs
       FROM messages m LEFT JOIN devices d ON d.id = m.device_id
       WHERE m.role = 'owner' AND (m.run_id IN (?1, ?2) OR (m.thread_id = ?3 AND m.created_at >= ?4
         AND m.n > ${atReset('?3')} AND m.n < (SELECT max(n) FROM messages WHERE run_id = ?2 AND role = 'owner')
         AND NOT ${FOR_ONE_ELSE}))
       ORDER BY m.n DESC`,
    )
    .all([run.id, run.rootId, run.threadId, now - BACK_MS])
    .reverse();

/** A routine began this work. What the owner writes in its talk meanwhile joins it. */
export const isOfRoutine = (r: Reader, run: Run): boolean => readRun(r, run.rootId).automation !== undefined;
/**
 * The approved prompt alone, frozen when the scheduler queued this run: the second block, before what the routine may do by
 * itself. An old combined message is one block and proves no task.
 */
export function approvedTask(r: Reader, run: Run): Said | null {
  const row = r
    .prepare(
      `SELECT id, blocks, created_at FROM messages WHERE run_id = ? AND role = 'system'
       AND source = 'automation' AND origin = 'system' ORDER BY n LIMIT 1`,
    )
    .get([run.rootId]);
  if (row === undefined) return null;
  const [, task] = blocksOf(row);
  if (task?.type !== 'text' || !task.text.trim()) return null;
  return {
    id: String(row['id']),
    text: task.text,
    at: Number(row['created_at']),
    deviceId: '',
    isHere: true,
    isCut: false,
    isProved: false,
  };
}

/** What the routine of this work does by itself. Null: none began it. */
export function routineOf(r: Reader, run: Run): string | null {
  if (!isOfRoutine(r, run)) return null;
  const row = r
    .prepare(
      `SELECT blocks FROM messages WHERE run_id = ? AND role = 'system' AND source = 'automation' AND origin = 'system'
       ORDER BY n LIMIT 1`,
    )
    .get([run.rootId]);
  return row === undefined ? '' : plainOf(row);
}

/**
 * What the owner has said themself for this work, and in the day before it in its talk, oldest first: from a device that is
 * theirs and still trusted, without what they pasted, quoted or forwarded, and without what came while their app was closed.
 * Null: they have written nothing in it, or somebody else has a word in it, as a view, a command line or a device that they
 * have not called theirs. A run of another bot counts by the work that it belongs to.
 */
export function ownerSaid(r: Reader, run: Run, now: number): Said[] | null {
  if (!isFromOwner(r, run) || isHeardOpenly(r, run)) return null;
  const rows = rowsOf(r, run, now).filter((m) => !isClosed(m));
  // A session also covers earlier words in this talk. Only the owner's own can give meaning to "do that".
  const isTheirs = (m: Row): boolean =>
    m['theirs'] === 1 &&
    !blocksOf(m).some((b) => b.type === 'text' && (b.heard === 'open' || b.heard === 'name'));
  const here = rows.filter((m) => m['here'] === 1);
  if (here.length === 0 || !here.every(isTheirs)) return null;
  return rows.filter(isTheirs).flatMap((m): Said[] => {
    const text = textOf(m);
    if (text === '') return [];
    const of = { id: String(m['id']), at: Number(m['created_at']), deviceId: String(m['device_id']) };
    const isCut = text !== plainOf(m);
    return [{ ...of, text, isCut, isHere: m['here'] === 1, isProved: m['proven'] === 1 }];
  });
}

/** What came there while the app was closed, or was not the owner, and in the talk that this one goes on from. */
export const saidWhileClosed = (r: Reader, run: Run, now: number): string[] =>
  [...closedBefore(r, run, now), ...rowsOf(r, run, now).filter(isClosed)]
    .map(textOf)
    .filter((text) => text !== '')
    .slice(-MOST_SAID);

const closedBefore = (r: Reader, { threadId }: Run, now: number): Row[] =>
  r
    .prepare(
      `SELECT m.blocks FROM threads h JOIN messages m ON m.thread_id = h.forked_from
       WHERE h.id = ? AND m.role = 'owner' AND m.proof GLOB 'closed:*' AND m.created_at >= ?
         AND NOT ${FOR_ONE_ELSE} ORDER BY m.n`,
    )
    .all([threadId, now - BACK_MS]);

/** What a bot said last in the talk before this message of the owner: "yes, do that" agrees to it. It is no word of theirs. */
export function botSaidBefore(r: Reader, message: string): { id: string; text: string } | null {
  const row = r
    .prepare(
      `SELECT b.id, b.blocks FROM messages m JOIN messages b ON b.thread_id = m.thread_id AND b.n < m.n
       WHERE m.id = ? AND b.role = 'bot' ORDER BY b.n DESC LIMIT 1`,
    )
    .get([message]);
  const text = row === undefined ? '' : plainOf(row);
  return row === undefined || text === '' ? null : { id: String(row['id']), text };
}
