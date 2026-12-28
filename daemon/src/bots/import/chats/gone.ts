import type { Reader } from '../../../engine/rows.ts';
import type { Row, Tx } from '../../../store/index.ts';

/*
 * What was removed of old conversations is remembered by its source: the key of the conversation, and the places of its
 * messages. An id of a row would not do, as the same message gets another one with each import.
 */

/** So much of the key of a conversation names it here: 96 bits of a digest. */
const SHORT = 24;
export const shortOf = (chat: string): string => chat.slice(0, SHORT);
const KEY = new RegExp(`^[0-9a-f]{${SHORT}}$`);
/** Whether that is the short form of a key. What somebody else names in a purge can be anything, and must not end it. */
export const isShort = (chat: string): boolean => KEY.test(chat);

/** From which message to which. Null: to the end, whatever follows later. */
export interface Span {
  from: number;
  to: number | null;
}
/** `chat`: the short form of its key. */
export interface Gone extends Span {
  chat: string;
  alias?: boolean;
}

/** How such a digest begins in a line of the ledger. */
const NAME = 'imported_chats';
/** So many conversations stand in one digest. */
const AT_ONCE = 1_000;

/** One digest for all that go from the same place to the same place, so a whole import takes 24 signs a conversation. */
export function digestsOf(all: readonly Gone[]): string[] {
  const groups = Map.groupBy(all, ({ from, to }) => `${from}-${to ?? ''}`);
  return [...groups].flatMap(([span, some]) => {
    const chats = [...new Set(some.map((g) => g.chat))].sort();
    return Array.from(
      { length: Math.ceil(chats.length / AT_ONCE) },
      (_, n) => `${NAME}:${chats.slice(n * AT_ONCE, (n + 1) * AT_ONCE).join('')}:${span}`,
    );
  });
}
const DIGEST = new RegExp(`^${NAME}:((?:[0-9a-f]{${SHORT}})+):(\\d+)-(\\d*)$`);
export const isDigest = (digest: string): boolean => DIGEST.test(digest);
/** Those of a line that are of old conversations. A line from before them has none. */
export function goneIn(digests: readonly string[]): Gone[] {
  return digests.flatMap((digest) => {
    const [, chats = '', from = '', to = ''] = DIGEST.exec(digest) ?? [];
    return Array.from({ length: chats.length / SHORT }, (_, n) => ({
      chat: chats.slice(n * SHORT, (n + 1) * SHORT),
      ...{ from: Number(from), to: to === '' ? null : Number(to) },
    }));
  });
}

export function putGone(t: Tx, tombstoneId: string, all: readonly Gone[], now: number): void {
  const put = t.prepare(
    `INSERT INTO imported_chats_gone (tombstone_id, chat, from_position, to_position, created_at, is_alias)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET to_position = iif(to_position IS NULL OR excluded.to_position IS NULL, NULL,
       max(to_position, excluded.to_position))`,
  );
  for (const { chat, from, to, alias } of all) put.run([tombstoneId, chat, from, to, now, alias ? 1 : 0]);
}

const spanIn = (x: Row): Span => ({
  from: Number(x['from_position']),
  to: x['to_position'] === null ? null : Number(x['to_position']),
});
/** What was removed under these short names, in order. */
export const spansOf = (r: Reader, names: readonly string[]): Span[] =>
  r
    .prepare(
      `SELECT from_position, to_position FROM imported_chats_gone
       WHERE chat IN (SELECT value FROM json_each(?)) ORDER BY from_position`,
    )
    .all([JSON.stringify(names)])
    .map(spanIn);
/** What was removed of one conversation, in order. */
export const goneOf = (r: Reader, chat: string): Span[] => spansOf(r, [shortOf(chat)]);
export const isAnyGone = (r: Reader): boolean =>
  r.prepare('SELECT 1 FROM imported_chats_gone LIMIT 1').get() !== undefined;
/** Whether something of these conversations was removed since this import began. `names`: all that a purge calls them. */
export function wasRemovedSince(r: Reader, names: () => readonly string[], importId: string): boolean {
  const removed = r
    .prepare(
      `SELECT DISTINCT chat FROM imported_chats_gone
       WHERE created_at >= (SELECT created_at FROM imports WHERE id = ?)`,
    )
    .all([importId])
    .map((x) => String(x['chat']));
  if (removed.length === 0) return false;
  const all = new Set(names());
  return removed.some((chat) => all.has(chat));
}
/** What one purge has removed. */
export const goneBy = (r: Reader, tombstoneId: string): Gone[] =>
  r
    .prepare('SELECT * FROM imported_chats_gone WHERE tombstone_id = ? ORDER BY chat, from_position')
    .all([tombstoneId])
    .map((x) => ({ chat: String(x['chat']), ...spanIn(x) }));

export const isIn = (spans: readonly Span[], position: number): boolean =>
  spans.some(({ from, to }) => from <= position && (to === null || position <= to));

/** From `start` on up to `count`, what is in none of these: each as its first place and the one after its last. */
export function without(gone: readonly Span[], start: number, count: number): [number, number][] {
  const left: [number, number][] = [];
  let at = start;
  for (const { from, to } of gone) {
    if (at >= count) break;
    if (from > at) left.push([at, Math.min(from, count)]);
    at = to === null ? count : Math.max(at, to + 1);
  }
  if (at < count) left.push([at, count]);
  return left;
}
