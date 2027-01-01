import type { JsonObject, Labels, MessageBlock, Origin } from '@xinu/proto';
import { orderRun, runsOfOrder } from '../../engine/again.ts';
import { Strangers } from '../../engine/in-question.ts';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import { endOf, startOf } from '../../memory/dates.ts';
import { openTo, workOf } from '../../memory/pass/own-messages.ts';
import { textOf } from '../../memory/pass/turns.ts';
import type { HybridRetriever } from '../../memory/retrieve/retriever.ts';
import { FOR_ONE_ELSE } from '../../engine/unheard.ts';
import { quoted } from '../../memory/retrieve/question.ts';
import { isStop, wordsOf } from '../../memory/retrieve/stems.ts';
import { HIDDEN } from '../../memory/tombstones.ts';
import type { Reader, SpaceContext } from '../../memory/types.ts';
import type { Clock } from '../../ports.ts';
import type { Row } from '../../store/driver.ts';
import type { Store } from '../../store/index.ts';
import { unionLabels } from '../../store/tx.ts';
import { SAID_HEALTH } from '../labels.ts';
import { answer, dayFrom, ofMemory, requireSizes } from '../memory/index.ts';
import type { Tool, ToolContext, ToolResult } from '../types.ts';

const MOST_HITS = 10;
const MOST_ROUNDS = 40;
/** On each side of a message. A day has as many characters, and is checked as one. */
const MOST_BESIDE = 10;
const SNIPPET = 300;
const MOST_TOKENS = 2_000;
const RANK = 60;
/** In SQL, of a message `m`: a bot's answer to words that were forgotten, as it may say them again. */
const ANSWERS_FORGOTTEN = `(m.role = 'bot' AND EXISTS (SELECT 1 FROM messages said WHERE said.role = 'owner'
  AND said.run_id IN (m.run_id, ${orderRun('m.run_id')}) AND said.id IN (${HIDDEN})))`;
const ROLES = ['owner', 'bot'] as const;
type Role = (typeof ROLES)[number];

export interface SessionSearchParts {
  clock: Clock;
  store: () => Store;
  retriever: Pick<HybridRetriever, 'find'>;
  contextOf: (runId: string) => SpaceContext;
}
interface SearchArgs {
  query: string;
  after?: string;
  before?: string;
  role?: Role;
  limit?: number;
}
interface AroundArgs {
  messageId: string;
  before?: number;
  after?: number;
}

/**
 * The chats of this bot in this space, but for those that are private to a device and their helpers, whoever asks
 * (R-140). A run that another bot started reads none of them: what this bot was told is not for that one.
 */
const THREADS = `WITH RECURSIVE inside (thread) AS (SELECT id FROM threads WHERE private_to IS NOT NULL
    UNION SELECT c.thread_id FROM inside i JOIN runs p ON p.thread_id = i.thread JOIN runs c ON c.parent_id = p.id)
  SELECT id, labels FROM threads WHERE bot = ? AND space = ? AND id NOT IN (SELECT thread FROM inside)`;
export function ownThreads(r: Reader, c: { bot: string; space: string }): Map<string, Labels> {
  const rows = r.prepare(THREADS).all([c.bot, c.space]);
  return new Map(rows.map((t) => [String(t['id']), JSON.parse(String(t['labels'])) as Labels]));
}
export const threadsOf = (r: Reader, c: SpaceContext): Map<string, Labels> =>
  c.askedBy === null ? ownThreads(r, c) : new Map<string, Labels>();
/**
 * Nor is there anything that a device wrote which the owner has not called theirs (R-541), or that was said of a number from
 * Apple Health (R-642). Of a message `m`. It is what the owner may look through; who shows it to a model asks `SEEN`, or
 * which messages are open to its run.
 */
export const SHOWN = `m.role IN ('owner', 'bot') AND m.id NOT IN (${HIDDEN}) AND NOT ${SAID_HEALTH('m')}
  AND NOT ${ANSWERS_FORGOTTEN}
  AND NOT EXISTS (SELECT 1 FROM devices v WHERE v.id = m.device_id AND v.is_owners = 0)`;
/** The same without what was for one model alone and was never answered by it (R-736). */
export const SEEN = `${SHOWN} AND NOT ${FOR_ONE_ELSE}`;
/** A bot said it where such a device had a word before, so it can hold that word. */
const isTheirs = (s: Strangers, m: Row): boolean =>
  m['role'] === 'bot' && typeof m['run_id'] === 'string' && s.heardBy(m['run_id'], Number(m['created_at']));

interface Hit {
  id: string;
  runId: string;
  snippet: string;
}

/** What was said before, as it was said: by words, and by the rounds of talk that a paraphrase finds. */
export function sessionSearch(o: SessionSearchParts): Tool {
  const { store } = o;

  async function search(a: SearchArgs, ctx: ToolContext): Promise<ToolResult> {
    const from = o.contextOf(ctx.runId);
    const { threads, zone } = store().readTx((r) => ({
      threads: [...threadsOf(r, from).keys()],
      zone: ownerZone(r),
    }));
    const [after, before] = [
      a.after === undefined ? 0 : startOf(dayFrom('after', a.after), zone),
      a.before === undefined ? o.clock.now() + 1 : endOf(dayFrom('before', a.before), zone) + 1,
    ];
    const rounds = await o.retriever.find(
      {
        ...{ ctx: from, text: a.query, limit: MOST_ROUNDS, maxTokens: MOST_ROUNDS * 500 },
        ...{ kinds: ['round'], purpose: 'tool' },
      },
      { threads, before },
    );
    return store().readTx((r) => {
      // Asked again: a chat can become private while the vector of the question is made.
      const labels = threadsOf(r, from);
      const list = JSON.stringify([...labels.keys()]);
      const strangers = new Strangers(r);
      const lists = [
        byWords(r, { ...a, list, after, before, runId: ctx.runId }),
        rounds.items.flatMap((i) => ofRound(r, { id: i.ref, role: a.role, list, after, strangers })),
      ];
      const best = new Map<string, Hit & { score: number }>();
      for (const hits of lists)
        for (const [n, hit] of hits.entries()) {
          if (hit.runId === ctx.runId) continue;
          const there = best.get(hit.runId);
          const score = (there?.score ?? 0) + 1 / (RANK + n + 1);
          best.set(hit.runId, { ...(there ?? hit), score });
        }
      const open = openTo(
        r,
        workOf(r, ctx.runId),
        [...best.values()].map((h) => h.id),
      );
      const hits = [...best.values()]
        .filter((h) => open.has(h.id))
        .sort((x, y) => y.score - x.score)
        .flatMap((h) => {
          const m = r.prepare('SELECT * FROM messages WHERE id = ?').get([h.id]);
          return m === undefined || isTheirs(strangers, m) ? [] : [{ m, snippet: h.snippet }];
        })
        .slice(0, a.limit ?? 5);
      return result(
        { hits: hits.map(({ m, snippet }) => ({ ...head(m), threadId: String(m['thread_id']), snippet })) },
        hits.map((h) => h.m),
        labels,
        ctx.space,
      );
    });
  }

  function around(a: AroundArgs, ctx: ToolContext): ToolResult {
    const from = o.contextOf(ctx.runId);
    return store().readTx((r) => {
      const [labels, strangers] = [threadsOf(r, from), new Strangers(r)];
      const one = r.prepare(`SELECT m.* FROM messages m WHERE m.id = ? AND ${SEEN}`).get([a.messageId]);
      if (one === undefined || !labels.has(String(one['thread_id'])) || isTheirs(strangers, one))
        throw new XinuError('not_found', 'no such message', { field: 'messageId' });
      // `+`: by number from this message on, so that a few rows are enough. The index of the thread would sort all of it.
      const beside = (sign: '<' | '>', count: number): Row[] =>
        r
          .prepare(
            `SELECT m.* FROM messages m WHERE +m.thread_id = ? AND m.n ${sign} ? AND ${SEEN}
             ORDER BY m.n ${sign === '<' ? 'DESC' : 'ASC'} LIMIT ?`,
          )
          .all([one['thread_id'] ?? null, one['n'] ?? null, count])
          .filter((m) => !isTheirs(strangers, m));
      const [earlier, later] = [beside('<', a.before ?? 3), beside('>', a.after ?? 3)];
      // The nearest first, until the room is used.
      const near = [
        one,
        ...earlier.flatMap((m, n) => [m, ...later.slice(n, n + 1)]),
        ...later.slice(earlier.length),
      ];
      const open = openTo(
        r,
        workOf(r, ctx.runId),
        near.map((m) => String(m['id'])),
      );
      if (!open.has(String(one['id'])))
        throw new XinuError('not_found', 'no such message', { field: 'messageId' });
      let left = MOST_TOKENS * 3;
      const shown = near.flatMap((m) => {
        if (!open.has(String(m['id']))) return [];
        const words = cutTo(saidIn(m), left);
        left -= Buffer.byteLength(words);
        return words === '' ? [] : [{ m, words }];
      });
      shown.sort((x, y) => Number(x.m['n']) - Number(y.m['n']));
      return result(
        { messages: shown.map(({ m, words }) => ({ ...head(m), text: words })) },
        shown.map((s) => s.m),
        labels,
        ctx.space,
      );
    });
  }

  const object = (properties: JsonObject, required: string[]) => ({
    ...{ type: 'object', properties, required, additionalProperties: false },
  });
  // Days for `search`, numbers of messages for `around`.
  const [day, count] = [{ type: 'string', description: 'YYYY-MM-DD' }, { type: 'integer' }];
  return {
    name: 'session_search',
    description: 'Search past chats. Read around a match verbatim.',
    load: 'always',
    operations: {
      search: {
        schema: object(
          {
            query: { type: 'string' },
            after: day,
            before: day,
            role: { type: 'string', enum: [...ROLES] },
            limit: count,
          },
          ['query'],
        ),
        ...{ effect: 'read', labels: 'per_result' },
      },
      around: {
        schema: object({ messageId: { type: 'string' }, before: count, after: count }, ['messageId']),
        ...{ effect: 'read', labels: 'per_result' },
      },
    },
    async run(op, args, ctx) {
      requireSizes(args as JsonObject, {
        query: 300,
        limit: MOST_HITS,
        before: MOST_BESIDE,
        after: MOST_BESIDE,
      });
      return op === 'search' ? search(args as SearchArgs, ctx) : around(args as AroundArgs, ctx);
    },
    summary: () => 'Looking through earlier chats',
  };
}

const head = (m: Row): JsonObject => ({
  ...{ messageId: String(m['id']), at: Number(m['created_at']) },
  ...{ role: String(m['role']), origin: String(m['origin']) },
});
const saidIn = (m: Row): string => textOf(JSON.parse(String(m['blocks'])) as MessageBlock[]);
/** With the labels of every chat that a line is from. */
function result(
  value: JsonObject,
  from: readonly Row[],
  labels: Map<string, Labels>,
  space: string,
): ToolResult {
  const all = from.reduce((l, m) => {
    const of = labels.get(String(m['thread_id']));
    return of === undefined ? l : unionLabels(l, of);
  }, ofMemory(space));
  const outside: Origin[] = ['untrusted', 'imported'];
  const foreign = all.untrusted || from.some((m) => outside.includes(m['origin'] as Origin));
  return answer(value, all, foreign ? 'untrusted' : 'system');
}

/** Messages that hold all of the words, then those that hold some. */
function byWords(
  r: Reader,
  q: Pick<SearchArgs, 'query' | 'role'> & { list: string; after: number; before: number; runId: string },
): Hit[] {
  const words = [...new Set(wordsOf(q.query))].filter((w) => !isStop(w)).map(quoted);
  if (words.length === 0) return [];
  const found = new Map<string, Hit>();
  for (const match of [words.join(' AND '), words.join(' OR ')]) {
    const rows = r
      .prepare(
        `SELECT m.id, coalesce(m.run_id, m.id) AS run, snippet(messages_fts, 1, '', '', '…', 40) AS part
         FROM messages_fts JOIN messages m ON m.n = messages_fts.rowid
         WHERE messages_fts MATCH $match AND m.thread_id IN (SELECT value FROM json_each($list)) AND ${SEEN}
           AND ($role IS NULL OR m.role = $role) AND m.created_at >= $after AND m.created_at < $before
           AND m.run_id IS NOT $run ORDER BY bm25(messages_fts), m.n DESC LIMIT $limit`,
      )
      .all({
        ...{ match, list: q.list, role: q.role ?? null, after: q.after, before: q.before, run: q.runId },
        limit: MOST_ROUNDS,
      });
    for (const m of rows) {
      const id = String(m['id']);
      if (!found.has(id)) found.set(id, { id, runId: String(m['run']), snippet: cutTo(String(m['part'])) });
    }
    if (found.size >= MOST_ROUNDS) break;
  }
  return [...found.values()];
}

/** The names of both who speak, in a snippet of two messages. */
const NAMES = 'owner: \nbot: '.length;
/**
 * The message of a round: the owner's, or with a role that one's last. A role asks for the words of one of the two, so
 * the snippet is of that message alone. Without one it holds both, and says who said which.
 */
function ofRound(
  r: Reader,
  q: { id: string; role: Role | undefined; list: string; after: number; strangers: Strangers },
): Hit[] {
  const m = r
    .prepare(
      `SELECT m.*, o.run_id AS run FROM messages o JOIN messages m ON m.run_id IN ${runsOfOrder('o.run_id')}
       WHERE o.id = $id AND m.role = coalesce($role, 'owner') AND ($role IS NOT NULL OR m.id = o.id)
         AND m.thread_id IN (SELECT value FROM json_each($list)) AND m.created_at >= $after AND ${SEEN}
       ORDER BY m.n DESC LIMIT 1`,
    )
    .get({ id: q.id, role: q.role ?? null, list: q.list, after: q.after });
  if (m === undefined) return [];
  const hit = { id: String(m['id']), runId: String(m['run']) };
  const answer = q.role === undefined ? lastAnswer(r, hit.runId, q.strangers) : '';
  if (answer === '') return [{ ...hit, snippet: cutTo(saidIn(m)) }];
  const asked = cutTo(saidIn(m), (SNIPPET - NAMES) / 2);
  const rest = SNIPPET - NAMES - Buffer.byteLength(asked);
  return [{ ...hit, snippet: `owner: ${asked}\nbot: ${cutTo(answer, rest)}` }];
}

/** The last words of the bot in a round. */
const lastAnswer = (r: Reader, run: string, strangers: Strangers): string =>
  r
    .prepare(
      `SELECT m.* FROM messages m WHERE m.run_id IN ${runsOfOrder('$run')} AND m.role = 'bot' AND ${SEEN}
       ORDER BY m.n DESC`,
    )
    .all({ run })
    .filter((m) => !isTheirs(strangers, m))
    .map(saidIn)
    .find((words) => words !== '') ?? '';

/** At most so many bytes, cut between characters. */
function cutTo(text: string, most = SNIPPET): string {
  if (most <= 3) return '';
  if (Buffer.byteLength(text) <= most) return text;
  let [out, size] = ['', 3];
  for (const c of text) {
    size += Buffer.byteLength(c);
    if (size > most) break;
    out += c;
  }
  return `${out.trimEnd()}…`;
}
