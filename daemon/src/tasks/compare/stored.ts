import { type Reader, readRun } from '../../engine/rows.ts';
import type { Result } from '../ends/rows.ts';
import type { Look, TaskRun } from '../pick/runs.ts';
import type { TaskJson, TaskSource } from '../schema/types.ts';
import { type Comparison, comparisonOf } from './compare.ts';
import { type PointsUnit, type Worth, minor } from './money.ts';
import { type Offer, asRow } from './offer.ts';
import type { Rates } from './rates.ts';
import { offersOf } from './store.ts';

const ratesOf = (look: Look | undefined): Rates | null =>
  look?.rates === undefined ? null : { ...look.rates, rates: new Map(Object.entries(look.rates.rates)) };

const NUMBER = String.raw`(?<![\d.,])\d[\d.,]*(?<![.,])`;
const SUM = new RegExp(
  String.raw`€\s?(${NUMBER})|(${NUMBER})\s?(euro ?cents?|€|euros?|eur|dollars?|usd|pounds?|gbp|francs?|chf)(?![\p{L}\d])`,
  'giu',
);
const UNITS: readonly [RegExp, string][] = [
  [/^(?:€|euros?|eur|euro ?cents?)$/i, 'EUR'],
  [/^(?:dollars?|usd)$/i, 'USD'],
  [/^(?:pounds?|gbp)$/i, 'GBP'],
  [/^(?:francs?|chf)$/i, 'CHF'],
];
/** The name of the programme, once it is found. No fact holds this sign. */
const NAME = '§';
/** "10,000 Larkwing miles": of how many the owner says it. */
const OF_MANY = new RegExp(
  String.raw`(${NUMBER})\s?(?=(?:${NAME}\s)?(?:points?|miles?|avios)(?![\p{L}\d]))`,
  'gu',
);
/** "A Larkwing mile", "per mile". */
const OF_ONE = new RegExp(
  String.raw`(?<=\s)(?:a|an|one|every|each|per)\s(?:${NAME}\s)?(?=(?:point|mile|avios)(?![\p{L}\d]))`,
  'gu',
);
const POINT: ReadonlyMap<string, PointsUnit> = new Map([
  ...(['point', 'points'] as const).map((w) => [w, 'points'] as const),
  ...(['mile', 'miles'] as const).map((w) => [w, 'miles'] as const),
  ['avios', 'avios'],
]);
const WORTH = ['worth', 'value', 'values', 'valued'];
/** All other words that such a sentence can have. With any further one it can say something else, so it counts for nothing. */
const BESIDE = ['owner', 'i', 'my', 'the', 'is', 'are', 'of', 'at', 'for', 'per', 'each'];

/** A number as it is written in English. Null: "1.234" can be a little more than one, or a thousand. */
function exact(said: string, isCents = false): string | null {
  if (/^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/.test(said)) return said.replaceAll(',', '');
  if (!isCents && /^[1-9]\d{0,2}\.\d{3}$/.test(said)) return null;
  return /^\d+(?:\.\d+|,\d{1,2})?$/.test(said) ? said.replace(',', '.') : null;
}
/** The point of a decimal text, so many places further to the right, or to the left. */
function shifted(amount: string, by: number): string {
  const [whole = '0', part = ''] = amount.split('.');
  const digits = whole.padStart(1 - by, '0') + part.padEnd(by, '0');
  const at = Math.max(whole.length, 1 - by) + by;
  const rest = digits.slice(at);
  return `${digits.slice(0, at).replace(/^0+(?=\d)/, '')}${rest === '' ? '' : `.${rest}`}`;
}
/** So many places of a sum are counted with. */
const PLACES = 4;

export interface SaidWorth {
  /** The id of the place whose programme it is. */
  source: string;
  unit: PointsUnit;
  worth: Worth;
}
/**
 * What the owner says that points are worth: a sum with its currency, for a number of points, of one programme that is a
 * place of the task. Every word has to be one of such a sentence. Null: it is not, or something of it is missing.
 */
export function worthIn(
  words: string,
  sources: readonly Pick<TaskSource, 'id' | 'label'>[],
): SaidWorth | null {
  let said = ` ${plain(words.replaceAll('_', ' '))} `;
  if (said.includes(NAME)) return null;
  const named: string[] = [];
  // The longest name first: "Air" is no place in "Air Verona points".
  for (const { id, label } of sources.toSorted((x, y) => y.label.length - x.label.length)) {
    const without = said.replaceAll(` ${plain(label)} `, ` ${NAME} `);
    if (without !== said) named.push(id);
    said = without;
  }
  const [source] = named;
  const [sums, many] = [[...said.matchAll(SUM)], [...said.matchAll(OF_MANY)]];
  const [sum] = sums;
  if (source === undefined || named.length > 1 || sum === undefined || sums.length > 1 || many.length > 1)
    return null;
  const rest = said
    .replace(SUM, ' ')
    .replace(OF_MANY, ' ')
    .replace(OF_ONE, ' ')
    .split(/[\s,.:]+/u)
    .filter((w) => w !== '' && w !== NAME);
  const units = new Set(rest.flatMap((w) => POINT.get(w) ?? []));
  const [unit] = units;
  const isPlain = rest.every((w) => POINT.has(w) || [...WORTH, ...BESIDE].includes(w));
  if (unit === undefined || units.size > 1 || !isPlain || !rest.some((w) => WORTH.includes(w))) return null;
  // "Larkwing points are worth 100 USD" can be all that they have.
  const isOfOne = rest.includes('each') || said.search(OF_ONE) >= 0;
  if (isOfOne === many.length > 0) return null;
  const per = many[0] === undefined ? 1 : Number(exact(many[0][1] ?? '') ?? Number.NaN);
  const isCents = /cent/.test(sum[3] ?? '');
  const amount = exact(sum[1] ?? sum[2] ?? '', isCents);
  const currency = UNITS.find(([form]) => form.test(sum[3] ?? '€'))?.[1];
  if (currency === undefined || amount === null || !Number.isSafeInteger(per) || per < 1) return null;
  const whole = isCents ? shifted(amount, -2) : amount;
  // "1.234 cents" is a sum for more points than one, so that no place of it is lost.
  const more = Math.max(0, (whole.split('.')[1] ?? '').length - PLACES);
  const of = per * 10 ** more;
  if (!Number.isSafeInteger(of)) return null;
  return {
    ...{ source, unit },
    worth: { amount: shifted(whole, more), currency, ...(of === 1 ? {} : { per: of }) },
  };
}
const plain = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const isSameWorth = (x: Worth, y: Worth): boolean =>
  x.currency === y.currency && minor(x.amount) * BigInt(y.per ?? 1) === minor(y.amount) * BigInt(x.per ?? 1);

/** By the rows of memory that the owner said and this bot may know. Two that say different things count for nothing. */
function worthOf(
  r: Reader,
  row: TaskRun,
  task: TaskJson,
): (source: string, unit: PointsUnit) => Worth | null {
  const { space } = readRun(r, row.runId);
  const said = r
    .prepare(
      `SELECT subject, predicate, value FROM facts WHERE origin = 'owner' AND valid_to IS NULL AND unsure = 0
         AND sensitivity = 'normal' AND vault_ref IS NULL AND scope IN ('owner', ?, ?)
         AND (known_to IS NULL OR EXISTS (SELECT 1 FROM json_each(known_to) WHERE value = ?))
         AND id NOT IN (SELECT x.value FROM tombstones t, json_each(t.match, '$.refs') x) ORDER BY id DESC`,
    )
    .all([`space:${space}`, `bot:${row.bot}@${space}`, row.bot])
    .flatMap((x) => worthIn([x['subject'], x['predicate'], x['value']].join(' '), task.sources) ?? []);
  return (source, unit) => {
    const [first, ...others] = said.filter((x) => x.source === source && x.unit === unit);
    return first !== undefined && others.every((x) => isSameWorth(x.worth, first.worth)) ? first.worth : null;
  };
}

const ofTask = (offers: readonly Offer[], task: TaskJson): Offer[] =>
  offers.filter((o) => task.sources.some((s) => s.id === o.source));
/**
 * The comparison of what a run has read for a task, by its rules as they are now. Null: it has read no row. One that the
 * owner sees is made anew also when none of its rows is left, so that no price stays there that was not found again.
 */
export function comparisonIn(r: Reader, row: TaskRun, task: TaskJson): Comparison | null {
  const offers = ofTask(offersOf(r, row.runId), task);
  if (offers.length === 0 && row.look?.view === undefined) return null;
  return comparisonOf({
    ...{ task, inputs: row.inputs, offers, sources: row.reached?.sources ?? [], rates: ratesOf(row.look) },
    worthOf: worthOf(r, row, task),
  });
}
/** Its rows in their order, as the checks at the end of a run read them. */
export const resultOf = (c: Comparison): Result => ({
  rows: c.groups.flatMap((g) => g.rows.map(({ offer }) => asRow(offer))),
  fields: [
    ...new Set(['price', ...c.groups.flatMap((g) => g.rows.flatMap((x) => Object.keys(x.offer.fields)))]),
  ],
});
