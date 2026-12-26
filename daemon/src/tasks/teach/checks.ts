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

const BOUND =
  /(?<!\p{L})(?:under|below|less than|at most|max(?:imum)?|up to|no more than|not more than|over|above|more than|höchstens|unter)(?!\p{L})/iu;
const LOWER = /^(?:under|below|less than|unter)$/iu;
/** "Never go", "no less", "skip hotels": what comes right after these words is refused. */
const REFUSED =
  /(?<!\p{L})(?:never|do not|don't|don’t|not|no|nothing|skip|leave out|exclude|avoid|ignore|nie|niemals|nicht|nichts|kein\p{L}*|nunca)(?!\p{L})(?:(?!(?<!\p{L})(?:and|but|except|unless|only|und|aber|nur)(?!\p{L}))[^,.;:!?\n])*$/iu;
/** The first amount that some words bound. What may not be below it is the least, and all else the most. */
function boundIn(words: string): { amount: Amount; op: 'min' | 'max' } | null {
  const bound = BOUND.exec(words);
  const [amount] = bound === null ? [] : amountsIn(words.slice(bound.index));
  if (bound === null || amount === undefined) return null;
  const isMin = LOWER.test(bound[0]) && REFUSED.test(words.slice(0, bound.index));
  return { amount, op: isMin ? 'min' : 'max' };
}

/** The check that the words of a rule stand for, where code is sure of it. Without one the rule holds by its words. */
export function checkFor(words: string, sources: readonly TaskSource[]): RuleCheck | undefined {
  const act = ACTS.find(([form]) => form.test(words))?.[1];
  if (act !== undefined && ASK.test(words)) return { kind: 'ask_before', act };
  const site = sources.find(
    (s) => s.origin !== undefined && words.toLowerCase().includes(s.label.toLowerCase()),
  );
  if (site?.origin !== undefined && NEVER.test(words)) return { kind: 'never_site', origin: site.origin };
  const bound = boundIn(words);
  if (bound !== null && (bound.amount.currency !== undefined || fieldIn(words) !== undefined)) {
    const { value, currency } = bound.amount;
    const limit = [value, currency].filter(Boolean).join(' ');
    return { kind: 'limit', field: fieldIn(words) ?? 'price', op: bound.op, value: limit };
  }
  if (act !== undefined && NEVER.test(words)) return { kind: 'never_act', act };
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
