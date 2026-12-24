import type { Row, SqlValue } from '../../store/driver.ts';
import { HIDDEN } from '../tombstones.ts';
import type { MemoryScope, RecallKind, SpaceContext } from '../types.ts';

/** Who asks for what. Every search and every fetch has all of it in its own statement, before anything is ranked. */
export interface Reach {
  ctx: SpaceContext;
  onBehalfOf?: string;
  kinds?: readonly RecallKind[];
  /** For the block of a turn: no document, no promise that is done, and a sensitive fact only for its own predicate. */
  auto: boolean;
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
const WANTED = `f.sensitivity = 'sensitive' AND f.known_by <> 'owner' AND f.predicate IN ${IN('need')}`;

/** Of a fact `f`. */
const FACT = `f.scope IN ${IN('facts')} AND (${KNOWS} OR ${WANTED})
  AND (CASE WHEN $asOf IS NULL THEN f.valid_to IS NULL
    ELSE f.valid_from <= $asOf AND (f.valid_to IS NULL OR f.valid_to > $asOf) END)
  AND ($kinds IS NULL OR f.kind IN ${IN('kinds')})
  AND ($auto = 0 OR (f.open IS NOT 0 AND (f.sensitivity = 'normal' OR f.predicate IN ${IN('named')})))
  AND ($from IS NULL OR f.valid_from BETWEEN $from AND $to OR f.value GLOB $month OR f.due GLOB $month)
  AND f.id NOT IN (${HIDDEN})`;
/** Of a chunk `c`: a note, a line of the journal, a round of talk or a document. */
const CHUNK = `(CASE c.kind WHEN 'note' THEN c.scope IN ${IN('notes')} WHEN 'journal' THEN c.scope IN ${IN('journals')}
    WHEN 'round' THEN c.scope IN ${IN('threads')} AND c.created_at < $before
    WHEN 'document' THEN $auto = 0 AND c.scope IN ${IN('facts')} ELSE 0 END)
  AND ($kinds IS NULL OR c.kind IN ${IN('kinds')})
  AND ($from IS NULL OR c.created_at BETWEEN $from AND $to)
  AND c.id NOT IN (${HIDDEN}) AND (c.kind <> 'round' OR c.path NOT IN (${HIDDEN}))`;

/** The rows of the index that hold the words and may be read, the best first. */
export const MATCH = `SELECT recall_fts.rowid AS code FROM recall_fts WHERE recall_fts MATCH $match
  AND CASE recall_fts.rowid & 1
    WHEN 0 THEN EXISTS (SELECT 1 FROM facts f WHERE f.n = recall_fts.rowid >> 1 AND ${FACT})
    ELSE EXISTS (SELECT 1 FROM chunks c WHERE c.n = recall_fts.rowid >> 1 AND ${CHUNK}) END
  ORDER BY bm25(recall_fts), recall_fts.rowid DESC LIMIT $limit`;
/** The same rows without words, for the vectors. One text for all of them, as so many rows of a result are slow. */
export const ALLOWED = `SELECT group_concat(code) AS codes FROM (
  SELECT f.n * 2 AS code FROM facts f WHERE ${FACT} UNION ALL SELECT c.n * 2 + 1 FROM chunks c WHERE ${CHUNK} AND c.kind <> 'document')`;
/** Facts of these subjects and predicates. */
export const ASKED = `SELECT f.n * 2 AS code FROM json_each($subjects) s JOIN facts f ON f.subject = s.value COLLATE NOCASE
  WHERE substr(f.predicate, 1, instr(f.predicate || '/', '/') - 1) IN ${IN('predicates')} AND ${FACT}
  ORDER BY f.valid_from DESC, f.n LIMIT $limit`;
/** What a search shows of its rows. */
export const FACTS = `SELECT f.*, f.n * 2 AS code, ${KNOWS} AS knows FROM facts f
  WHERE f.n IN (SELECT value >> 1 FROM json_each($codes) WHERE value & 1 = 0) AND ${FACT}`;
export const CHUNKS = `SELECT c.*, c.n * 2 + 1 AS code FROM chunks c
  WHERE c.n IN (SELECT value >> 1 FROM json_each($codes) WHERE value & 1 = 1) AND ${CHUNK}`;

const scopesFor = (scopes: readonly MemoryScope[], read: MemoryScope['reads'][number]): string[] =>
  scopes.filter((s) => s.reads.includes(read)).map((s) => s.scope);

/** The values of the conditions. Only those that a statement names may be given to it. */
export function valuesOf(
  q: Reach,
): (sql: string, more?: Record<string, SqlValue>) => Record<string, SqlValue> {
  // What is a bot's own is not for the bot that asked it, nor the other way round.
  const scopes = q.ctx.scopes().filter((s) => q.onBehalfOf === undefined || !s.scope.startsWith('bot:'));
  const all: Record<string, SqlValue> = {
    ...{ bot: q.ctx.bot, other: q.onBehalfOf ?? null },
    ...{ facts: list(scopesFor(scopes, 'fact')), notes: list(scopesFor(scopes, 'note')) },
    ...{
      journals: list(scopesFor(scopes, 'journal')),
      threads: list(q.rounds.threads.map((t) => `thread:${t}`)),
    },
    ...{ before: q.rounds.before, kinds: list(q.kinds), auto: q.auto ? 1 : 0, named: list(q.named) },
    ...{ need: list(q.onBehalfOf === undefined ? q.need : []), asOf: q.asOf ?? null },
    ...{ from: q.within?.from ?? null, to: q.within?.to ?? null, month: q.within?.month ?? null },
  };
  return (sql, more = {}) => {
    const values = { ...all, ...more };
    return Object.fromEntries(Object.entries(values).filter(([k]) => new RegExp(`\\$${k}\\b`).test(sql)));
  };
}
export const codeOf = (r: Row): number => Number(r['code']);
