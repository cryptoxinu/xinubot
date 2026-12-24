import { short } from '../answer.ts';
import type { Value } from '../grid.ts';
import { wrong } from '../limits.ts';
import { refOf, placeText } from '../refs.ts';
import { type Table, indexOf, unknown } from '../tables.ts';
import type { Telling } from '../telling.ts';
import type { ColumnType, Lookup } from '../types.ts';
import { checkOpen, folded } from './conditions.ts';
import type { Fields, Row } from './fields.ts';
import { FIRST, type Skipped, keyOf } from './skipped.ts';

const listed = (keys: readonly string[]): string =>
  `${keys
    .slice(0, FIRST)
    .map((k) => JSON.stringify(short(k, 60)))
    .join(', ')}${keys.length > FIRST ? ` and ${keys.length - FIRST} more` : ''}`;

/**
 * Two spellings of one word are one key here; else a row would lose its partner without a sound. `areTexts`: one of the
 * columns holds texts, so a number in it is one more mark: 815 is `815`.
 */
const joinKey = (v: Value, areTexts: boolean): string =>
  v.kind === 'text'
    ? `t:${folded(v.text)}`
    : areTexts && v.kind === 'number'
      ? keyOf(v).replace(/^n/, 't')
      : keyOf(v);
const KIND: Partial<Record<ColumnType, string>> = {
  ...{ number: 'numbers', percent: 'numbers', date: 'days', datetime: 'days', bool: 'truths', text: 'texts' },
};

/**
 * Brings to each row the row of the other table with the same key. A key that occurs twice there would count a row
 * twice, so it is refused unless the question says that this is meant.
 */
export function joinRows(o: {
  lookup: Lookup;
  fields: Fields;
  other: Table;
  rows: readonly Row[];
  skipped: Skipped;
  telling: Telling;
  /** Whether a figure, a group or a condition takes a column of the other table. */
  isUsed: boolean;
}): Row[] {
  const { lookup, fields, other, rows, skipped, telling } = o;
  const [mine, theirs] = lookup.on;
  const own = fields.get(mine);
  const at = indexOf(other, theirs);
  if (at < 0) throw unknown(other, theirs);
  const column = other.column(at);
  const types = [own.info.type, column.info.type] as const;
  const [a, b] = types.map((type) => KIND[type]);
  if (a !== undefined && b !== undefined && a !== b)
    throw wrong(
      `"${own.label}" is a column of ${types[0]} and "${column.info.name}" one of ${types[1]}, so no key would meet its partner`,
    );
  checkOpen(own.label, own.info, 'joined');
  checkOpen(column.info.name, column.info, 'joined');
  const areTexts = types.some((type) => type === 'text' || type === 'mixed');
  const byKey = new Map<string, number[]>();
  const names = new Map<string, string>();
  for (const row of other.rows) {
    const cell = other.grid.findIn(row, column.column);
    const v = column.value(cell);
    if (v.status !== 'ok' && v.status !== 'cached') {
      skipped.add(placeText(other.grid.name, refOf(other.grid.rowNumber(row), column.column)), v.status);
      continue;
    }
    if (v.kind === 'empty') continue;
    const key = joinKey(v, areTexts);
    names.set(key, names.get(key) ?? v.text);
    const known = byKey.get(key);
    if (known === undefined) byKey.set(key, [row]);
    else known.push(row);
  }
  const twice = [...byKey].filter(([, r]) => r.length > 1).map(([key]) => names.get(key) ?? key);
  if (twice.length > 0 && lookup.many !== true)
    throw wrong(
      `${twice.length} keys occur more than once in "${column.info.name}" of ${other.id}: ${listed(twice)}. A row would count twice. Set many: true if that is meant`,
    );
  for (const name of lookup.take) fields.take(other, name);
  const missing = new Set<string>();
  let [alone, grown] = [0, 0];
  const joined = rows.flatMap((row): Row[] => {
    const v = own.value(row);
    if (v.status !== 'ok' && v.status !== 'cached') {
      skipped.add(own.ref(row), v.status);
      return [row];
    }
    const found = v.kind === 'empty' ? undefined : byKey.get(joinKey(v, areTexts));
    if (found === undefined) {
      alone++;
      missing.add(v.text);
      return [row];
    }
    if (found.length > 1) grown++;
    return found.map((other) => ({ at: row.at, other }));
  });
  if (alone > 0) {
    const line = `${alone} rows have no partner in ${other.id}, for ${listed([...missing])}. What was taken from there is empty for them.`;
    // A row that is only shown stands there without a partner. A figure or a condition goes without it.
    if (o.isUsed) telling.doubt(line);
    else telling.note(line);
  }
  if (grown > 0)
    telling.note(`${grown} rows have more than one partner, so ${rows.length} rows became ${joined.length}.`);
  return joined;
}
