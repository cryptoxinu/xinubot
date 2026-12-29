import { type Reader, readRun } from '../../engine/rows.ts';
import type { Result } from '../ends/rows.ts';
import type { Look, TaskRun } from '../pick/runs.ts';
import type { TaskJson } from '../schema/types.ts';
import { decimalOf } from '../teach/checks.ts';
import { type Comparison, comparisonOf } from './compare.ts';
import type { Worth } from './money.ts';
import { type Offer, asRow } from './offer.ts';
import type { Rates } from './rates.ts';
import { offersOf } from './store.ts';

const ratesOf = (look: Look | undefined): Rates | null =>
  look?.rates === undefined ? null : { ...look.rates, rates: new Map(Object.entries(look.rates.rates)) };

const NUMBER = String.raw`(?<![\d.,])(?:\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,]\d+)?(?![\d.,]*\d)`;
const SUM = new RegExp(
  String.raw`€\s?(${NUMBER})|(${NUMBER})\s?(euro ?cents?|cents?|€|euros?|eur|dollars?|usd|pounds?|gbp|francs?|chf)(?![\p{L}\d])`,
  'giu',
);
const UNITS: readonly [RegExp, string][] = [
  [/^(?:€|euros?|eur|euro ?cents?)$/i, 'EUR'],
  [/^(?:dollars?|usd)$/i, 'USD'],
  [/^(?:pounds?|gbp)$/i, 'GBP'],
  [/^(?:francs?|chf)$/i, 'CHF'],
];
const POINT = String.raw`(?:points?|miles?|punkte?|meilen?)(?!\p{L})`;
/** "10,000 miles": of how many the owner says it. */
const OF_MANY = new RegExp(String.raw`(${NUMBER})\s?${POINT}`, 'giu');
const OF_ONE =
  /(?<!\p{L})(?:a|one|each|every|per|ein|eine|pro)\s+(?:[\p{L}]+\s+)?(?:point|mile|punkt|meile)(?!\p{L})/iu;
/** A number in another form than digits, or a further one: then nobody can tell of how many it is said. */
const OTHER_NUMBER = /\d|(?<!\p{L})(?:hundred|thousand|million|hundert|tausend)(?!\p{L})/iu;

/**
 * What the owner says that points are worth: one of them, or as many as they name. Null: the sum, its currency or the
 * number of points is not clear. "My miles are worth 100 USD" can be all that they have.
 */
export function worthIn(words: string): Worth | null {
  if (!new RegExp(String.raw`(?<!\p{L})${POINT}`, 'iu').test(words)) return null;
  if (!/(?<!\p{L})(?:worth|wert|value[ds]?)(?!\p{L})/iu.test(words)) return null;
  const [sums, many] = [[...words.matchAll(SUM)], [...words.matchAll(OF_MANY)]];
  const [m] = sums;
  if (m === undefined || sums.length > 1 || many.length > 1) return null;
  if (OTHER_NUMBER.test(words.replace(SUM, ' ').replace(OF_MANY, ' '))) return null;
  const unit = m[3] ?? '€';
  const isCents = /cent/i.test(unit);
  const currency = UNITS.find(([form]) => form.test(unit))?.[1];
  const said = m[1] ?? m[2] ?? '';
  // Of cents nobody says a thousand: "1.234 cents" has three places.
  const amount = isCents || /^0/.test(said) ? said.replace(',', '.') : decimalOf(said);
  if (currency === undefined || amount === null) return null;
  const per = many[0] === undefined ? 1 : Number(decimalOf(many[0][1] ?? ''));
  if (!Number.isSafeInteger(per) || per < 1) return null;
  if (many.length === 0 && !isCents && Number(amount) >= 1 && !OF_ONE.test(words)) return null;
  // "1.2 euro cents": two places further down, as a text and never by a number that rounds.
  const [whole = '0', part = ''] = amount.split('.');
  const digits = whole.padStart(3, '0');
  return {
    ...{ amount: isCents ? `${digits.slice(0, -2)}.${digits.slice(-2)}${part}` : amount, currency },
    ...(per === 1 ? {} : { per }),
  };
}
const plain = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
/** By a row of memory that the owner said and this bot may know: one that names the place, else one that names none. */
function worthOf(r: Reader, row: TaskRun, task: TaskJson): (source: string) => Worth | null {
  const { space } = readRun(r, row.runId);
  const said = r
    .prepare(
      `SELECT subject, predicate, value FROM facts WHERE origin = 'owner' AND valid_to IS NULL AND unsure = 0
         AND sensitivity = 'normal' AND vault_ref IS NULL AND scope IN ('owner', ?, ?)
         AND (known_to IS NULL OR EXISTS (SELECT 1 FROM json_each(known_to) WHERE value = ?))
         AND id NOT IN (SELECT x.value FROM tombstones t, json_each(t.match, '$.refs') x) ORDER BY id DESC`,
    )
    .all([`space:${space}`, `bot:${row.bot}@${space}`, row.bot])
    .flatMap((x) => {
      const words = [x['subject'], x['predicate'], x['value']].join(' ').replaceAll('_', ' ');
      const worth = worthIn(words);
      return worth === null ? [] : [{ words: plain(words), worth }];
    });
  const names = task.sources.map((s) => ({ id: s.id, label: plain(s.label) }));
  return (source) => {
    const own = names.find((n) => n.id === source);
    const hit =
      said.find((x) => own !== undefined && x.words.includes(own.label)) ??
      said.find((x) => !names.some((n) => x.words.includes(n.label)));
    return hit?.worth ?? null;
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
