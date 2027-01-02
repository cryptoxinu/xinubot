import { type Mended, mended } from '../ends/checks.ts';
import { IS_PRICE } from '../ends/rows.ts';
import { shownValue, type InputValue } from '../inputs/resolve.ts';
import { type SourceRow, WHY_NOT } from '../plan-types.ts';
import { checksOf } from '../rules/held.ts';
import type { TaskJson, TaskRule } from '../schema/types.ts';
import { amountsIn } from '../teach/checks.ts';
import {
  type Money,
  type PointsUnit,
  type Worth,
  less,
  minor,
  plus,
  shownMoney,
  shownPoints,
  worthOfPoints,
} from './money.ts';
import { type Offer, asRow, hasOpenCash, priceOf, unitOf } from './offer.ts';
import { type Rates, inCurrency } from './rates.ts';

export interface Row {
  offer: Offer;
  /** Its price in the currency in which the rows are ordered, worked out by code: "about 241 EUR". */
  about?: Money;
  /** What its points are worth by the owner's own word, and the money beside them with it. */
  worth?: { each: Worth; whole: Money };
}
export interface Group {
  title: string;
  /** In the order in which they count. */
  rows: Row[];
  /** The first of them, when code can say that it is the best one. */
  pick?: string;
}
export interface Comparison {
  task: Pick<TaskJson, 'title' | 'sources' | 'rules' | 'result'>;
  inputs: readonly InputValue[];
  groups: Group[];
  /** Every source that is in no row, in the owner's words, with why. */
  notChecked: { source: string; label: string; reason: string }[];
  /** What code left out or put in order by which rule. */
  said: Mended['said'];
  /** Of the day of the rates, where a figure was worked out with them. */
  rateOf?: { bank: string; day: string };
  /** Rows in two currencies that nothing holds against each other. */
  isSplit: boolean;
  /** Points that stand beside money, for the owner has not said what they are worth. */
  unvalued?: { source: string; unit: PointsUnit };
}
export interface ToCompare {
  task: Comparison['task'];
  inputs: readonly InputValue[];
  offers: readonly Offer[];
  sources: readonly SourceRow[];
  rates: Rates | null;
  /** What the owner said that these points of a source are worth. */
  worthOf: (source: string, unit: PointsUnit) => Worth | null;
}

const labelOf = (task: Comparison['task'], id: string): string =>
  task.sources.find((s) => s.id === id)?.label ?? id;
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const isSureOf = ({ offer: o, worth }: Row): boolean => o.total?.taxes === 'in' || worth !== undefined;

/** The currency that the owner named in a rule, else that of most rows. */
export function currencyOf(task: Comparison['task'], offers: readonly Offer[]): string | null {
  const said = task.rules.flatMap((rule) =>
    checksOf(rule, task.sources).flatMap((c) =>
      c.kind === 'limit' || c.kind === 'leave_out' ? amountsIn(c.value).flatMap((a) => a.currency ?? []) : [],
    ),
  );
  const seen = offers.flatMap((o) => o.total?.currency ?? o.cash?.currency ?? []);
  const most = [...Map.groupBy(seen, (c) => c)].toSorted(([, a], [, b]) => b.length - a.length)[0]?.[0];
  return said[0] ?? most ?? null;
}
export const currenciesOf = (offers: readonly Offer[]): string[] => [
  ...new Set(offers.flatMap((o) => o.total?.currency ?? [])),
];

/** What a row is ranked by. Null: nobody can tell. */
function figureOf({ offer, about, worth }: Row): Money | null {
  return about ?? worth?.whole ?? (offer.points === undefined ? (offer.total ?? null) : null);
}
/** A row with taxes in it before one without, one with a figure before one that only shows the page's text (rules 69, 70). */
const rankOf = (row: Row): number => (figureOf(row) === null ? 2 : isSureOf(row) ? 0 : 1);

/** What the owner wants the rows to be ordered by. */
const ordersIn = ({ rules, sources }: Comparison['task']): { field: string; dir: 'asc' | 'desc' }[] =>
  rules.flatMap((rule) => checksOf(rule, sources).flatMap((c) => (c.kind === 'order' ? c.by : [])));

/** Rows of one kind that can be held against each other, in their order. */
function ordered(task: Comparison['task'], rows: readonly Row[]): Row[] {
  if (ordersIn(task).length > 0) {
    // The figures in one currency order the rows, and nothing else is made of them.
    const by = rows.map(({ offer, about, worth }) => {
      const row = asRow(offer);
      const figure = about ?? worth?.whole;
      return figure === undefined
        ? row
        : { ...row, total: { ...figure, taxes: offer.total?.taxes ?? ('in' as const) } };
    });
    const ids = mended(task, { rows: by, fields: [] }).result.rows.map((r) => r.id);
    const at = (row: Row): number => (ids.includes(row.offer.id) ? ids.indexOf(row.offer.id) : ids.length);
    return rows.toSorted((x, y) => rankOf(x) - rankOf(y) || at(x) - at(y));
  }
  return rows.toSorted((x, y) => {
    const ranks = rankOf(x) - rankOf(y);
    const [a, b] = [figureOf(x), figureOf(y)];
    if (ranks !== 0 || a === null || b === null || a.currency !== b.currency) return ranks;
    const d = minor(a.amount) - minor(b.amount);
    return d < 0n ? -1 : d > 0n ? 1 : 0;
  });
}

/** "Always skip basic economy": the whole rule is that one thing goes, with nothing after it that could bound it. */
const SKIPS =
  /^(?:please |always |from now on,? )*(?:skip|leave out|exclude|no|never show(?: me)?) (?:any |all )?(.+?)(?: from now on| any ?more| please)?[.!]*$/iu;
const sameText = (a: string, b: string): boolean =>
  a.trim().toLowerCase().replace(/\s+/gu, ' ') === b.trim().toLowerCase().replace(/\s+/gu, ' ');
/**
 * A rule that was said in one sentence has no check of its own, for at that time nobody knew what a row would hold. Now it
 * is known: where what goes is, word for word, all that a cell says, the rows with that cell are the ones that are meant.
 */
function heldBy(rule: TaskRule, offers: readonly Offer[]): TaskRule[] {
  const [, thing] = (rule.check === undefined ? SKIPS.exec(rule.words.trim()) : null) ?? [];
  if (thing === undefined) return [rule];
  const fields = offers.flatMap((o) =>
    Object.entries(o.fields).flatMap(([name, value]) => (sameText(value, thing) ? [name] : [])),
  );
  const checked = [...new Set(fields)].map((field) => ({
    ...rule,
    check: { kind: 'leave_out' as const, field, op: 'eq' as const, value: thing },
  }));
  return checked.length === 0 ? [rule] : checked;
}

/** One comparison of what a run has read, by code alone (R-380). */
export function comparisonOf({
  task: taught,
  inputs,
  offers,
  sources,
  rates,
  worthOf,
}: ToCompare): Comparison {
  const task = { ...taught, rules: taught.rules.flatMap((rule) => heldBy(rule, offers)) };
  const actual = mended(task, { rows: offers.map(asRow), fields: [...(task.result.fields ?? [])] });
  const kept = new Set(actual.result.rows.map((r) => r.id));
  const left = offers.filter((o) => kept.has(o.id));
  const into = currencyOf(task, left);
  const isMixed = currenciesOf(left).length > 1;
  let usedRates = false;
  const rowOf = (offer: Offer): Row => {
    if (hasOpenCash(offer)) return { offer };
    const each = offer.points === undefined ? null : worthOf(offer.source, unitOf(offer));
    if (offer.points !== undefined && each !== null) {
      const ofPoints = worthOfPoints(offer.points, each);
      const whole = offer.cash === undefined ? ofPoints : plus(ofPoints, offer.cash);
      return whole === null ? { offer } : { offer, worth: { each, whole } };
    }
    const { total } = offer;
    if (total === undefined || into === null || total.currency === into || rates === null) return { offer };
    const about = inCurrency(total, into, rates);
    if (about === null) return { offer };
    usedRates = true;
    return { offer, about };
  };
  const groups: Group[] = [];
  let isSplit = false;
  let unvalued: Comparison['unvalued'];
  for (const [, of] of Map.groupBy(left, (o) => o.kind.trim().toLowerCase())) {
    const rows = of.map(rowOf);
    const title = capital(of[0]?.kind.trim() ?? '');
    // Points without a worth of the owner's stand beside the money and are not held against it (rule 71).
    const inPoints = rows.filter((r) => r.offer.points !== undefined && r.worth === undefined);
    const inMoney = rows.filter((r) => !inPoints.includes(r));
    const unsaid = inPoints.find(({ offer: o }) => !hasOpenCash(o) && worthOf(o.source, unitOf(o)) === null);
    if (inMoney.length > 0 && unsaid !== undefined)
      unvalued ??= { source: unsaid.offer.source, unit: unitOf(unsaid.offer) };
    const parts = Map.groupBy(inMoney, (r) => figureOf(r)?.currency ?? into ?? '');
    if (parts.size > 1) isSplit = true;
    if (inPoints.length > 0)
      groups.push({
        title: inMoney.length === 0 ? title : `${title}, with points`,
        ...ofPoints(task, inPoints),
      });
    for (const [currency, some] of parts) {
      const sorted = ordered(task, some);
      const [first] = sorted;
      const isRanked = first !== undefined && figureOf(first) !== null;
      groups.push({
        ...{ title: parts.size > 1 ? `${title}, in ${currency}` : title, rows: sorted },
        ...(isRanked ? { pick: first.offer.id } : {}),
      });
    }
  }
  const notChecked = task.sources.flatMap((s) => {
    if (offers.some((o) => o.source === s.id)) return [];
    const why = sources.find((x) => x.id === s.id)?.why;
    return [
      { source: s.id, label: s.label, reason: why === undefined ? 'nobody looked there' : WHY_NOT[why] },
    ];
  });
  return {
    ...{ task, inputs, groups, notChecked, said: actual.said, isSplit },
    ...(usedRates && isMixed && rates !== null ? { rateOf: { bank: rates.bank, day: rates.day } } : {}),
    ...(unvalued === undefined ? {} : { unvalued }),
  };
}
const byPoints = (rows: readonly Row[]): Row[] =>
  rows.toSorted((x, y) => {
    const open = Number(hasOpenCash(x.offer)) - Number(hasOpenCash(y.offer));
    if (open !== 0) return open;
    const d = (x.offer.points ?? 0) - (y.offer.points ?? 0);
    const [a, b] = [x.offer.cash, y.offer.cash];
    if (d !== 0 || a === undefined || b === undefined || a.currency !== b.currency) return d;
    return Number(minor(a.amount) - minor(b.amount));
  });

/**
 * Whether a row costs no more than another one, in its points and in the money beside them. Points of two programmes, two
 * currencies, and fewer points with more money are never held against each other.
 */
function isAtMost({ offer: x }: Row, { offer: y }: Row): boolean {
  if (x.source !== y.source || unitOf(x) !== unitOf(y)) return false;
  if ((x.points ?? 0) > (y.points ?? 0)) return false;
  if (x.cash === undefined) return true;
  const more = y.cash === undefined ? null : less(y.cash, x.cash);
  return more !== null && minor(more.amount) >= 0n;
}
/** Rows whose points nobody has given a worth. One of them is the pick only when it costs no more than each of the others. */
function ofPoints(task: Comparison['task'], rows: readonly Row[]): Pick<Group, 'rows' | 'pick'> {
  const isByPrice = ordersIn(task).every((by) => by.dir === 'asc' && IS_PRICE.has(by.field.toLowerCase()));
  const sorted = isByPrice ? byPoints(rows) : ordered(task, rows);
  // By another order than the price only a row that stands alone is the first of them.
  const best = sorted.find(
    (x) => !hasOpenCash(x.offer) && sorted.every((y) => x === y || (isByPrice && isAtMost(x, y))),
  );
  return best === undefined
    ? { rows: sorted }
    : { rows: [best, ...sorted.filter((r) => r !== best)], pick: best.offer.id };
}

const ONE: Readonly<Record<PointsUnit, string>> = { points: 'point', miles: 'mile', avios: 'avios' };
/** What code says of a row in words: what it costs, and what that is about in the currency of the others. */
export function costOf({ offer, about, worth }: Row): string {
  const price = priceOf(offer);
  if (about !== undefined) return `${price} (about ${shownMoney(about)})`;
  return worth === undefined
    ? price
    : `${price} (about ${shownMoney(worth.whole)}, at ${shownMoney(worth.each)} ${
        worth.each.per === undefined
          ? `${unitOf(offer) === 'avios' ? 'an' : 'a'} ${ONE[unitOf(offer)]}`
          : `for ${shownPoints(worth.each.per, unitOf(offer))}`
      })`;
}
export const WITHOUT_CODE = 'without your code';
export const CODE_UNSURE = 'your code not confirmed';
export const OPEN_RATES = 'A price “without your code” is the open rate: no code of yours counted there.';
/** What a row says of the owner's code. Nothing where it counted, or where they want none. */
export const codeWords = ({ code }: { code?: Offer['code'] | undefined }): string | null =>
  code === 'no' ? WITHOUT_CODE : code === 'unknown' ? CODE_UNSURE : null;

/** How much a pick is below the best row of another place. */
function lead(first: Row, second: Row | undefined): { by: Money; isAbout: boolean } | null {
  if (second === undefined || !isSureOf(first) || !isSureOf(second)) return null;
  const [a, b] = [figureOf(first), figureOf(second)];
  const by = a === null || b === null ? null : less(b, a);
  if (by === null || minor(by.amount) <= 0n) return null;
  const isAbout = [first, second].some((r) => r.about !== undefined || r.worth !== undefined);
  return { by, isAbout };
}
/** So many rows of a group without a pick stand in the sentence about it. */
const SIDE_BY_SIDE = 3;
/**
 * The pick of each group in code's own sentences. Every figure in them is one of a row, or a difference that code worked
 * out. Where nothing can be the best, the first rows stand side by side.
 */
export function pickText(c: Comparison): string {
  const lines = c.groups.flatMap(({ title, rows, pick }) => {
    const [first] = rows;
    if (first === undefined) return [];
    if (pick === undefined) {
      if (first.offer.points === undefined) return [`${title}: no price that I can compare.`];
      const some = rows.slice(0, SIDE_BY_SIDE);
      const said = some.map((r) => `${labelOf(c.task, r.offer.source)}, ${costOf(r)}`);
      const more = rows.length > some.length ? [`${rows.length - some.length} more`] : [];
      const open = rows.length > 1 ? ' I cannot say which of them is the best.' : '';
      return [`${title}: ${[...said, ...more].join('; ')}.${open}`];
    }
    const second = rows.find((r) => r.offer.source !== first.offer.source);
    const under = lead(first, second);
    const by =
      under === null || second === undefined
        ? ''
        : `, ${under.isAbout ? 'about ' : ''}${shownMoney(under.by)} under ${labelOf(c.task, second.offer.source)}`;
    const about = codeWords(first.offer);
    const code = about === null ? '' : `, ${about}`;
    return [`${title}: ${labelOf(c.task, first.offer.source)}, ${costOf(first)}${by}${code}.`];
  });
  return [...lines, ...restText(c)].join('\n');
}
/** Each pick as a link to its page, which is always one of its own site. */
export const openLines = (c: Comparison): string[] => {
  const links = c.groups.flatMap(({ rows: [first], pick }) =>
    pick === undefined || first?.offer.link === undefined
      ? []
      : [`[Open at ${labelOf(c.task, first.offer.source).replace(/[[\]]/g, '')}](${first.offer.link})`],
  );
  return [...new Set(links)];
};
/** Places that nobody was signed in at: what they show is no price of the owner's own account. */
export function guestText({ groups, task }: Comparison): string[] {
  const read = groups.flatMap((g) =>
    g.rows.flatMap((r) => (r.offer.account === null ? [r.offer.source] : [])),
  );
  const names = [...new Set(read)].map((id) => labelOf(task, id));
  return names.length === 0 ? [] : [`Prices for everyone, not signed in: ${names.join(', ')}.`];
}
/** What belongs to the answer beside the picks. */
export const restText = (c: Comparison): string[] => [
  ...(c.unvalued === undefined
    ? []
    : [
        `I did not hold points against money. For that, tell me their worth, such as "1 ${labelOf(c.task, c.unvalued.source)} ${ONE[c.unvalued.unit]} is worth 1 euro cent".`,
      ]),
  ...(c.isSplit
    ? ['I could not compare across the currencies: there is no exchange rate of today or yesterday.']
    : []),
  ...(c.rateOf === undefined
    ? []
    : [`Worked out with the rates of the ${c.rateOf.bank} of ${shownValue(c.rateOf.day)}.`]),
  ...c.notChecked.map(({ label, reason }) => `Not checked: ${label}, as ${reason}.`),
];
