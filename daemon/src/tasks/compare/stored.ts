import { type Reader, readRun } from '../../engine/rows.ts';
import type { Result } from '../ends/rows.ts';
import type { Look, TaskRun } from '../pick/runs.ts';
import type { TaskJson } from '../schema/types.ts';
import { type Comparison, comparisonOf } from './compare.ts';
import type { Money } from './money.ts';
import { type Offer, asRow } from './offer.ts';
import type { Rates } from './rates.ts';
import { offersOf } from './store.ts';

const ratesOf = (look: Look | undefined): Rates | null =>
  look?.rates === undefined ? null : { ...look.rates, rates: new Map(Object.entries(look.rates.rates)) };

const WORTH =
  /(?:€\s?(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s?(euro ?cents?|cents?|€|euros?|eur|dollars?|usd|pounds?|gbp|francs?|chf))(?![\p{L}\d])/iu;
const UNITS: readonly [RegExp, string][] = [
  [/^(?:€|euros?|eur|euro ?cents?)$/i, 'EUR'],
  [/^(?:dollars?|usd)$/i, 'USD'],
  [/^(?:pounds?|gbp)$/i, 'GBP'],
  [/^(?:francs?|chf)$/i, 'CHF'],
];
/** What the owner says that one point is worth. A "cent" without its currency tells nobody which one. */
export function worthIn(words: string): Money | null {
  if (!/(?<!\p{L})(?:points?|miles?|punkte?|meilen?)(?!\p{L})/iu.test(words)) return null;
  if (!/(?<!\p{L})(?:worth|wert|value[ds]?)(?!\p{L})/iu.test(words)) return null;
  const m = WORTH.exec(words);
  const said = m?.[1] ?? m?.[2];
  if (said === undefined) return null;
  const unit = m?.[3] ?? '€';
  const currency = UNITS.find(([form]) => form.test(unit))?.[1];
  if (currency === undefined) return null;
  const amount = said.replace(',', '.');
  // "1.2 euro cents": two places further down, as a text and never by a number that rounds.
  const [whole = '0', part = ''] = amount.split('.');
  return /cent/i.test(unit)
    ? { amount: `0.${whole.padStart(2, '0')}${part}`, currency }
    : { amount, currency };
}
const plain = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
/** By a row of memory that the owner said and this bot may know: one that names the place, else one that names none. */
function worthOf(r: Reader, row: TaskRun, task: TaskJson): (source: string) => Money | null {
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
/** The comparison of what a run has read for a task, by its rules as they are now. Null: it has read no row. */
export function comparisonIn(r: Reader, row: TaskRun, task: TaskJson): Comparison | null {
  const offers = ofTask(offersOf(r, row.runId), task);
  if (offers.length === 0) return null;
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
