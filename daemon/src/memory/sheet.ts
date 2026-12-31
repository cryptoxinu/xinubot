import type { JsonObject } from '@xinu/proto';
import { takenIn } from '../bots/import/brought.ts';
import { ownerZone } from '../engine/zone.ts';
import type { Clock } from '../ports.ts';
import { dayIn } from './dates.ts';
import { knownLines } from './known-lines.ts';
import { isOldChat, oldChat, oldChatsOf, searchOldChats } from './old-chats.ts';
import { NONE_VALUE, factOf, inDoubt } from './ledger.ts';
import { duringPause } from './pauses.ts';
import { lineOf } from './rivals.ts';
import { spokenToOwner } from './predicates.ts';
import { Visible, numbersIn, questionOf, searches } from './retrieve/question.ts';
import { type Stems, isStop, wordsOf } from './retrieve/stems.ts';
import { HIDDEN, between, isShort } from './tombstones.ts';
import type { Fact, Reader } from './types.ts';

const PAGE = 50;
const ROUNDS = 20;

export interface SheetQuery {
  space: string;
  /** One bot, or all of the space. */
  bot: string | null;
  q?: string;
  before?: string;
  /** One conversation with an earlier assistant, from `before` on. */
  chat?: string;
}

/**
 * "What it knows about you", for the owner's own eyes: unlike what a bot is given, it holds what is over, what was
 * forgotten and can come back, and what no bot is shown, each with its mark.
 */
export function sheet(r: Reader, p: { stems: Stems; clock: Clock }, q: SheetQuery): JsonObject {
  if (q.chat !== undefined) return oldChat(r, { ref: q.chat, space: q.space, after: Number(q.before ?? -1) });
  const words = (q.q ?? '').trim();
  const today = dayIn(p.clock.now(), ownerZone(r));
  if (words === '') return page(r, q, today);
  const rows = r
    .prepare(
      `SELECT group_concat(code) AS codes FROM (
         SELECT n * 2 AS code FROM facts WHERE space = $space OR space IS NULL
         UNION ALL SELECT n * 2 + 1 FROM chunks WHERE space = $space AND kind = 'round')`,
    )
    .get({ space: q.space });
  const seen = new Visible(numbersIn(rows?.['codes']));
  const asked = searches(questionOf(r, p.stems, { text: words, space: q.space, today, seen }));
  const known = new Map<string, JsonObject>();
  const said = new Map<string, JsonObject>();
  for (const { match } of asked) {
    if (known.size < PAGE)
      for (const f of facts(r, q, { match, limit: PAGE }))
        if (!known.has(f.id)) known.set(f.id, item(r, f, today));
    if (said.size < ROUNDS) for (const [id, round] of rounds(r, q, match)) said.set(id, round);
  }
  const earlier = earlierWith(r, p.stems, { ...q, words, today });
  return {
    ...{ known: [...known.values()].slice(0, PAGE), said: [...said.values()].slice(0, ROUNDS) },
    ...(earlier.length === 0 ? {} : { earlier }),
  };
}

/** What was said to an earlier assistant is measured against its own kind: a word that is rare there finds it. */
function earlierWith(
  r: Reader,
  stems: Stems,
  q: SheetQuery & { words: string; today: string },
): JsonObject[] {
  if (oldChatsOf(r, q.space) === null) return [];
  const rows = r
    .prepare(
      `SELECT group_concat(n * 2 + 1) AS codes FROM chunks WHERE kind = 'document' AND space = ? AND ${isOldChat('path')}`,
    )
    .get([q.space]);
  const seen = new Visible(numbersIn(rows?.['codes']));
  const asked = searches(
    questionOf(r, stems, { text: q.words, space: q.space, today: q.today, seen }),
    false,
  );
  return searchOldChats(r, {
    ...{ space: q.space, matches: asked.map((s) => s.match) },
    words: wordsOf(q.words).filter((w) => !isStop(w)),
  });
}

function page(r: Reader, q: SheetQuery, today: string): JsonObject {
  const before = Number(q.before ?? Number.MAX_SAFE_INTEGER);
  const rows = facts(r, q, { before: Number.isSafeInteger(before) ? before : 0, limit: PAGE + 1 });
  const shown = rows.slice(0, PAGE);
  const lines =
    q.before === undefined ? knownLines(r, q).map((l): JsonObject => ({ ...l, undo: { ...l.undo } })) : [];
  const oldChats = q.before === undefined ? oldChatsOf(r, q.space) : null;
  const imports = q.before === undefined ? takenIn(r, q.space) : [];
  return {
    items: shown.map((f) => item(r, f, today)),
    ...(oldChats === null ? {} : { oldChats }),
    ...(imports.length === 0 ? {} : { imports }),
    ...(lines.length === 0 ? {} : { lines }),
    ...(rows.length > PAGE ? { next: String(shown.at(-1)?.n) } : {}),
  };
}

/** Rows of the owner, of the space, and of its bots and their chats, without those that only join two others. */
const OF_SPACE = `(f.scope = 'owner' OR f.scope = 'space:' || $space OR (f.scope GLOB 'bot:*' AND f.space = $space
    AND ($bot IS NULL OR f.scope = 'bot:' || $bot || '@' || $space))
  OR (f.scope GLOB 'thread:*' AND f.space = $space AND EXISTS (SELECT 1 FROM threads t
    WHERE 'thread:' || t.id = f.scope AND ($bot IS NULL OR t.bot = $bot))))
  AND NOT ${between('f')} AND NOT ${isShort('f')}
  AND ($bot IS NULL OR f.known_to IS NULL OR EXISTS (SELECT 1 FROM json_each(f.known_to) k WHERE k.value = $bot))`;

function facts(
  r: Reader,
  { space, bot }: SheetQuery,
  o: { limit: number } & ({ match: string } | { before: number }),
): Fact[] {
  const rows =
    'match' in o
      ? r
          .prepare(
            `SELECT f.* FROM recall_fts JOIN facts f ON f.n = recall_fts.rowid >> 1 WHERE recall_fts MATCH $match
               AND recall_fts.rowid & 1 = 0 AND ${OF_SPACE}
             ORDER BY f.valid_to IS NOT NULL, bm25(recall_fts), f.n DESC LIMIT $limit`,
          )
          .all({ space, bot, match: o.match, limit: o.limit })
      : r
          .prepare(
            `SELECT f.* FROM facts f WHERE f.n < $before AND ${OF_SPACE} ORDER BY f.n DESC LIMIT $limit`,
          )
          .all({ space, bot, before: o.before, limit: o.limit });
  return rows.map(factOf);
}

function item(r: Reader, f: Fact, today: string): JsonObject {
  const gone = r
    .prepare(
      `SELECT t.id FROM tombstones t, json_each(t.match, '$.refs') j WHERE t.mode = 'suppress' AND j.value = ? LIMIT 1`,
    )
    .get([f.id])?.['id'];
  const beside = besideIt(r, f);
  const thread = r.prepare('SELECT thread_id AS id FROM messages WHERE id = ?').get([f.source ?? ''])?.['id'];
  return {
    ...{
      ref: f.id,
      kind: f.kind,
      subject: f.subject,
      predicate: spokenToOwner(f.predicate),
      value:
        f.validTo === null && f.predicate.startsWith('medication/')
          ? duringPause(r, f.id, f.value, today)
          : f.value,
    },
    ...(f.reason === null ? {} : { reason: f.reason }),
    ...(f.due === null ? {} : { due: f.due }),
    ...(f.open === null ? {} : { open: f.open }),
    ...{ scope: f.scope, since: f.validFrom, origin: f.origin, source: f.source ?? f.id },
    ...{ knownTo: f.knownTo, knownBy: f.knownBy, sensitive: f.sensitive },
    unsure: f.unsure || inDoubt(r, [f.id]).has(f.id),
    ...(f.validTo === null ? {} : { closed: true, until: f.validTo }),
    ...(typeof gone === 'string' ? { forgotten: true, tombstoneId: gone } : {}),
    ...(f.vaultRef === null ? {} : { vaultRef: f.vaultRef }),
    ...(typeof thread === 'string' ? { threadId: thread } : {}),
    ...(beside.length === 0 ? {} : { unsettledWith: beside }),
  };
}
/** The rows in force that say something else of the same thing: nobody has said which of them holds. */
const besideIt = (r: Reader, f: Fact): JsonObject[] =>
  f.validTo !== null
    ? []
    : r
        .prepare(
          `SELECT f.id, f.value FROM json_each(?) j JOIN facts f ON f.id = j.value WHERE f.valid_to IS NULL
             AND f.open IS NOT 0 AND f.value <> '${NONE_VALUE}' AND f.id <> ? AND f.id NOT IN (${HIDDEN}) ORDER BY f.n DESC`,
        )
        .all([JSON.stringify(lineOf(r, f.id)), f.id])
        .map((x) => ({ ref: String(x['id']), value: String(x['value']) }));

const rounds = (r: Reader, { space, bot }: SheetQuery, match: string): [string, JsonObject][] =>
  r
    .prepare(
      `SELECT c.path, c.text, c.created_at, t.id AS thread, t.bot, t.title FROM recall_fts
         JOIN chunks c ON c.n = recall_fts.rowid >> 1 JOIN threads t ON 'thread:' || t.id = c.scope
       WHERE recall_fts MATCH $match AND recall_fts.rowid & 1 = 1 AND c.kind = 'round' AND c.space = $space
         AND ($bot IS NULL OR t.bot = $bot) AND c.path NOT IN (${HIDDEN}) AND c.id NOT IN (${HIDDEN})
       ORDER BY bm25(recall_fts), c.n DESC LIMIT $limit`,
    )
    .all({ match, space, bot, limit: ROUNDS })
    .map((c) => [
      String(c['path']),
      {
        ...{ ref: String(c['path']), threadId: String(c['thread']), bot: String(c['bot']) },
        ...{ title: String(c['title']), text: String(c['text']), at: Number(c['created_at']) },
      },
    ]);
