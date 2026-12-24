import type { Block, View, Worked } from '@xinu/proto';
import { derive } from './derive.ts';
import { amountOf, canonical, isMoney } from './numbers.ts';
import type { Report } from './report.ts';
import { isEmpty, isWorked, omit } from './rows.ts';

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
