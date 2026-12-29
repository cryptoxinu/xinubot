import type { Labels, MessageBlock } from '@xinu/proto';
import { ownerZone } from '../../engine/zone.ts';
import { unionLabels } from '../../store/tx.ts';
import { dayIn } from '../dates.ts';
import { NONE_VALUE, factOf, inDoubt } from '../ledger.ts';
import { placeIn } from '../pass/evidence.ts';
import { ownWords, sentencesOf } from '../pass/own-words.ts';
import { duringPause } from '../pauses.ts';
import { spoken } from '../predicates.ts';
import { type Tie, lineOf, tiesOf } from '../rivals.ts';
import { masked } from '../secrets.ts';
import { HIDDEN, holds as isIn, plain } from '../tombstones.ts';
import type { Fact, NewFact, Reader, RecallItem, RecallQuery, Side } from '../types.ts';
import { itemOf, labelled } from './block.ts';
import { type Question, rowsOf, unanswered, wasAskedInTalk } from './unsettled.ts';

type Asking = Pick<RecallQuery, 'ctx' | 'onBehalfOf' | 'ownWords' | 'asOf'> &
  Partial<Pick<RecallQuery, 'text'>>;
/** Rows that speak of one thing, with what each of them took the place of, and the open questions about them. */
interface Group {
  ids: ReadonlySet<string>;
  ties: Tie[];
  questions: Question[];
  /** Those that hold again only because what had ended them was forgotten. */
  doubted: ReadonlySet<string>;
}
type Where = Pick<RecallQuery['ctx'], 'bot' | 'space'>;
/** One thing that was said, with the moment. What waits for an answer is no row yet. */
interface Saying {
  f: Fact | NewFact;
  ref: string;
  said: number;
}
const MOST_SIDES = 6;
const MOST_EARLIER = 2;

/** All rows of which an item tells. */
export const refsOf = (i: RecallItem): string[] => [
  ...new Set(
    [i.ref, ...[...(i.unsettled?.sides ?? []), ...(i.earlier ?? [])].map((s) => s.ref)].filter(
      (ref) => ref !== '',
    ),
  ),
];

/**
 * Makes one item of all rows that speak of the same thing and may not all hold, in the place of the first: the newest,
 * with every other beside it. So no order and no lack of room can tell one of them alone, and nothing becomes certain
 * because nobody answered. Of a side that this bot may not know it says only that there is a doubt.
 */
export function together(r: Reader, q: Asking, items: readonly RecallItem[], now: number): RecallItem[] {
  const shown = items.filter((i) => i.subject !== undefined && i.heldBy === undefined);
  const groups = groupsOf(
    r,
    shown.map((i) => i.ref),
    q.asOf === undefined,
  );
  const done = new Set<Group>();
  const joined = items.flatMap((i): RecallItem[] => {
    const group = shown.includes(i) ? groups.find((g) => g.ids.has(i.ref)) : undefined;
    if (group === undefined) return [i];
    if (done.has(group)) return [];
    done.add(group);
    return asOne(r, q, group, { hits: shown.filter((x) => group.ids.has(x.ref)), first: i, now });
  });
  if (
    !joined.some(
      (i) =>
        i.predicate?.startsWith('medication/') ||
        i.unsettled?.sides.some((s) => s.predicate?.startsWith('medication/')),
    )
  )
    return joined;
  const at = q.asOf ?? now;
  const today = dayIn(at, ownerZone(r));
  return joined.map((item) => {
    if (item.heldBy !== undefined) return item;
    const shown = (side: Pick<Side, 'ref' | 'value' | 'predicate'>) =>
      (side.predicate ?? item.predicate)?.startsWith('medication/') === true
        ? duringPause(r, side.ref, side.value, today, at)
        : side.value;
    const doubt = item.unsettled;
    return {
      ...item,
      value: shown(item),
      ...(doubt === undefined
        ? {}
        : { unsettled: { ...doubt, sides: doubt.sides.map((s) => ({ ...s, value: shown(s) })) } }),
    };
  });
}

function groupsOf(r: Reader, refs: readonly string[], isNow: boolean): Group[] {
  const lines = [...new Set(refs)].map((id) => lineOf(r, id));
  const questions = isNow ? unanswered(r, [...new Set(lines.flat())]) : [];
  const asked = questions.map((x) => rowsOf(x).flatMap((f) => lineOf(r, f.id)));
  let sets: Set<string>[] = [];
  for (const line of [...lines, ...asked]) {
    const isOne = (s: Set<string>): boolean => line.some((id) => s.has(id));
    const one = new Set([...sets.filter(isOne).flatMap((s) => [...s]), ...line]);
    sets = [...sets.filter((s) => !isOne(s)), one];
  }
  return sets
    .map((ids) => ({
      ...{ ids, ties: tiesOf(r, [...ids]) },
      questions: questions.filter((x) => rowsOf(x).some((f) => ids.has(f.id))),
      doubted: inDoubt(r, [...ids]),
    }))
    .filter((g) => g.ties.length + g.questions.length + g.doubted.size > 0);
}

function asOne(
  r: Reader,
  q: Asking,
  g: Group,
  { hits, first, now }: { hits: readonly RecallItem[]; first: RecallItem; now: number },
): RecallItem[] {
  const { asOf } = q;
  const today = dayIn(asOf ?? now, ownerZone(r));
  const holds = (f: Fact): boolean =>
    asOf === undefined
      ? f.validTo === null && f.open !== false
      : f.validFrom <= asOf && (f.validTo === null || f.validTo > asOf);
  const scopes = q.ctx.scopes().filter((s) => s.reads.includes('fact'));
  const isSensitive = hits.some((i) => i.sensitivity === 'sensitive');
  /** What stands in this block anyway, as the owner asked this very bot for it (rule 34), or what it was told. */
  const knows = ({ f, ref }: Saying): boolean =>
    hits.some((i) => i.ref === ref) ||
    ((!f.sensitive || isSensitive) &&
      scopes.some(
        (s) => s.scope === f.scope && (q.onBehalfOf === undefined || !s.scope.startsWith('bot:')),
      ) &&
      [q.ctx.bot, q.onBehalfOf].every((b) => b === undefined || f.knownTo === null || f.knownTo.includes(b)));

  const rows = r
    .prepare(
      `SELECT f.*, m.created_at AS said FROM json_each(?) j JOIN facts f ON f.id = j.value
         LEFT JOIN messages m ON m.id = f.source_msg WHERE f.value <> '${NONE_VALUE}' AND f.id NOT IN (${HIDDEN})`,
    )
    .all([JSON.stringify([...g.ids])])
    .map((x) => ({ f: factOf(x), ref: String(x['id']), said: Number(x['said'] ?? x['created_at']) }));
  const waits = g.questions.flatMap(({ news }): Saying[] =>
    news === null || 'id' in news ? [] : [{ f: news, ref: '', said: news.saidAt ?? news.validFrom }],
  );
  const newest = (a: Saying, b: Saying): number => b.said - a.said || (a.ref < b.ref ? 1 : -1);
  const all = [...rows.filter((x) => holds(x.f)), ...waits].sort(newest).filter(isFirst);
  // What was over is told with what holds now, and not when that was forgotten.
  if (all.length === 0) return asOf === undefined && first.validTo !== undefined ? [] : [first];
  const mine = all.filter(knows);
  const fromOf = (ref: string): string | undefined =>
    g.ties.find((t) => t.newer === ref && t.from !== null && t.from > today)?.from ?? undefined;
  const isRow = (x: Saying): x is Saying & { f: Fact } => 'id' in x.f;
  // What holds only from a day to come is told, and is not the fact of today.
  const known = mine.filter(isRow);
  const told = known.find((x) => fromOf(x.ref) === undefined) ?? known[0];
  const item: RecallItem =
    told === undefined
      ? first
      : (hits.find((i) => i.ref === told.ref) ?? { ...itemOf(told.f), score: first.score });
  const words = plain(q.text ?? '');
  // What was asked for by its name, or found, is never one of those that are only counted.
  const isAskedFor = (x: Saying): boolean => x.ref === first.ref || isIn(words, plain(x.f.value));
  // Also when the search found just this one.
  const past = rows
    .filter((x) => asOf === undefined && !holds(x.f) && knows(x))
    .filter((x) => x.ref !== item.ref && g.ties.some((t) => t.older === x.ref || t.newer === x.ref))
    .sort(newest)
    .filter((x, n, of) => isFirst(x, n, of) && !mine.some((y) => says(y) === says(x)));
  const earlier = someOf(past, MOST_EARLIER, isAskedFor);
  const sides = someOf(mine, MOST_SIDES, (x) => x.ref === item.ref || isAskedFor(x));
  const sideOf = (x: Saying): Side => {
    const [words, from] = [heard(r, q, x.f), fromOf(x.ref)];
    const isOther = spoken(x.f.predicate) !== spoken(item.predicate ?? '');
    return {
      ...{ ref: x.ref, value: x.f.value, said: x.said },
      ...(isOther ? { predicate: x.f.predicate } : {}),
      ...(words === undefined ? {} : { words }),
      ...(from === undefined ? {} : { from }),
      ...(isRow(x) && x.f.validTo !== null && !holds(x.f) ? { until: x.f.validTo } : {}),
    };
  };
  const [last] = g.questions;
  const mayAsk =
    last !== undefined && !last.isOpen && q.ownWords !== undefined && !wasAskedInTalk(r, last.cardId);
  const others = [...mine, ...earlier];
  const one: RecallItem = {
    ...item,
    score: first.score,
    labels: others
      .map(({ f }): Labels => labelled(f.labels, f.space, f.sensitive))
      .reduce(unionLabels, item.labels),
    sensitivity: others.some((x) => x.f.sensitive) ? 'sensitive' : item.sensitivity,
    ...(last !== undefined || all.length > 1 || told === undefined || g.doubted.has(told.ref)
      ? {
          unsettled: {
            ...(last === undefined
              ? {}
              : {
                  cardId: last.cardId,
                  asks: last.isOpen ? ('card' as const) : mayAsk ? ('talk' as const) : ('no' as const),
                }),
            sides: sides.map(sideOf),
            ...(mine.length > sides.length ? { more: mine.length - sides.length } : {}),
          },
        }
      : {}),
    ...(earlier.length === 0 ? {} : { earlier: earlier.map(sideOf) }),
  };
  return [one];
}
/** As many as there is room for, in their order: each that `must` be there, and then the first ones. */
function someOf(all: readonly Saying[], most: number, must: (x: Saying) => boolean): Saying[] {
  const own = all.filter(must);
  const rest = all.filter((x) => !own.includes(x)).slice(0, Math.max(0, most - own.length));
  return all.filter((x) => own.includes(x) || rest.includes(x));
}
const says = ({ f }: Saying): string => JSON.stringify([spoken(f.predicate).split(' ')[0], plain(f.value)]);
const isFirst = (x: Saying, n: number, all: readonly Saying[]): boolean =>
  all.findIndex((y) => says(y) === says(x)) === n;

/**
 * The sentence in which the owner said it: only what they said to this very bot in this space, and nothing of a message
 * of which something was forgotten or, for a plain fact, something sensitive is known.
 */
export function heard(
  r: Reader,
  q: { ctx: Where; onBehalfOf?: string },
  f: Fact | NewFact,
): string | undefined {
  if (q.onBehalfOf !== undefined || f.source === null) return undefined;
  const m = r
    .prepare(
      `SELECT m.blocks FROM messages m JOIN threads t ON t.id = m.thread_id
       WHERE m.id = ? AND m.role = 'owner' AND t.bot = ? AND t.space = ? AND t.private_to IS NULL
         AND m.id NOT IN (${HIDDEN}) AND NOT EXISTS (SELECT 1 FROM facts f WHERE f.source_msg = m.id
           AND (f.id IN (${HIDDEN}) OR (? = 0 AND f.sensitivity = 'sensitive')))`,
    )
    .get([f.source, q.ctx.bot, q.ctx.space, f.sensitive ? 1 : 0]);
  if (m === undefined) return undefined;
  const words = ownWords(JSON.parse(String(m['blocks'])) as MessageBlock[]);
  const [place, all] = [placeIn(words, f.value), sentencesOf(words)];
  const sentence =
    place === null
      ? all.length === 1
        ? all[0]
        : undefined
      : all.find((s) => s.start < place.end && place.start < s.end);
  if (sentence === undefined || plain(sentence.text) === plain(f.value)) return undefined;
  return masked(sentence.text);
}
