import { type Mended, mended } from '../ends/checks.ts';
import { shownValue, type InputValue } from '../inputs/resolve.ts';
import { type SourceRow, WHY_NOT } from '../plan-types.ts';
import { checksOf } from '../rules/held.ts';
import type { TaskJson, TaskRule } from '../schema/types.ts';
import { amountsIn } from '../teach/checks.ts';
import {
  type Money,
  type Worth,
  decimal,
  less,
  minor,
  plus,
  shownMoney,
  shownPoints,
  worthOfPoints,
} from './money.ts';
import { CASH, POINTS, TOTAL, type Offer, asRow, hasOpenCash, priceOf } from './offer.ts';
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
  /** The first of them, when code could rank it. */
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
}
export interface ToCompare {
  task: Comparison['task'];
  inputs: readonly InputValue[];
  offers: readonly Offer[];
  sources: readonly SourceRow[];
  rates: Rates | null;
  /** What the owner said that points are worth at a source. */
  worthOf: (source: string) => Worth | null;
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

/** Rows of one kind that can be held against each other, in their order. */
function ordered(task: Comparison['task'], rows: readonly Row[]): Row[] {
  const hasOrder = task.rules.some((rule) => checksOf(rule, task.sources).some((c) => c.kind === 'order'));
  if (hasOrder) {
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
    const each = offer.points === undefined ? null : worthOf(offer.source);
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
  for (const [, of] of Map.groupBy(left, (o) => o.kind.trim().toLowerCase())) {
    const rows = of.map(rowOf);
    const title = capital(of[0]?.kind.trim() ?? '');
    // Points without a worth of the owner's stand beside the money and are not held against it (rule 71).
    const inPoints = rows.filter((r) => r.offer.points !== undefined && r.worth === undefined);
    const inMoney = rows.filter((r) => !inPoints.includes(r));
    const parts = Map.groupBy(inMoney, (r) => figureOf(r)?.currency ?? into ?? '');
    if (parts.size > 1) isSplit = true;
    const all: [string, Row[]][] = [
      ...(inPoints.length === 0
        ? []
        : [[inMoney.length === 0 ? title : `${title}, with points`, inPoints] satisfies [string, Row[]]]),
      ...[...parts].map(([currency, x]): [string, Row[]] => [
        parts.size > 1 ? `${title}, in ${currency}` : title,
        x,
      ]),
    ];
    for (const [name, some] of all) {
      const isOfPoints = some === inPoints;
      const sorted = isOfPoints ? byPoints(some) : ordered(task, some);
      const [first] = sorted;
      const isRanked =
        first !== undefined && (isOfPoints ? isLeast(first, sorted) : figureOf(first) !== null);
      groups.push({ title: name, rows: sorted, ...(isRanked ? { pick: first.offer.id } : {}) });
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

/** No other row asks for less money beside its points. Fewer points with more money are not said to be cheaper. */
const isLeast = ({ offer }: Row, rows: readonly Row[]): boolean =>
  !hasOpenCash(offer) &&
  rows.every(({ offer: { cash, ...other } }) => {
    if (offer.cash === undefined || hasOpenCash(other)) return true;
    const by = cash === undefined ? null : less(cash, offer.cash);
    return by !== null && minor(by.amount) >= 0n;
  });

/** What code says of a row in words: what it costs, and what that is about in the currency of the others. */
export function costOf({ offer, about, worth }: Row): string {
  const price = priceOf(offer);
  if (about !== undefined) return `${price} (about ${shownMoney(about)})`;
  return worth === undefined
    ? price
    : `${price} (about ${shownMoney(worth.whole)}, at ${shownMoney(worth.each)} ${
        worth.each.per === undefined ? 'a point' : `for ${shownPoints(worth.each.per)}`
      })`;
}
export const WITHOUT_CODE = 'without your code';
export const CODES_LATER = 'Codes come with the next step.';

/** How much a pick is below the best row of another place. */
function lead(first: Row, second: Row | undefined): { by: Money; isAbout: boolean } | null {
  if (second === undefined || !isSureOf(first) || !isSureOf(second)) return null;
  const [a, b] = [figureOf(first), figureOf(second)];
  const by = a === null || b === null ? null : less(b, a);
  if (by === null || minor(by.amount) <= 0n) return null;
  const isAbout = [first, second].some((r) => r.about !== undefined || r.worth !== undefined);
  return { by, isAbout };
}
/** The picks in code's own sentences. Every figure in them is one of a row, or a difference that code worked out. */
export function pickText(c: Comparison): string {
  const lines = c.groups.flatMap(({ title, rows, pick }) => {
    const [first] = rows;
    if (first === undefined || pick === undefined)
      return rows.length === 0 ? [] : [`${title}: no price that I can compare.`];
    const second = rows.find((r) => r.offer.source !== first.offer.source);
    const under = lead(first, second);
    const by =
      under === null || second === undefined
        ? ''
        : `, ${under.isAbout ? 'about ' : ''}${shownMoney(under.by)} under ${labelOf(c.task, second.offer.source)}`;
    const code = first.offer.code === 'no' ? `, ${WITHOUT_CODE}` : '';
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
/** What belongs to the answer beside the picks. */
export const restText = (c: Comparison): string[] => [
  ...(c.isSplit
    ? ['I could not compare across the currencies: there is no exchange rate of today or yesterday.']
    : []),
  ...(c.rateOf === undefined
    ? []
    : [`Worked out with the rates of the ${c.rateOf.bank} of ${shownValue(c.rateOf.day)}.`]),
  ...c.notChecked.map(({ label, reason }) => `Not checked: ${label}, as ${reason}.`),
];

/** A number as every spelling of it is counted. */
const plainNumber = (value: string): string => decimal(minor(value));
interface Known {
  money: ReadonlySet<string>;
  numbers: ReadonlySet<string>;
}
/** The figures of these rows, and beside them what the owner and code said. */
function knownOf(c: Comparison, rows: readonly Row[]): Known {
  const ofRows = rows.flatMap((r) => [...Object.values(r.offer.fields), costOf(r)]).flatMap(amountsIn);
  const others = [
    ...c.inputs.flatMap((i) => [i.value, shownValue(i.value)]),
    ...[c.task.title, ...c.task.sources.map((s) => s.label), ...c.task.rules.map((r) => r.words)],
    ...[...restText(c), ...c.groups.map((g) => String(g.rows.length))],
    ...[c.groups.reduce((n, g) => n + g.rows.length, 0), c.task.sources.length, c.notChecked.length].map(
      String,
    ),
  ];
  return {
    money: new Set(
      ofRows.flatMap((a) => (a.currency === undefined ? [] : [`${plainNumber(a.value)} ${a.currency}`])),
    ),
    numbers: new Set([...ofRows, ...others.flatMap(amountsIn)].map((a) => plainNumber(a.value))),
  };
}
function strangeTo({ money, numbers }: Known, text: string): string[] {
  return amountsIn(text).flatMap(({ value, currency }) => {
    const n = plainNumber(value);
    const isKnown = currency === undefined ? numbers.has(n) : money.has(`${n} ${currency}`);
    return isKnown ? [] : [`${value}${currency === undefined ? '' : ` ${currency}`}`];
  });
}
/** The figures of a text that no row holds. */
export const strangeIn = (text: string, c: Comparison): string[] =>
  strangeTo(
    knownOf(
      c,
      c.groups.flatMap((g) => g.rows),
    ),
    text,
  );

const escaped = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
/** The places of the task that a text names, by the owner's word for them. "larkwing.example" is also Larkwing. */
const placesIn = (text: string, { sources }: Comparison['task']): string[] =>
  sources.flatMap(({ id, label }) => {
    const isNamed = (name: string, flags: string): boolean =>
      new RegExp(`(?<![\\p{L}\\d])${escaped(name)}(?![\\p{L}\\d])`, flags).test(text);
    const short = /^(?:www\.)?(\p{Ll}[\p{L}\d-]{2,})\.\p{L}/u.exec(label)?.[1];
    return isNamed(label, 'iu') || (short !== undefined && isNamed(capital(short), 'u')) ? [id] : [];
  });
/** What code says of a place that is no pick: its best row, with what the page says of it. */
const rowText = (c: Comparison, { offer, ...row }: Row): string => {
  const more = Object.entries(offer.fields).filter(([name]) => ![TOTAL, POINTS, CASH].includes(name));
  const said = more.map(([name, value]) => `, ${name} ${value}`).join('');
  return `${labelOf(c.task, offer.source)}: ${costOf({ offer, ...row })}${said}.`;
};

/**
 * An answer about a comparison (rule 74). Code says first which row is the pick of each group and what it costs, both out
 * of the same row. Of the bot's own sentences those stay that say nothing else: one that holds a figure is about one pick
 * and holds figures of that row alone, and what it says of a place that is no pick gives way to the row of that place.
 */
export function checkedText(text: string, c: Comparison): string {
  const rows = c.groups.flatMap((g) => g.rows);
  const picks = c.groups.flatMap(({ rows: [first], pick }) =>
    first === undefined || pick === undefined ? [] : [first],
  );
  const isPick = (id: string): boolean => picks.some((r) => r.offer.source === id);
  const told = new Set<string>();
  let isTouched = false;
  const goes = (s: string): boolean => {
    const named = placesIn(s, c.task);
    if (named.length > 0 || amountsIn(s).some((a) => a.currency !== undefined)) isTouched = true;
    // A question says of nothing that it is the best. What it asks about are rows that were read.
    const isAsked = /\?["”)*_]*\s*$/u.test(s);
    if (named.some((id) => !isPick(id)) && !isAsked) return true;
    const ofThese = isAsked ? rows : picks;
    const ofNamed = named.length === 0 ? ofThese : ofThese.filter((r) => named.includes(r.offer.source));
    // Of two picks in one sentence nobody can tell whose figure it is.
    const about = isAsked || ofNamed.length === 1 ? ofNamed : [];
    return strangeTo(knownOf(c, about), s).length > 0;
  };
  const without = (s: string): string[] => {
    if (!goes(s)) return [s];
    isTouched = true;
    return placesIn(s, c.task).flatMap((id) => {
      const row = isPick(id) || told.has(id) ? undefined : rows.find((r) => r.offer.source === id);
      told.add(id);
      return row === undefined ? [] : [rowText(c, row)];
    });
  };
  // The rows of a table are on the card, each with its place.
  const parts = text.split(/((?:^[ \t]*\|.*(?:\n|$))+)/mu).flatMap((part) => {
    if (!part.trimStart().startsWith('|'))
      return part.split('\n').map((line) =>
        line
          .split(/(?<=[.!?])\s+(?=[\p{Lu}\d"“])/u)
          .flatMap(without)
          .join(' '),
      );
    const isOther = placesIn(part, c.task).length === 0 && strangeIn(part, c).length === 0;
    isTouched ||= !isOther;
    return isOther ? [part.trimEnd()] : [];
  });
  if (!isTouched) return text;
  const kept = parts
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const code = pickText(c);
  return kept.startsWith(code) ? kept : [code, kept].filter((s) => s !== '').join('\n\n');
}
