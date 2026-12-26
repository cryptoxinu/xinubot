import type { Act, RuleCheck, TaskSource } from '../schema/types.ts';

const ACTS: readonly [RegExp, Act][] = [
  [/(?<!\p{L})(?:book|reserve|buche|buchen|reservar?)(?:ing|s)?(?!\p{L})/iu, 'book'],
  [/(?<!\p{L})(?:buy|purchase|order|pay|kaufen?|bestellen?|comprar?)(?:ing|s)?(?!\p{L})/iu, 'buy'],
  [/(?<!\p{L})(?:send|mail|message|write to|schicken?|senden?|enviar?)(?:ing|s)?(?!\p{L})/iu, 'send'],
  [/(?<!\p{L})(?:submit|absenden)(?:ting|s)?(?!\p{L})/iu, 'submit'],
  [/(?<!\p{L})(?:delete|remove files|löschen?|borrar?)(?:ing|s)?(?!\p{L})/iu, 'delete'],
];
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
const MONEY =
  /(?:(€|\$|£)\s?(\d[\d.,]*)|(\d[\d.,]*)\s?(€|\$|£|euros?|eur|dollars?|usd|pounds?|gbp|francs?|chf)?)(?![\d\p{L}])/giu;
const CURRENCY: readonly [RegExp, string][] = [
  [/^(?:€|euros?|eur)$/i, 'EUR'],
  [/^(?:\$|dollars?|usd)$/i, 'USD'],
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
  start: number;
  end: number;
}
export const amountsIn = (words: string): Amount[] =>
  [...words.matchAll(MONEY)].flatMap((m): Amount[] => {
    const value = decimalOf(m[2] ?? m[3] ?? '');
    if (value === null) return [];
    const sign = m[1] ?? m[4] ?? '';
    const currency = CURRENCY.find(([form]) => form.test(sign))?.[1];
    // The point after it ends the sentence.
    const end = m.index + m[0].replace(/[\s.,]+$/u, '').length;
    return [{ value, start: m.index, end, ...(currency === undefined ? {} : { currency }) }];
  });

/** "2 passengers", and not "900 in total": what comes after the number says what it counts. */
export const COUNTS =
  /^[ -](?!(?:max(?:imum|imal)?|tops|budget|limit|most|or|in|total|altogether|overall|all|each|per|a|an|and|at|for|from|to|on|is|would|with|please|the|if|but|as|und|oder|für|pro|insgesamt)(?!\p{L}))\p{L}/iu;

const SIDES = {
  above: 'above|over|more than|higher than|exceed(?:s|ing)?|über|mehr als',
  below: 'under|below|less than|fewer than|lower than|cheaper than|unter|weniger als',
  least: 'at least|min(?:imum)?|mindestens',
  most: 'at most|max(?:imum)?|up to|bis zu|höchstens',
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
  if (unit !== undefined || COUNTS.test(rest) || /^\s?[%:/–-]/u.test(rest)) return unit;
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
const CLAUSE = /[,;:!?\n]|\.(?!\d)|(?<!\p{L})(?:and|but|unless|und|aber)(?!\p{L})/iu;
const SENTENCE = /[;!?\n]|\.(?!\d)/u;

/** Which way a bound goes, by what stands before it and after its number. Null where it can be read two ways. */
function opOf(side: Side, before: string, tail: string): 'min' | 'max' | null {
  const isUp = side === 'above' || side === 'least';
  const clause = before.split(CLAUSE).at(-1) ?? '';
  if (HEDGED.test(clause)) return null;
  const refused = REFUSED.exec(clause);
  if (refused !== null) {
    // A limit holds its own number in, so "nothing from 4 up" cannot be said by one.
    const isStrict = side === 'above' || side === 'below';
    if (!isStrict || !PLAIN.test(clause.slice(refused.index + refused[0].length))) return null;
    return isUp ? 'max' : 'min';
  }
  // "Skip motels and hotels under 4 stars": the "skip" may be meant for both.
  if (!ALONE.test(clause) && REFUSED.test(before.split(SENTENCE).at(-1) ?? '')) return null;
  if (SAID_OF.test(tail)) return null;
  if (side === 'above' && !/^ (?:only|nur)(?!\p{L})/iu.test(tail)) {
    const kept = KEPT.exec(clause);
    if (kept === null || !PLAIN.test(clause.slice(kept.index + kept[0].length))) return null;
  }
  return isUp ? 'min' : 'max';
}

interface Bound {
  /** What is bounded. Without it no limit can be made. */
  field?: string;
  limit: { op: 'min' | 'max'; value: string } | null;
  isRefused: boolean;
}
function boundsIn(words: string): Bound[] {
  return amountsIn(words).flatMap((a): Bound[] => {
    const before = words.slice(0, a.start);
    const rest = words.slice(a.end);
    const unit = UNIT.find(([form]) => form.test(rest));
    const tail = unit === undefined ? rest : rest.replace(unit[0], '');
    const ahead = BEFORE.exec(before);
    const from = FROM.exec(before);
    const isRange = from !== null && /^\s+up to(?!\p{L})/iu.test(tail);
    const isFromUp = from !== null && /^\s+(?:up|upwards?)(?!\p{L}|\s+to(?!\p{L}))/iu.test(tail);
    const sides: Side[] = [
      ...sideOf(ahead),
      ...sideOf(AFTER.exec(tail)),
      ...(isFromUp ? ['least' as const] : []),
    ];
    const [side] = sides;
    if (side === undefined && !isRange) return [];
    const lead = before.slice(0, (ahead ?? from)?.index);
    const field = measured(words, a, unit?.[1]);
    const ops = new Set(CONDITION.test(words) ? [null] : sides.map((s) => opOf(s, lead, tail)));
    const [op = null] = ops.size === 1 && !isRange ? ops : [];
    const step = side === 'above' && op === 'min' ? 1 : side === 'below' && op === 'max' ? -1 : 0;
    const value = WHOLE.includes(field ?? '') ? Math.max(0, Number(a.value) + step) : a.value;
    return [
      {
        ...(field === undefined ? {} : { field }),
        limit:
          op === null ? null : { op, value: `${value}${a.currency === undefined ? '' : ` ${a.currency}`}` },
        isRefused: REFUSED.test(lead.split(CLAUSE).at(-1) ?? ''),
      },
    ];
  });
}
/** Whether a number is bounded in these words. Which way it goes is then for code alone to say. */
export const isBounding = (words: string): boolean => boundsIn(words).length > 0;

/** The check that the words of a rule stand for, where code is sure of it. Without one the rule holds by its words. */
export function checkFor(words: string, sources: readonly TaskSource[]): RuleCheck | undefined {
  const act = ACTS.find(([form]) => form.test(words))?.[1];
  if (act !== undefined && ASK.test(words)) return { kind: 'ask_before', act };
  const site = sources.find(
    (s) => s.origin !== undefined && words.toLowerCase().includes(s.label.toLowerCase()),
  );
  if (site?.origin !== undefined && NEVER.test(words)) return { kind: 'never_site', origin: site.origin };
  const bounds = boundsIn(words);
  const [bound, ...others] = bounds.filter((b) => b.field !== undefined);
  // One check holds one limit: of two, neither stands for the rule.
  if (bound?.field !== undefined && bound.limit !== null && others.length === 0)
    return { kind: 'limit', field: bound.field, ...bound.limit };
  // "Never book flights over 10 hours" does not forbid every booking.
  if (act !== undefined && NEVER.test(words) && !bounds.some((b) => b.isRefused))
    return { kind: 'never_act', act };
  if (bound !== undefined) return undefined;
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
