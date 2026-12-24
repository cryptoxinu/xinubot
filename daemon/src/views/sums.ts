import type { Block, View, Worked } from '@xinu/proto';
import { derive, workOut, failed } from './derive.ts';
import { type Amount, amountOf, canonical, isMoney, tidy } from './numbers.ts';
import { type Row, blockRows, isEmpty, isWorked, omit, textOf } from './rows.ts';
import type { Report } from './report.ts';

/** What the money of a view adds up to, and in which unit: the measure for every total that a bot types (R-405). */
export interface Sum extends Amount {
  block: string;
  field: string;
  /** Over all rows, or over those that share a state or a group. */
  whole: boolean;
}

type Rows = Extract<Block, { type: 'list' | 'table' }>;

/** Rows to choose from: what they cost together, nobody pays. Where the view sums them itself, they are none. */
const toChooseFrom = (b: Rows, summed: ReadonlySet<string>): boolean =>
  summed.has(b.id) || (b.type === 'table' && (b.total ?? []).length > 0)
    ? false
    : b.rows.some((r) => r.pick === true) ||
      (b.type === 'table' && b.columns.some((c) => c.decides === true));

function moneyFields(b: Rows): string[] {
  if (b.type === 'table')
    return b.columns
      .filter((c) => c.kind === 'money' || c.kind === undefined || c.kind === 'number')
      .filter(
        (c) => c.kind === 'money' || isMoney(c.unit ?? '') || allMoney(b.rows.map((r) => r.cells[c.key])),
      )
      .map((c) => c.key);
  const ends = b.rows.map((r) => (isWorked(r.end) ? undefined : r.end));
  const own = isMoney(b.unit ?? '') && ends.some((v) => amountOf(v) !== null);
  return own || allMoney(ends) ? ['end'] : [];
}
function allMoney(values: readonly (Row[string] | undefined)[]): boolean {
  const there = values.filter((v) => v !== undefined && v !== null && v !== '');
  return there.length > 0 && there.every((v) => isMoney(amountOf(v)?.unit ?? ''));
}

const PARTS: readonly ((r: Row) => string)[] = [
  (r) =>
    r['done'] === undefined && r['state'] === undefined
      ? ''
      : `done ${r['done'] === true || r['state'] === 'done'}`,
  (r) => textOf(r['state']),
  (r) => textOf(r['group']),
];

/** Every sum that the rows with money make. Columns in two units make none. */
export function moneySums(view: View): Sum[] {
  const summed = new Set(
    [...workedAt(view)].flatMap(({ value }) => (value.rule === 'sum' ? (value.of?.block ?? []) : [])),
  );
  return view.blocks.flatMap((block): Sum[] => {
    if ((block.type !== 'list' && block.type !== 'table') || toChooseFrom(block, summed)) return [];
    // A row that is itself a sum of the others is none of them.
    const own = block.type === 'list' ? block.rows.filter((r) => !isWorked(r.end)) : [];
    const b = block.type === 'list' ? { ...block, rows: own } : block;
    const rows = blockRows(view, b) ?? [];
    return moneyFields(b).flatMap((field) => {
      const of = (some: Row[], whole: boolean): Sum[] => {
        const got = workOut({ rule: 'sum', of: { block: b.id, field } }, some, {}, b);
        if (failed(got) || typeof got.result !== 'number') return [];
        return [{ block: b.id, field, n: got.result, unit: canonical(got.unit ?? ''), whole }];
      };
      const parts = PARTS.flatMap((name) => [...Map.groupBy(rows, name)].filter(([k]) => k !== ''));
      return [...of(rows, true), ...parts.flatMap(([, some]) => of(some, false))];
    });
  });
}

/** What two sums make together, and what one leaves of another: a budget, what is spent and what is left. */
export function between(amounts: readonly Amount[]): Amount[] {
  return amounts.flatMap((a, i) =>
    amounts.slice(i + 1).flatMap((b) => {
      if (canonical(a.unit) !== canonical(b.unit)) return [];
      return [tidy(a.n + b.n), tidy(Math.abs(a.n - b.n))].map((n) => ({ n, unit: canonical(a.unit) }));
    }),
  );
}

/** The rules whose number has the unit of the rows. What a count, a share or a span is called is for the bot to say. */
const IN_UNIT = ['sum', 'mean', 'min', 'max', 'last', 'change', 'left', 'per'];

const TIMES = /^(min(ute)?s?|h|hrs?|hours?|days?|nights?|weeks?|months?|years?)\b/i;
const SIGNS: Record<string, RegExp> = { $: /^[A-Z]{2}D\b/, '¥': /^(JPY|CNY)\b/, kr: /^(SEK|NOK|DKK)\b/ };
const first = (unit: string): string => canonical(unit.trim().split(/[\s/]/, 1)[0] ?? '');

/** Whether a number of the rows' unit may not be called by the other. "EUR so far" and "€" are EUR. */
function differs(rows: string, asked: string): boolean {
  const [own, other] = [first(rows), first(asked)];
  if (own === '' || other === '' || own.toLowerCase() === other.toLowerCase()) return false;
  if (SIGNS[own]?.test(other) === true || SIGNS[other]?.test(own) === true) return false;
  return isMoney(own) || isMoney(other) || (TIMES.test(own) && TIMES.test(other) && own[0] !== other[0]);
}

const KEYS = ['aside', 'value', 'note', 'change', 'goal', 'end', 'endNote'];

/** Every value that names a rule, with its place. */
export function* workedAt(view: View): Generator<{ path: string; value: Worked; block?: Block }> {
  if (isWorked(view.aside)) yield { path: 'aside', value: view.aside };
  for (const block of view.blocks) {
    const at = `blocks.${block.id}`;
    const inside: [string, object][] = [[at, block]];
    if (block.type === 'list')
      for (const [i, r] of block.rows.entries()) inside.push([`${at}.rows[${i}]`, r]);
    for (const [path, o] of inside)
      for (const key of KEYS) {
        const value = (o as Record<string, unknown>)[key];
        if (isWorked(value)) yield { path: `${path}.${key}`, value, block };
      }
  }
}

/** A number is told in the unit of its rows: 785 EUR are neither 785 USD nor 785 nights. */
export function checkUnits(view: View, today: string, report: Report): void {
  const plain = derive(withoutUnits(view), {}, today).view;
  const own = new Map([...workedAt(plain)].map((w) => [w.path, w.value.unit ?? '']));
  for (const { path, value, block } of workedAt(view)) {
    if (value.rule === undefined || !IN_UNIT.includes(value.rule)) continue;
    const rows = own.get(path) ?? '';
    const beside = block?.type === 'stat' && path.endsWith('.value') ? block.unit : undefined;
    const asked = [value.unit, beside].find((u) => u !== undefined && differs(rows, u));
    if (asked !== undefined) otherUnit(path, rows, asked, report);
  }
  for (const b of view.blocks) {
    if (b.type !== 'table') continue;
    for (const [i, c] of b.columns.entries()) {
      const cells = b.rows.map((r) => r.cells[c.key]).filter((v) => !isEmpty(v));
      const units = [...new Set(cells.map((v) => canonical(amountOf(v)?.unit ?? '')))];
      const [other = ''] = units;
      // A bare number is in the unit of its column, and a price in points is no price in it.
      if (c.unit !== undefined && units.length === 1 && differs(other, c.unit))
        otherUnit(`blocks.${b.id}.columns[${i}].unit`, other, c.unit, report);
    }
  }
}
const otherUnit = (path: string, rows: string, asked: string, report: Report): undefined =>
  report.fault(
    path,
    'other_unit',
    `the rows are in ${rows}, not in ${asked}. Leave \`unit\` out; code takes it from the rows`,
  );

function withoutUnits(view: View): View {
  const bare = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(bare);
    if (typeof v !== 'object' || v === null) return v;
    const own = isWorked(v) ? omit(v, 'unit') : v;
    return Object.fromEntries(Object.entries(own).map(([k, x]) => [k, bare(x)]));
  };
  return bare(view) as View;
}
