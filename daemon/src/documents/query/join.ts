import { short } from '../answer.ts';
import type { Value } from '../grid.ts';
import { wrong } from '../limits.ts';
import { refOf, placeText } from '../refs.ts';
import { type Table, indexOf, rowsText, unknown } from '../tables.ts';
import { plural } from '../telling.ts';
import type { ColumnType, Lookup, Why } from '../types.ts';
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

/** The rows of the other table by their key, ready for any choice of rows of the first one. */
export interface Join {
  other: Table;
  /** The cells of its keys that have no sure value. */
  bad: readonly { ref: string; why: Why }[];
  /** Whether a figure, a group or a condition takes a column of the other table. */
  isUsed: boolean;
  /** Each row with its partners, or alone. */
  apply(rows: readonly Row[], skipped: Skipped): Row[];
  /** What a row without a partner has as its key. */
  keyIn(row: Row): string;
}
/**
 * Brings to each row the row of the other table with the same key. A key that occurs twice there would count a row
 * twice, so it is refused unless the question says that this is meant.
 */
export function joinOf(o: { lookup: Lookup; fields: Fields; other: Table; isUsed: boolean }): Join {
  const { lookup, fields, other } = o;
  const [mine, theirs] = lookup.on;
  const own = fields.asName(mine);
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
  const bad: { ref: string; why: Why }[] = [];
  for (const row of likelyRows(other)) {
    const cell = other.grid.findIn(row, column.column);
    const v = column.value(cell);
    if (v.status !== 'ok' && v.status !== 'cached') {
      bad.push({
        ref: placeText(other.grid.name, refOf(other.grid.rowNumber(row), column.column)),
        why: v.status,
      });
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
  return {
    ...{ other, bad, isUsed: o.isUsed },
    keyIn: (row) => own.value(row).text,
    apply: (rows, skipped) =>
      rows.flatMap((row): Row[] => {
        const v = own.value(row);
        if (v.status !== 'ok' && v.status !== 'cached') {
          skipped.add(own.ref(row), v.status);
          return [row];
        }
        const found = v.kind === 'empty' ? undefined : byKey.get(joinKey(v, areTexts));
        return found === undefined ? [row] : found.map((other) => ({ at: row.at, other }));
      }),
  };
}
/** The rows of a table that are data as far as it is known. */
export function likelyRows(t: Table): readonly number[] {
  const out = new Set(t.unsure.flatMap((u) => (u.isOut ? u.rows : [])));
  return out.size === 0 ? t.rows : t.rows.filter((at) => !out.has(at));
}
/** What the pairs of rows say against an answer. */
export function joinDoubts(
  j: Join,
  alone: readonly Row[],
  kept: readonly Row[],
): { doubts: string[]; notes: string[] } {
  const [doubts, notes]: [string[], string[]] = [[], []];
  if (alone.length > 0) {
    const keys = [...new Set(alone.map((r) => j.keyIn(r)))];
    const line = `${plural(alone.length, 'row')} ${alone.length === 1 ? 'has' : 'have'} no partner in ${j.other.id}, for ${listed(keys)}. What was taken from there is empty for ${alone.length === 1 ? 'it' : 'them'}.`;
    // A row that is only shown stands there without a partner. A figure or a condition goes without it.
    (j.isUsed ? doubts : notes).push(line);
  }
  const partners = new Set(kept.map((r) => r.other));
  const unsure = j.other.unsure.flatMap((u) => u.rows.filter((at) => u.kind !== 'below' && partners.has(at)));
  if (unsure.length > 0)
    doubts.push(
      `${plural(unsure.length, 'row')} of ${j.other.id} may be a total or a heading and no partner: ${rowsText(j.other, unsure)}.`,
    );
  return { doubts, notes };
}
