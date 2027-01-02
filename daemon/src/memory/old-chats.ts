import type { JsonObject } from '@xinu/proto';
import { orderRun } from '../engine/again.ts';
import { saidIn } from './purge/texts.ts';
import type { Row } from '../store/driver.ts';
import { type Day, dayIn, rangeIn } from './dates.ts';
import { HIDDEN } from './tombstones.ts';
import type { Reader } from './types.ts';

/**
 * What was said to an earlier assistant (R-518). It is history and no knowledge: the pass that learns never reads it, and
 * it comes to nobody by itself. A bot finds it with a search, in a turn in which the owner asks about the past.
 */
export const OLD_CHAT = 'och:';
/** In SQL: whether the path of a chunk is one of these. */
export const isOldChat = (path: string): string => `(${path} >= '${OLD_CHAT}' AND ${path} < 'och;')`;
/** In SQL, of a row `x` of `imported_chats`: nobody has had it forgotten, by itself, with its conversation or with all. */
export const SEEN = `x.text <> '' AND x.id NOT IN (${HIDDEN}) AND '${OLD_CHAT}' || x.chat NOT IN (${HIDDEN})
  AND x.import_id NOT IN (${HIDDEN})`;

/** Of a time that the old assistant had not written down. */
const NO_DAY = 'on a day that is not known';
/** What stands above each result that a bot gets, written by code. */
export const fromEarlier = (at: number, zone: string): string =>
  `From your earlier assistant, ${at === 0 ? NO_DAY : dayIn(at, zone)}.`;

const PAST = new RegExp(
  String.raw`(?<!\p{L})(?:did|was|were|had|used to|ago|earlier|previous(?:ly)?|formerly|(?:the|our|my) past|back (?:then|when|in)|` +
    String.raw`last (?:week|month|year|time|night|spring|summer|autumn|fall|winter|(?:mon|tues|wednes|thurs|fri|satur|sun)day)|(?:ever|time|day|year) before|` +
    String.raw`remember|recall|history|yesterday|old (?:chats?|conversations?|talks?|assistant)|(?:have|has) (?:i|we|you|it|he|she|they)|` +
    String.raw`(?:i|we|you|he|she|they)(?:['’]ve| have) (?:\p{L}+ )?(?:decided|agreed|talked|spoken|said|told|discussed|planned|looked)|` +
    String.raw`decided|agreed|discussed|talked|mentioned|(?:we|i|you) (?:said|told|chose|picked|wanted|planned))(?!\p{L})`,
  'iu',
);
/** Whether these words ask for something that was. */
export function asksOfThePast(text: string, today: Day): boolean {
  if (PAST.test(text)) return true;
  const range = rangeIn(text, today);
  return range !== null && range.to < today;
}

/**
 * Whether the owner has asked this very run about the past, or had asked the one before it: "And who paid for it?" goes
 * on with what was asked. A run of a schedule or of another bot is asked nothing by the owner.
 */
export function ownerAsksOfThePast(r: Reader, runId: string, today: Day): boolean {
  const run = r
    .prepare(
      `SELECT thread_id FROM runs WHERE id = ? AND source = 'owner' AND attended = 1 AND parent_id IS NULL
         AND automation IS NULL`,
    )
    .get([runId]);
  if (run === undefined) return false;
  const last = r
    .prepare(
      `SELECT m.blocks FROM messages m WHERE m.thread_id = ?1 AND m.role = 'owner'
         AND m.n <= (SELECT max(n) FROM messages WHERE run_id IN (?2, ${orderRun('?2')}) AND role = 'owner')
         AND m.id NOT IN (${HIDDEN}) ORDER BY m.n DESC LIMIT 2`,
    )
    .all([String(run['thread_id']), runId]);
  return last.some((m) => asksOfThePast(saidIn(m['blocks'] ?? null), today));
}

/** So many hits of one search, and so many messages on one page of a conversation. */
const HITS = 10;
const PAGE = 50;

/** How many conversations a space has, from when to when they are, and with which imports they came. */
export function oldChatsOf(r: Reader, space: string): JsonObject | null {
  const row = r
    .prepare(
      `SELECT count(DISTINCT x.chat) AS n, min(x.said_at) AS first, max(x.said_at) AS last,
         json_group_array(DISTINCT x.import_id) AS imports FROM imported_chats x WHERE x.space = ? AND ${SEEN}`,
    )
    .get([space]);
  const count = Number(row?.['n'] ?? 0);
  if (count === 0) return null;
  return {
    ...{ count, imports: JSON.parse(String(row?.['imports'])) as string[] },
    ...(typeof row?.['first'] === 'number' ? { from: row['first'], to: Number(row['last']) } : {}),
  };
}
const said = (x: Row): JsonObject => ({
  ...{ ref: String(x['id']), who: String(x['speaker']), text: String(x['text']) },
  ...(typeof x['said_at'] === 'number' ? { at: x['said_at'] } : {}),
});

/** Where in which conversation an entry of the index stands: `och:<chat>.<n>#p3-7`. */
const PLACE = /^och:([^.#]+)\.\d+#p(\d+)-(\d+)/;

/** The conversations of a space in which the words of a search were said, the best first, each once. */
export function searchOldChats(
  r: Reader,
  o: { space: string; matches: readonly string[]; words: readonly string[] },
): JsonObject[] {
  const found = new Map<string, JsonObject>();
  const lines = r.prepare(
    `SELECT x.* FROM imported_chats x WHERE x.chat = ? AND x.position BETWEEN ? AND ? AND ${SEEN} ORDER BY x.position`,
  );
  for (const match of o.matches) {
    if (found.size >= HITS) break;
    const rows = r
      .prepare(
        `SELECT c.path, c.text FROM recall_fts JOIN chunks c ON c.n = recall_fts.rowid >> 1
         WHERE recall_fts MATCH ? AND recall_fts.rowid & 1 = 1 AND c.kind = 'document' AND c.space = ?
           AND ${isOldChat('c.path')} ORDER BY bm25(recall_fts), c.created_at DESC LIMIT ${HITS * 5}`,
      )
      .all([match, o.space]);
    for (const c of rows) {
      const [, chat = '', first = '', last = ''] = PLACE.exec(String(c['path'])) ?? [];
      if (chat === '' || found.has(chat) || found.size >= HITS) continue;
      const all = lines.all([chat, Number(first), Number(last)]);
      if (all.length === 0) continue;
      // Of a long message only the piece that was found.
      const isPiece = first === last;
      found.set(chat, {
        ref: `${OLD_CHAT}${chat}`,
        said: all.map((x) =>
          isPiece ? { ...said(x), text: String(c['text']).replace(/^(?:Owner|Assistant): /, '') } : said(x),
        ),
      });
    }
  }
  if (found.size < HITS) for (const x of notIndexed(r, o)) if (!found.has(x.chat)) found.set(x.chat, x.hit);
  return [...found.values()].slice(0, HITS);
}

/**
 * A chat can lose a day and keep the rest. Read each chunk's #pFirst-Last range once, looking up rowids
 * through the (chat, position) index. This avoids scanning all of a long chat's chunks for every message.
 */
const missingFromIndex = (scope: 'chat' | 'space'): string => {
  const paths =
    scope === 'chat'
      ? `c.path >= '${OLD_CHAT}' || ?1 || '.' AND c.path < '${OLD_CHAT}' || ?1 || '/'`
      : `c.scope = 'space:' || ?1 AND ${isOldChat('c.path')}`;
  const start = OLD_CHAT.length + 1;
  return `x.rowid NOT IN (
    WITH pieces AS (
      SELECT substr(c.path, ${start}, instr(c.path, '.') - ${start}) AS chat,
        substr(c.path, instr(c.path, '#p') + 2) AS positions
      FROM chunks c WHERE c.kind = 'document' AND ${paths})
    SELECT m.rowid FROM pieces p CROSS JOIN imported_chats m ON m.chat = p.chat
      AND m.position BETWEEN CAST(p.positions AS INTEGER)
        AND CAST(substr(p.positions, instr(p.positions, '-') + 1) AS INTEGER))`;
};

/** Only opening a conversation repairs its index, and only if some visible message is missing. */
export const needsChatIndex = (r: Reader, chat: string): boolean =>
  r
    .prepare(
      `SELECT 1 FROM imported_chats x WHERE x.chat = ?1 AND ${missingFromIndex('chat')} AND ${SEEN} LIMIT 1`,
    )
    .get([chat]) !== undefined;

/** Look through the words of just the messages that the index has let go of. */
function notIndexed(
  r: Reader,
  { space, words }: { space: string; words: readonly string[] },
): { chat: string; hit: JsonObject }[] {
  if (words.length === 0) return [];
  return r
    .prepare(
      `SELECT x.*, min(x.position) FROM imported_chats x
       WHERE ${missingFromIndex('space')} AND x.space = ?1 AND ${SEEN}
         AND NOT EXISTS (SELECT 1 FROM json_each(?2) w WHERE instr(lower(x.text), lower(w.value)) = 0)
       GROUP BY x.chat ORDER BY x.said_at DESC LIMIT ${HITS}`,
    )
    .all([space, JSON.stringify(words)])
    .map((x) => ({
      chat: String(x['chat']),
      hit: { ref: `${OLD_CHAT}${String(x['chat'])}`, said: [said(x)] },
    }));
}

/** One conversation from a message on, for the owner's own eyes. */
export function oldChat(r: Reader, o: { ref: string; space: string; after: number }): JsonObject {
  const rows = r
    .prepare(
      `SELECT x.* FROM imported_chats x WHERE x.chat = ? AND x.space = ? AND x.position > ? AND ${SEEN}
       ORDER BY x.position LIMIT ${PAGE + 1}`,
    )
    .all([o.ref.slice(OLD_CHAT.length), o.space, o.after]);
  const shown = rows.slice(0, PAGE);
  return {
    ...{ ref: o.ref, said: shown.map(said) },
    ...(rows.length > PAGE ? { next: String(shown.at(-1)?.['position']) } : {}),
  };
}
