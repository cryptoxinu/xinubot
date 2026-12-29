import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Json, JsonObject } from '@xinu/proto';
import { PREDICATES, amountsIn, nameOf, predicateOf, secondOf } from '../predicates.ts';
import { holds, plain, sameAmount } from '../tombstones.ts';
import type { Fact } from '../types.ts';
import { placeIn } from './evidence.ts';
import { sentencesOf } from './own-words.ts';

/*
 * Medicines, allergies and illnesses. Of these several hold at once, and one that is changed or ended by mistake is
 * missed. So two readings say in the same fields what the owner's words state, the second without seeing the first, and
 * code compares them (`care-rows.ts`). It understands no sentence itself.
 */

export const isOfCare = (key: string): boolean => {
  const kind = predicateOf(key);
  return kind?.sensitive === 'health' && kind.many;
};
export const CARE_KINDS = PREDICATES.filter((p) => isOfCare(p.slug)).map((p) => p.slug);
const IS = ['now', 'stops', 'pauses', 'maybe', 'asks', 'denies', 'past'] as const;
const HOW = ['all', 'beside', 'unclear'] as const;

/** What one reading makes of the owner's words about one thing. The fields stand in `care-fields.md`. */
export interface Care {
  kind: string;
  whose: string;
  name: string;
  /** The words that name it. Empty: they do not. */
  nameWords: string;
  /** Whether the preceding question names only this one. */
  only: boolean;
  amount: string;
  schedule: string;
  is: (typeof IS)[number];
  how: (typeof HOW)[number];
}

const FIELDS: JsonObject = {
  kind: { type: 'string', enum: CARE_KINDS },
  ...{ whose: { type: 'string' }, name: { type: 'string' }, name_words: { type: 'string' } },
  only: { type: 'boolean' },
  ...{ amount: { type: 'string' }, schedule: { type: 'string' } },
  ...{ is: { type: 'string', enum: [...IS] }, how: { type: 'string', enum: [...HOW] } },
};
export const CARE: JsonObject = {
  ...{ type: 'object', properties: FIELDS, required: Object.keys(FIELDS), additionalProperties: false },
};
export const CARE_WORDS = readFileSync(join(import.meta.dirname, 'care-fields.md'), 'utf8').trim();

/** Null for what does not have the form. */
export function careIn(v: Json | undefined): Care | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const words = (k: string): string | null => {
    const s = v[k];
    return typeof s === 'string' ? s.trim() : null;
  };
  const [kind, whose, name] = [words('kind'), words('whose'), words('name')];
  const [nameWords, amount, schedule] = [words('name_words'), words('amount'), words('schedule')];
  const [is, how] = [IS.find((x) => x === v['is']), HOW.find((x) => x === v['how'])];
  if (kind === null || !CARE_KINDS.includes(kind) || whose === null || whose === '') return null;
  if (name === null || nameWords === null || amount === null || schedule === null) return null;
  if (is === undefined || how === undefined || typeof v['only'] !== 'boolean') return null;
  return { kind, whose, name, nameWords, only: v['only'], amount, schedule, is, how };
}

// -- What code compares

const wordsOf = (text: string): string[] => plain(text).match(/[\p{L}\p{N}]+(?:[.,]\d+)*/gu) ?? [];
const isAlike = (a: string, b: string): boolean => plain(a) === plain(b);
/** The whole name counts: milk is not almond milk, and vitamin C not vitamin D. */
export const isOneName = (a: string, b: string): boolean => wordsOf(a).length > 0 && isAlike(a, b);
/** Whether both readings say the same of the same thing of the same person. */
export const isSameCare = (a: Care, b: Care): boolean =>
  a.kind === b.kind &&
  a.is === b.is &&
  a.how === b.how &&
  a.only === b.only &&
  plain(a.whose) === plain(b.whose) &&
  isAlike(a.name, b.name) &&
  sameAmount(a.amount, b.amount) &&
  isAlike(a.schedule, b.schedule);

/** Whether the owner's words name the thing themselves. */
export const isNamed = (c: Care, words: string): boolean =>
  isOneName(c.nameWords, c.name) && holds(plain(words), plain(c.nameWords));
/** Whether the dose that a reading gives stands in the owner's words, digit for digit. */
export function isDoseSaid(c: Care, words: string, previous: string): boolean {
  const amount = c.amount;
  // Compare the complete amount, including the unit and any leading decimal separator.
  if (amount !== '' && !amountsIn(amount).some((a) => sameAmount(a, amount))) return false;
  // A second dose can share a name only within the sentence and only if the rest is its schedule.
  for (const { text } of sentencesOf(words)) {
    let context: string | undefined;
    // A leading schedule belongs to the statement that follows its comma.
    const comma = text.indexOf(',');
    const lead = comma > 0 && c.schedule !== '' && isAlike(text.slice(0, comma), c.schedule);
    const clause = lead ? text.slice(comma + 1) : text;
    for (const [index, part] of clause
      .split(/[;]|\s+(?:and|but|while)\s+|,\s*(?=\p{L}+\s+(?:takes?|uses?|has|is on)\b)/iu)
      .flatMap((piece) => (amountsIn(piece).length > 1 ? piece.split(/,(?!\d)/u) : [piece]))
      .entries()) {
      const statement = lead && index === 0 ? text.slice(0, comma + 1) + part : part;
      const here = isNamed(c, statement);
      const continued: boolean = context !== undefined && amount !== '' && isAlike(statement, inWords(c));
      const subject: string = continued ? (context ?? statement) : statement;
      context =
        here || continued || (c.nameWords === '' && amountsIn(statement).length === 1) ? subject : undefined;
      if (amount !== '' && amountsIn(statement).length !== 1) continue;
      if (c.nameWords !== '' && !here && !continued) continue;
      if (c.nameWords === '' && c.name !== '' && isIn(c.name, words) && !isIn(c.name, subject)) continue;
      if (amount !== '' && !wholeAmount(statement, amount)) continue;
      if (c.schedule !== '' && placeIn(statement, c.schedule) === null) continue;
      if (c.whose === 'owner') {
        if (
          /\b(?:she|he|they|her|his|their)\b|\b(?!i\b|we\b)\p{L}+\s+(?:takes|uses|has|is on|stopped taking)\b|\p{L}['’]s\s/iu.test(
            subject,
          )
        )
          continue;
      } else if (
        !isIn(c.whose, subject) &&
        !(isIn(c.whose, previous) && /\b(?:she|he|they|her|his|their)\b/iu.test(subject))
      )
        continue;
      return true;
    }
  }
  return false;
}
export const isIn = (name: string, text: string): boolean =>
  wordsOf(name).length > 0 && wordsOf(name).every((w) => holds(plain(text), w));

/** A trailing number in an unsupported range or compound must never become the whole dose. */
export function wholeAmount(text: string, amount: string): boolean {
  const [found, ...more] = amountsIn(text);
  if (!found || more.length || !sameAmount(found, amount)) return false;
  const at = text.indexOf(found);
  const before = text.slice(0, at);
  return (
    !/(?:(?<![\p{L}\p{N}])\p{N}+\s*(?:[-–—+×x/⁄.]|to|or)?|[/⁄])\s*$/iu.test(before) &&
    !/^\s*[/⁄]/u.test(text.slice(at + found.length))
  );
}

// -- What a row says

/** A dose as it stands in a row: what is left of its value without the name. */
export interface Dose {
  amount: string;
  schedule: string;
}
export const nameIn = (f: Pick<Fact, 'predicate' | 'value'>): string => {
  const second = secondOf(f.predicate).replaceAll('_', ' ');
  return second === '' ? nameOf(f.value) : second;
};
export const isRowOf = (c: Pick<Care, 'name'>, f: Pick<Fact, 'predicate' | 'value'>): boolean =>
  isOneName(c.name, nameIn(f)) || isOneName(c.name, f.value);
/** A row from words that name a thing in the middle of its dose: it may be this very thing or another one. */
export const mayBeRowOf = (c: Pick<Care, 'name'>, f: Pick<Fact, 'predicate' | 'value'>): boolean =>
  !isRowOf(c, f) && amountsIn(f.value).length > 0 && isIn(c.name, f.value);
export function doseOf(f: Pick<Fact, 'predicate' | 'value'>): Dose {
  if (predicateOf(f.predicate)?.each !== true) return { amount: '', schedule: '' };
  const amounts = amountsIn(f.value);
  const left = [...amounts, nameIn(f)].reduce((text, w) => without(text, w), f.value);
  const schedule = left
    .replace(/\s+/g, ' ')
    .replace(/^(?:[\s,;.:]|of(?!\p{L}))+|[\s,;.:]+$/giu, '')
    .replace(/\s+,/g, ',');
  return { amount: amounts.join(' and '), schedule };
}
function without(text: string, part: string): string {
  const at = part === '' ? -1 : text.toLowerCase().indexOf(part.toLowerCase());
  return at < 0 ? text : `${text.slice(0, at)} ${text.slice(at + part.length)}`;
}
export const inWords = ({ amount, schedule }: Dose): string =>
  [amount, schedule].filter((x) => x !== '').join(' ');
/** Whether a row says all that a statement says of the dose. */
export function saysDose(f: Fact, c: Dose): boolean {
  const dose = doseOf(f);
  const isAll = sameAmount(inWords(dose), inWords(c));
  return (
    isAll ||
    ((c.amount === '' || sameAmount(c.amount, dose.amount)) &&
      (c.schedule === '' || isAlike(c.schedule, dose.schedule)))
  );
}
