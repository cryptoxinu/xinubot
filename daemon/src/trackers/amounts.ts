import { type Decimal, compare, magnitude, parse } from '../documents/decimal.ts';
import { currencyOf } from '../documents/formats.ts';
import { numberText } from '../documents/numbers.ts';

// What a text says of money: how much, of which currency, and whether it was paid or came back.

const NUMBER = /\d[\d.,'’\u00a0\u202f ]*\d|\d/gu;
/** From this many digits after the mark on it is a group of a thousand, as no price has three. */
const GROUP = 3;

/** In each way that it can be read. `1,250` is over a thousand, and `1.250` too where a price has fewer places. */
export function readingsOf(text: string, places?: number): string[] {
  const n = numberText(text.trim().replace(/[.,'’]+$/u, ''));
  if (n === null) return [];
  const { point, comma } = n;
  if (point !== null && comma !== null && point !== comma) {
    if (text.includes(',')) return [point];
    if (places !== undefined) return [places < GROUP ? comma : point];
  }
  return [...new Set([point, comma].flatMap((d) => d ?? []))];
}

/** A gap in front of three digits parts the thousands of what stands before it: `2 500.00` is one number, `2 20.00` are two. */
const NEXT_GROUP = /^\d{3}(?!\d)/u;
const MAY_GO_ON = /^\D?\d{1,3}(?:[ \u00a0\u202f]\d{3})*$/u;
/** The numbers in a row of digits with gaps, each with its place. */
export function apart(text: string): { text: string; at: number }[] {
  const out: { text: string; at: number }[] = [];
  for (const { 0: part, index } of text.matchAll(/[^\s\u00a0\u202f]+/gu)) {
    const last = out.at(-1);
    const isNext = last !== undefined && index === last.at + last.text.length + 1;
    if (isNext && NEXT_GROUP.test(part) && MAY_GO_ON.test(last.text))
      last.text += text.slice(index - 1, index) + part;
    else out.push({ text: part, at: index });
  }
  return out;
}

/** `either`: the text does not say it clearly enough to call one of the two wrong. */
type Sign = 'plus' | 'minus' | 'either';
interface Amount {
  readings: Decimal[];
  /** Codes, or a sign that more than one country has. Empty when none is named beside it. */
  currencies: string[];
  sign: Sign;
  isSubtotal: boolean;
  isTotal: boolean;
}
interface Span {
  start: number;
  end: number;
}

const SEVERAL: Readonly<Record<string, readonly string[]>> = {
  $: 'USD CAD AUD NZD SGD HKD TWD MXN ARS CLP COP UYU'.split(' '),
  '¥': ['JPY', 'CNY'],
};
const isOf = (named: string, code: string): boolean =>
  named === code || (SEVERAL[named] ?? []).includes(code);
const WORDS: Readonly<Record<string, string>> = {
  ...{ dollar: '$', dollars: '$', bucks: '$', pound: 'GBP', pounds: 'GBP', yen: 'JPY' },
};
function currencyBy(token: string | undefined): string | null {
  if (token === undefined) return null;
  const word = WORDS[token.toLowerCase()];
  if (word !== undefined) return word;
  // In small letters some codes are words: `try 20`.
  if (/^\p{L}{3}$/u.test(token) && token !== token.toUpperCase() && !/^(?:eur|usd|gbp|chf)$/i.test(token))
    return null;
  return currencyOf(token);
}
const BEFORE = /(?<![\p{L}])(\p{Lu}{0,2}\p{Sc}|\p{L}{2,7}\.?)[ \u00a0\u202f]*[-−]?$/u;
const AFTER = /^[ \u00a0\u202f]*(\p{Sc}|\p{L}{2,7})(?!\p{L})/u;
function currenciesAt(text: string, { start, end }: Span): string[] {
  const all = [
    currencyBy(BEFORE.exec(text.slice(Math.max(0, start - 12), start))?.[1]),
    currencyBy(AFTER.exec(text.slice(end, end + 12))?.[1]),
  ].flatMap((c) => c ?? []);
  // `$20 USD`: the code says which dollar.
  const codes = all.filter((c) => SEVERAL[c] === undefined);
  return codes.length > 0 ? codes : all;
}

const REFUND =
  /(?<!\b(?:no|not|non|any|an?y? full|for an?|to|request an?|get an?)[ -])\brefund(?:ed|s)?\b(?! *(?:polic|guarantee|terms|period|window|request|right|within|until|if|are|may|can|will))/i;
const CREDIT =
  /\bcredit(?:ed|s)?\b(?! *(?:\/|cards?\b|or debit|limit|line|score|union|facilit|fund|agree|terms|check|rating))/i;
const cameBack = (words: string): boolean => REFUND.test(words) || CREDIT.test(words);
/** What a mail says of itself before it comes to an amount. */
const IS_REFUND =
  /\brefunded\b|\bcredited\b|\bcredit (?:note|memo)\b|\brefund (?:of|from|has|was|is|receipt|confirmation|issued)\b|\b(?:issued?|processed|sent|your|this)(?: you)?(?: an?| your)? refund\b(?! *polic)/i;
/** That money can have come back at all. */
const MAY_BE_BACK =
  /\brefund|\bcredit(?!\s*card)|\breturn(?:ed|s)?\b|\breimburs|\brevers(?:al|ed)\b|\b(?:charge|cash|money) ?back\b/i;
const HEADING = /^(?:subject|title): (.*)$/gim;

const SUBTOTAL = /\bsub[\s_-]?total\b/i;
const TOTAL = /\btotal\b|\bamount (?:due|paid|charged)\b|\bbalance due\b/i;

/** Of the words between two amounts those that belong to the later one. */
function wordsBefore(gap: string, isAfterAnother: boolean): string {
  const lines = gap.split('\n');
  const isBlank = (s: string): boolean => !/\p{L}{3}/u.test(s.replace(/\b[A-Z]{3}\b *$/, ''));
  let at = lines.length - 1;
  // A label on a line of its own. The first line still belongs to the amount before.
  while (at > (isAfterAnother ? 1 : 0) && isBlank(lines[at] ?? '')) at--;
  const line = lines[at] ?? '';
  const parts = line.split(isAfterAnother && at === 0 ? /[,.;|](?=\s)/ : /[.;](?=\s)/);
  return (parts.findLast((p) => !isBlank(p)) ?? '').slice(-90);
}
/** And those that belong to the earlier one. */
function wordsAfter(gap: string, isBeforeAnother: boolean): string {
  const [line = '', ...more] = gap.split('\n');
  const parts = line.split(/[,.;|](?=\s|$)/);
  return isBeforeAnother && more.length === 0 && parts.length < 2 ? '' : (parts[0] ?? '').slice(0, 60);
}

const UNIT_BEFORE = /(?:\p{Lu}{0,2}\p{Sc}|(?<!\p{L})[A-Z]{3})[ \u00a0\u202f]*$/u;
/** The minus of an amount: before or behind it, or a bracket around it alone, as in accounts. */
function signAt(text: string, { start, end }: Span): Sign {
  const before = text.slice(Math.max(0, start - 16), start);
  const isJoined = (s: string): boolean => /[\p{L}\p{N}][-−–]$/u.test(s);
  // `$-20`, `-20`, and `-$20`. `10-20` and `A-20` have none.
  if (/[-−–]$/.test(before) && (!isJoined(before) || UNIT_BEFORE.test(before.slice(0, -1)))) return 'minus';
  const outside = before.replace(UNIT_BEFORE, '');
  if (/[-−–]$/.test(outside) && !isJoined(outside)) return 'minus';
  const after = text.slice(end, end + 40).replace(/^ ?(?:\p{Sc}|[A-Z]{3}(?![A-Z]))/u, '');
  if (/^[-−](?![\p{L}\p{N}\p{Sc}])/u.test(after)) return 'minus';
  // In a sentence a bracket is only a bracket.
  if (/\( *$/.test(outside) && /^ *\)/.test(after)) return /^ *\) *(?:$|\n)/.test(after) ? 'minus' : 'either';
  // `- $20`: a dash between words as well as a minus.
  return /[-−–] +$/.test(outside) ? 'either' : 'plus';
}

/** Every amount in a text with what stands around it. */
function amountsIn(text: string, places: number): Amount[] {
  const spans = [...text.matchAll(NUMBER)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
  const looksPaid = (s: Span): boolean =>
    currenciesAt(text, s).length > 0 || /\d[.,]\d{2}$/.test(text.slice(s.start, s.end));
  const paid = spans.filter(looksPaid);
  const [first] = paid;
  const headings = [...text.matchAll(HEADING)].map(([, h = '']) => h);
  const isOfRefund =
    headings.some(cameBack) || IS_REFUND.test(first === undefined ? text : text.slice(0, first.start));
  let next = 0;
  const all = spans.flatMap((s) => {
    while (next < paid.length && (paid[next]?.start ?? 0) <= s.start) next++;
    const was = paid.findLast((p, i) => i < next && p.start < s.start);
    const then = paid[next];
    const before = wordsBefore(text.slice(was?.end ?? 0, s.start), was !== undefined);
    const after = wordsAfter(text.slice(s.end, then?.start), then !== undefined);
    const isSubtotal = SUBTOTAL.test(before);
    const about = {
      ...{ isPaid: looksPaid(s), isSubtotal, isTotal: !isSubtotal && TOTAL.test(before) },
      isBack: cameBack(before) || cameBack(after),
    };
    // `2 20.00`: a count and a price.
    const parts = apart(text.slice(s.start, s.end)).map((p) => ({
      start: s.start + p.at,
      end: s.start + p.at + p.text.replace(/[.,'’]+$/u, '').length,
    }));
    return [s, ...(parts.length > 1 ? parts : [])].map((p) => ({
      ...about,
      readings: readingsOf(text.slice(p.start, p.end), places).flatMap((d) => parse(d) ?? []),
      currencies: currenciesAt(text, p),
      sign: signAt(text, p),
    }));
  });
  // An amount that is itself called a refund speaks for the mail: the others are what was paid before. The number in
  // `Credit note 77` is none.
  const isNamed = all.some((a) => a.isBack && (a.isPaid || paid.length === 0));
  const mayBeBack = MAY_BE_BACK.test(text);
  return all.map(({ isBack, sign, ...a }) => ({
    ...a,
    sign:
      sign !== 'plus' ? sign : isBack || (isOfRefund && !isNamed) ? 'minus' : mayBeBack ? 'either' : 'plus',
  }));
}

/** Of the field that the amount is for. */
export interface MoneyField {
  /** All that was paid, so that a part of it is not enough. */
  isTotal: boolean;
  /** What comes back is what the list counts, so it is more than zero there. */
  countsReturns: boolean;
}
const NOT_THERE = 'is a value that the source does not hold';
/** Why a text does not say this amount, for the bot that wants to write it. Null when it does. */
export function whyNotSaid(
  text: string,
  { minor, currency }: { minor: number; currency: string },
  places: number,
  field: MoneyField,
): string | null {
  const value: Decimal = { c: BigInt(minor), e: places };
  const isLike = (a: Amount): boolean =>
    a.readings.some((d) => compare(magnitude(d), magnitude(value)) === 0);
  const all = amountsIn(text, places);
  const like = all.filter(isLike);
  if (like.length === 0) return NOT_THERE;
  const others = [
    ...all.flatMap((a) => a.currencies),
    ...[...text.matchAll(/\b(?:[Ii]n|[Cc]urrency:?) ([A-Z]{3})\b/g)].flatMap(
      ([, c = '']) => currencyOf(c) ?? [],
    ),
  ];
  const inCurrency = like.filter((a) => {
    const named = a.currencies.length > 0 ? a.currencies : others;
    return named.length === 0 || named.some((c) => isOf(c, currency));
  });
  if (inCurrency.length === 0) return 'is in another currency than the source says';
  const wanted = minor < 0 ? 'minus' : 'plus';
  const signed = inCurrency.filter(
    (a) =>
      minor === 0 || a.sign === wanted || a.sign === 'either' || (field.countsReturns && wanted === 'plus'),
  );
  if (signed.length === 0)
    return minor < 0
      ? 'is less than zero, and the source names no refund, no credit and no minus'
      : 'has to be less than zero: the source says that this came back, as a refund or a credit';
  if (field.isTotal && signed.every((a) => a.isSubtotal) && all.some((a) => a.isTotal && !isLike(a)))
    return 'is the subtotal, and the source gives a total too';
  return null;
}
