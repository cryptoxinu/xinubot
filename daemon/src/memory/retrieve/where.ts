import type { Row, SqlValue } from '../../store/driver.ts';
import { isOldChat } from '../old-chats.ts';
import { isTied } from '../rivals.ts';
import { HIDDEN } from '../tombstones.ts';
import type { MemoryScope, RecallKind, SpaceContext } from '../types.ts';
import { isOffWay } from '../../ways/off.ts';

/** Who asks for what. Every search and every fetch has all of it in its own statement, before anything is ranked. */
export interface Reach {
  ctx: SpaceContext;
  onBehalfOf?: string;
  kinds?: readonly RecallKind[];
  /** Sources of documents that this run may not read, so nothing of them is found or counted. */
  withheld: readonly string[];
  /** For the block of a turn: no document, no promise that is done, and a sensitive fact only for its own predicate. */
  auto: boolean;
  /** Also what was said to an earlier assistant. */
  past?: true;
  /** Sensitive predicates that the message names. */
  named: readonly string[];
  /** The owner's own words name these, so what another bot was told of them is wanted here (rules 34 and 35). */
  need: readonly string[];
  asOf?: number;
  /** Times and, for days written in a value, a month: `*-05-*`. */
  within?: { from: number; to: number; month: string | null };
  /** Rounds: of these threads, from before this moment. */
  rounds: { threads: readonly string[]; before: number };
}

const list = (values: readonly string[] | undefined): string | null =>
  values === undefined ? null : JSON.stringify(values);
const IN = (name: string): string => `(SELECT value FROM json_each($${name}))`;

const KNOWS = `(f.known_to IS NULL OR EXISTS (SELECT 1 FROM json_each(f.known_to) WHERE value = $bot))
  AND ($other IS NULL OR f.known_to IS NULL OR EXISTS (SELECT 1 FROM json_each(f.known_to) WHERE value = $other))`;
/** Of a row that no bot holds any more, only the owner decides (rule 31). */
const WANTED = `f.sensitivity = 'sensitive' AND f.known_by <> 'owner' AND f.known_to <> '[]' AND f.predicate IN ${IN('need')}`;

/** Of a fact `f`. Only what the question asks for is written, so that an index can answer for tens of thousands. */
const factIs = (q: Reach): string =>
  [
    `f.scope IN ${IN('facts')}`,
    q.need.length === 0 ? KNOWS : `(${KNOWS} OR ${WANTED})`,
    q.asOf === undefined
      ? // What gave way to another is found too, and shown with that one.
        `(f.valid_to IS NULL OR (f.value <> '(none)' AND ${isTied('f')}))`
      : 'f.valid_from <= $asOf AND (f.valid_to IS NULL OR f.valid_to > $asOf)',
    ...(q.kinds === undefined ? [] : [`f.kind IN ${IN('kinds')}`]),
    ...(q.auto
      ? [
          `(f.open IS NOT 0 OR ${isTied('f')}) AND (f.sensitivity = 'normal' OR f.predicate IN ${IN('named')})`,
        ]
      : []),
    ...(q.within === undefined
      ? []
      : ['(f.valid_from BETWEEN $from AND $to OR f.value GLOB $month OR f.due GLOB $month)']),
    `f.id NOT IN (${HIDDEN}) AND NOT ${isOffWay('f')}`,
  ].join(' AND ');
/** Of a document its path is `<source>#<place in it>`. */
const SOURCE_OF_DOCUMENT = "substr(c.path, 1, instr(c.path, '#') - 1)";
/** Of a chunk `c`: a note, a line of the journal, a round of talk or a document. */
const chunkIs = (q: Reach): string =>
  [
    `c.scope IN (SELECT value FROM json_each($facts) UNION SELECT value FROM json_each($notes)
      UNION SELECT value FROM json_each($threads) UNION SELECT $here)`,
    `CASE c.kind WHEN 'note' THEN c.scope IN ${IN('notes')} WHEN 'journal' THEN c.scope IN ${IN('journals')}
      WHEN 'round' THEN c.scope IN ${IN('threads')} AND c.created_at < $before
      ${q.auto ? '' : `WHEN 'document' THEN c.scope IN ${IN('facts')} OR c.scope = $here`} ELSE 0 END`,
    ...(q.past === true ? [] : [`NOT ${isOldChat('c.path')}`]),
    ...(q.kinds === undefined ? [] : [`c.kind IN ${IN('kinds')}`]),
    ...(q.withheld.length === 0
      ? []
      : [`(c.kind <> 'document' OR ${SOURCE_OF_DOCUMENT} NOT IN ${IN('withheld')})`]),
    ...(q.within === undefined ? [] : ['c.created_at BETWEEN $from AND $to']),
    ...(q.asOf === undefined ? [] : ['c.created_at <= $asOf']),
    `c.id NOT IN (${HIDDEN}) AND c.path NOT IN (${HIDDEN})`,
  ].join(' AND ');

// A repeated phrase may occur in every imported conversation. Keep this search inside the same reach.
export function earlierMatch(q: Reach): string {
  return `SELECT recall_fts.rowid AS code FROM recall_fts JOIN chunks c ON c.n = recall_fts.rowid >> 1
    WHERE recall_fts MATCH $match AND recall_fts.rowid & 1 = 1 AND c.kind = 'document'
      AND ${isOldChat('c.path')} AND ${chunkIs(q)}
    ORDER BY bm25(recall_fts), recall_fts.rowid DESC LIMIT $limit`;
}

/** What is kept in places of its own. */
export const KEPT: readonly RecallKind[] = ['decision', 'promise', 'preference'];

/** The statements of one question. Each has the whole of what may be read in it. */
export function statements(q: Reach): {
  match: string;
  allowed: string;
  asked: string;
  facts: string;
  chunks: string;
} {
  const [fact, chunk] = [factIs(q), chunkIs(q)];
  return {
    /** The rows of the index that hold the words, the best first. */
    match: `SELECT recall_fts.rowid AS code FROM recall_fts WHERE recall_fts MATCH $match
      AND CASE recall_fts.rowid & 1
        WHEN 0 THEN EXISTS (SELECT 1 FROM facts f WHERE f.n = recall_fts.rowid >> 1 AND ${fact})
        ELSE EXISTS (SELECT 1 FROM chunks c WHERE c.n = recall_fts.rowid >> 1 AND ${chunk}) END
      ORDER BY bm25(recall_fts), recall_fts.rowid DESC LIMIT $limit`,
    /**
     * The same rows without words, for the vectors and to count in: one text for all, as so many rows of a result are
     * slow. Documents have no vectors and stand apart.
     */
    allowed: `SELECT group_concat(CASE WHEN what < 2 THEN code END) AS codes,
      group_concat(CASE what WHEN 1 THEN code END) AS kept, group_concat(CASE what WHEN 2 THEN code END) AS documents FROM (
      SELECT f.n * 2 AS code, f.kind <> 'fact' AS what FROM facts f WHERE ${fact}
      UNION ALL SELECT c.n * 2 + 1, iif(c.kind = 'document', 2, 0) FROM chunks c WHERE ${chunk})`,
    /** Facts of these subjects and predicates. */
    asked: `SELECT f.n * 2 AS code FROM json_each($subjects) s JOIN facts f ON f.subject = s.value COLLATE NOCASE
      WHERE substr(f.predicate, 1, instr(f.predicate || '/', '/') - 1) IN ${IN('predicates')} AND ${fact}
      ORDER BY f.valid_from DESC, f.n LIMIT $limit`,
    /** What a search shows of its rows. */
    facts: `SELECT f.*, f.n * 2 AS code, ${KNOWS} AS knows FROM json_each($codes) j JOIN facts f ON f.n = j.value >> 1
      WHERE j.value & 1 = 0 AND ${fact}`,
    chunks: `SELECT c.*, c.n * 2 + 1 AS code FROM json_each($codes) j JOIN chunks c ON c.n = j.value >> 1
      WHERE j.value & 1 = 1 AND ${chunk}`,
  };
}

const scopesFor = (scopes: readonly MemoryScope[], read: MemoryScope['reads'][number]): string[] =>
  scopes.filter((s) => s.reads.includes(read)).map((s) => s.scope);

/** The values of the conditions. Only those that a statement names may be given to it. */
export function valuesOf(
  q: Reach,
): (sql: string, more?: Record<string, SqlValue>) => Record<string, SqlValue> {
  // What is a bot's own is not for the bot that asked it, nor the other way round.
  const scopes = q.ctx.scopes().filter((s) => q.onBehalfOf === undefined || !s.scope.startsWith('bot:'));
  const all: Record<string, SqlValue> = {
    ...{ bot: q.ctx.bot, other: q.onBehalfOf ?? null, here: `thread:${q.ctx.threadId}` },
    ...{ facts: list(scopesFor(scopes, 'fact')), notes: list(scopesFor(scopes, 'note')) },
    ...{
      journals: list(scopesFor(scopes, 'journal')),
      threads: list(q.rounds.threads.map((t) => `thread:${t}`)),
    },
    ...{ before: q.rounds.before, kinds: list(q.kinds), auto: q.auto ? 1 : 0, named: list(q.named) },
    withheld: list(q.withheld),
    ...{ need: list(q.onBehalfOf === undefined ? q.need : []), asOf: q.asOf ?? null },
    ...{ from: q.within?.from ?? null, to: q.within?.to ?? null, month: q.within?.month ?? null },
  };
  return (sql, more = {}) => {
    const values = { ...all, ...more };
    return Object.fromEntries(Object.entries(values).filter(([k]) => new RegExp(`\\$${k}\\b`).test(sql)));
  };
}
export const codeOf = (r: Row): number => Number(r['code']);
