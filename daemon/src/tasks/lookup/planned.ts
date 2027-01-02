import { siteKey } from '../../policy/named-sites.ts';
import type { InputValue } from '../inputs/resolve.ts';
import type { TaskJson } from '../schema/types.ts';

/** Which part of "12 to 19 March" a field asks for. */
export const PARTS = ['from', 'to', 'length'] as const;
export type Part = (typeof PARTS)[number];
/** How a site wants a day written. A closed list, so that no other text can come out of it. */
export const WAYS = ['iso', 'dmy', 'mdy', 'dots', 'long', 'short'] as const;
export type Way = (typeof WAYS)[number];
/** What was typed into one field of a site. */
export interface Used {
  input: string;
  part?: Part;
  as?: Way;
  text: string;
}
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function dayAs(day: string, way: Way): string {
  const [y = '', m = '', d = ''] = day.split('-');
  const named = (month: 'long' | 'short'): string =>
    Temporal.PlainDate.from(day).toLocaleString('en-GB', { day: 'numeric', month, year: 'numeric' });
  switch (way) {
    case 'iso':
      return day;
    case 'dmy':
      return `${d}/${m}/${y}`;
    case 'mdy':
      return `${m}/${d}/${y}`;
    case 'dots':
      return `${d}.${m}.${y}`;
    case 'long':
    case 'short':
      return named(way);
  }
}

/** The text of an input for a field, by code. Null: the input has no such part. */
export function spelt(value: string, part?: Part, as: Way = 'iso'): string | null {
  const [from = '', to, ...more] = value.split(' to ');
  const isSpan = to !== undefined && more.length === 0 && DAY.test(from) && DAY.test(to);
  if (part === 'length')
    return isSpan ? String(Temporal.PlainDate.from(from).until(Temporal.PlainDate.from(to)).days) : null;
  if (isSpan) return part === undefined ? null : dayAs(part === 'from' ? from : to, as);
  if (DAY.test(value)) return part === 'to' ? null : dayAs(value, as);
  return part === undefined ? value : null;
}
const folded = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
/**
 * Whether a field that was given this input shows it: the same text, or the same day in a spelling that can be read in one
 * way alone. "03/04/2027" for the third of April is none, for it can be the fourth of March.
 */
export function shows(now: string, u: Used, value: string): boolean {
  if (folded(now) === folded(u.text)) return true;
  const day = spelt(value, u.part);
  if (day === null || !DAY.test(day)) return false;
  const ways: Way[] = [
    'iso',
    'dots',
    'long',
    'short',
    ...(Number(day.slice(8)) > 12 ? (['dmy', 'mdy'] as const) : []),
  ];
  return ways.some((way) => folded(dayAs(day, way)) === folded(now));
}
/** Every text that code may type for an input. */
const textsOf = (value: string): string[] =>
  [undefined, ...PARTS].flatMap((part) => WAYS.flatMap((way) => spelt(value, part, way) ?? []));

/** Whether code fixed this text for this site before any page of the run was read (R-378, rule 52). */
export function isPlannedAt(
  at: { task: Pick<TaskJson, 'sources'>; inputs: readonly Pick<InputValue, 'value'>[] },
  origin: string,
  text: string,
): boolean {
  const isIts = at.task.sources.some((s) => s.origin !== undefined && siteKey(s.origin) === siteKey(origin));
  return isIts && text !== '' && at.inputs.some(({ value }) => textsOf(value).includes(text));
}

/** Whether a lookup would type the same again, so that what it found still answers. */
export const isSame = (
  used: readonly Used[],
  inputs: readonly Pick<InputValue, 'name' | 'value'>[],
): boolean =>
  used.every(({ input, part, as, text }) => {
    const now = inputs.find((i) => i.name === input);
    return now !== undefined && spelt(now.value, part, as) === text;
  });

/** Names of fields that take words for somebody, or somebody's details. No value of a plan belongs there. */
const OTHER_FIELD =
  /(?<!\p{L})(?:e-?mail|phone|mobile|telefon|password|passwort|message|comment|note|remarks?|nachricht|kommentar|feedback|review|subject|(?:company|corporate|promo\p{L}*|discount|coupon|member\p{L}*|loyalty|voucher) ?(?:code|number|id)|code|card|iban|cvc|cvv)(?!\p{L})/iu;
export const isOtherField = (name: string): boolean => OTHER_FIELD.test(name.normalize('NFKC'));
