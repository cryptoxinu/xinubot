import { monthOf } from '../documents/dates.ts';
import { isCut, squeezed } from './sources.ts';
import { type FreeBlock, type Inline, runsIn } from './tree.ts';

/** Digits with whatever stands between their groups. A blank does so only before three more. */
const NUMBER = String.raw`\d+(?:[.,'\u2019]\d+)*(?:[ \u00a0\u202f]\d{3}(?!\d))*(?:[.,]\d+)?`;
/** Every currency has three capitals. In small letters many are words, as "all", "top" and "try" are. */
const CODES = Intl.supportedValuesOf('currency').join('|');
const SMALL_CODES = 'eur|usd|gbp|chf|jpy|sek|nok|dkk|pln|czk|aud|cad|cny|inr';
/** What stands before an amount and is no code. */
const SHORT = String.raw`S?Fr\.?|Rs\.?|[Kk]r\.?|R\$`;
const UNITS = [
  ...['percent', 'per cent', 'days?', 'weeks?', 'months?', 'years?', 'hours?', 'minutes?', 'seconds?'],
  ...['prozent', 'tagen?', 'tage?', 'wochen?', 'monaten?', 'monate?', 'jahren?', 'jahre?', 'stunden?'],
  ...['km', 'cm', 'mm', 'm²', 'm2', 'sqm', 'kg', 'gb', 'mb', 'kwh'],
  ...['euros?', 'dollars?', 'pounds?', 'francs?', 'franken', 'cents?', SMALL_CODES],
].join('|');
const [FRONT, BEHIND] = [String.raw`(?<![\p{L}\p{N}.,])`, String.raw`(?![\p{L}\p{N}])`];
/** A date in figures, an amount, a percentage or a number with its unit. */
const FORMS = [
  /(?<!\d)\d{1,4}([./-])\d{1,2}\1\d{1,4}(?!\d)/g,
  new RegExp(String.raw`(?:${CODES})?\p{Sc}\s?${NUMBER}`, 'gu'),
  new RegExp(String.raw`${FRONT}${NUMBER}\s?(?:[%‰]|\p{Sc})`, 'gu'),
  new RegExp(String.raw`${FRONT}(?:${CODES}|${SMALL_CODES}|${SHORT})\s?${NUMBER}`, 'gu'),
  new RegExp(String.raw`${FRONT}${NUMBER}[ \u00a0-]?(?:${UNITS})${BEHIND}`, 'giu'),
  new RegExp(String.raw`${FRONT}${NUMBER}[ \u00a0-]?(?:[A-Z]{3}|S?Fr|Rs|kr)${BEHIND}`, 'gu'),
];
const DAY_THEN_MONTH = /(?<!\d)\d{1,2}(?:st|nd|rd|th)?\.? ?(?:of |de )?(\p{L}+)\.?(?:,? (?:de )?\d{4})?/gu;
const MONTH_THEN_DAY = /(?<!\p{L})(\p{L}+)\.? \d{1,4}(?:st|nd|rd|th)?(?!\d)(?:,? \d{4})?/gu;
/** Short names of months that are words of their own: "three out of four", "a set of 2", "years ago". */
const OTHER_WORDS = ['out', 'set', 'ago', 'mag', 'gen', 'dic', 'fev', 'lug'];
const isMonth = (word: string): boolean => monthOf(word) > 0 && !OTHER_WORDS.includes(word.toLowerCase());

const ALONE = new RegExp(String.raw`^[-+−]?\s?${NUMBER}\.?$`);
const YEAR = /^(?:19|20)\d\d$/;

/** The words of a run between its fields. A field leaves its place, so that two halves are not read as one. */
const FIELD = '\ue000';
const wordsOf = (run: readonly Inline[]): string =>
  run.map((p) => (typeof p === 'string' ? p : 'field' in p ? FIELD : p.text)).join('');

/** Each figure that stands in a block and comes from no field, as it is written (rule 8). */
export function figuresIn(block: FreeBlock): string[] {
  return [...runsIn(block).flatMap(inRun), ...alone(block)];
}
function inRun(run: readonly Inline[]): string[] {
  const words = wordsOf(run);
  // A digit right beside a value makes another value of it, whoever has written that digit.
  const touching = [...words.matchAll(/[\d.,]*\d[.,]?\ue000|\ue000[.,]?\d[\d.,]*/g)].map((m) =>
    m[0].replace(FIELD, '…'),
  );
  const found = words
    .split(FIELD)
    .map(squeezed)
    .flatMap((text) => [
      ...FORMS.flatMap((form) => [...text.matchAll(form)].map((m) => m[0].trim())),
      ...[DAY_THEN_MONTH, MONTH_THEN_DAY].flatMap((form) =>
        [...text.matchAll(form)].flatMap((m) => (isMonth(m[1] ?? '') ? [m[0].replace(/\.$/, '')] : [])),
      ),
    ]);
  return [...touching, ...found];
}
/** Items and cells that are a number and nothing else: what it counts stands in the head, or nowhere. */
function alone(block: FreeBlock): string[] {
  const only = (run: readonly Inline[]): string[] => {
    const text = squeezed(wordsOf(run));
    return ALONE.test(text) ? [text] : [];
  };
  if (block.t === 'list') return block.items.flatMap(only);
  if (block.t !== 'table') return [];
  const columns = block.head.map((_, i) => block.rows.map((r) => squeezed(wordsOf(r[i] ?? []))));
  return [
    ...block.head.flatMap(only).filter((text) => !YEAR.test(text)),
    ...columns.flatMap((cells) =>
      // The rows may be counted.
      cells.every((text, i) => text.replace(/\.$/, '') === String(i + 1))
        ? []
        : cells.filter((text) => ALONE.test(text)),
    ),
  ];
}

/** Whether the owner has written this very figure, and not one that only holds it: "90 EUR" is not in "1,390 EUR". */
export function isSaid(said: string, figure: string): boolean {
  const signs = squeezed(figure).toLowerCase();
  const form = [...signs.matchAll(/\d+|[^\d\s]+/g)]
    .map((m) => m[0].replaceAll(/[.*+?^${}()|[\]\\/-]/g, String.raw`\$&`))
    .join(String.raw`\s?`);
  const isGroup = /^\d{3}(?!\d)/.test(signs);
  return said.split('\n').some((message) => {
    const all = squeezed(message).toLowerCase();
    return [...all.matchAll(new RegExp(form, 'g'))].some((m) => {
      const [before, after] = [all.slice(0, m.index), all.slice(m.index + m[0].length)];
      return !isCut(before, m[0], after) && !(isGroup && /\d $/.test(before));
    });
  });
}
