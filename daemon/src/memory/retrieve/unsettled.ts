import type { Labels } from '@xinu/proto';
import { unionLabels } from '../../store/tx.ts';
import { NONE_VALUE, factOf } from '../ledger.ts';
import type { Pending } from '../pass/apply.ts';
import { HIDDEN, isTombstoned } from '../tombstones.ts';
import type { Fact, NewFact, Reader, RecallItem, RecallQuery } from '../types.ts';
import { labelled } from './block.ts';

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
const standing = (r: Reader, ids: readonly string[]): Fact[] =>
  r
    .prepare(
      `SELECT f.* FROM facts f WHERE f.id IN (SELECT value FROM json_each(?)) AND f.valid_to IS NULL
         AND f.id NOT IN (${HIDDEN}) ORDER BY f.n`,
    )
    .all([JSON.stringify(ids)])
    .map(factOf);

const isRow = (f: Fact | NewFact): f is Fact => 'id' in f;
const MOST_SIDES = 4;

/**
 * Says of each row in a block that the owner was asked about whether it is settled, and what each side says. Nothing
 * becomes certain because nobody answered. Of a side that this bot may not know it says only that there is a doubt.
 */
export function marked(
  r: Reader,
  q: Pick<RecallQuery, 'ctx' | 'onBehalfOf' | 'ownWords'>,
  items: readonly RecallItem[],
): RecallItem[] {
  const shown = items.filter(
    (i) => i.subject !== undefined && i.heldBy === undefined && i.validTo === undefined,
  );
  const questions = unanswered(
    r,
    shown.map((i) => i.ref),
  );
  if (questions.length === 0) return [...items];
  const scopes = q.ctx.scopes().filter((s) => s.reads.includes('fact'));
  /** What stands in this block anyway, as the owner asked this very bot for it (rule 34), or what it was told. */
  const knows = (f: Fact | NewFact): boolean =>
    (isRow(f) && shown.some((i) => i.ref === f.id)) ||
    (scopes.some((s) => s.scope === f.scope && (q.onBehalfOf === undefined || !s.scope.startsWith('bot:'))) &&
      [q.ctx.bot, q.onBehalfOf].every((b) => b === undefined || f.knownTo === null || f.knownTo.includes(b)));
  return items.map((i) => {
    if (!shown.includes(i)) return i;
    const mine = questions.filter(
      ({ news, rows }) =>
        rows.some((f) => f.id === i.ref) || (news !== null && isRow(news) && news.id === i.ref),
    );
    const [last] = mine;
    if (last === undefined) return i;
    const all = mine.flatMap(({ news, rows }) => {
      const own = rows.filter((f) => f.id === i.ref);
      return [...(news === null ? [] : [news]), ...(own.length > 0 ? own : rows)];
    });
    const sides = [...new Map(all.map((f) => [isRow(f) ? f.id : f.value, f])).values()]
      .filter((f) => knows(f) && (!f.sensitive || i.sensitivity === 'sensitive'))
      .sort((a, b) => b.validFrom - a.validFrom)
      .slice(0, MOST_SIDES);
    const mayAsk = !last.isOpen && q.ownWords !== undefined && !wasAskedInTalk(r, last.cardId);
    return {
      ...i,
      labels: sides
        .map((f): Labels => labelled(f.labels, f.space, f.sensitive))
        .reduce(unionLabels, i.labels),
      unsettled: {
        ...{ cardId: last.cardId, asks: last.isOpen ? 'card' : mayAsk ? 'talk' : 'no' },
        sides: sides.map((f) => ({ value: f.value, since: f.validFrom })),
      },
    };
  });
}
const wasAskedInTalk = (r: Reader, cardId: string): boolean =>
  r.prepare('SELECT 1 AS n FROM memory_audit WHERE op = ? AND target = ?').get([ASKED_IN_TALK, cardId]) !==
  undefined;
