import { NONE_VALUE, factOf } from '../ledger.ts';
import type { Pending } from '../pass/apply.ts';
import { HIDDEN, isTombstoned } from '../tombstones.ts';
import type { Fact, NewFact, Reader } from '../types.ts';

/** Of a line `a` of the log: a question of a card that the owner has not answered, however the card ended. */
export const UNANSWERED = `a.op = 'asked' AND NOT EXISTS (
  SELECT 1 FROM memory_audit b WHERE b.op = 'answered' AND b.target = a.target)`;
/** The bot was let ask it once more in a talk. */
export const ASKED_IN_TALK = 'asked_in_talk';

type Asked = Extract<Pending, { do: 'amend' | 'replace' | 'over' }>;
export interface Question {
  cardId: string;
  threadId: string;
  isOpen: boolean;
  askedAt: number;
  pending: Asked;
  /** What the owner said last: a row that stands beside the others, or what waits for the answer. Null: only an end. */
  news: Fact | NewFact | null;
  /** The rows in force that it may change or end. */
  rows: Fact[];
}

/** The questions about these rows that still matter, the newest first: both sides stand as long as nobody has decided. */
export function unanswered(r: Reader, refs: readonly string[]): Question[] {
  if (refs.length === 0) return [];
  return r
    .prepare(
      `SELECT a.target, a.after, a.created_at, c.state, c.thread_id FROM memory_audit a
         LEFT JOIN cards c ON c.id = a.target WHERE ${UNANSWERED} AND EXISTS (
           SELECT 1 FROM json_tree(a.after) j WHERE j.atom IN (SELECT value FROM json_each(?)))
       ORDER BY a.rowid DESC LIMIT 50`,
    )
    .all([JSON.stringify(refs)])
    .flatMap((x): Question[] => {
      const pending = JSON.parse(String(x['after'])) as Pending;
      if (pending.do !== 'amend' && pending.do !== 'replace' && pending.do !== 'over') return [];
      const named =
        pending.do === 'replace' ? [pending.fact.instead ?? ''] : Object.values(pending.options).flat();
      const rows = standing(r, named);
      const waits = pending.do === 'over' || pending.fact.value === NONE_VALUE ? null : pending.fact;
      const beside = pending.do === 'amend' ? pending.beside : undefined;
      const [news = null] = beside === undefined ? [waits] : standing(r, [beside]);
      const isMoot = beside === undefined ? waits !== null && isTombstoned(r, waits) : news === null;
      if (rows.length === 0 || isMoot) return [];
      const about = { cardId: String(x['target']), threadId: String(x['thread_id']) };
      return [
        { ...about, isOpen: x['state'] === 'open', askedAt: Number(x['created_at']), pending, news, rows },
      ];
    });
}
export const standing = (r: Reader, ids: readonly string[]): Fact[] =>
  r
    .prepare(
      `SELECT f.* FROM facts f WHERE f.id IN (SELECT value FROM json_each(?)) AND f.valid_to IS NULL
         AND f.id NOT IN (${HIDDEN}) ORDER BY f.n`,
    )
    .all([JSON.stringify(ids)])
    .map(factOf);

/** The rows that a question is about, with the one that the owner said last. */
export const rowsOf = ({ rows, news }: Question): Fact[] => [
  ...rows,
  ...(news !== null && 'id' in news ? [news] : []),
];
export const wasAskedInTalk = (r: Reader, cardId: string): boolean =>
  r.prepare('SELECT 1 AS n FROM memory_audit WHERE op = ? AND target = ?').get([ASKED_IN_TALK, cardId]) !==
  undefined;
