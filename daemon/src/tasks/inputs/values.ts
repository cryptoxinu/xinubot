import { type Day, withIsoDays } from '../../memory/dates.ts';
import { bare } from '../../memory/tombstones.ts';
import type { TaskInput } from '../schema/types.ts';
import { type Amount, COUNT, COUNTS, amountsIn } from '../teach/checks.ts';
import { meant } from '../teach/words.ts';
import { airportIn } from './airports.ts';
import { anotherField, modifierCount, numericText, qualifiesAmount } from './labels.ts';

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
const LINK = /\b(?:or|nor|oder|instead of|rather than|statt)(?=[, ])/iu;
const WORD = /^[\p{L}\p{M}]+(?:['’‐‑-][\p{L}\p{M}]+)*$/u;
const COMMA = /^\s*,\s*$/u;

/** A conjunction can join words within a qualifier. At either end it starts a separate clause. */
function linkBetween(
  gap: string,
  differentUnits: boolean,
  fields: readonly TaskInput[],
  before: string,
  after: string,
) {
  const link = LINK.exec(gap);
  if (!link) return null;
  // Find the connective first. A count noun or a whole phrase can qualify the first amount.
  const left = gap
    .slice(0, link.index)
    .replace(/^-|, *$/gu, '')
    .trim();
  if (left && !left.split(' ').every((word) => WORD.test(word))) return null;
  const qualifier = gap.slice(link.index + link[0].length);
  const words = qualifier.split(/[ ,()]+/u).filter(Boolean);
  const conjunction = /^(?:and|und)$/iu;
  if (/\b(?:and|und)\b/iu.test(left) && (differentUnits || !qualifiesAmount(left))) return null;
  if (conjunction.test(words[0] ?? '') || conjunction.test(words.at(-1) ?? '')) return null;
  // A bound can qualify the second alternative without starting a new answer.
  const join = words.findIndex((word) => conjunction.test(word));
  if (join >= 0) {
    const between = words.slice(join + 1).join(' ');
    if (differentUnits || anotherField(fields, before, between, after)) return null;
  }
  if (!words.every((word) => WORD.test(word))) return null;
  return { noun: left, correction: !/^(?:or|nor|oder)$/iu.test(link[0]) };
}

/** Join the numbers before deciding what they count. A currency, bound or noun may be said only once. */
function amountGroups(
  text: string,
  countStarts: ReadonlySet<number> = new Set(),
  original = text,
  fields: readonly TaskInput[] = [],
) {
  const amounts = amountsIn(text);
  const numbers = new Set<number>();
  for (const m of text.matchAll(NUMBER)) {
    numbers.add(m.index);
    const value = COUNT.get(m[0].toLowerCase());
    if (value === undefined) continue;
    amounts.push({ value: String(value), start: m.index, end: m.index + m[0].length });
  }
  const canBePrice = (a: Amount) =>
    a.currency !== undefined ||
    (!countStarts.has(a.start) && /\d/u.test(text[a.start] ?? '') && !isPart(text, a));
  // Read back from "or 4 passengers". Only then do we know that earlier commas belong to a list.
  const groups: { amounts: Amount[]; correction: boolean; noun: string; signed: boolean }[] = [];
  amounts.sort((x, y) => x.start - y.start);
  while (amounts.length) {
    const a = amounts.pop()!;
    if (a.currency === undefined && isPart(text, a)) continue;
    const group = groups.at(-1);
    const next = group?.amounts.at(-1);
    // Keep colons and dashes here. A new field cannot be a qualifier of the previous amount.
    const gap = next ? original.slice(a.end, next.start) : '';
    const after = group ? text.slice(group.amounts[0]!.end) : '';
    const counts = group && !group.signed && (group.noun !== '' || COUNTS.test(after));
    // Either offer can supply the currency. In "180 EUR for 2 passengers or 3 passengers"
    // the second noun instead joins the counts, leaving a single price.
    const prior = amounts.at(-1);
    const hasCurrency = prior?.currency !== undefined || group?.signed;
    const prefix =
      prior && next && hasCurrency && !counts && canBePrice(prior) && canBePrice(next)
        ? original.slice(prior.end, a.start)
        : '';
    const qualified = prefix && modifierCount(prefix, a, gap) ? prior : undefined;
    const candidate = qualified ?? a;
    const before = text.slice(0, candidate.start);
    const price = candidate.currency !== undefined || BOUNDED.test(before);
    const differentUnits = Boolean((price && counts) || (group?.signed && countStarts.has(candidate.start)));
    const between = (qualified ? prefix + gap : gap).replace(/\s+/gu, ' ');
    const link = linkBetween(between, differentUnits, fields, before, after);
    if (group && link) {
      if (qualified) amounts.pop();
      group.amounts.push(candidate);
      group.signed ||= candidate.currency !== undefined;
      group.correction = link.correction;
      if (link.noun) group.noun = link.noun;
      continue;
    }
    // A comma can extend a list, but cannot turn a labelled count into a price or vice versa.
    if (group && group.amounts.length > 1 && !group.correction && !differentUnits && COMMA.test(gap)) {
      group.amounts.push(a);
      group.signed ||= a.currency !== undefined;
      continue;
    }
    groups.push({ amounts: [a], correction: false, noun: '', signed: a.currency !== undefined });
  }
  return groups.reverse().map(({ amounts, correction, noun, signed }) => {
    amounts.reverse();
    const first = amounts[0]!;
    const last = amounts.at(-1)!;
    const before = bare(text.slice(0, first.start)).replace(/\s+/gu, ' ');
    const after = text.slice(last.end);
    const numeric = !signed && amounts.every((a) => numbers.has(a.start));
    // A currency is stronger evidence than a word following the amount, such as "instead".
    const counted = !signed && (countStarts.has(first.start) || noun !== '' || COUNTS.test(after));
    const bounded = !counted && (BOUNDED.test(before) || BOUNDED_AFTER.test(after));
    const refused = NOT_THIS.test(before) && !/(?:less|more) than $/iu.test(before);
    const replacement = correction && amounts.length === 2 ? text.slice(first.start, first.end) : null;
    return { amounts, signed, numeric, bounded, counted, refused, replacement, after, noun };
  });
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
    return { start, end: amounts.at(-1)!.end, counted, priced: signed || bounded };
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

/**
 * The money that is meant: a bound with its currency, else what has a currency, else a bound, else a number that counts
 * nothing.
 */
function moneyIn(words: string, today: Day): Reading {
  const text = withoutDays(words, today);
  const possible = amountGroups(text).filter(
    (g) => g.signed || (!g.counted && g.amounts.every((a) => /\d/u.test(text[a.start] ?? ''))),
  );
  const all = possible.filter((g) => !g.refused);
  const withSign = all.filter((g) => g.signed);
  // "For 2" and "at 7" are people and an hour.
  const forOrAt = /(?<!\p{L})(?:for|at|für|um) $/iu;
  const free = all.filter((g) =>
    g.amounts.some((a) => a.value.length > 2 || !forOrAt.test(text.slice(0, a.start))),
  );
  const bounded = (of: typeof all) => of.filter((g) => g.bounded);
  const strongest = [bounded(withSign), withSign, bounded(all), free].find((x) => x.length > 0) ?? [];
  const values = strongest.flatMap((g) =>
    g.amounts.map((a) => [a.value, a.currency].filter(Boolean).join(' ')),
  );
  if (!values.length && possible.some((g) => g.refused)) return { value: null, isDoubtful: true };
  return readingOf(values, strongest);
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
const REFUSAL = String.raw`(?<!\p{L}|(?:why|if) )(?:not|never|without|except|neither|instead of|than|nicht|kein\p{L}*|ohne|statt)`;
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
