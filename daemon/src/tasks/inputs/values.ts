import { type Day, withIsoDays } from '../../memory/dates.ts';
import { bare } from '../../memory/tombstones.ts';
import type { TaskInput } from '../schema/types.ts';
import { type Amount, COUNT, amountsIn, priceOf } from '../teach/checks.ts';
import { meant } from '../teach/words.ts';
import { airportIn } from './airports.ts';
import { anotherField, countNoun, numericText } from './labels.ts';

const MONTH =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const TO = String.raw`\s*(?:-|–|—|to|till|until|through|and)\s*(?:the )?`;
const NTH = String.raw`(\d{1,2})(?:st|nd|rd|th)?`;
/** "12 to 19 March" and "March 12 to 19": the month is said once and meant twice. */
const spelt = (words: string): string =>
  words
    .replace(
      new RegExp(`(?<![\\p{L}\\p{N}])${NTH}${TO}${NTH}(?: of)? (${MONTH})(?!\\p{L})`, 'giu'),
      '$1 $3 to $2 $3',
    )
    .replace(new RegExp(`(?<!\\p{L})(${MONTH}) ${NTH}${TO}${NTH}(?![\\p{N}:.])`, 'giu'), '$1 $2 to $1 $3');
const plus = (day: Day, days: number): Day => Temporal.PlainDate.from(day).add({ days }).toString();
const daysOf = (words: string, today: Day): Day[] =>
  [...withIsoDays(spelt(words), today).matchAll(/(?<![\d-])(\d{4}-\d{2}-\d{2})(?![\d-])/g)].flatMap(
    (m) => m[1] ?? [],
  );

function spanIn(words: string, today: Day): string | null {
  const low = words.toLowerCase();
  const weekend = /(?<!\p{L})(this|next|the) weekend(?!\p{L})/u.exec(low);
  if (weekend !== null) {
    const now = Temporal.PlainDate.from(today).dayOfWeek;
    const saturday = plus(today, ((6 - now + 7) % 7) + (weekend[1] === 'next' && now < 6 ? 7 : 0));
    return `${saturday} to ${plus(saturday, 1)}`;
  }
  const [from, second] = daysOf(words, today);
  if (from === undefined) return null;
  const to =
    second !== undefined && second < from
      ? Temporal.PlainDate.from(second).add({ years: 1 }).toString()
      : second;
  if (to !== undefined) return `${from} to ${to}`;
  const long = /(?<!\p{L})for (?:a|an|(\d{1,2}|\p{L}+)) (night|day|week)s?(?!\p{L})/u.exec(low);
  if (long === null) return from;
  const n = long[1] === undefined ? 1 : (COUNT.get(long[1]) ?? Number(long[1]));
  return Number.isInteger(n)
    ? `${from} to ${plus(from, long[2] === 'week' ? 7 * n : long[2] === 'day' ? n - 1 : n)}`
    : from;
}

const SHIFT =
  /(?<!\p{L})(?:a|an|one|(\d{1,2}|\p{L}+)) (day|week)s? (earlier|before|sooner|later|after)(?!\p{L})/iu;
/** "And a day earlier?": by how many days the owner moves what they asked for before. Null: by none. */
export function shiftIn(words: string): number | null {
  const m = SHIFT.exec(words);
  // "The day before the 12th" names a day of its own.
  if (m === null || /^\s+(?:the|my|our|\d)/iu.test(words.slice(m.index + m[0].length))) return null;
  const n = m[1] === undefined ? 1 : (COUNT.get(m[1].toLowerCase()) ?? Number(m[1]));
  if (!Number.isInteger(n)) return null;
  const days = n * (m[2]?.toLowerCase() === 'week' ? 7 : 1);
  return /^(?:later|after)$/iu.test(m[3] ?? '') ? days : -days;
}
/** Days or a day, all of it moved by so many. */
export const movedBy = (value: string, days: number): string =>
  value.replace(/\d{4}-\d{2}-\d{2}/g, (day) => plus(day, days));

const NO_PLACE = new RegExp(
  `^(?:${MONTH}|monday|tuesday|wednesday|thursday|friday|saturday|sunday|i|me|my|the|a|an|it|you|this|that|next|today|tomorrow|please|find|check|look|compare|book|show|give|what|when|where|how|can|could|and|or|for|business|economy|first)$`,
  'iu',
);
const NAME = String.raw`\p{Lu}[\p{L}'’.-]*(?: (?:de|la|del|di|da|van|den|of|the) \p{Lu}[\p{L}'’-]*| \p{Lu}[\p{L}'’-]*)*`;
const plainName = (s: string | undefined): string | null => {
  const kept = (s ?? '')
    .split(' ')
    .filter((w, i, all) => !(NO_PLACE.test(w) && (i === 0 || i === all.length - 1)));
  const name = kept.join(' ').replace(/[.'’]+$/u, '');
  return name === '' ? null : name;
};
/** The place in some words. `side`: where one goes or where one comes from, when a task asks for both. */
function placeIn(words: string, side: 'from' | 'to' | null): string | null {
  const before =
    side === 'from' ? 'from' : side === 'to' ? 'to|in|for|near|around|at' : 'to|in|near|around|at|for';
  for (const m of words.matchAll(new RegExp(`(?<!\\p{L})(?:${before}) (${NAME})`, 'gu'))) {
    const name = plainName(m[1]);
    if (name !== null) return name;
  }
  if (side === 'from') return null;
  // "trip to lisbon", as it is typed on a phone.
  const small =
    /(?<!\p{L})(?:trip|travel\p{L}*|flights?|fly\p{L}*|go(?:ing)?|weekend|hotels?|holiday|week|drive|train) (?:to|in) (\p{Ll}{3,}(?: city)?)/u.exec(
      words,
    )?.[1];
  if (small !== undefined && !NO_PLACE.test(small)) return small;
  // "Lisbon, 12 to 19 March."
  const first = new RegExp(`^\\s*(${NAME})(?=\\s*(?:[,.;:]|$| from | \\d))`, 'u').exec(words)?.[1];
  return plainName(first);
}

const sideOf = (name: string): 'from' | 'to' | null =>
  /(?<!\p{L})(?:from|origin|start|home|departure|leaving)(?!\p{L})/iu.test(name)
    ? 'from'
    : /(?<!\p{L})(?:to|destination|goal|arrival|where)(?!\p{L})/iu.test(name)
      ? 'to'
      : null;

/** The words without the days in them, which are numbers of nothing else. */
const withoutDays = (words: string, today: Day): string =>
  withIsoDays(spelt(words), today)
    .replace(/\d{4}-\d{2}-\d{2}/g, ' ')
    .replace(new RegExp(`(?<!\\p{L})(?:${MONTH}|in) 20[2-4]\\d(?!\\d)`, 'giu'), ' ');
const BOUNDED =
  /(?<!\p{L})(?:(?:under|below|up to|at most|max(?:imum)?|(?:less|more) than|over|above|budget|höchstens|unter|bis zu)(?: (?:is|of|about|around|roughly))*)[\s:]*$/iu;
const BOUNDED_AFTER = /^ (?:max(?:imum|imal)?|tops|budget|limit|at most)(?!\p{L})/iu;
/** A part of a time, a range, a share or a name is no number by itself. */
const isPart = (words: string, n: Pick<Amount, 'start' | 'end'>): boolean =>
  /[\p{L}\p{N}:/–-]$/u.test(words.slice(0, n.start)) || /^(?:[\p{L}:%]| %|[/–-]\d)/u.test(words.slice(n.end));
const CORRECTION = /(?<!\p{L})(?:instead of|rather than)(?=[,\s])/iu;
const LINK = /(?<!\p{L})(?:or|nor|instead of|rather than)(?=[,\s])/iu;
/** "180 EUR or less" gives a limit, and no second price. */
const OR_LESS = /(?<!\p{L})or (?:less|lower|under|below|fewer|cheaper|more|higher|above|over|so)(?!\p{L})/giu;
const COMMA = /^\s*,\s*$/u;
const STRAIGHT = /^,?\s+(?:or|nor|instead of|rather than)\s+$/iu;
/** A sentence or a line of its own ends the choice. A line can also wrap around the comma or the "or". */
const ENDS = /[.!?？;](?:\s|$)|(?<!,\s*|(?<!\p{L})(?:or|nor)\s*)\n(?!\s*(?:or|nor)(?!\p{L}))/iu;

interface Group {
  amounts: Amount[];
  signed: boolean;
  numeric: boolean;
  bounded: boolean;
  counted: boolean;
  refused: boolean;
  replacement: string | null;
  after: string;
  noun: string;
}

/**
 * Which numbers compete for one answer. Any two of a kind in one sentence do as soon as an "or" stands between them,
 * whatever else does, unless each has a label of its own. So a choice that is not understood stays with the owner, and
 * nobody has to know every phrase that can come in between. A number that could be a price or a count competes as both.
 */
function amountGroups(
  text: string,
  countStarts: ReadonlySet<number> = new Set(),
  original = text,
  fields: readonly TaskInput[] = [],
): Group[] {
  const numbers = new Set<number>();
  const amounts = amountsIn(text);
  for (const m of text.matchAll(NUMBER)) {
    numbers.add(m.index);
    const value = COUNT.get(m[0].toLowerCase());
    if (value !== undefined)
      amounts.push({ value: String(value), start: m.index, end: m.index + m[0].length });
  }
  const all = amounts
    .filter((a) => a.currency !== undefined || !isPart(text, a))
    .sort((x, y) => x.start - y.start);
  // "2, 3 or 4 passengers": the noun after the last one counts for each that is joined straight to it.
  const isCount = (a: Amount): boolean =>
    a.currency === undefined &&
    (countStarts.has(a.start) || countNoun(text.slice(a.end)) || joinsCount(all.indexOf(a)));
  const joinsCount = (i: number): boolean => {
    const at = all.findIndex((x, n) => n > i && !COMMA.test(text.slice(all[n - 1]!.end, x.start)));
    return at > 0 && STRAIGHT.test(text.slice(all[at - 1]!.end, all[at]!.start)) && isCount(all[at]!);
  };
  const isPrice = (a: Amount) =>
    a.currency !== undefined || (!isCount(a) && BOUNDED.test(text.slice(0, a.start)));
  const isWord = (a: Amount) => a.currency === undefined && !/\d/u.test(text[a.start] ?? '');

  const competing = (of: Amount[], type?: 'money' | 'number'): Amount[][] => {
    // A passenger count beside a price is no other budget.
    const same = fields.filter((f) => type === undefined || f.type === type);
    const gaps = of.slice(1).map((next, i) => {
      const { end } = of[i]!;
      const gap = text.slice(end, next.start).replaceAll(OR_LESS, ' ');
      if (ENDS.test(gap)) return 'apart';
      if (COMMA.test(gap)) return 'listed';
      const isOther = () =>
        anotherField(
          same,
          text.slice(0, of[i]!.start),
          original.slice(end, next.start),
          text.slice(next.end),
        );
      return LINK.test(gap) && !isOther() ? 'linked' : 'apart';
    });
    // "180, 200 or 220 EUR": only the "or" tells that the comma before it belongs to a list.
    for (let i = gaps.length - 2; i >= 0; i--)
      if (gaps[i] === 'listed' && gaps[i + 1] === 'linked') gaps[i] = 'linked';
    const groups: Amount[][] = [];
    for (const [i, a] of of.entries())
      if (i > 0 && gaps[i - 1] === 'linked') groups.at(-1)!.push(a);
      else groups.push([a]);
    return groups;
  };
  const prices = competing(
    all.filter((a) => !isCount(a) && !isWord(a)),
    'money',
  ).filter((g) => g.some(isPrice));
  const counts = competing(
    all.filter((a) => !isPrice(a)),
    'number',
  ).filter((g) => g.some(isCount));
  const placed = new Set([...prices, ...counts].flat());
  const free = competing(all.filter((a) => !placed.has(a)));

  const groupOf = (of: Amount[], counted: boolean): Group => {
    const [first, last] = [of[0]!, of.at(-1)!];
    const before = bare(text.slice(0, first.start)).replace(/\s+/gu, ' ');
    const after = text.slice(last.end);
    const signed = of.some((a) => a.currency !== undefined);
    const isCorrection = of.length === 2 && CORRECTION.test(text.slice(first.end, last.start));
    return {
      ...{ amounts: of, signed, counted, after },
      numeric: !signed && of.every((a) => numbers.has(a.start)),
      bounded:
        !counted && (of.some((a) => BOUNDED.test(text.slice(0, a.start))) || BOUNDED_AFTER.test(after)),
      refused: NOT_THIS.test(before) && !/(?:less|more) than $/iu.test(before),
      replacement: isCorrection ? text.slice(first.start, first.end) : null,
      noun: counted ? of.map((a) => /^[ -]\p{L}+/u.exec(text.slice(a.end))?.[0] ?? '').join('') : '',
    };
  };
  return [
    ...prices.map((g) => groupOf(g, false)),
    ...counts.map((g) => groupOf(g, true)),
    ...free.map((g) => groupOf(g, false)),
  ].sort((x, y) => x.amounts[0]!.start - y.amounts[0]!.start);
}

/** One span per answer, including every alternative and both sides of a correction. */
export function amountSpans(
  text: string,
  counts: ReadonlySet<number>,
  original: string,
  fields: readonly TaskInput[],
) {
  const groups = amountGroups(text, counts, original, fields);
  return groups.map(({ amounts, counted, signed, bounded }, index) => {
    const previous = groups[index - 1];
    // "Not EUR 180, EUR 200": keep the label, but only the first group is refused.
    let start = amounts[0]!.start;
    if (previous?.refused && !previous.counted && !counted) {
      const end = previous.amounts.at(-1)!.end;
      if (COMMA.test(text.slice(end, start))) start = previous.amounts[0]!.start;
    }
    return { start, end: amounts.at(-1)!.end, priced: signed || bounded };
  });
}

/** Neither a count nor a fixed choice can be taken from the words of a price. */
function withoutPrices(text: string): string {
  const prices = amountGroups(text)
    .filter((g) => g.signed || g.bounded)
    .flatMap((g) => g.amounts);
  return prices.reduce((w, a) => w.slice(0, a.start) + ' '.repeat(a.end - a.start) + w.slice(a.end), text);
}

/** What some words give for an input. `isDoubtful`: more than one value could be meant, so nothing is taken. */
export interface Read {
  value: string | null;
  isDoubtful: boolean;
}
const NOTHING: Read = { value: null, isDoubtful: false };
const sure = (value: string | null): Read => ({ value, isDoubtful: false });
type Reading = Read & { replacement?: string };
/** The one value of several that are said with the same strength. The same one said twice is one. */
function onlyOf(values: readonly string[]): Read {
  const [first, ...others] = values;
  if (first === undefined) return NOTHING;
  const plain = (v: string): string => v.replace(/^[\d.]+/, (n) => String(Number(n)));
  return others.every((v) => plain(v) === plain(first)) ? sure(first) : { value: null, isDoubtful: true };
}

/** "For 2" and "at 7" are people and an hour. */
const FOR_OR_AT = /(?<!\p{L})(?:for|at|für|um) $/iu;
/**
 * The money that is meant: a bound with its currency, else what has a currency, else a bound, else a number that counts
 * nothing.
 */
function moneyIn(words: string, today: Day): Reading {
  const text = withoutDays(words, today);
  if (amountsIn(text).some((a) => a.unclear)) return { value: null, isDoubtful: true };
  const possible = amountGroups(text).filter(
    (g) => g.signed || (!g.counted && g.amounts.every((a) => /\d/u.test(text[a.start] ?? ''))),
  );
  const all = possible.filter((g) => !g.refused);
  const withSign = all.filter((g) => g.signed);
  const free = all.filter((g) =>
    g.amounts.some((a) => a.value.length > 2 || !FOR_OR_AT.test(text.slice(0, a.start))),
  );
  const bounded = (of: typeof all) => of.filter((g) => g.bounded);
  const strongest = [bounded(withSign), withSign, bounded(all), free].find((x) => x.length > 0) ?? [];
  const values = strongest.flatMap((g) => g.amounts.map(priceOf));
  if (!values.length && possible.some((g) => g.refused)) return { value: null, isDoubtful: true };
  return readingOf(values, strongest);
}

/** Figures that are no price by themselves: a time, a share, a length of time, a few people. */
const NO_PRICE =
  /^(?::\d|\s?%|[ -](?:minutes?|hours?|days?|nights?|weeks?|months?|years?|stars?|km|miles?)(?!\p{L}))/iu;
/**
 * The prices that some words could mean, each once: also the other end of a range and a bare figure beside a price. What
 * is refused or counted is none. `isCounting`: a number is asked for as well, so a small bare figure may be that.
 */
export function pricesIn(words: string, today: Day, isCounting: boolean): Set<number> {
  const text = withoutDays(words, today);
  const groups = amountGroups(text);
  const none = groups.filter((g) => g.counted || g.refused).flatMap((g) => g.amounts);
  const amounts = amountsIn(text);
  const found = new Set<number>();
  for (const m of text.matchAll(/\d+(?:[.,]\d+)*/gu)) {
    const end = m.index + m[0].length;
    const isIn = (a: Amount): boolean => a.start < end && m.index < a.end;
    if (
      none.some(isIn) ||
      NO_PRICE.test(text.slice(end)) ||
      /[\p{Script=Latin}:]$/u.test(text.slice(0, m.index))
    )
      continue;
    const amount = amounts.find(isIn);
    const isSmall = amount?.currency === undefined && m[0].length <= 2;
    if (isSmall && (isCounting || countNoun(text.slice(end)) || FOR_OR_AT.test(text.slice(0, m.index))))
      continue;
    found.add(Number(amount?.value ?? m[0].replaceAll(/[.,]/gu, '')));
  }
  return found;
}

/** Only a single correction, with no competing answer, can go to the writer. */
function readingOf(values: string[], groups: { replacement: string | null }[]): Reading {
  const read = onlyOf(values);
  const replacement = groups.length === 1 && groups[0]?.replacement;
  return read.isDoubtful && replacement ? { ...read, replacement } : read;
}

const NUMBER = new RegExp(
  `(?<![\\p{L}\\p{N}.,:/–-]|(?<!\\p{L})(?:at|um) )(\\d+(?:[.,]\\d+)*|${[...COUNT.keys()].join('|')})(?![\\p{L}\\p{N}:%]|[.,/–-]\\d)`,
  'giu',
);
const LASTS = /^[ -](?:minutes?|hours?|days?|nights?|weeks?|months?|years?|stars?|km|miles?)(?!\p{L})/iu;
/** The number that counts what the input is called, else the only one that can. Money and a time are none. */
function numberIn(name: string, words: string, today: Day): Reading {
  const { text: rest, counts } = numericText(withoutDays(words, today), [{ name, type: 'number' }]);
  const wanted = meant(name);
  const found = amountGroups(rest, counts).flatMap((g) => {
    if (!g.numeric || g.bounded) return [];
    const { amounts, after, noun } = g;
    const beside = meant(noun + (/^[ -]\p{L}+(?: \p{L}+)?/u.exec(after)?.[0] ?? ''));
    const isNamed = counts.has(amounts[0]!.start) || [...beside].some((w) => wanted.has(w));
    // "The best one" counts nothing.
    const first = amounts[0]!;
    const said = rest.slice(first.start, first.end);
    const isWord = /^one$/iu.test(said) && !g.counted && rest.trim().replace(/[.!]+$/u, '') !== said;
    if (!isNamed && (isWord || LASTS.test(after))) return [];
    return [{ ...g, isNamed, values: amounts.map((a) => a.value) }];
  });
  const offered = found.filter((g) => !g.refused);
  if (!offered.length && found.length) return { value: null, isDoubtful: true };
  const named = offered.filter((g) => g.isNamed);
  if (named.length > 0)
    return readingOf(
      named.flatMap((g) => g.values),
      named,
    );
  const only = readingOf(
    offered.flatMap((g) => g.values),
    offered,
  );
  // "2 friends or 3 colleagues" for a number of rooms: both count something else, and nothing was said of it.
  return only.isDoubtful && !onlyOf(offered.flatMap((g) => (g.counted ? [] : g.values))).isDoubtful
    ? NOTHING
    : only;
}

const JOIN = '(?:or|nor|and|oder|und)';
const QUALIFIER = '(?:at|with|from|for|the|a|an|my|our|your|this|that|either)';
const CONTINUATION = new RegExp(String.raw`^,?\s*${JOIN}(?:\s+${QUALIFIER})*$`, 'iu');
export const continuesRefusal = (between: string): boolean => CONTINUATION.test(between.trim());

/** A comma ends a refusal unless a conjunction carries it on, as in "neither Hertz, nor Sixt". */
const REFUSAL = String.raw`(?<!\p{L}|(?:why|if) )(?:not|never|without|except|neither|instead of|than|nicht|kein\p{L}*|ohne)`;
export const NOT_THIS = new RegExp(`${REFUSAL}(?: +${QUALIFIER}| +${JOIN}| *, *${JOIN})* +$`, 'iu');
/** The one of the fixed choices that is named. Of two nobody but the owner can say which. */
function choiceIn(choices: readonly string[], words: string): Read {
  const all = choices.filter((c) => c.trim() !== '').toSorted((a, b) => b.length - a.length);
  const namedAs = (form: (c: string) => string): { choice: string; isWanted: boolean }[] => {
    // "Premium economy" does not name "economy" as well.
    let rest = words;
    const found: { choice: string; at: number; end: number }[] = [];
    for (const choice of all)
      rest = rest.replace(new RegExp(form(RegExp.escape(choice)), 'giu'), (m: string, at: number) => {
        found.push({ choice, at, end: at + m.length });
        return ' '.repeat(m.length);
      });
    // Keep earlier choices visible here. "Not for\nHertz" wraps a refusal, "Not Hertz\nSixt" ends one.
    let refusedUntil: number | undefined;
    found.sort((a, b) => a.at - b.at);
    return found.map(({ choice, at, end }) => {
      const before = bare(words.slice(0, at)).replace(/\s+/gu, ' ');
      const continued = refusedUntil !== undefined && continuesRefusal(bare(words.slice(refusedUntil, at)));
      const refused = continued || NOT_THIS.test(before);
      refusedUntil = refused ? end : undefined;
      return { choice, isWanted: !refused };
    });
  };
  const whole = namedAs((c) => `(?<![\\p{L}\\p{N}])${c}(?:e?s)?(?![\\p{L}\\p{N}])`);
  const named = whole.length > 0 ? whole : namedAs((c) => c);
  const [only, ...others] = new Set(named.flatMap((x) => (x.isWanted ? [x.choice] : [])));
  // "Not Hertz" speaks of it and names none that is wanted.
  if (only === undefined || others.length > 0) return { value: null, isDoubtful: named.length > 0 };
  return sure(only);
}

type Wanted = Pick<TaskInput, 'name' | 'type' | 'choices'>;
/** What some words of the owner give for one input, read by code alone (rule 24 of the lane). Null: nothing sure. */
export const valueIn = (input: Wanted, words: string, today: Day): string | null =>
  readIn(input, words, today).value;
/** The same, with whether the words speak of it without saying which value is meant. */
export function readIn(input: Wanted, words: string, today: Day): Read {
  const { value, isDoubtful } = readForReply(input, words, today);
  return { value, isDoubtful };
}
export function readForReply(input: Wanted, words: string, today: Day): Reading {
  if (input.type === 'money') return moneyIn(numericText(words, [input]).text, today);
  if (input.type === 'number') return numberIn(input.name, words, today);
  if (input.type === 'choice') return choiceIn(input.choices ?? [], withoutPrices(words));
  return sure(plainlyIn(input, input.type, words, today));
}
function plainlyIn(
  input: Wanted,
  type: Exclude<TaskInput['type'], 'money' | 'number' | 'choice'>,
  words: string,
  today: Day,
): string | null {
  switch (type) {
    case 'days':
      return spanIn(words, today);
    case 'date':
      return daysOf(words, today)[0] ?? null;
    case 'airport': {
      const place = placeIn(words, sideOf(input.name));
      return (
        (place === null ? null : airportIn(place)) ?? (sideOf(input.name) === null ? airportIn(words) : null)
      );
    }
    case 'place':
      return placeIn(words, sideOf(input.name));
    case 'person':
      return plainName(
        new RegExp(`(?<!\\p{L})(?:with|for|to|about|from|meet(?:ing)?|call) (${NAME})`, 'u').exec(words)?.[1],
      );
    case 'text':
      return /["“„]([^"”“]{2,300})["”“]/u.exec(words)?.[1] ?? null;
  }
}
