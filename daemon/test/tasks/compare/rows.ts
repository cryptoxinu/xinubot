import { parseOutline, pruned, shown } from '../../../src/browser/page/outline.ts';
import type { InputValue } from '../../../src/tasks/inputs/resolve.ts';
import { type Comparison, type ToCompare, comparisonOf } from '../../../src/tasks/compare/compare.ts';
import { type Offer, freshFor, offerOf } from '../../../src/tasks/compare/offer.ts';
import { type CellAt, type RowAt, linesOf, rowsOf } from '../../../src/tasks/lookup/page.ts';
import type { RuleCheck, TaskJson, TaskSource } from '../../../src/tasks/schema/types.ts';

export type Task = Pick<TaskJson, 'title' | 'sources' | 'rules' | 'result'>;
export const site = (label: string, more: Partial<TaskSource> = {}): TaskSource & { origin: string } => ({
  ...{ id: label.toLowerCase(), label, origin: `https://${label.toLowerCase()}.example`, route: 'browser' },
  ...more,
});
export const taskWith = (sources: TaskSource[], ...rules: [string, RuleCheck?][]): Task => ({
  ...{ title: 'Trip search', sources, result: { form: 'comparison' } },
  rules: rules.map(([words, check], i) => ({
    ...{ id: `r${i + 1}`, words, from: { messageId: 'msg_1', start: 0, end: words.length } },
    ...(check === undefined ? {} : { check }),
  })),
});
export const INPUTS: InputValue[] = [
  { name: 'place', value: 'Lisbon', from: 'message' },
  { name: 'dates', value: '2027-03-12 to 2027-03-19', from: 'message' },
];
export const CELLS: Record<string, CellAt> = {
  total: { label: 'Total' },
  cabin: { label: 'Cabin' },
  points: { label: 'Points' },
  cash: { label: 'Cash' },
};
export const ITEM: RowAt = { role: 'listitem' };
/** A page of results as the browser tells it: what the library makes of a page, in the lines of a snapshot. */
export const outlineOf = (rows: readonly (readonly string[])[], ...around: string[]): string =>
  pruned(parseOutline(libraryOutline(rows, around)))
    .map(shown)
    .join('\n');
const libraryOutline = (rows: readonly (readonly string[])[], around: readonly string[]): string =>
  [
    ...['- main', '  - heading "Results" [level=1]'],
    ...around.map((s) => `  - text: ${JSON.stringify(s)}`),
    '  - list',
    ...rows.flatMap((lines, i) => [
      ...['    - listitem:', `      - heading "Offer ${i + 1}" [level=3]`],
      ...lines.map((s) => `      - text: ${JSON.stringify(s)}`),
      ...[`      - link "Details" [ref=e${i + 1}]:`, `        - /url: /offer/${i + 1}`],
    ]),
  ].join('\n');

let n = 0;
/** What code reads on such a page, as the tool does it. */
export function offersIn(
  outline: string,
  source: TaskSource & { origin: string },
  { kind = 'Flights', cells = CELLS, row = ITEM, seenAt = 1_000 } = {},
): Offer[] {
  const { rows, rest } = rowsOf(linesOf(outline), row, cells, ['total', 'points', 'cash']);
  return rows.map((r) =>
    offerOf(r, rest, {
      ...{
        id: `ofr_${String((n += 1)).padStart(26, '0')}`,
        runId: 'run_1',
        source,
        account: null,
        seenAt,
        kind,
      },
      ...{ page: `${source.origin}/results`, freshMs: freshFor({ result: { form: 'comparison' } }, kind) },
      ...((source.items ?? []).length > 0 ? { code: 'no' as const } : {}),
    }),
  );
}
export const compared = (task: Task, offers: Offer[], more: Partial<ToCompare> = {}): Comparison =>
  comparisonOf({
    ...{ task, inputs: INPUTS, offers, sources: [], rates: null, worthOf: () => null },
    ...more,
  });
