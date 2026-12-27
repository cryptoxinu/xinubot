import type { Labels, MessageBlock } from '@xinu/proto';
import { Strangers } from '../../engine/in-question.ts';
import { masked } from '../secrets.ts';
import { HIDDEN } from '../tombstones.ts';
import type { Tx } from '../../store/index.ts';
import { SAID_HEALTH, withoutHealth } from '../../tools/labels.ts';
import type { Day } from '../dates.ts';
import type { Ledger } from '../ledger.ts';
import type { Fact, Reader } from '../types.ts';
import type { Group, Said } from './apply.ts';
import { MOST_WORDS, asSent } from './ask.ts';
import { SAID } from './decide.ts';
import { isAcknowledgement, ownWords, sentencesOf } from './own-words.ts';

export const IDLE_MS = 15 * 60_000;

export interface Message extends Said {
  blocks: MessageBlock[];
}

/**
 * Whether a device wrote this message that the owner has not called theirs. Such a one waits: memory reads it when the
 * device is, and never when it is not (R-541).
 */
const WAITS = 'EXISTS (SELECT 1 FROM devices v WHERE v.id = m.device_id AND v.is_owners = 0)';
/** Messages by the marks of `memory_due`, which go first: what is not due is not looked at. */
const DUE = `SELECT m.id, m.thread_id, m.run_id, m.blocks, m.created_at, t.bot, t.space, t.labels FROM memory_due d
  CROSS JOIN messages m ON m.id = d.message_id JOIN threads t ON t.id = m.thread_id
  WHERE t.private_to IS NULL AND m.id NOT IN (${HIDDEN})
    AND NOT ${WAITS}`;
const hasRow = (message: string, which: string): string =>
  `EXISTS (SELECT 1 FROM facts f WHERE f.source_msg = ${message} AND ${which})`;
/** A row that a reading has made, or one that is over. */
const NAMED = `(f.valid_to IS NOT NULL OR f.predicate NOT GLOB '${SAID}/*')`;
/** Neither read nor taken back by the owner before it was. */
export const UNREAD = `${DUE} AND d.read = 0`;
/**
 * Read once, in no second reading, and named by no row but by sentences that code kept as they stood while no model
 * answered. One of these that the owner has changed since is their word on it, and nothing reads it anew.
 */
const AGAIN = `${DUE} AND d.read = 1 AND NOT ${hasRow('m.id', NAMED)}`;

/**
 * Whether all that a reading was made of stands as it was sent: each message still due in the same words, and what the
 * bot had said. An answer takes a while, and what was purged, forgotten or read by another meanwhile is not written.
 */
export function standsAsRead(
  r: Reader,
  which: 'first' | 'second',
  g: Pick<Group, 'messages' | 'previousId'>,
  previous: string,
): boolean {
  const ids = JSON.stringify(g.messages.map((m) => m.id));
  const due = r
    .prepare(
      `${which === 'first' ? UNREAD : AGAIN} AND d.message_id IN (SELECT value FROM json_each(?)) ORDER BY m.n`,
    )
    .all([ids]);
  const words = new Map(due.map((m) => [String(m['id']), wordsOf(blocksOf(m))]));
  if (!g.messages.every((m) => words.get(m.id) === m.words)) return false;
  if (g.previousId === null) return true;
  const bot = r
    .prepare(`SELECT blocks FROM messages WHERE id = ? AND id NOT IN (${HIDDEN})`)
    .get([g.previousId]);
  return bot !== undefined && masked(textOf(blocksOf(bot))) === previous;
}
/**
 * Marks from before a time go: nothing more is made of such messages. Those stay of which code has kept a sentence as it
 * stood, until a model has read them, however long none answers.
 */
export function dropMarks(t: Tx, before: number): void {
  const isKept = hasRow(
    'memory_due.message_id',
    `f.valid_to IS NULL AND f.predicate GLOB '${SAID}/*' AND f.id NOT IN (${HIDDEN})`,
  );
  t.prepare(
    `DELETE FROM memory_due WHERE read = 1 AND created_at < ?
       AND (NOT ${isKept} OR ${hasRow('memory_due.message_id', NAMED)})`,
  ).run([before]);
}
/** What was read once is read again only when no row names it and it says something. */
export function markRead(t: Tx, m: Message, named: boolean): void {
  const over = named || m.words.trim() === '' || isAcknowledgement(m.words);
  t.prepare(
    over
      ? 'DELETE FROM memory_due WHERE message_id = ?'
      : 'UPDATE memory_due SET read = 1 WHERE message_id = ?',
  ).run([m.id]);
}

type Row = Record<string, unknown>;
const blocksOf = (m: Row): MessageBlock[] => JSON.parse(String(m['blocks'])) as MessageBlock[];
/** Nothing of memory reads a password or a code, and no place in the words moves. */
const wordsOf = (blocks: readonly MessageBlock[]): string => masked(ownWords(blocks));
export function groupOf(
  r: Reader,
  rows: readonly Row[],
  runId = '',
): { group: Group; messages: Message[] } | null {
  const [first] = rows;
  if (first === undefined) return null;
  const messages = rows.map((m): Message => {
    const blocks = blocksOf(m);
    return {
      ...{
        id: String(m['id']),
        runId: typeof m['run_id'] === 'string' ? m['run_id'] : runId,
        at: Number(m['created_at']),
        blocks,
      },
      words: wordsOf(blocks),
    };
  });
  const threadId = String(first['thread_id']);
  const group = {
    ...{ threadId, bot: String(first['bot']), space: String(first['space']), messages },
    previousId: lastOfBot(r, threadId, String(first['id']))?.id ?? null,
    // The owner's own words are read, and of the bot's none that were said of a number from Apple Health (R-642).
    labels: withoutHealth(JSON.parse(String(first['labels'])) as Labels),
  };
  return { group, messages };
}

/** The owner's words, and their day, that a row was kept from. */
export function saidOf(r: Reader, ledger: Ledger, f: Fact): { words: string; day: Day } | null {
  const m = r
    .prepare(
      `SELECT blocks, created_at FROM messages WHERE id = ? AND role = 'owner' AND id NOT IN (${HIDDEN})`,
    )
    .get([f.source ?? '']);
  if (m === undefined) return null;
  return { words: wordsOf(blocksOf(m)), day: ledger.dayOf(r, Number(m['created_at'])) };
}

export const textOf = (blocks: readonly MessageBlock[]): string =>
  blocks.flatMap((b) => (b.type === 'text' && b.text.trim() !== '' ? [b.text] : [])).join('\n');

/** Whether something that a run was asked, or that lies in its talk for it, waits for the owner's word about a device. */
export const isAside = (r: Reader, threadId: string, runId: string): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM messages m WHERE m.thread_id = ? AND (m.run_id = ? OR m.run_id IS NULL)
         AND m.role = 'owner' AND ${WAITS} LIMIT 1`,
    )
    .get([threadId, runId]) !== undefined;

/**
 * What the bot said last, before that message if one is named, and nobody had forgotten, or null where it may have said it
 * to a device in question.
 */
export function lastOfBot(
  r: Reader,
  threadId: string,
  before: string | null,
): { id: string; text: string } | null {
  const m = r
    .prepare(
      `SELECT x.* FROM messages x WHERE NOT ${SAID_HEALTH('x')} AND x.n IN (
         SELECT n FROM messages WHERE thread_id = ?1 AND role = 'bot'
           AND (?2 IS NULL OR n < (SELECT n FROM messages WHERE id = ?2)) AND id NOT IN (${HIDDEN})
           ORDER BY n DESC LIMIT 5)
         AND EXISTS (SELECT 1 FROM json_each(x.blocks) p WHERE p.value ->> 'type' = 'text'
           AND trim(p.value ->> 'text', char(9, 10, 13, 32)) <> '')
         ORDER BY x.n DESC LIMIT 1`,
    )
    .get([threadId, before]);
  if (m === undefined || isTheirs(new Strangers(r), m)) return null;
  return { id: String(m['id']), text: masked(textOf(blocksOf(m))) };
}

/** Whether a bot said this where a device in question had a word before. */
const isTheirs = (s: Strangers, m: Row): boolean =>
  typeof m['run_id'] === 'string' && s.heardBy(m['run_id'], Number(m['created_at']));

const PROMISES = /(?<!\p{L})(?:i['’]ll|i will|i['’]m going to|i am going to|i promise)(?!\p{L})/iu;
export const promisesOf = (said: string): string =>
  sentencesOf(said)
    .filter((s) => PROMISES.test(s.text))
    .map((s) => s.text)
    .join('\n');

/** So many messages are read together at most, and as many as one request holds. */
const MOST_AT_ONCE = 40;
/** The line before each message that says its day. */
const DAY_LINE = 30;
/** What of a thread is due for its second reading: the oldest first, with what the bot said meanwhile. */
export function sessionDue(
  r: Reader,
  threadId: string,
  now: number,
): { group: Group; key: string; ids: string[]; to: string; said: string } | null {
  const session = r
    .prepare('SELECT id, started_at FROM sessions WHERE thread_id = ? ORDER BY session_no DESC LIMIT 1')
    .get([threadId]);
  const newest = Number(
    r.prepare('SELECT max(created_at) AS at FROM messages WHERE thread_id = ?').get([threadId])?.['at'] ?? 0,
  );
  // A session that goes on is left alone; one that is over is not.
  const until = now - newest >= IDLE_MS ? now + 1 : Number(session?.['started_at'] ?? 0);
  const rows = r
    .prepare(`${AGAIN} AND d.thread_id = ? AND d.created_at < ? ORDER BY m.n`)
    .all([threadId, until]);
  const found = groupOf(r, rows);
  const all = (found?.messages ?? []).filter((m) => m.words.trim() !== '' && !isAcknowledgement(m.words));
  let size = 0;
  const over = all.findIndex((m, i) => {
    size += asSent(m.words).length + DAY_LINE;
    return i === MOST_AT_ONCE || (i > 0 && size > MOST_WORDS);
  });
  const messages = over < 0 ? all : all.slice(0, over);
  const next = over < 0 ? undefined : all[over];
  const [first] = messages;
  const last = messages.at(-1);
  if (found === null || first === undefined || last === undefined) return null;
  const bot = r
    .prepare(
      `SELECT id, run_id, blocks, created_at FROM messages WHERE thread_id = ?1 AND role = 'bot'
         AND n > (SELECT n FROM messages WHERE id = ?2) AND (?3 IS NULL OR n < (SELECT n FROM messages WHERE id = ?3))
         AND created_at < ?4 AND id NOT IN (${HIDDEN}) AND NOT ${SAID_HEALTH('messages')}
         ORDER BY n DESC LIMIT 100`,
    )
    .all([threadId, first.id, next?.id ?? null, until])
    .map((m) => ({
      ...{ m, id: String(m['id']) },
      text: masked(textOf(blocksOf(m))),
    }));
  const strangers = new Strangers(r);
  const promised = bot.find(({ m, text }) => PROMISES.test(text) && !isTheirs(strangers, m));
  return {
    group: { ...found.group, messages, previousId: promised?.id ?? null },
    key: `${threadId}:${String(session?.['id'] ?? '')}:${first.id}-${last.id}`,
    ids: [...messages, ...found.messages.filter((m) => !all.includes(m))].map((m) => m.id),
    to: last.id,
    said: promised?.text ?? '',
  };
}
