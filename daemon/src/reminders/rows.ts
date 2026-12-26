import type { Json } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { type Condition, type ReminderRows, valueWords } from '../scheduler/reminder-form.ts';
import { isApproved, keepsDrafts } from '../trackers/drafts.ts';
import { findCollection, liveRows, maySee } from '../trackers/rows.ts';
import { type Collection, type FieldDef, type RowOf, isEmpty, textOf } from '../trackers/types.ts';
import { checked, digitsOf, folded, orderOf, same } from '../trackers/values.ts';

const ORDERED: readonly FieldDef['type'][] = ['number', 'money', 'date', 'datetime'];
const wrong = (what: string, field: string): never => {
  throw new XinuError('invalid_argument', what, { field });
};

/** The value of a condition as the field keeps it. An amount or a time takes its currency or its zone from the row. */
function valueFor(f: FieldDef, value: Json, has: Json): Json | undefined {
  let v = value;
  const own = typeof has === 'object' && has !== null && !Array.isArray(has) ? has : {};
  if (f.type === 'number') v = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (f.type === 'text') v = valueWords(value);
  if (f.type === 'money') {
    const currency = textOf(own['currency']) || 'EUR';
    v = { minor: Math.round(Number(value) * 10 ** digitsOf(currency)), currency };
  }
  if (f.type === 'datetime') v = { local: valueWords(value), timeZone: textOf(own['timeZone']) || 'UTC' };
  const found = checked(f, v);
  return 'wrong' in found || found.value === null ? undefined : found.value;
}

const fieldIn = (c: Collection, name: string): FieldDef | undefined =>
  c.schema.fields.find((f) => folded(f.name) === folded(name));
/** The row with this id, or with this in the first field of its key. Several are none: nobody guesses which. */
function rowIn(r: Reader, c: Collection, key: string): RowOf | 'several' | null {
  const [first = ''] = c.schema.key;
  const fits = liveRows(r, c).filter(
    (x) => x.id === key || (!isEmpty(x.data[first]) && folded(textOf(x.data[first])) === folded(key)),
  );
  const [one, ...more] = fits;
  return one === undefined ? null : more.length > 0 ? 'several' : one;
}

/** What a reminder reads of a tracker: one value in one row, and nothing is ever written (rule 23). */
export const reminderRows: ReminderRows = {
  check(r, bot, space, { row }, field) {
    if (row.space !== space) wrong('a reminder looks only at trackers of its own space', field);
    const c = findCollection(r, row.space, row.tracker);
    if (c === null || !maySee(r, c, bot)) return wrong(`there is no tracker "${row.tracker}" here`, field);
    const f = fieldIn(c, row.field) ?? wrong(`"${row.tracker}" has no field "${row.field}"`, field);
    if (row.op !== 'is' && !ORDERED.includes(f.type)) wrong(`"${f.name}" has no order`, field);
    const found = rowIn(r, c, row.key);
    if (found === null) return wrong(`"${row.tracker}" has no row "${row.key}"`, field);
    if (found === 'several')
      return wrong(`"${row.tracker}" has several rows "${row.key}": give the id of one`, field);
    if (valueFor(f, row.value, found.data[f.name] ?? null) === undefined)
      wrong(`"${f.name}" cannot be “${valueWords(row.value)}”`, field);
  },
  holds(r, bot, { row }: Condition, { outside } = { outside: false }) {
    const c = findCollection(r, row.space, row.tracker);
    const f = c === null ? undefined : fieldIn(c, row.field);
    if (c === null || f === undefined || !maySee(r, c, bot)) return null;
    const found = rowIn(r, c, row.key);
    if (found === null || found === 'several') return null;
    if (found.origin === 'untrusted' && !outside) return null;
    // What a bot has only proposed is no fact yet.
    if (keepsDrafts(c) && !isApproved(found.data)) return false;
    const has = found.data[f.name];
    if (isEmpty(has)) return false;
    const want = valueFor(f, row.value, has);
    if (want === undefined) return null;
    if (row.op === 'is')
      return f.type === 'text' ? folded(textOf(has)) === folded(textOf(want)) : same(has, want);
    const order = orderOf(f, has, want);
    return order === null ? null : row.op === 'above' ? order > 0 : order < 0;
  },
};
