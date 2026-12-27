import { currenciesOf, numbersAt } from '../capture/numbers.ts';
import { type Token, tokensOf } from '../capture/tokens.ts';
import { type Decimal, compare, negate, parse, scaled } from '../documents/decimal.ts';
import { numberText } from '../documents/numbers.ts';
import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import type { Logger } from '../log.ts';
import { type Claim, FIGURES, type MetricClaims, moneyIn } from '../voices/claims.ts';
import { figureNamed } from '../voices/figure-question.ts';
import { languageOf } from '../voices/language.ts';
import { isApproved } from './drafts.ts';
import { staleFigures, usableFigure } from './metrics.ts';
import { findCollection, liveRows } from './rows.ts';
import { type Time, isOf, nameOf, timesIn } from './times.ts';
import { type RowOf, textOf } from './types.ts';
import { folded } from './values.ts';

/** What stands behind a number, and the zeros that it means. */
const SIZES: Readonly<Record<string, number>> = {
  ...{ k: 3, thousand: 3, thousands: 3, tausend: 3, tsd: 3 },
  ...{ m: 6, mn: 6, mio: 6, million: 6, millions: 6, millionen: 6 },
  ...{ b: 9, bn: 9, billion: 9, billions: 9, mrd: 9, milliarde: 9, milliarden: 9 },
};
/** Languages in which a comma stands before the parts of a number. */
const COMMA = new Set('de es fr it pt nl sv da pl tr ru uk el'.split(' '));
/** A point behind one of these ends no sentence. */
const SHORTENED = /(?<!\p{L})(?:approx|ca|circa|etwa|rd|vs|bzw|inkl|incl|excl|exkl|est|p\.\s?a)\.(?=\s)/giu;
const SHORT_SIZE = /(?<!\p{L})(?:mio|mrd|tsd|mn|bn)\.(?=\s+([^\s.,;:!?]+))/giu;
/** "As discussed two weeks ago, …": that is when people spoke, and no time of a figure. */
const TALKED =
  /(?<!\p{L})(?:discussed|agreed|mentioned|promised|spoke|spoken|talk(?:ed)?|met|meet(?:ing)?|wrote|written|sent|asked|call(?:ed)?|besprochen|vereinbart|erwähnt|versprochen|gesprochen|sprechen|getroffen|treffen|geschrieben|geschickt|gefragt|telefoniert)(?!\p{L})/iu;
/** So many words may stand between the name of a metric and a bare number that is its value: "customers grew to 1,200". */
const BESIDE = 4;

interface Unit {
  power: number;
  currencies: readonly string[] | null;
  percent: boolean;
}
interface Figure extends Unit {
  /** Each way to read it, when nobody can tell which one is meant. */
  values: Decimal[];
  /** The words before and behind it, by their place among the tokens. */
  begin: number;
  end: number;
  from: number;
  to: number;
}
interface Known {
  claim: Claim;
  amount: Decimal;
  unit: Unit & { nouns: string[] };
}
interface Named {
  metric: string;
  begin: number;
  end: number;
}

// -- What a row says

const PERCENT = new Set(['%', 'percent', 'prozent', 'pct']);
function unitOf(text: string): Known['unit'] {
  const unit: Known['unit'] = { power: 0, currencies: null, percent: false, nouns: [] };
  for (const { word } of tokensOf(text)) {
    const money = currenciesOf(word);
    if (SIZES[word] !== undefined) unit.power += SIZES[word];
    else if (PERCENT.has(word)) unit.percent = true;
    else if (money.length > 0)
      unit.currencies = unit.currencies === null ? money : unit.currencies.filter((c) => money.includes(c));
    else unit.nouns.push(word);
  }
  return unit;
}
/** Null for a claim whose value is no number. */
function known(claim: Claim): Known | null {
  const { value } = claim;
  const amount = parse(typeof value === 'number' ? String(value) : (numberText(value)?.point ?? ''));
  const unit = unitOf(claim.unit);
  return amount === null ? null : { claim, amount: scaled(amount, -unit.power), unit };
}
/** Null for a row that nobody may state: without a value, or without the day that goes with it. */
function knownOf({ id, rev, data }: Pick<RowOf, 'id' | 'rev' | 'data'>): Known | null {
  const text = (field: string): string => textOf(data[field]).trim();
  const { value } = data;
  const [metric, asOf] = [text('metric'), text('as_of')];
  if (metric === '' || asOf === '' || (typeof value !== 'number' && typeof value !== 'string')) return null;
  return known({ recordId: id, rev, metric, period: text('period'), value, unit: text('unit'), asOf });
}

// -- What a text says

const wordsIn = (text: string): string[] => tokensOf(text.replaceAll('_', ' ')).map((x) => x.word);
/** Where the metrics are named. "Recurring revenue" is not revenue beside it. */
function namedIn(all: readonly Token[], metrics: readonly string[]): Named[] {
  const found = metrics.flatMap((metric) => {
    const words = wordsIn(metric);
    return all.flatMap((_, i): Named[] =>
      words.length > 0 && words.every((w, n) => all[i + n]?.word === w)
        ? [{ metric, begin: i, end: i + words.length }]
        : [],
    );
  });
  const size = (n: Named): number => n.end - n.begin;
  return found.filter((a) => !found.some((b) => size(b) > size(a) && b.begin <= a.begin && b.end >= a.end));
}

/** The text with nothing in it that only looks like the end of a sentence. "3,9 Mio. EUR" is one amount. */
function unbroken(text: string, nouns: ReadonlySet<string>): string {
  const goesOn = (word: string): boolean =>
    /^\p{Ll}/u.test(word) || nouns.has(word.toLowerCase()) || currenciesOf(word.toLowerCase()).length > 0;
  const points = [
    ...text.matchAll(SHORTENED),
    ...[...text.matchAll(SHORT_SIZE)].filter((m) => goesOn(m[1] ?? '')),
  ];
  return points.reduce((s, m) => {
    const at = m.index + m[0].length - 1;
    return `${s.slice(0, at)} ${s.slice(at + 1)}`;
  }, text);
}
/** The words between the commas around a time. */
function clauseAt(sentence: string, at: { from: number; to: number }): { from: number; to: number } {
  const ends = [...sentence.matchAll(/[,;:()–—](?!\d)/gu)].map((m) => m.index);
  return {
    from: Math.max(0, ...ends.filter((i) => i < at.from).map((i) => i + 1)),
    to: Math.min(sentence.length, ...ends.filter((i) => i >= at.to)),
  };
}

/** The number that begins here, in digits or in words. */
function numberAt(
  all: readonly Token[],
  i: number,
  lang: string | null,
): { values: Decimal[]; end: number } | null {
  const t = all[i];
  if (t === undefined) return null;
  if (t.kind !== 'number') {
    const reads = numbersAt(all, i);
    const end = Math.max(0, ...reads.map((x) => x.to));
    return reads.length === 0 ? null : { values: reads.filter((x) => x.to === end).map((x) => x.value), end };
  }
  const n = numberText(t.word);
  const [point, comma] = [n?.point ?? null, n?.comma ?? null];
  // "1.200" is one and a fifth or more than a thousand, and only the language tells. "1,200" is hardly ever the first.
  const ways =
    lang !== null && COMMA.has(lang)
      ? [comma ?? point]
      : lang === null && t.word.includes('.')
        ? [point, comma]
        : [point ?? comma];
  return { values: ways.flatMap((w) => (w === null ? [] : (parse(w) ?? []))), end: i + 1 };
}

function figuresIn(all: readonly Token[], lang: string | null): Figure[] {
  const out: Figure[] = [];
  for (let i = 0; i < all.length; i++) {
    const t = all[i];
    const before = all[i - 1];
    const read = numberAt(all, i, lang);
    if (t === undefined || read === null) continue;
    let { end } = read;
    const f = { power: 0, currencies: null as readonly string[] | null, percent: false };
    let begin = i;
    const money = before === undefined ? [] : currenciesOf(before.word);
    if (money.length > 0 && (out.at(-1)?.end ?? 0) < i) {
      f.currencies = money;
      begin = i - 1;
    } else if (t.kind === 'number' && before?.kind === 'word' && before.to === t.from) continue;
    const less = all[begin - 1];
    const isLess = /^[-−–]$/u.test(less?.word ?? '') && less?.to === all[begin]?.from;
    // "3.9 EUR m", "3.9m EUR", "2 per cent": in whatever order.
    for (;;) {
      const word = all[end]?.word ?? '';
      const behind = currenciesOf(word);
      if (f.power === 0 && SIZES[word] !== undefined) f.power = SIZES[word];
      else if (PERCENT.has(word)) f.percent = true;
      else if (word === 'per' && all[end + 1]?.word === 'cent') {
        f.percent = true;
        end++;
      } else if (f.currencies === null && behind.length > 0) f.currencies = behind;
      else break;
      end++;
    }
    const values = read.values.map((v) => scaled(isLess ? negate(v) : v, -f.power));
    out.push({ ...f, values, begin, end, from: all[begin]?.from ?? 0, to: all[end - 1]?.to ?? 0 });
    i = end - 1;
  }
  return out;
}
const hasUnit = (f: Unit): boolean => f.power > 0 || f.percent || f.currencies !== null;

const awayFrom = (f: Figure, n: { begin: number; end: number }): number =>
  n.begin >= f.end ? n.begin - f.end : f.begin - n.end;
/** The metrics that a figure can be one of: the nearest, or both when two are as near. */
function nearest(f: Figure, named: readonly Named[]): string[] {
  const least = Math.min(...named.map((n) => awayFrom(f, n)));
  return [...new Set(named.filter((n) => awayFrom(f, n) === least).map((n) => n.metric))];
}

function isSame(f: Figure, k: Known, words: ReadonlySet<string>): boolean {
  const { currencies, percent, nouns } = k.unit;
  if (percent !== f.percent) return false;
  if (
    currencies === null ? f.currencies !== null : !currencies.some((c) => f.currencies?.includes(c) === true)
  )
    return false;
  const counted = new Set([...words, ...wordsIn(k.claim.metric)]);
  if (currencies === null && !percent && !nouns.every((n) => counted.has(n))) return false;
  return f.values.length > 0 && f.values.every((v) => compare(v, k.amount) === 0);
}

interface Book {
  today?: string;
  stale: ReadonlySet<string>;
  /** Whether the space keeps figures at all. */
  isKept: boolean;
  approved: Known[];
  /** Of the drafts too: a text that names one of these speaks of the company. */
  metrics: string[];
  nouns: ReadonlySet<string>;
}

/**
 * Each figure of a text against the approved ones: value, unit and time. Whatever cannot be told counts as open (rule 31),
 * and a figure with no time beside it has to be the newest one.
 */
function checked(
  text: string,
  book: Book,
  claims: readonly Claim[],
  missing: readonly string[],
): ReturnType<MetricClaims['check']> {
  const lang = languageOf(text);
  // A figure whose row is gone is still one of its metric.
  const metrics = [...new Set([...book.metrics, ...claims.map((c) => c.metric)])];
  const timed = (said: string): ReturnType<typeof timesIn> => {
    const all = tokensOf(said);
    const names = namedIn(all, metrics).map((n) => ({
      from: all[n.begin]?.from ?? 0,
      to: all[n.end - 1]?.to ?? 0,
    }));
    return timesIn(said, { counts: (word) => book.nouns.has(word), today: book.today, names });
  };
  /** The figure that is missing, by the one name of its period, so that nobody is asked for it twice. */
  const wanted = (metric: string, said: string, at: readonly Time[]): string =>
    figureNamed(
      metric,
      [...new Set(at.map((x) => nameOf(x, book.today) ?? said.slice(x.from, x.to)))].join(', '),
    );
  const { times, rest } = timed(text);
  const open: ReturnType<MetricClaims['check']>['open'] = [];
  const stated = new Set<Claim>();
  let needsFigure: string | undefined;
  let last: string | null = null;
  // "Revenue a year ago:" dates what stands under it.
  let heading: Time[] = [];
  for (const part of unbroken(rest, book.nouns).matchAll(/(?:[^.!?\n]|[.!?](?=\S))+/gu)) {
    const [from, to] = [part.index, part.index + part[0].length];
    const all = tokensOf(part[0]);
    const words = new Set(all.map((x) => x.word));
    const named = namedIn(all, metrics);
    const isBeside = (f: Figure): boolean =>
      named.some((n) => (n.begin === f.end ? true : n.end <= f.begin && f.begin - n.end <= BESIDE)) ||
      book.nouns.has(all[f.end]?.word ?? '');
    const isOne = (f: Figure): boolean => all[f.begin]?.kind === 'word' && f.end === f.begin + 1;
    const figures = figuresIn(all, lang).filter(
      (f) => hasUnit(f) || (isBeside(f) && !(isOne(f) && !book.nouns.has(all[f.end]?.word ?? ''))),
    );
    const near = new Map<Figure, Time[]>();
    const here = times.filter((x) => x.from >= from && x.to <= to);
    for (const time of here) {
      const away = (f: Figure): number =>
        time.from >= from + f.to ? time.from - from - f.to : from + f.from - time.to;
      const [one] = figures.toSorted((a, b) => away(a) - away(b));
      if (one === undefined) continue;
      if (time.relative === true || time.kind === 'unclear') {
        const clause = clauseAt(text.slice(from, to), { from: time.from - from, to: time.to - from });
        const isApart = figures.every((f) => f.from >= clause.to || f.to <= clause.from);
        if (isApart && TALKED.test(text.slice(from + clause.from, from + clause.to))) continue;
      }
      // A second clause like "and the plan comes tomorrow" does not date the figure in the first.
      if (
        time.short === true &&
        time.from > from + one.to &&
        !time.asOf &&
        /\b(?:and|but|und|aber)\s+\p{L}+\s+\p{L}+/iu.test(text.slice(from + one.to, time.from))
      )
        continue;
      near.set(one, [...(near.get(one) ?? []), time]);
    }
    if (named.length === 0 && here.length === 0) for (const f of figures) near.set(f, heading);
    if (part[0].trim() !== '' && (figures.length > 0 || here.length > 0 || named.length > 0))
      heading = figures.length === 0 && part[0].trimEnd().endsWith(':') ? here : [];
    for (const f of figures) {
      const said = text.slice(from + f.from, from + f.to);
      const metrics = named.length > 0 ? nearest(f, named) : last === null ? [] : [last];
      const ways = metrics.map((metric) => {
        const rows = book.approved.filter((k) => folded(k.claim.metric) === folded(metric));
        const [fit] = rows
          .filter((k) => (near.get(f) ?? []).every((time) => isOf(time, k.claim)))
          .toSorted((a, b) => (a.claim.asOf < b.claim.asOf ? 1 : -1));
        return {
          metric,
          missing: fit === undefined || book.stale.has(fit.claim.recordId),
          hasRow: rows.length > 0,
          right:
            fit !== undefined && !book.stale.has(fit.claim.recordId) && isSame(f, fit, words) ? fit : null,
        };
      });
      const right = ways.flatMap((w) => w.right ?? []);
      for (const { claim } of right) stated.add(claim);
      if (right.length > 0) continue;
      const [way] = ways;
      if (way?.missing === true) {
        needsFigure ??= wanted(way.metric, text, near.get(f) ?? []);
      }
      const was = claims.find((c) => {
        const k = known(c);
        return metrics.includes(c.metric) && k !== null && isSame(f, k, words) && !stands(book, c);
      });
      open.push({
        text: way === undefined ? said : `${way.metric} ${said}`,
        why: was !== undefined ? 'changed' : way?.hasRow === true ? 'differs' : 'no_row',
      });
    }
    last = named.at(-1)?.metric ?? last;
  }
  const isSaid = (c: Claim): boolean =>
    open.some((o) => o.why === 'changed' && o.text.startsWith(`${c.metric} `));
  for (const c of claims)
    if (!stands(book, c) && !isSaid(c))
      open.push({ text: `${c.metric} ${c.value} ${c.unit}`.trim(), why: 'changed' });
  for (const item of missing) {
    const { times } = timed(item);
    for (const { metric } of namedIn(tokensOf(item), metrics)) {
      if (
        !book.approved.some(
          ({ claim }) =>
            folded(metric) === folded(claim.metric) &&
            !book.stale.has(claim.recordId) &&
            times.every((time) => isOf(time, claim)),
        )
      )
        needsFigure ??= wanted(metric, item, times);
    }
  }
  return { open, stated: [...stated], ...(needsFigure === undefined ? {} : { needsFigure }) };
}
/** Whether the row of a claim is still the one that was approved. */
const stands = (book: Book, c: Claim): boolean =>
  !book.stale.has(c.recordId) &&
  book.approved.some((k) => k.claim.recordId === c.recordId && k.claim.rev === c.rev);

function bookOf(r: Reader, space: string, now: number): Book {
  const c = findCollection(r, space, FIGURES);
  if (c === null) return { isKept: false, approved: [], metrics: [], nouns: new Set(), stale: new Set() };
  const rows = liveRows(r, c);
  // A tracker of this name in which anybody can approve holds nothing that is approved.
  const approved = rows.filter((x) => usableFigure(c, x.data));
  const metrics = [...new Set(rows.map((x) => textOf(x.data['metric']).trim()))].filter((m) => m !== '');
  const nouns = rows.flatMap((x) => unitOf(textOf(x.data['unit'])).nouns);
  return {
    today: dayOf(now, ownerZone(r)).name,
    stale: staleFigures(r, space),
    ...{ isKept: true, metrics, approved: approved.flatMap((x) => knownOf(x) ?? []) },
    nouns: new Set([...nouns, ...metrics.flatMap((m) => (wordsIn(m).length === 1 ? wordsIn(m) : []))]),
  };
}

/** The approved figures for the drafts of a space (rule 31). What cannot be read is not approved. */
export function metricClaimsOf(o: {
  read: <T>(fn: (r: Reader) => T) => T;
  log: () => Logger;
  now: () => number;
}): MetricClaims {
  const book = (space: string): Book => {
    try {
      return o.read((r) => bookOf(r, space, o.now()));
    } catch (e) {
      o.log().error('trackers.figures', e, { space });
      return { isKept: true, approved: [], metrics: [], nouns: new Set(), stale: new Set() };
    }
  };
  return {
    approved(space, metrics) {
      const wanted = metrics?.map(folded);
      const b = book(space);
      return b.approved
        .map((k) => k.claim)
        .filter((c) => !b.stale.has(c.recordId) && (wanted?.includes(folded(c.metric)) ?? true));
    },
    check(space, text, claims, missing = []) {
      const b = book(space);
      // Where nobody keeps figures an amount is one that nobody has approved, and there is nothing to hold it against.
      if (!b.isKept && claims.length === 0)
        return {
          open: [...new Set(moneyIn(text))].map((said) => ({ text: said, why: 'no_row' })),
          stated: [],
        };
      return checked(text, b, claims, missing);
    },
  };
}

const DAY = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
// Seventeen significant digits round-trip a Number, however far the first digit is from the point.
const DIGITS = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 17 });
/** An approved figure as it is told: the value, its unit and how new it is (rule 18). Null when one of them is missing. */
export function quoteOf(row: Pick<RowOf, 'id' | 'rev' | 'data'>): string | null {
  const claim = isApproved(row.data) ? knownOf(row)?.claim : undefined;
  if (claim === undefined) return null;
  const { value, unit, asOf } = claim;
  const digits = typeof value === 'number' ? DIGITS.format(value) : value;
  const day = DAY.format(Date.parse(`${asOf}T00:00:00Z`));
  return `${digits}${unit === '' || unit === '%' ? unit : ` ${unit}`}, as of ${day}`;
}
