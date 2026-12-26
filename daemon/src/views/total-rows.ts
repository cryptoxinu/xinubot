import type { Block, Json, ListBlock, TableBlock, View } from '@xinu/proto';
import { isComputed, unitOf } from './derive.ts';
import { type Amount, amountOf, canonical, sayAmount, tidy } from './numbers.ts';
import type { Report } from './report.ts';
import { type Row, flat, isEmpty, isWorked, matches, omit, stateOf, textOf } from './rows.ts';
import { workedAt } from './sums.ts';
import { type TotalName, isPlainTotal, totalName } from './total-names.ts';

/**
 * The rows that are a total of other rows (R-405): "Total", "Subtotal", and the tax between two of them. A rule reads
 * the rows without them, or an invoice is counted twice. Such a row has the name of a total and a number that the rows
 * above it make, or the bot has marked it. One whose number they do not make is asked about once and is then a row like
 * the others, and code vouches for no sum over that list.
 */

type Listing = ListBlock | TableBlock;
type Kind = 'row' | 'tax' | 'tax_between' | 'tax_within' | 'total' | 'unclear';
/** What no rule counts. */
const OUT: ReadonlySet<Kind | undefined> = new Set<Kind>(['total', 'tax_between', 'tax_within']);

interface Cell extends Amount {
  text: Json;
}
interface Line {
  row: Row;
  name: TotalName | undefined;
  marked: boolean;
  /** What stands in each field: an amount, or null for something else than one. */
  cells: ReadonlyMap<string, Cell | null>;
}

/** The field that names a row: the first of a table in which something stands. */
export function nameOf(b: Block, row: Row): string {
  if (b.type !== 'table') return 'title';
  const keys = b.columns.map((c) => c.key);
  return keys.find((k) => !isEmpty(row[k])) ?? keys[0] ?? 'title';
}

/** Whether a typed number is this one, or this one rounded. */
export function agrees(typed: number, text: Json, n: number): boolean {
  const places = /[.,](\d{1,2})(?!\d)/.exec(textOf(text))?.[1]?.length ?? 0;
  return Math.abs(Math.abs(typed) - Math.abs(n)) < 10 ** -places;
}

const NOT_ADDED = ['score', 'date', 'time'];
/** The fields of a block that may hold what a total adds up. */
function fieldsOf(b: Listing): string[] {
  if (b.type === 'table') return b.columns.filter((c) => !NOT_ADDED.includes(c.kind ?? '')).map((c) => c.key);
  return [...new Set(['end', ...b.rows.flatMap((r) => Object.keys(r.cells ?? {}))])];
}

function linesOf(b: Listing): Line[] {
  const rows = b.rows.map(flat);
  const fields = fieldsOf(b);
  return rows.map((row, i): Line => {
    const own = nameOf(b, row);
    const cells = fields.flatMap((f): [string, Cell | null][] => {
      const v = row[f];
      if (f === own || v === undefined || isEmpty(v)) return [];
      const a = amountOf(v);
      if (a === null) return [[f, null]];
      return [[f, { n: a.n, unit: canonical(a.unit === '' ? unitOf(b, f) : a.unit), text: v }]];
    });
    const given = b.rows[i];
    const end = given !== undefined && 'end' in given ? given.end : undefined;
    // A row whose end adds up its own list says so itself.
    const adds = isWorked(end) && end.rule === 'sum' && end.of?.block === b.id;
    return {
      ...{ row, name: totalName(textOf(row[own])), marked: given?.isTotal === true || adds },
      cells: new Map(cells),
    };
  });
}

/** Lines above one, whose numbers together may be its own. */
interface Way {
  lines: Line[];
  taxed: boolean;
}

/** The fields in which a row has an amount. */
const amountsOf = (line: Line | undefined): string[] =>
  [...(line?.cells ?? [])].flatMap(([field, cell]) => (cell === null ? [] : [field]));
const added = (lines: readonly Line[], field: string): number[] =>
  lines.flatMap((l) => l.cells.get(field)?.n ?? []);
const sum = (list: readonly number[]): number => tidy(list.reduce((a, b) => a + b, 0));

const ROWS: readonly Kind[] = ['row', 'unclear'];
const ALL: readonly Kind[] = [...ROWS, 'tax', 'tax_between'];

class Reading {
  readonly lines: readonly Line[];
  readonly kinds: Kind[] = [];

  constructor(b: Listing) {
    this.lines = linesOf(b);
    for (const [i, line] of this.lines.entries()) this.kinds.push(this.#kindOf(line, i));
    this.#afterTheLast();
  }

  #kindOf(line: Line, i: number): Kind {
    const { name } = line;
    if (line.marked) {
      this.#taxesBetween(i);
      return 'total';
    }
    if (name === undefined || amountsOf(line).length === 0) return 'row';
    if (name === 'tax' || name === 'tax_within') return name;
    const ways = [...line.cells.keys()].flatMap((f) => this.wayTo(i, f) ?? []);
    if (ways.length > 0) {
      if (ways.some((w) => w.taxed)) this.#taxesBetween(i);
      return 'total';
    }
    return name === 'total' || name === 'total_of' ? 'unclear' : 'row';
  }

  #last(before: number): number {
    return this.kinds.slice(0, before).lastIndexOf('total');
  }

  #taxesBetween(i: number): void {
    const from = this.#last(i);
    if (from < 0) return;
    for (let j = from + 1; j < i; j++) if (this.kinds[j] === 'tax') this.kinds[j] = 'tax_between';
  }

  /** What stands below the last total says what is in it, net and tax, or leaves open whether it is. */
  #afterTheLast(): void {
    const at = this.#last(this.lines.length);
    const total = this.lines[at];
    const rest = this.lines.slice(at + 1);
    if (total === undefined || !rest.some((l) => l.name === 'tax')) return;
    const parts = rest.every((l) => l.name === 'tax' || l.name === 'net');
    const within =
      parts &&
      [...total.cells].some(([f, c]) => c !== null && rest.length > 1 && sum(added(rest, f)) === c.n);
    for (const [i, l] of rest.entries())
      if (within) this.kinds[at + 1 + i] = 'tax_within';
      else if (l.name === 'tax' && this.kinds[at + 1 + i] === 'tax') this.kinds[at + 1 + i] = 'unclear';
  }

  /** The lines above this one that its number is the sum of. A total at the head is one of all that follows. */
  wayTo(i: number, field: string): Way | undefined {
    const own = this.lines[i]?.cells.get(field);
    if (own === undefined || own === null) return undefined;
    const way = this.#ways(i).find(({ lines }) => {
      const cells = lines.flatMap((l) => l.cells.get(field) ?? (l.cells.has(field) ? [null] : []));
      if (cells.length === 0 || cells.some((c) => c === null || c.unit !== own.unit)) return false;
      const list = added(lines, field);
      if (agrees(own.n, own.text, sum(list))) return true;
      // At the foot of a column of marks stands their mean.
      const plain = this.lines[i]?.name === 'total' && list.length > 1;
      return plain && agrees(own.n, own.text, sum(list) / list.length);
    });
    return way ?? this.#totalsTo(i, field, own);
  }

  /**
   * The last totals above a line, two of them or more, alone or with what stands below them. Each is added to those that
   * were tried before it, so that a list full of totals is gone through once for each of them.
   */
  #totalsTo(i: number, field: string, own: Cell): Way | undefined {
    const totals = this.#above(i, ['total']).filter((l) => l.cells.has(field));
    const below = this.#above(i, ALL, this.#last(i)).filter((l) => l.cells.has(field));
    const fits = (l: Line): boolean => l.cells.get(field)?.unit === own.unit;
    const makes = (n: number, count: number): boolean =>
      agrees(own.n, own.text, tidy(n)) ||
      (this.lines[i]?.name === 'total' && agrees(own.n, own.text, tidy(n) / count));
    const rest = below.every(fits) ? sum(added(below, field)) : undefined;
    let n = 0;
    for (const [k, line] of totals.toReversed().entries()) {
      if (!fits(line)) return undefined;
      n += line.cells.get(field)?.n ?? 0;
      if (k === 0) continue;
      const lines = (): Line[] => totals.slice(-k - 1);
      if (makes(n, k + 1)) return { lines: lines(), taxed: false };
      if (rest !== undefined && makes(n + rest, k + 1 + below.length))
        return { lines: [...lines(), ...below], taxed: true };
    }
    return undefined;
  }

  /** The lines of these kinds above one, or between it and an earlier one. */
  #above(i: number, kinds: readonly Kind[], after = -1): Line[] {
    return this.lines.filter((_, j) => j < i && j > after && kinds.includes(this.kinds[j] ?? 'row'));
  }

  #ways(i: number): Way[] {
    if (i === 0) {
      const rest = this.lines.slice(1).filter((l) => l.name === undefined && !l.marked);
      return rest.length < 2 || this.lines[0]?.name === 'net' ? [] : [{ lines: rest, taxed: false }];
    }
    const from = this.#last(i);
    const all = this.#above(i, ALL, from);
    const ways: Way[] = [
      { lines: this.#above(i, ROWS), taxed: false },
      { lines: this.#above(i, ROWS, from), taxed: false },
      { lines: this.#above(i, ALL), taxed: true },
      { lines: all, taxed: true },
    ];
    const last = this.lines[from];
    if (last !== undefined && from < i - 1) ways.push({ lines: [last, ...all], taxed: true });
    return ways;
  }

  /** The rows that a rule counts, but for one. */
  others(i: number): Line[] {
    return this.lines.filter((_, j) => j !== i && !OUT.has(this.kinds[j]));
  }

  /** What the others hold in a field: their sum, where each has an amount in this unit. */
  sumOf(i: number, field: string, unit: string): number | undefined {
    const cells = this.others(i).map((l) => l.cells.get(field));
    const read = cells.flatMap((c) => (c?.unit === unit ? [c.n] : []));
    return read.length > 1 && read.length === cells.length ? sum(read) : undefined;
  }
}

/** Whether every row of a block is here, and none of them is one to choose. */
export const isComplete = (b: Listing): boolean =>
  ![b.more, b.where, b.source].some((x) => x !== undefined) &&
  !b.rows.some((r) => r.pick === true || r.state === 'not_checked');

/** Marks the total rows of each list and table, asks about those that no rows make, and makes a bare one the foot. */
export function withTotalRows(view: View, report: Report): View {
  const blocks = view.blocks.map((b): Block => {
    if ((b.type !== 'list' && b.type !== 'table') || b.source !== undefined || b.rows.length < 2) return b;
    const read = new Reading(b);
    const complete = isComplete(b);
    const asked = askAbout(b, read, complete, report);
    if (!asked) vouchForNone(view, b, read, report);
    askUnnamed(view, b, read, complete, report);
    const { kinds, lines } = read;
    const at = kinds.indexOf('total');
    if (b.type === 'table' && complete && isBare(b, read, at)) return asFoot(b, at, report);
    const held = new Set(
      lines.flatMap((l, i) => (OUT.has(kinds[i]) || kinds[i] === 'unclear' ? amountsOf(l) : [])),
    );
    return held.size === 0 && at < 0 ? b : marked(b, kinds, held);
  });
  return { ...view, blocks };
}

/** Asks once about a row "Total" whose number its rows do not make. Gives back whether it has asked. */
function askAbout(b: Listing, read: Reading, complete: boolean, report: Report): boolean {
  const before = report.count;
  for (const [i, line] of read.lines.entries()) {
    if (line.name !== 'total' || !complete) continue;
    for (const [field, cell] of line.cells) {
      if (cell === null || isPart(b, field) || read.wayTo(i, field) !== undefined) continue;
      const others = read.sumOf(i, field, cell.unit);
      if (others === undefined || (cell.unit === '' && isYear(cell.n))) continue;
      const path = `blocks.${b.id}.rows[${i}].${field}`;
      const says = `it says ${sayAmount(cell.n, cell.unit)}, and the other rows make ${sayAmount(others, cell.unit)}`;
      if (line.marked) {
        report.lookAt(`${path}: ${says}.`);
        continue;
      }
      const how =
        b.type === 'table'
          ? `If it is their sum, put \`total\`: ["${field}"] in place of the row`
          : `If it is their sum, leave the row out and say it in \`aside\`: ${JSON.stringify({ rule: 'sum', of: { block: b.id, field } })}`;
      report.ask(
        path,
        'wrong_number',
        says,
        `${how}. If it is a total of more than these rows, give it \`isTotal\`: true, or no rule can count the list`,
      );
    }
  }
  return report.count > before;
}
const isPart = (b: Listing, field: string): boolean =>
  b.type === 'table' && ['percent', 'share'].includes(b.columns.find((c) => c.key === field)?.kind ?? '');
const isYear = (n: number): boolean => Number.isInteger(n) && n > 1900 && n < 2100;

/** The rules whose number is wrong when a total is counted with its rows. */
const ADDS = ['sum', 'mean', 'share', 'min', 'max', 'change'];
/** The figures over a field of this block, the two sides of `left` and `per` among them. */
const overField = (
  view: View,
  b: Listing,
): { path: string; field: string; counts: (row: Row) => boolean }[] =>
  [...workedAt(view)]
    .flatMap(({ path, value }) => [
      { path, value },
      ...(['a', 'b'] as const).flatMap((side) => {
        const inner = value[side];
        return typeof inner === 'object' ? [{ path: `${path}.${side}`, value: inner }] : [];
      }),
    ])
    .flatMap(({ path, value: { rule = '', of, where } }) =>
      !ADDS.includes(rule) || of?.block !== b.id
        ? []
        : [
            {
              ...{ path: `${path}.of`, field: of.field ?? 'end' },
              counts: (row) => where === undefined || rule === 'share' || matches(row, where, stateOf(view)),
            },
          ],
    );

/** Code vouches for no sum over a list with a total that nobody can explain. */
function vouchForNone(view: View, b: Listing, read: Reading, report: Report): void {
  const open = read.lines.filter((_, i) => read.kinds[i] === 'unclear');
  if (open.length === 0) return;
  const figures = overField(view, b);
  if (b.type === 'table')
    for (const [i, c] of b.columns.entries())
      if (isComputed(c) && c.kind !== 'sum')
        for (const field of [...(c.of ?? []), ...(c.parts ?? []).map((p) => p.field)])
          figures.push({ path: `blocks.${b.id}.columns[${i}]`, field, counts: () => true });
  for (const { path, field, counts } of figures) {
    const one = open.find((l) => l.cells.has(field) && counts(l.row));
    if (one === undefined) continue;
    const name = JSON.stringify(textOf(one.row[nameOf(b, one.row)]));
    const says =
      one.name === 'tax'
        ? `the total above ${name} of ${b.id} may hold it already`
        : `the row ${name} of ${b.id} has the name of a total, and the rows above do not make its number`;
    const how = 'Give it `isTotal`: true and no rule counts it, or another name';
    if (!report.faults.some((f) => f.path === path)) report.fault(path, 'unclear_total', `${says}. ${how}`);
  }
}

/** A last row that is all others together, under a rule that adds it to them, is asked about whatever its name is. */
function askUnnamed(view: View, b: Listing, read: Reading, complete: boolean, report: Report): void {
  const i = read.lines.length - 1;
  const line = read.lines[i];
  if (line === undefined || !complete || read.kinds[i] !== 'row') return;
  const fields = [
    ...overField(view, b).flatMap((o) => (o.counts(line.row) ? [o.field] : [])),
    ...(b.type === 'table' ? (b.total ?? []) : []),
  ];
  const field = fields.find((f) => {
    const cell = line.cells.get(f);
    if (cell === undefined || cell === null) return false;
    // One and two are three by chance.
    return (i > 2 || Math.abs(cell.n) >= 100) && cell.n !== 0 && read.sumOf(i, f, cell.unit) === cell.n;
  });
  if (field === undefined) return;
  report.ask(
    `blocks.${b.id}.rows[${i}].${field}`,
    'wrong_number',
    'it is just what the rows above it make together, and a rule adds it to them',
    'If it is their total, give the row `isTotal`: true',
  );
}

/** Nothing stands in the row but the word "Total" and sums of the others, exact to the last cent. */
function isBare(b: TableBlock, read: Reading, at: number): boolean {
  const [row, line] = [b.rows[at], read.lines[at]];
  const alone = at === b.rows.length - 1 && read.kinds.every((k, i) => i === at || !OUT.has(k));
  if (row === undefined || line === undefined || !alone || read.kinds.includes('unclear')) return false;
  if (Object.keys(row).some((k) => k !== 'cells' && k !== 'isTotal')) return false;
  const name = nameOf(b, line.row);
  const filled = Object.keys(row.cells).filter((k) => k !== name && !isEmpty(row.cells[k]));
  return (
    isPlainTotal(textOf(line.row[name])) &&
    filled.length > 0 &&
    filled.every((f) => {
      const cell = line.cells.get(f);
      return cell && !isPart(b, f) && read.sumOf(at, f, cell.unit) === cell.n;
    })
  );
}

function asFoot(b: TableBlock, at: number, report: Report): TableBlock {
  const cells = b.rows[at]?.cells ?? {};
  const fields = b.columns.slice(1).flatMap((c) => (isEmpty(cells[c.key]) ? [] : [c.key]));
  report.mended(`blocks.${b.id}.rows`, 'total_row', null);
  return {
    ...b,
    rows: b.rows.filter((_, i) => i !== at),
    total: [...new Set([...(b.total ?? []), ...fields])],
  };
}

/** The rows that no rule counts, marked. A column in which such a row has its number gets no foot beside it. */
function marked(b: Listing, kinds: readonly Kind[], held: ReadonlySet<string>): Block {
  const mark = <T extends object>(rows: readonly T[]): T[] =>
    rows.map((r, i) => (OUT.has(kinds[i]) ? { ...r, isTotal: true } : r));
  if (b.type === 'list') return { ...b, rows: mark(b.rows) };
  const total = b.total?.filter((key) => !held.has(key)) ?? [];
  const table: TableBlock = { ...b, rows: mark(b.rows) };
  return total.length === 0 ? omit(table, 'total') : { ...table, total };
}
