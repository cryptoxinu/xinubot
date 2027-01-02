import type { Act, RuleCheck, TaskRule, TaskSource } from '../schema/types.ts';
import {
  NO,
  SENTENCE,
  actsNamed,
  bannedActs,
  inOrder,
  nameless,
  saysNo,
  saysOnly,
  siteBansIn,
} from './bans.ts';
import { COMMA, hostsIn, meant } from './words.ts';

const NEVER =
  /(?<!\p{L})(?:never|do not|don't|don’t|no|nothing|without|nie|niemals|nicht|nichts|nunca)(?!\p{L})/iu;
const ASK =
  /(?<!\p{L})(?:ask|check with|confirm with|tell) me (?:first )?(?:before|first)|(?:ask|check with|confirm with) me .*\bbefore\b|before (?:you )?.+(?:ask|check with|confirm with) me|without (?:asking|my (?:ok|okay|yes))/iu;
/** Words by which a result is ordered or bounded, and the field that they mean. */
const FIELD: readonly [RegExp, string][] = [
  [/(?<!\p{L})total(?: price| cost)?(?!\p{L})/iu, 'total'],
  [/(?<!\p{L})(?:price|cost|fare|cheap(?:er|est)?|expensive|preis|precio)(?!\p{L})/iu, 'price'],
  [/(?<!\p{L})(?:duration|fast(?:er|est)?|quick(?:er|est)?|short(?:er|est)?)(?!\p{L})/iu, 'duration'],
  [/(?<!\p{L})(?:distance|near(?:er|est)?|clos(?:er|est))(?!\p{L})/iu, 'distance'],
  [/(?<!\p{L})(?:rating|best rated|stars?)(?!\p{L})/iu, 'rating'],
];
const fieldIn = (words: string): string | undefined => FIELD.find(([form]) => form.test(words))?.[1];
// Keep separators inside the number. In "EUR 180, EUR 200" the comma ends the first price.
// A currency and its amount share a line. A count on the next line starts a separate answer.
const MONEY =
  /(?:(€|(?<!\p{L})(?:[a-z]{1,3})?\$|£|(?<![\p{L}\p{N}])(?:eur|usd|gbp|chf|cad|aud|nzd))[\p{Zs}\t]*)?(\d+(?:[.,]\d+)*)(?:[\p{Zs}\t]*(€|\$|£|euros?|eur|dollars?|usd|pounds?|gbp|francs?|chf|cad|aud|nzd))?(?![\d\p{L}])/giu;
const CURRENCY: readonly [RegExp, string][] = [
  [/^(?:€|euros?|eur)$/i, 'EUR'],
  [/^(?:(?:us)?\$|dollars?|usd)$/i, 'USD'],
  [/^(?:ca?\$|cad)$/i, 'CAD'],
  [/^(?:au?\$|aud)$/i, 'AUD'],
  [/^(?:nz\$|nzd)$/i, 'NZD'],
  [/^(?:£|pounds?|gbp)$/i, 'GBP'],
  [/^(?:francs?|chf)$/i, 'CHF'],
];

/** "1,200.50" and "1.200,50" as a decimal text; null for what is no number. */
export function decimalOf(said: string): string | null {
  const digits = said
    .replace(/[.,](?=\d{3}(?:\D|$))/g, '')
    .replace(',', '.')
    .replace(/\.$/, '');
  return /^\d+(?:\.\d+)?$/.test(digits) ? digits : null;
}
/** A number in words that can be an amount, as a decimal text with its currency, and where it stands. */
export interface Amount {
  value: string;
  currency?: string;
  period?: string;
  unclear?: true;
  start: number;
  end: number;
}
export const priceOf = (a: Amount): string => [a.value, a.currency, a.period].filter(Boolean).join(' ');
const PERIOD =
  /^(?:[ \t]+(?:per|a|each)[ \t]+|[ \t]*\/[ \t]*)(?:night|day|week|month|year|hour|person|passenger|room|trip|ticket|leg)\b/iu;
export const amountsIn = (words: string): Amount[] =>
  [...words.matchAll(MONEY)].flatMap((m): Amount[] => {
    const value = decimalOf(m[2] ?? '');
    if (value === null) return [];
    const code = (sign: string) => CURRENCY.find(([form]) => form.test(sign))?.[1];
    const prefix = code(m[1] ?? '');
    const suffix = code(m[3] ?? '');
    // A plain dollar sign can introduce any dollar currency. Two specific currencies must agree.
    const currency = suffix ?? prefix;
    const qualifies = m[1] === '$' && ['USD', 'CAD', 'AUD', 'NZD'].includes(suffix ?? '');
    const conflict =
      m[1] !== undefined &&
      (prefix === undefined || (suffix !== undefined && suffix !== prefix && !qualifies));
    const end = m.index + m[0].length;
    const period = PERIOD.exec(words.slice(end))?.[0] ?? '';
    return [
      {
        value,
        start: m.index,
        end: end + period.length,
        ...(conflict || (period === '' && /^\s*(?:per\b|\/\s*\p{L})/iu.test(words.slice(end)))
          ? { unclear: true as const }
          : {}),
        ...(currency === undefined ? {} : { currency }),
        ...(period === '' ? {} : { period: period.trim() }),
      },
    ];
  });

/** Small numbers as people say them. */
export const COUNT = new Map(
  'one two three four five six seven eight nine ten eleven twelve'
    .split(' ')
    .map((w, i): [string, number] => [w, i + 1]),
);
/** "2 passengers", and not "900 in total": what comes after the number says what it counts. */
export const COUNTS =
  /^[ -](?!(?:max(?:imum|imal)?|tops|budget|limit|most|or|in|total|altogether|overall|all|each|per|a|an|and|at|for|from|to|on|is|would|with|please|the|if|but|as|und|oder|für|pro|insgesamt)(?!\p{L}))\p{L}/iu;

const SIDES = {
  above:
    'above|over|more than|higher than|longer than|larger than|bigger than|exceed(?:s|ing)?|über|mehr als',
  below:
    'under|below|less than|fewer than|lower than|cheaper than|shorter than|smaller than|unter|weniger als',
  least: 'at least|min(?:imum)?|mindestens',
  most: 'at most|max(?:imum)?|up to|within|bis zu|höchstens',
};
type Side = keyof typeof SIDES;
/** The words that bound the number right after them. */
const BEFORE = new RegExp(
  `(?<!\\p{L})(?:${Object.entries(SIDES)
    .map(([side, forms]) => `(?<${side}>${forms})`)
    .join('|')})(?!\\p{L})` +
    '(?:[\\s.:]|(?:a|an|the|total|price|cost|budget|rating|of|is|about|around|roughly)(?!\\p{L}))*$',
  'iu',
);
/** "4 stars or more", "900 euros max". A bound of the next number is none of this one. */
const AFTER =
  /^,? (?:(?<least>(?:and|or|und|oder) (?:up|upwards?|above|over|more|higher|better|mehr)|min(?:imum)?|at least|upwards?)|(?<most>(?:and|or|und|oder) (?:under|below|less|fewer|lower|cheaper|weniger)|max(?:imum)?|at most|tops))(?!\p{L}|\s*(?:than(?!\p{L})|[€$£\d]))/iu;
const FROM = /(?<!\p{L})from\s+$/iu;
const sideOf = (m: RegExpExecArray | null): Side[] =>
  (Object.keys(SIDES) as Side[]).filter((side) => m?.groups?.[side] !== undefined);

/** What a number counts, by the word beside it. An hour has none here: the value of a limit has no room for its unit. */
const UNIT: readonly [RegExp, string][] = [
  [/^[ -](?:stars?|sterne?n?)(?!\p{L})/iu, 'rating'],
  [/^[ -](?:stops?|stopovers?|layovers?)(?!\p{L})/iu, 'stops'],
  [/^[ -](?:people|persons?|guests?|adults?|travell?ers?|passengers?|personen)(?!\p{L})/iu, 'people'],
];
/** These are counted in whole numbers: fewer than 2 stops is 1 at most. */
const WHOLE = ['stops', 'people'];
function measured(words: string, a: Amount, unit: string | undefined): string | undefined {
  const named = FIELD.filter(([form]) => form.test(words)).map(([, field]) => field);
  if (a.currency !== undefined) return named.includes('total') ? 'total' : 'price';
  const rest = words.slice(a.end);
  // "Two and a half" is not 2.
  if (unit !== undefined || COUNTS.test(rest) || /^(?:\s?[%:/–-]| and (?:a|one)(?!\p{L}))/iu.test(rest))
    return unit;
  const [field, ...more] = named.includes('total') ? named.filter((f) => f !== 'price') : named;
  return more.length === 0 && ['price', 'total', 'rating'].includes(field ?? '') ? field : undefined;
}

/** "Never go", "no less", "skip hotels": what comes after these words is refused. */
const REFUSED =
  /(?<!\p{L})(?:never|do not|\p{L}+n['’]t|cannot|not|no|nothing|skip|leave out|exclude|avoid|ignore|nie|niemals|nicht|nichts|kein\p{L}*|nunca)(?!\p{L})/iu;
const KEPT =
  /(?<!\p{L})(?:only|just|always|must|stay|stick to|keep|want|show|find|look for|pick|choose|nur|immer)(?!\p{L})/iu;
/** Words that can stand between "never" or "only" and the bound without being what is refused or kept. */
const PLAIN =
  /^(?:\s|(?:me|us|you|it|a|an|any|the|my|to|for|that|which|is|are|be|at|of|or|with|ever|even|please|rated|priced|costs?|costing|go|going|pay|spend|book|buy|reserve|take|pick|choose|show|give|offer|suggest|list|look|search|find|accept|send|propose|recommend|get|use|include|want|stay|drop|anything|something|things?|ones?|hotels?|hostels?|flights?|fares?|tickets?|rooms?|places?|options?|results?|offers?|deals?|cars?|apartments?|flats?|houses?|restaurants?|tables?|trips?|items?|products?|gifts?|wines?|prices?|total|rating|zeig|buche)(?!\p{L}))*$/iu;
/** "Not only", "everything except": what follows is neither refused nor all that is wanted. */
const HEDGED =
  /(?<!\p{L})(?:(?:not|never|nicht|\p{L}+n['’]t) (?:only|just|always|nur|immer)|except|without|instead of|außer|ohne)(?!\p{L})/iu;
/** "Tell me when it is under 200 euros" is no limit. "When I ask for a gift" only says when the rule is meant. */
const CONDITION =
  /(?<!\p{L})(?:(?:if|when|whenever|once|wenn|falls)(?! (?:I|we|ich|wir)(?!\p{L}))|(?<!(?:I|we) )ask|warn|alert|notify|let me know)(?!\p{L})/iu;
/** "Under 4 stars is too shabby", "under 4 stars: no": something is said of what was bounded. */
const SAID_OF =
  /^(?: (?:is|are|isn['’]t|aren['’]t|needs?|means?|gets?|will|won['’]t|can|cannot|can['’]t|does|doesn['’]t|do|don['’]t|must|should|ist|sind|geht)(?!\p{L})|[\s,:;–-]*(?:no|never|skip|ignore|avoid|forget|leave out|nein|nie)(?: (?:it|them|that|those|thanks|way))*[\s.!]*$)/iu;
/** A clause that begins like this stands by itself, whatever the one before it refuses. */
const ALONE =
  /^\s*(?:$|(?:stay|keep|stick|go|only|just|always|must|show|look|find|pick|choose|take|nur|immer)(?!\p{L}))/iu;
const CLAUSE = new RegExp(
  String.raw`[;:!?\n]|\.(?!\d)|${COMMA}|(?<!\p{L}|(?:between|zwischen) (?:(?! (?:and|und) ).){1,40} )(?:and|but|unless|und|aber)(?!\p{L})`,
  'iu',
);
/** The clause that a bound stands in: what is said before it, and after it. */
const clauseOf = (before: string, tail: string): string =>
  `${before.split(CLAUSE).at(-1) ?? ''} … ${tail.split(CLAUSE)[0] ?? ''}`;

/** Which way a bound goes. `either`: it can be read both ways. `none`: it is clear, and no limit can say it. */
type Way = 'min' | 'max' | 'either' | 'none';
/** By what stands before the bound and after its number. */
function wayOf(side: Side, before: string, tail: string): Way {
  const isUp = side === 'above' || side === 'least';
  const clause = before.split(CLAUSE).at(-1) ?? '';
  if (HEDGED.test(clause)) return 'either';
  const refused = REFUSED.exec(clause);
  if (refused !== null) {
    // A limit holds its own number in, so "nothing from 4 up" cannot be said by one.
    const isStrict = side === 'above' || side === 'below';
    if (!isStrict) return 'none';
    if (!PLAIN.test(clause.slice(refused.index + refused[0].length))) return 'either';
    return isUp ? 'max' : 'min';
  }
  // "Skip motels and hotels under 4 stars": the "skip" may be meant for both.
  if (!ALONE.test(clause) && REFUSED.test(before.split(SENTENCE).at(-1) ?? '')) return 'either';
  if (SAID_OF.test(tail)) return 'either';
  if (side === 'above' && !/^ (?:only|nur)(?!\p{L})/iu.test(tail)) {
    const kept = KEPT.exec(clause);
    if (kept === null || !PLAIN.test(clause.slice(kept.index + kept[0].length))) return 'either';
  }
  return isUp ? 'min' : 'max';
}

interface Bound {
  /** What is bounded. Without it no limit can be made. */
  field?: string;
  way: Way;
  /** Of a limit: with its currency, and by one more or less where whole numbers are counted. */
  value: string;
  isRefused: boolean;
  /** An hour of the day, and no amount. */
  isClock?: boolean;
  /** The number with what it counts, as it was said: "4 stars". And the same as a limit holds it. */
  said: string;
  number: string;
  /** The rule says nothing else. */
  isAll: boolean;
  start: number;
  clause: string;
}
/** A number in words that code does not count: "thirty", "a hundred", "half an hour". */
const LARGE =
  /(?<![\p{L}\p{N}-]|\d )(?:thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|half|dozen)(?!\p{L})/giu;
/** "Before 8 am", "not after 22:00". Without a sign of an hour it has to end there: "before 8". */
const CLOCK =
  /(?<!\p{L})(?:(?:before|after|until|till|by|from|between|earlier than|later than|vor|nach|ab|bis) (?:\d{1,2}(?::\d{2})?\s?(?:am|pm|a\.m\.|p\.m\.|o['’]clock|uhr)|\d{1,2}:\d{2}|noon|midnight)|(?:before|after|earlier than|later than|vor|nach) \d{1,2}(?=\s*(?:[.,;!]|$)))(?![\p{L}\d])/giu;
const LASTS = /^[ -](?:h|hrs?|hours?|mins?|minutes?|days?|nights?|weeks?|months?|stunden?|tage?)(?!\p{L})/iu;
/** "Only one stop", "exactly 4 stars": neither the least nor the most, and a limit all the same. */
const EXACT = /(?<!\p{L})(?:only|exactly|just|precisely|nur|genau)\s+$/iu;
/** Whether two numbers beside each other are the ends of one range: "between 100 and 200 dollars". */
function isRangeOf(words: string, a: Amount, b: Amount | undefined): boolean {
  if (b === undefined) return false;
  const [before, gap, rest] = [words.slice(0, a.start), words.slice(a.end, b.start), words.slice(b.end)];
  if (/(?<!\p{L})(?:between|zwischen)\s+$/iu.test(before))
    return /^(?:[ -]\p{L}+)?\s+(?:and|und)\s+$/iu.test(gap);
  const isOne = FROM.test(before) || b.currency !== undefined || UNIT.some(([form]) => form.test(rest));
  return isOne && /^(?:[ -]\p{L}+)?\s*(?:to|till|until|bis|[-–—])\s*$/iu.test(gap);
}
const CURRENCY_WORD = /^ (?:euros?|dollars?|pounds?|francs?)(?!\p{L})/iu;
const SPELT = new RegExp(`(?<![\\p{L}\\p{N}-])(?:${[...COUNT.keys()].join('|')})(?![\\p{L}\\p{N}])`, 'giu');
/** "10h" as "10 h". */
const apart = (words: string): string =>
  words.replace(/(?<![\p{L}\p{N}.,:/-])(\d+(?:[.,]\d+)?)(h|hrs?|mins?|k|km|kg)(?![\p{L}\p{N}])/giu, '$1 $2');
/** "At most one stop" with its number in digits. "The best one" counts nothing and stays. */
const inDigits = (words: string): string =>
  apart(words).replace(SPELT, (w: string, at: number, all: string) => {
    const rest = all.slice(at + w.length);
    const isNumber =
      BEFORE.test(all.slice(0, at)) || CURRENCY_WORD.test(rest) || UNIT.some(([form]) => form.test(rest));
    return isNumber ? String(COUNT.get(w.toLowerCase())) : w;
  });
/** A sign of a language that code does not read. Some of its words look like known ones: "inte under 900" is no maximum. */
const FOREIGN =
  /(?!\p{Script=Latin})\p{L}|(?<!\p{L})(?:nunca|jamás|siempre|más|menos|hasta|máximo|mínimo|precio|pero|para|jamais|toujours|moins|plus d[eu]|pas|jusqu['’]?\p{L}*|avec|nooit|niet|geen|altijd|minder|meer dan|hoogstens|minstens|onder|boven|inte|ikke|aldrig|aldri|alltid|högst|mindre|endast|não|sempre|preço|até|abaixo|acima|mais de|più|meno|fino|sotto|sopra|prezzo|almeno|massimo|nigdy|najwyżej|więcej|mniej|tylko|asla|en fazla|en az)(?!\p{L})/iu;
/** The words of those that bound something, for a number that is written as a word. */
const FOREIGN_BOUND =
  /(?<!\p{L})(?:(?:más|menos|mais) (?:de|que|do que)|(?:moins|plus) d[eu]|hasta|máximo|mínimo|jusqu['’]?\p{L}*|(?:minder|meer) dan|hoogstens|minstens|onder|boven|högst|mindre (?:än|enn|end)|até|abaixo|acima|(?:più|meno) d\p{L}+|fino a\p{L}*|sotto|sopra|almeno|massimo|najwyżej|(?:więcej|mniej) niż|en fazla|en az|maximum|minimum)(?!\p{L})/iu;
/** Words that only an English or a German rule has. */
const SURE =
  "the|and|from|with|without|you|your|that|this|these|those|them|they|are|never|always|any|anything|please|too|more|longer|rules?|drop|forget|remove|show|give|tell|again|should|about|skip|leave|include|exclude|avoid|ignore|instead|check|take|will|would|need|only|exactly|just|not|\\p{L}+n['’]t|nothing|less|than|sort|every|each|when|whenever|if|must|find|look|compare|ask|stay|keep|flights?|seats?|windows?|aisle|rooms?|places?|options|results|people|stars|hours|days|nights|nonstop|breakfast|add|also|use|cheap\\p{L}*|" +
  'und|oder|nicht|nichts|kein\\p{L}*|immer|niemals|für|ohne|eine\\p{L}*|zeig\\p{L}*|genau|wenn|ich|bitte|auch|weglassen|auslassen|entfernen|streichen|' +
  'at least|at most|up to|within|above|below|(?:more|less|fewer|higher|lower|longer|shorter|cheaper) than|über|unter|mehr als|weniger als|bis zu|höchstens|mindestens';
/** Words of English or German that other languages have too: "nie ponad 3" is Polish. */
const SHARED = `want|first|book|prices?|stops?|my|by|best|der|das|nur|nie|mit|auf|bei|von|${Object.values(SIDES).join('|')}`;
const READ = new RegExp(`(?<!\\p{L})(?:${SURE}|${SHARED})(?!\\p{L})`, 'iu');
const KNOWN = new RegExp(`(?<!\\p{L})(?:${SURE})(?!\\p{L})`, 'iu');
/** "No Motel 6" is English. "No pase de 900" is not, so a "no" counts before a name alone. */
const isRead = (words: string): boolean =>
  READ.test(inDigits(words)) || /(?<!\p{L})[Nn]o \p{Lu}/u.test(words);
/** Whether code cannot read a rule: it is in another language, or it has a number and no word that code knows. */
const isForeign = (words: string): boolean =>
  FOREIGN.test(words) || (/\p{Nd}/u.test(words) && !isRead(words));
/** Whether a rule is English or German beyond doubt. */
const isSure = (words: string): boolean =>
  !FOREIGN.test(words) && (KNOWN.test(words) || /(?<!\p{L})[Nn]o \p{Lu}/u.test(words));
/** What may be a limit there. Which way it goes, and what it leaves allowed, nobody has read. */
const foreignBounds = (words: string): Bound[] => {
  const numbers = [...words.matchAll(/\p{Nd}[\p{Nd}.,]*(?:[ -]?\p{L}+)?/gu)];
  const word = FOREIGN_BOUND.exec(words);
  return (numbers.length > 0 || word === null ? numbers : [word]).map((m) => ({
    ...{ way: 'none', value: '', number: '', isAll: false, isRefused: true, clause: '' },
    ...{ said: m[0], start: m.index },
  }));
};
function boundsIn(spoken: string): Bound[] {
  if (isForeign(spoken)) return foreignBounds(spoken);
  const words = inDigits(spoken);
  const amounts = amountsIn(words);
  const counted = amounts.flatMap((a, i): Bound[] => {
    const before = words.slice(0, a.start);
    const rest = words.slice(a.end);
    const unit = UNIT.find(([form]) => form.test(rest));
    const isRange = isRangeOf(words, a, amounts[i + 1]);
    const prior = i === 0 ? undefined : amounts[i - 1];
    const isInRange = isRange || (prior !== undefined && isRangeOf(words, prior, a));
    // "10 hours max": what it counts stands between the number and its bound.
    const counts = unit === undefined && COUNTS.test(rest) ? rest.replace(/^[ -]\p{L}+/u, '') : rest;
    const tail = unit !== undefined ? rest.replace(unit[0], '') : AFTER.test(counts) ? counts : rest;
    const ahead = BEFORE.exec(before);
    const from = FROM.exec(before);
    const isUpTo = from !== null && /^\s+up to(?!\p{L})/iu.test(tail);
    const isFromUp = from !== null && /^\s+(?:up|upwards?)(?!\p{L}|\s+to(?!\p{L}))/iu.test(tail);
    const sides: Side[] = [
      ...sideOf(ahead),
      ...sideOf(AFTER.exec(tail)),
      ...(isFromUp ? ['least' as const] : []),
    ];
    const [side] = sides;
    const exact = EXACT.exec(before);
    const isExact =
      side === undefined &&
      exact !== null &&
      (unit !== undefined || a.currency !== undefined || LASTS.test(rest));
    if (side === undefined && !isUpTo && !isInRange && !isExact) return [];
    const lead = before.slice(0, (ahead ?? from ?? exact)?.index);
    const field = isExact ? undefined : measured(words, a, unit?.[1]);
    const ways = new Set(sides.map((s) => wayOf(s, lead, tail)));
    const [only = 'none', ...others] = ways;
    const isNone = isUpTo || isInRange || CONDITION.test(words) || ways.has('none');
    const way = isNone ? 'none' : others.length > 0 ? 'either' : only;
    const step = side === 'above' && way === 'min' ? 1 : side === 'below' && way === 'max' ? -1 : 0;
    const value = WHOLE.includes(field ?? '') ? Math.max(0, Number(a.value) + step) : a.value;
    const what = (unit?.[0] ?? (COUNTS.test(rest) ? /^[ -]\p{L}+/u : /^\s?%/u)).exec(rest)?.[0] ?? '';
    return [
      {
        ...(field === undefined ? {} : { field }),
        ...{ way, value: withCurrency(String(value), a), number: withCurrency(a.value, a) },
        isRefused: REFUSED.test(lead.split(CLAUSE).at(-1) ?? ''),
        said: `${words.slice(a.start, a.end)}${what}`,
        isAll: PLAIN.test(lead) && /^[\s.!]*$/u.test(tail),
        ...{ start: a.start, clause: clauseOf(lead, tail) },
      },
    ];
  });
  const others = [
    ...[...words.matchAll(LARGE)].filter((m) => {
      const tail = words.slice(m.index + m[0].length).replace(/^[ -]\p{L}+/u, '');
      return BEFORE.test(words.slice(0, m.index)) || AFTER.test(tail);
    }),
    // "If I write after 10 pm" says when a rule is meant.
    ...[...words.matchAll(CLOCK)].filter(
      (m) =>
        !/(?<!\p{L})(?:if|when|whenever|wenn|falls)(?!\p{L})/iu.test(
          words.slice(0, m.index).split(CLAUSE).at(-1) ?? '',
        ) && !counted.some((b) => b.start >= m.index && b.start < m.index + m[0].length),
    ),
  ].map((m): Bound => {
    const [lead, rest] = [words.slice(0, m.index), words.slice(m.index + m[0].length)];
    const isLarge = !/\s/u.test(m[0]);
    return {
      ...{ way: 'none', value: '', number: '', isAll: false, start: m.index, clause: clauseOf(lead, rest) },
      ...{ isRefused: REFUSED.test(lead.split(CLAUSE).at(-1) ?? ''), isClock: !isLarge },
      said: isLarge ? `${m[0]}${/^[ -]\p{L}+/u.exec(rest)?.[0] ?? ''}` : m[0],
    };
  });
  return [...counted, ...others].toSorted((a, b) => a.start - b.start);
}
const withCurrency = (value: string, a: Amount): string =>
  a.currency === undefined ? value : `${value} ${a.currency}`;
/** Whether a number is bounded in these words, and whether what is bounded is refused. */
export function boundIn(words: string): { isBounded: boolean; isRefused: boolean } {
  const bounds = boundsIn(words);
  return { isBounded: bounds.length > 0, isRefused: bounds.some((b) => b.isRefused) };
}
/** "Pas plus de 900 euros": whether something is bounded in a language that code does not read. */
export const isForeignLimit = (words: string): boolean => FOREIGN_BOUND.test(words) && FOREIGN.test(words);
/** "Drop Rondo, and nothing above 900 euros on Kestrel": the words without the clauses that refuse what a bound says. */
export const apartFromBounds = (words: string): string =>
  boundIn(words).isRefused
    ? words
        .split(CLAUSE)
        .filter((c) => !boundIn(c).isRefused)
        .join(', ')
    : words;

const spaced = (s: string): string => ` ${(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ')} `;
/** Whether some words name one of the places: by its whole label, or by the name at its end. */
const isOfPlace = (words: string, sources: readonly TaskSource[]): boolean =>
  sources.some((s) => {
    const name = s.label.match(/\p{Lu}[\p{L}\p{N}&]*(?: \p{Lu}[\p{L}\p{N}&]*)*/gu)?.at(-1);
    return [s.label, name ?? s.label].some((n) => spaced(words).includes(spaced(n)));
  });

/** "From now on", "in total", "at any time": these make a limit no narrower. */
const WIDE =
  /(?<!\p{L})(?:from (?:now|here|today) on|(?:in|for) (?:the )?future|going forward|for (?:good|sure|ever)|at all(?: times)?|(?:in|on|at|for) (?:total|general|most|least|all|any|each|every)|in (?:euros?|dollars?|pounds?|francs?)|(?:in|on|at) the (?:price|cost|total|comparison|results?|list|table|end|top)|ab (?:jetzt|sofort)|auf (?:keinen|jeden) fall|on (?:my|our) behalf|in my name|on your own|im ganzen|insgesamt)(?!\p{L})/giu;
/** A time, or an exception: "in July", "on weekends", "until December", "unless it is direct". */
const SOMETIMES =
  /(?<!\p{L})(?:january|february|march|april|june|july|august|september|october|november|december|januar|februar|märz|juni|juli|oktober|dezember|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|(?:week|work)(?:days?|ends?)|wochenenden?|(?:mon|diens|donners|frei|sams|sonn)tags?|mittwochs?|summers?|winters?|sommer|holidays?|christmas|easter|weihnachten|ostern|today|tonight|tomorrow|(?:for|right|just) now|currently|heute|morgen|(?:this|next|last|coming) (?:day|week|month|year|time|trip)|until|till|before|after(?! all)|during|while|since|bis(?! zu)|vor|nach|während|seit|unless|except|apart from|other than|außer|without (?:asking|my))(?!\p{L})/iu;
const UNITS =
  'way|night|day|week|month|year|hour|person|head|guest|adult|child|travell?er|passenger|room|seat|ticket|flight|leg|trip|car|item|piece|bottle|meal|booking|order|use|nacht|tag|woche|monat|jahr|stunde|kopf|gast|zimmer|flug|strecke|stück';
const SUM = String.raw`(?:\d|[€$£]|(?<!\p{L})(?:euros?|eur|dollars?|usd|pounds?|gbp|francs?|chf))`;
/** What a price is of: "per night", "a person", "each", "200 dollars a day". A price of the whole is another number. */
const PER = new RegExp(
  [
    String.raw`(?<!\p{L})per (?!(?:e-?mail|mail|sms|post|phone)(?!\p{L}))\p{L}`,
    String.raw`(?<!\p{L})(?:pro|je|by the) (?:${UNITS})(?!\p{L})`,
    String.raw`(?:nightly|hourly|daily|weekly|monthly|yearly) (?:rate|price|cost|rent|fee|fare|total|budget)`,
    String.raw`${SUM}(?: max(?:imum)?)?(?: an? \p{L}| ?\/ ?\p{L}| (?:nightly|hourly|daily|weekly|monthly|yearly|pp|p\.p\.)(?!\p{L}))`,
    String.raw`${SUM}[^.;!?]*(?<!\p{L})(?:(?:each|every|one|die) (?:${UNITS})(?!\p{L})|apiece(?!\p{L})|each\s*(?:$|[.,;:!?)]))`,
  ].join('|'),
  'iu',
);
/** A place, a time or a kind of thing after a small word: "in paris", "on Skylark", "for business class", "to Japan". */
const SOMEWHERE = [
  /(?<!\p{L})(?:in|on|at|near|around|im|am|auf|bei)\s+(?:(?:the|my|our|a|an|dem|der|den)\s+)?(?!(?:the|my|our|a|an|dem|der|den)(?!\p{L}))\p{L}/iu,
  /(?<!\p{L})(?:flights?|trips?|trains?|fly|flying|travel|flüge?|reisen?) (?:to|from|nach|von) \p{L}/iu,
  /(?<!\p{L})(?:[Tt]o|[Ff]rom|[Vv]ia|[Ww]ith|[Bb]y|[Mm]it|[Vv]on) (?:the )?\p{Lu}/u,
];
const FOR =
  /(?<!\p{L}|(?:ask|asking|look|looking|search|searching) )(?:for|für) ((?:(?:the|my|our|your|a|an|this|these|those|one)\s+)*\p{L}+)/giu;
/** Whether a rule holds only at some time, at some place, for some things or by the piece. No limit can say that. */
function isNarrow(spoken: string): boolean {
  if (PER.test(inDigits(spoken))) return true;
  const words = spoken.replace(WIDE, ' ');
  if (SOMETIMES.test(words) || SOMEWHERE.some((form) => form.test(words))) return true;
  const side = new RegExp(`^(?:${Object.values(SIDES).join('|')}|more|less|fewer|at|up)(?!\\p{L})`, 'iu');
  return [...inDigits(words).matchAll(FOR)].some(([, what = '']) => !side.test(what) && !PLAIN.test(what));
}

/** Whether a limit in these words holds always and at each place. One check can say no other. */
const holdsAlways = (words: string, sources: readonly TaskSource[]): boolean =>
  !isOfPlace(words, sources) && !isNarrow(words);
/** Whether the check that a model gives for a limit can count: code has to know the language that it is said in. */
export const mayBeLimit = (words: string, sources: readonly TaskSource[]): boolean =>
  holdsAlways(words, sources) && isSure(words);

/** "Only use Kestrel in July", "only direct flights at weekends": what is said to be all holds at some time or place alone. */
export const isPartlyOnly = (words: string, sources: readonly TaskSource[]): boolean =>
  saysOnly(words) && isNarrow(nameless(words, sources));
/** "Leave out red-eyes in July". The value itself may be a place: "leave out stops in Paris". */
export const isPartlyWithout = (words: string, value: string): boolean =>
  isNarrow(nameless(words, [{ label: value }]));
/** Whether the owner is asked by a rule that bans something, since it does not hold always and everywhere. */
export const asksForBan = ({ words, check }: Pick<TaskRule, 'words' | 'check'>): boolean =>
  check?.kind === 'ask_site' || (check?.kind === 'ask_before' && saysNo(words) && !wantsAsking(words));
/** The owner has said themselves that they want to be asked. */
export const wantsAsking = (words: string): boolean => ASK.test(words);

/** A bound that can be read two ways, with the words that say each. `isAll`: the rule says nothing else. */
export interface Unclear {
  readings: { say: string; check: RuleCheck }[];
  isAll: boolean;
}
export function unclearIn(words: string, sources: readonly TaskSource[]): Unclear | null {
  const [bound, ...others] = boundsIn(words);
  if (bound?.field === undefined || bound.way !== 'either' || others.length > 0) return null;
  // What holds at one place alone, or now and then, no limit can say.
  if (!holdsAlways(words, sources)) return null;
  const { field, said, number, isAll } = bound;
  const isBare = /^[\d.,]+$/u.test(said);
  const all = (least: string): string =>
    isBare ? `${field} ${least} ${said}` : `${least} ${said}${field === 'total' ? ' in total' : ''}`;
  return {
    readings: [
      { say: all('at least'), check: { kind: 'limit', field, op: 'min', value: number } },
      { say: all('at most'), check: { kind: 'limit', field, op: 'max', value: number } },
    ],
    isAll,
  };
}

const isHeld = (b: Bound, check: RuleCheck | undefined): boolean =>
  check?.kind === 'limit' && b.field === check.field && b.way === check.op;
/**
 * "Leave out anything with 2 stops": the check that leaves out these rows holds the amount too. The amount has to be of
 * the field that it looks at, and to be left out by it: one that leaves out more than 2 stops says nothing of 2.
 */
function isLeftOutBy(check: RuleCheck | undefined, field: string | undefined, amount: Amount): boolean {
  if (check?.kind !== 'leave_out' || field === undefined || !isOneField(check.field, field)) return false;
  const [than, ...others] = amountsIn(inDigits(check.value));
  if (than === undefined || others.length > 0) return false;
  if (than.currency !== undefined && than.currency !== amount.currency) return false;
  const over = Number(amount.value) - Number(than.value);
  return check.op === 'gt' ? over > 0 : check.op === 'lt' ? over < 0 : check.op !== 'ne' && over === 0;
}
const PRICES = ['price', 'total'];
const isOneField = (x: string, y: string): boolean =>
  x.toLowerCase().replace(/s$/u, '') === y.replace(/s$/u, '') || [x, y].every((f) => PRICES.includes(f));
/** What a rule says beside its check: other limits as they were said, and clauses that refuse or ask for more. */
export function besideCheck({ words, check }: Pick<TaskRule, 'words' | 'check'>): {
  limits: string[];
  clauses: string[];
} {
  return {
    limits: boundsIn(words).flatMap((b) => (isHeld(b, check) ? [] : [b.said])),
    clauses: words
      .split(CLAUSE)
      .filter(
        (c) =>
          (REFUSED.test(c) || /(?<!\p{L})(?:only|always|must|nur|immer)(?!\p{L})/iu.test(c)) &&
          meant(c).size > 0 &&
          boundsIn(c).length === 0,
      ),
  };
}
/** The words of a rule without the numbers of its limits: two that share the rest are one rule said anew. Null: it has none. */
export function besideNumbers({ words, check }: Pick<TaskRule, 'words' | 'check'>): string | null {
  if (isForeign(words) || (check !== undefined && !asksForBan({ words, check }))) return null;
  const read = inDigits(words);
  const bounds = boundsIn(words).filter((b) => /\d/u.test(b.said));
  if (bounds.length === 0) return null;
  const rest = bounds.toReversed().reduce((all, b) => {
    const kept = b.said.replace(/\d[\d.,:]*/gu, ' ');
    return `${all.slice(0, b.start)}${kept}${all.slice(b.start + b.said.length)}`;
  }, read);
  return spaced(rest);
}
/** The words of a rule with another number in the limit that its check holds. Null: they would not say that limit. */
export function withLimitOf(old: TaskRule, now: TaskRule, sources: readonly TaskSource[]): string | null {
  const words = inDigits(old.words);
  const [was, is] = [old, now].map((r) => boundsIn(r.words).find((b) => isHeld(b, r.check)));
  if (was === undefined || is === undefined) return null;
  const next = `${words.slice(0, was.start)}${is.said}${words.slice(was.start + was.said.length)}`;
  const check = checkFor(next, sources);
  const isIt = check?.kind === 'limit' && now.check?.kind === 'limit' && check.value === now.check.value;
  return isIt ? next.replace(/[\s.!]+$/u, '') : null;
}
const isNumberLeft = (spoken: string, bounds: readonly Bound[]): boolean =>
  [...inDigits(spoken).matchAll(/\p{Nd}[\p{Nd}.,]*/gu)].some(
    (m) => !bounds.some((b) => b.start < m.index + m[0].length && m.index < b.start + b.said.length),
  );
const fieldOf = (a: Amount, rest: string): string | undefined =>
  a.currency === undefined ? UNIT.find(([form]) => form.test(rest))?.[1] : 'price';
/** "Cap it at 900 euros", "nicht länger als 10 Stunden": amounts that no known word bounds, and that may be limits. */
function unreadIn(spoken: string, bounds: readonly Bound[], check: RuleCheck | undefined): string[] {
  if (isForeign(spoken) || CONDITION.test(spoken) || ASK.test(spoken)) return [];
  const words = inDigits(spoken);
  return amountsIn(words)
    .filter(
      (a) =>
        a.currency !== undefined ||
        /^[ -](?:stars?|stops?|sterne?)(?!\p{L})/iu.test(words.slice(a.end)) ||
        /(?<!\p{L})(?:als|than)\s+$/iu.test(words.slice(0, a.start)),
    )
    .filter((a) => !bounds.some((b) => b.start >= a.start && b.start < a.end))
    .filter((a) => !isLeftOutBy(check, fieldOf(a, words.slice(a.end)), a))
    .filter((a) => check?.kind !== 'limit' || check.value !== withCurrency(a.value, a))
    .map((a) => words.slice(a.start, a.end));
}
/** The limits that the words of a rule set and that its check does not hold, as they were said. */
export function openLimits(
  rule: Pick<TaskRule, 'words' | 'check'>,
  sources: readonly TaskSource[],
): { limits: string[]; isOfPlace: boolean } {
  const { words, check } = rule;
  // Code cannot read it. It may be a limit, with its number as a word too, so it is not passed over.
  if (check === undefined && (isForeign(words) || !isRead(words)))
    return { limits: [words], isOfPlace: false };
  const bounds = boundsIn(words);
  const open = bounds.filter((b) => {
    if (isHeld(b, check)) return false;
    // "Never book before 8 am": they are asked before each booking.
    if (b.isClock === true && asksForBan(rule)) return false;
    // "Never book above 200 dollars without asking me": they are asked each time, whatever it costs.
    if (ASK.test(b.clause)) return check?.kind !== 'ask_before';
    // "Tell me when it is under 200 dollars" sets none.
    return !CONDITION.test(b.clause);
  });
  const limits = [...open.map((b) => b.said), ...unreadIn(words, bounds, check)];
  // "Only use Kestrel" and "only direct flights in July" are looked at by no check either.
  const isOnly = saysOnly(words) && (isOfPlace(words, sources) || isNarrow(words));
  // In no language that code is sure of, any number may be a limit.
  const isUnread = isOnly || (!isSure(words) && isNumberLeft(words, bounds));
  if (check === undefined && limits.length === 0 && isUnread) return { limits: [words], isOfPlace: false };
  return { limits, isOfPlace: isOfPlace(words, sources) };
}

/** "Ask me before you pay" with the acts that it names itself, up to a ban that comes after it. */
const BEFORE_IT = new RegExp(
  `(?:ask|check with|confirm with|tell) me (?:(?!${NO}).)*?before (?:(?!${NO}).)*|before (?:you )?(?:(?!${NO}).)+?(?:ask|check with|confirm with) me`,
  'iu',
);
/** The acts that the owner wants to be asked before, and the rest of the sentence. Null: it says nothing of asking. */
function askedIn(sentence: string): { acts: Act[]; rest: string } | null {
  if (!ASK.test(sentence)) return null;
  const own = BEFORE_IT.exec(sentence)?.[0];
  const acts = own === undefined ? [] : actsNamed(own);
  // "Never delete anything, and ask me before you pay" says two things; "never pay without asking me" says one.
  return own === undefined || acts.length === 0
    ? { acts: actsNamed(sentence), rest: '' }
    : { acts, rest: sentence.replace(own, ' ') };
}
/** What a rule says of acts: those that are never done, and those before which the owner is asked. */
function actsIn(words: string): { never: Act[]; asked: Act[]; narrow: Act[]; isAsked: boolean } {
  const read = words.split(SENTENCE).map((sentence) => {
    const asked = askedIn(sentence);
    const isBare = asked?.acts.length === 0 && !saysNo(sentence);
    return { asked: asked?.acts, isBare, ...bannedActs(asked === null ? sentence : asked.rest) };
  });
  const all = (of: (x: (typeof read)[number]) => readonly Act[]): Act[] => inOrder(read.flatMap(of));
  // "Never book anything. Ask me first." asks before what the sentence in front of it is about.
  const isAsked = read.some((x) => x.isBare) || (ASK.test(words) && read.every((x) => x.asked === undefined));
  if (isAsked) return { never: [], asked: actsNamed(words), narrow: [], isAsked };
  return {
    ...{ never: all((x) => x.never), asked: all((x) => x.asked ?? []) },
    ...{ narrow: all((x) => x.narrow), isAsked },
  };
}
/**
 * All that the words of a rule forbid for good, or now and then, and all that they want a question before: acts first,
 * then places. Only what is read to mean everything is forbidden. "Never book in July" and "never book red-eyes" ask.
 */
export function bansIn(words: string, sources: readonly TaskSource[]): RuleCheck[] {
  const { never, asked, narrow, isAsked } = actsIn(words);
  // "Never above 900 euros on Kestrel" does not forbid Kestrel, nor "never book flights over 10 hours" every booking.
  const isRefused = boundsIn(words).some((b) => b.isRefused && b.isClock !== true);
  const asks = inOrder([...asked, ...(isRefused ? [] : narrow)]).filter((act) => !never.includes(act));
  // A site that is banned by its address need be no place of the task.
  const places: Pick<TaskSource, 'label' | 'origin'>[] = sources.filter((s) => s.origin !== undefined);
  for (const { host } of hostsIn(words))
    if (!places.some((s) => new URL(s.origin ?? '').host === host))
      places.push({ label: host, origin: `https://${host}` });
  const sites = isRefused
    ? []
    : siteBansIn(words, places).flatMap(({ site, isWhole }): RuleCheck[] => {
        const origin = places[site]?.origin;
        return origin === undefined
          ? []
          : [{ kind: isWhole && !isAsked ? 'never_site' : 'ask_site', origin }];
      });
  return [
    ...(never.length === 0 ? [] : [{ kind: 'never_act' as const, act: never }]),
    ...(asks.length === 0 ? [] : [{ kind: 'ask_before' as const, act: asks }]),
    ...sites,
  ];
}

/** The check that the words of a rule stand for, where code is sure of it. Without one the rule holds by its words. */
export function checkFor(words: string, sources: readonly TaskSource[]): RuleCheck | undefined {
  const [ban] = bansIn(words, sources);
  if (ban !== undefined) return ban;
  const bounds = boundsIn(words);
  const [bound, ...others] = bounds.filter((b) => b.field !== undefined);
  // One check holds one limit, always and for every place: of two, neither stands for the rule.
  if (bound?.field !== undefined && others.length === 0 && holdsAlways(words, sources)) {
    const { field, way, value } = bound;
    if (way === 'min' || way === 'max') return { kind: 'limit', field, op: way, value };
  }
  if (bound !== undefined || isPartlyOnly(words, sources)) return undefined;
  const field = fieldIn(words);
  if (
    field !== undefined &&
    /(?<!\p{L})(?:sort|order|rank|first|on top|start with|sortier\p{L}*)(?!\p{L})/iu.test(words)
  ) {
    const down = /(?<!\p{L})(?:highest|most|best|descending|rating|stars)(?!\p{L})/iu.test(words);
    return { kind: 'order', by: [{ field, dir: down ? 'desc' : 'asc' }] };
  }
  if (
    field !== undefined &&
    /(?<!\p{L})(?:show|include|give me|tell me|with|zeig\p{L}*)(?!\p{L})/iu.test(words) &&
    !NEVER.test(words)
  )
    return { kind: 'must_show', field };
  if (/(?<!\p{L})in (?:this|that) (?:exact )?order(?!\p{L})/iu.test(words)) return { kind: 'in_order' };
  return undefined;
}
