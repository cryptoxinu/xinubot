import type { Block, View } from '@xinu/proto';
import { sayValue } from './derive.ts';
import { type Amount, amountOf, canonical, isMoney, sumOf, tidy } from './numbers.ts';
import { placesIn } from './order.ts';
import type { Report } from './report.ts';
import { countedRows, fold, isWorked } from './rows.ts';

/** What a chart may not make of its numbers: two measures on one axis, days out of their order, a rise that is a fall. */

type Chart = Extract<Block, { type: 'chart' }>;

/** Days, months and years are drawn from the first to the last, each with its own values. */
export function inOrder(view: View, report: Report): View {
  const blocks = view.blocks.map((b): Block => {
    if (b.type !== 'chart' || b.rows !== undefined || b.x === undefined) return b;
    const at = (placesIn(b.x) ?? []).map((n, i) => ({ i, at: n }));
    const sorted = at.toSorted((p, q) => p.at - q.at || p.i - q.i);
    if (sorted.every((d, i) => d.i === i) || b.series.some((s) => s.values?.length !== at.length)) return b;
    const moved = <T>(list: readonly T[]): T[] => sorted.flatMap(({ i }) => list.slice(i, i + 1));
    return report.mended(`blocks.${b.id}.x`, 'in_order', {
      ...b,
      x: moved(b.x),
      series: b.series.map((s) => (s.values === undefined ? s : { ...s, values: moved(s.values) })),
    });
  });
  return { ...view, blocks };
}

/** How many times larger the numbers of one series may be before the other is a flat line at the foot. */
const MOST_APART = 10;

export function checkAxis(b: Chart, view: View, path: string, report: Report): void {
  const units = new Set(b.series.map((s) => canonical(s.unit ?? b.unit ?? '')));
  // Drawn from rows, 3 EUR and 9 USD would be two bars of one measure.
  const source = b.rows === undefined ? undefined : view.blocks.find((x) => x.id === b.rows);
  const rows = source === undefined ? [] : (countedRows(view, source) ?? []);
  const written = b.series.flatMap(({ field }) =>
    field === undefined ? [] : rows.map((r) => canonical(amountOf(r[field])?.unit ?? '')),
  );
  const money = new Set([...units, ...written].filter(isMoney));
  const says = 'a chart has one axis and so one unit; give each measure a chart of its own';
  if (units.size > 1 || money.size > 1) return report.fault(`${path}.series`, 'mixed_units', says);
  if (b.series.length < 2 || !units.has('')) return;
  const sizes = b.series
    .map((s) => Math.max(...(s.values ?? []).map((v) => Math.abs(v ?? 0))))
    .filter((n) => n > 0);
  if (sizes.length > 1 && Math.max(...sizes) / Math.min(...sizes) > MOST_APART)
    report.fault(`${path}.series`, 'mixed_units', `${says}. Where they are one measure, name its \`unit\``);
}

/** "+12%" typed beside a line that falls from 100 to 90 (R-405). */
export function checkChanges(view: View, report: Report): void {
  const charts = view.blocks.filter((b) => b.type === 'chart');
  const stats = view.blocks.filter((b) => b.type === 'stat');
  for (const s of stats) {
    const typed = isWorked(s.change) ? null : amountOf(s.change);
    // "+4% on last year" is of something else.
    if (typed === null || /\s/.test(typed.unit)) continue;
    const found = charts.flatMap((c) =>
      c.series
        .filter((x) => x.quiet !== true && isOf(s, c, x, charts.length === 1 && stats.length === 1))
        .map((x) => ({ block: c.id, name: x.name, values: (x.values ?? []).filter((v) => v !== null) })),
    );
    const [one] = found;
    if (one === undefined || found.length > 1 || one.values.length < 2) continue;
    if (changes(one.values, typed.unit === '%').some((n) => isRounded(n, typed, s.change))) continue;
    report.lookAt(
      `blocks.${s.id}.change says ${sayValue(s.change)}, and the chart ${one.block} goes from ${one.values[0]} to ${one.values.at(-1)}. The rule \`change\` works it out.`,
    );
  }
}

/** The one stat beside the one chart, or a stat of the name of a series, or over its last value. */
function isOf(
  s: Extract<Block, { type: 'stat' }>,
  c: Chart,
  x: Chart['series'][number],
  alone: boolean,
): boolean {
  const last = (x.values ?? []).filter((v) => v !== null).at(-1);
  const value = isWorked(s.value) ? undefined : amountOf(s.value)?.n;
  const label = fold(s.label ?? '').trim();
  return (
    (alone && c.series.length === 1) ||
    (label !== '' && [x.name, c.title ?? ''].some((n) => fold(n).trim() === label)) ||
    (value !== undefined && value === last)
  );
}

/** What each earlier point has become at the last. */
function changes(values: number[], percent: boolean): number[] {
  const last = values.at(-1) ?? 0;
  return values.slice(0, -1).flatMap((v) => {
    if (!percent) return [sumOf([last, -v])];
    return v === 0 ? [] : [tidy((sumOf([last, -v]) / Math.abs(v)) * 100)];
  });
}
function isRounded(n: number, typed: Amount, text: unknown): boolean {
  const places = /[.,](\d{1,2})(?!\d)/.exec(String(text))?.[1]?.length ?? 0;
  return Math.abs(n - typed.n) <= 0.5 / 10 ** places + 1e-9;
}
