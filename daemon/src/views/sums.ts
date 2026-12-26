import type { Block, TableBlock, View, Worked } from '@xinu/proto';
import { derive, unitOf } from './derive.ts';
import { amountOf, canonical, isMoney, mayStandFor } from './numbers.ts';
import type { Report } from './report.ts';
import { isEmpty, isWorked, omit } from './rows.ts';

/** The rules whose number has the unit of the rows. What a count, a share or a span is called is for the bot to say. */
const IN_UNIT = ['sum', 'mean', 'min', 'max', 'last', 'change', 'left', 'per'];

const TIMES = /^(min(ute)?s?|h|hrs?|hours?|days?|nights?|weeks?|months?|years?)\b/i;
const first = (unit: string): string => canonical(unit.trim().split(/[\s/]/, 1)[0] ?? '');

/** Whether two units are one, as far as code can tell. "EUR so far" and "€" are EUR, and "night" is "nights". */
function isOneUnit(a: string, b: string): boolean {
  const [own, other] = [first(a), first(b)];
  const plain = (unit: string): string => unit.toLowerCase().replace(/(?<=..)s$/, '');
  if (own === '' || other === '' || plain(own) === plain(other)) return true;
  return mayStandFor(own, other) || mayStandFor(other, own);
}

/** Whether a number of the rows' unit may not be called by the other. */
function differs(rows: string, asked: string): boolean {
  if (isOneUnit(rows, asked)) return false;
  const [own, other] = [first(rows), first(asked)];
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
    checkAdded(b, report);
  }
}

/** The units of all that these columns hold. One that adds others has theirs, and the one it is called by. */
function unitsIn(t: TableBlock, keys: readonly string[]): string[] {
  const units = new Set<string>();
  const all = new Set(keys);
  // What is put in on the way is walked too.
  for (const key of all) {
    const column = t.columns.find((c) => c.key === key);
    if (column?.kind === 'sum' && column.of !== undefined) {
      for (const k of column.of) all.add(k);
      units.add(canonical(column.unit ?? ''));
      continue;
    }
    const own = unitOf(t, key);
    for (const r of t.rows) {
      const amount = amountOf(r.cells[key]);
      if (amount === null) continue;
      const unit = canonical(amount.unit);
      // "$100" in a column of USD is no other dollar.
      units.add(unit === '' || mayStandFor(unit, canonical(own)) ? canonical(own) : unit);
    }
  }
  return [...units].filter((u) => u !== '');
}

/** A column that adds up others, or shares one out, holds bare numbers: 100 EUR and 20 USD would be 120. */
function checkAdded(t: TableBlock, report: Report): void {
  for (const [i, c] of t.columns.entries()) {
    if ((c.kind !== 'sum' && c.kind !== 'share') || c.of === undefined) continue;
    const path = `blocks.${t.id}.columns[${i}]`;
    const units = unitsIn(t, c.kind === 'share' ? c.of.slice(0, 1) : c.of);
    // Each with each: "$" goes with USD and with CAD, which do not go together.
    const [one, other] = units
      .flatMap((a, k) => units.slice(k + 1).map((b) => [a, b] as const))
      .find(([a, b]) => !isOneUnit(a, b)) ?? [units[0] ?? '', undefined];
    if (other !== undefined)
      report.fault(
        path,
        'mixed_units',
        `it adds up ${one} and ${other}. Add columns of one unit, and give each other unit a column of its own`,
      );
    else if (c.kind === 'sum' && c.unit !== undefined && differs(one, c.unit))
      otherUnit(`${path}.unit`, one, c.unit, report);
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
