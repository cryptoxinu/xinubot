import { NONE_VALUE, factOf } from '../ledger.ts';
import type { Pending } from '../pass/apply.ts';
import { HIDDEN, isTombstoned } from '../tombstones.ts';
import type { Fact, NewFact, Reader } from '../types.ts';

/** Of a line `a` of the log: a question of a card that the owner has not answered, however the card ended. */
export const UNANSWERED = `a.op = 'asked' AND NOT EXISTS (
  SELECT 1 FROM memory_audit b WHERE b.op = 'answered' AND b.target = a.target)`;
/** The bot was let ask it once more in a talk. */
export const ASKED_IN_TALK = 'asked_in_talk';

type Asked = Extract<Pending, { do: 'care' | 'replace' }>;
type OfCare = Extract<Pending, { do: 'care' }>;
export interface Question {
  cardId: string;
  threadId: string;
  isOpen: boolean;
  askedAt: number;
  pending: Asked;
  /** What the owner said last: their sentence, which stands beside the rows, or what waits for the answer. */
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
      if (pending.do !== 'care' && pending.do !== 'replace') return [];
      const about = { cardId: String(x['target']), threadId: String(x['thread_id']) };
      const card = { ...about, isOpen: x['state'] === 'open', askedAt: Number(x['created_at']), pending };
      if (pending.do === 'care') {
        const [news] = standing(r, [pending.beside]);
        const over = overIn(pending);
        const rows = standing(r, over);
        // A new medicine can have no earlier row. Forgetting the last earlier row ends an existing dispute.
        if (news === undefined || (over.length > 0 && rows.length === 0)) return [];
        return [{ ...card, news, rows }];
      }
      const rows = standing(r, [pending.fact.instead ?? '']);
      const news = pending.fact.value === NONE_VALUE ? null : pending.fact;
      return rows.length === 0 || (news !== null && isTombstoned(r, news)) ? [] : [{ ...card, news, rows }];
    });
}
/** The rows that an answer to such a card may end. */
export const overIn = ({ options, refs }: OfCare): string[] =>
  refs ?? [
    ...new Set(
      Object.values(options)
        .flat()
        .flatMap((a) => a.over),
    ),
  ];
/** All questions about medicines, allergies and illnesses that the owner has not answered. */
export const careAsked = (
  r: Reader,
): { threadId: string; cardId: string; isOpen: boolean; pending: OfCare }[] =>
  r
    .prepare(
      `SELECT a.target, a.after, c.state, c.thread_id FROM memory_audit a LEFT JOIN cards c ON c.id = a.target
       WHERE ${UNANSWERED} AND a.after ->> '$.do' = 'care' ORDER BY a.rowid DESC`,
    )
    .all()
    .map((x) => ({
      ...{
        threadId: String(x['thread_id'] ?? ''),
        cardId: String(x['target']),
        isOpen: x['state'] === 'open',
      },
      pending: JSON.parse(String(x['after'])) as OfCare,
    }));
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
