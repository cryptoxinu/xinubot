import { type Day, withIsoDays } from '../dates.ts';
import { spoken } from '../predicates.ts';
import { UNSPACED, holds, plain } from '../tombstones.ts';
import type { PassItem } from './ask.ts';
import type { Place } from './phrases.ts';

/** The words of one message among those that are read together. */
export interface Part extends Place {
  /** The message. */
  id: string;
  /** The day on which it was said. */
  day: Day;
}
/** What of the owner's words bears a thing out. */
export interface Evidence {
  /** The message that says it. Unknown for what the bot said. */
  message?: string;
  /** Where the value stands, or else the words that were quoted. */
  place: Place | null;
}
export interface Found extends Evidence {
  /** Where the words stand that the reading quotes. */
  at: Place | null;
  part?: Part;
}

/** Where a text stands in others, whatever its case and its form of apostrophe or minus. */
export function placeIn(words: string, part: string, from = 0): Place | null {
  const small = (text: string): string => text.toLowerCase().replace(/[’‘]/g, "'").replace(/−/g, '-');
  const said = small(part.trim());
  const start = said === '' ? -1 : small(words).indexOf(said, from);
  return start < 0 ? null : { start, end: start + said.length };
}

/**
 * Where the owner said it. The same words can stand in several messages: then it is the one that holds the value, the
 * quoted words and the names of the thing, in this order. An end is told by its quoted words, as its value may be older.
 */
export function evidenceOf(words: string, parts: readonly Part[], i: PassItem): Found {
  const isEnd = i.stance === 'denied' || i.stance === 'done' || i.stance === 'forget';
  const names = [
    ...new Set(plain(`${i.subject} ${spoken(i.predicate)} ${i.span}`).match(/[\p{L}\p{N}]+/gu) ?? []),
  ];
  let [part] = parts;
  let best: number[] = [];
  for (const p of parts.length < 2 ? [] : parts) {
    const own = words.slice(p.start, p.end);
    const [text, value] = [own, i.value].map((x) => withIsoDays(x, p.day));
    const holdsValue = speaksOf(own, i.value) || speaksOf(text ?? '', value ?? '');
    const quotes = placeIn(own, i.span) !== null;
    const worth = [
      ...(isEnd ? [quotes, holdsValue] : [holdsValue, quotes]).map(Number),
      Number(bears(own, i.value) || bears(text ?? '', value ?? '')),
      names.filter((w) => holds(plain(own), w)).length,
    ];
    const n = worth.findIndex((x, k) => x !== (best[k] ?? -1));
    if (n >= 0 && (worth[n] ?? 0) > (best[n] ?? -1)) [part, best] = [p, worth];
  }
  const inside = (what: string, from = part?.start ?? 0, to = part?.end ?? words.length): Place | null => {
    const place = placeIn(words, what, from);
    return place !== null && place.end <= to ? place : null;
  };
  const at = inside(i.span) ?? inside(i.value) ?? placeIn(words, i.span) ?? placeIn(words, i.value);
  return {
    ...{ at, place: isEnd || at === null ? at : (inside(i.value, at.start) ?? at) },
    ...(part === undefined ? {} : { part, message: part.id }),
  };
}

/**
 * Whether the owner's words say this value and nothing else. The quoted words decide where they hold it, then its
 * message, then all that is read: "O+" is not borne out by somebody else's "O+" beside the owner's "O−".
 */
export function isBorneOut(words: string, value: string, { at, part }: Found, today: Day): boolean {
  const day = part?.day ?? today;
  const own = part === undefined ? words : words.slice(part.start, part.end);
  for (const text of [at === null ? '' : around(words, at), own]) {
    const [iso, sought] = [text, value].map((x) => withIsoDays(x, day));
    if (speaksOf(text, value) || speaksOf(iso ?? '', sought ?? ''))
      return bears(text, value) || bears(iso ?? '', sought ?? '');
  }
  return bears(words, value) || bears(withIsoDays(words, day), withIsoDays(value, day));
}
const NEAR = 80;
/** With the whole words at both ends and one more on each side, where a sign or a unit can stand. */
function around(words: string, { start, end }: Place): string {
  const before = /\S*\s*\S*$/u.exec(words.slice(Math.max(0, start - NEAR), start))?.[0] ?? '';
  const after = /^\S*[^\S\n]*\S*/u.exec(words.slice(end, end + NEAR))?.[0] ?? '';
  return before + words.slice(start, end) + after;
}

// -- What a value may not lose or change on its way

const CURRENCY: readonly (readonly [string, RegExp])[] = [
  ['dollar', /^(?:\$|usd|dollars?)$/iu],
  ['euro', /^(?:€|eur|euros?)$/iu],
  ['pound', /^(?:£|gbp|pounds?)$/iu],
  ['yen', /^(?:¥|jpy|yen)$/iu],
  ['franc', /^(?:chf|francs?|franken)$/iu],
  ['percent', /^(?:%|percent|prozent)$/iu],
];
export const currencyOf = (sign: string): string | null =>
  CURRENCY.find(([, form]) => form.test(sign))?.[0] ?? null;
const TIMES = 'hundred|thousand|million|billion|hundert|tausend|millionen|milliarden';
const UNITS =
  'usd|dollars?|eur|euros?|gbp|pounds?|jpy|yen|chf|francs?|franken|percent|prozent|(?:hundred|thousand)s?';
const NUMBER = new RegExp(
  String.raw`(?<sign>(?<!\p{L})minus\s|(?<![\p{L}\p{N}])[−–-])?(?:(?<before>[$€£¥]|(?<!\p{L})(?:usd|eur|gbp|jpy|chf))(?:\s?(?<inner>[−-]))?)?\s?(?<number>(?<![\p{L}\p{N}])(?:(?<![\p{L}\p{N}.,])\.)?\d+(?:[.,]\d+)*)(?:(?:k|m|bn)(?![\p{L}\p{N}]))?(?:\s?(?<times>${TIMES})(?!\p{L}))?(?:\s?(?<after>[$€£¥%]|(?:${UNITS})(?!\p{L})))?`,
  'giu',
);
/** A blood group with its sign, or with the word for it. */
const BLOOD =
  /(?<![\p{L}\p{N}])(ab|a|b|o)(?:\s?(?:rh|rhd|rhesus))?(?:([+−–-])(?![\p{L}\p{N}])|\s([+−])(?!\s?[\p{L}\p{N}]))/giu;
const BLOOD_IN_WORDS =
  /(?<![\p{L}\p{N}])(AB|A|B|O|ab|o)[\s-]+(?:(?i:rh|rhd|rhesus)[\s-]+)?((?i:pos|positiv|positive|plus|neg|negativ|negative|minus))(?!\p{L})/gu;
const withBlood = (text: string): string =>
  text
    .replace(BLOOD, (_, group: string, near?: string, far?: string) =>
      (near ?? far) === '+' ? `${group} positive` : `${group} negative`,
    )
    .replace(BLOOD_IN_WORDS, (_, group: string, sign: string) =>
      /^p/iu.test(sign) ? `${group} positive` : `${group} negative`,
    );
/** Whether a text has the words of a value, whatever the signs beside them. */
function speaksOf(text: string, value: string): boolean {
  const [said, sought] = [text, value].map((x) => plain(withBlood(x).replace(WITH_SIGN, '$1')));
  return holds(said ?? '', sought ?? '');
}
const WITH_SIGN = /(?<![\p{L}\p{N}])(ab|a|b|o) (?:positive|negative)(?!\p{L})/giu;

interface Token {
  word: string;
  /** Of a number: a minus before it, perhaps a mere dash, what it is counted in, and how often to take it. */
  minus: 'yes' | 'maybe' | 'no';
  unit: string | null;
  times: string | null;
  /** It goes on from digits before a point or comma, and digits follow it in the same way. */
  isInside: boolean;
  goesOn: boolean;
  /** A plus or minus that ends a word: "HIV+". */
  sign: string | null;
}
function tokensOf(given: string): Token[] {
  const text = withBlood(given.normalize('NFKC').replace(/[“”„«»"'‘’`]/g, '')).toLowerCase();
  const numbers = [...text.matchAll(NUMBER)].map((m) => {
    const { sign, inner, before, after, times, number = '' } = m.groups ?? {};
    const start = m.index + m[0].indexOf(number, (sign ?? '').length + (before ?? '').length);
    const minus = [sign, inner].map((s) => (s ?? '').trim());
    const isMinus = minus.some((s) => s === '−' || s === 'minus') || (inner ?? '') !== '';
    return {
      ...{ start, end: start + number.length, times: times ?? null },
      unit: currencyOf(before ?? '') ?? currencyOf(after ?? ''),
      minus: isMinus ? ('yes' as const) : (sign ?? '') === '' ? ('no' as const) : ('maybe' as const),
    };
  });
  return [...text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)].map((m) => {
    const [start, end] = [m.index, m.index + m[0].length];
    const n = numbers.find((x) => x.start <= start && start < x.end);
    const [before, after] = [text.slice(Math.max(0, start - 2), start), text.slice(end, end + 2)];
    return {
      word: m[0],
      ...{ minus: n?.minus ?? 'no', unit: n?.unit ?? null, times: n?.times ?? null },
      isInside: n !== undefined && /(?:\d[.,]|(?:^|[^\p{L}\p{N}.,])\.)$/u.test(before),
      goesOn: n !== undefined && /\d$/.test(m[0]) && /^[.,]\d/.test(after),
      sign: /^([+−-])(?![\p{L}\p{N}])/u.exec(after)?.[1]?.replace('−', '-') ?? null,
    };
  });
}

const GROUP = /^(?:ab|a|b|o)$/;
/**
 * Whether a text says a value with its plus or minus, its currency and all of its digits. What the value leaves out
 * counts only where that makes it another one: "€5000" may be kept as "5000", and "O−" not as "O" nor "1.5 mg" as "5 mg".
 */
export function bears(text: string, value: string): boolean {
  if (UNSPACED.test(value)) return holds(plain(text), plain(value));
  const [said, kept] = [tokensOf(text), tokensOf(value)];
  if (kept.length === 0) return false;
  return said.some((_, from) =>
    kept.every((k, i) => {
      const s = said[from + i];
      if (s?.word !== k.word || s.isInside !== k.isInside) return false;
      if (k.minus === 'no' ? s.minus === 'yes' : s.minus === 'no') return false;
      if ((k.unit !== null && k.unit !== s.unit) || (k.sign !== null && k.sign !== s.sign)) return false;
      if (i < kept.length - 1) return true;
      const next = said[from + i + 1]?.word ?? '';
      return (
        s.goesOn === k.goesOn &&
        s.times === k.times &&
        !(GROUP.test(k.word) && /^(?:positive|negative)$/.test(next))
      );
    }),
  );
}
