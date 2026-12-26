import { sha256Hex } from '@xinu/proto/signing';
import { plain } from '../connections/identity.ts';
import type { Reader } from '../engine/rows.ts';
import { revisionOf, titleOf } from '../trackers/rows.ts';
import { type Collection, type Values, isEmpty } from '../trackers/types.ts';
import { shown } from '../trackers/values.ts';

/** What a step would do to one row. `before` null: it is new. `after` null: it goes. */
export interface Would {
  title: string;
  before: Values | null;
  after: Values | null;
}

/** So many rows are named, and so many fields of one. */
const MOST_ROWS = 20;
const MOST_FIELDS = 8;
const MOST_LETTERS = 80;

/** What this change has done to the rows. It is asked in the transaction that takes it back again. */
export function wouldOf(r: Reader, c: Collection, change: string): Would[] {
  return r
    .prepare(
      `SELECT h.*, k.data AS now FROM record_history h JOIN records k ON k.id = h.record_id
       WHERE h.change_id = ? ORDER BY h.rowid`,
    )
    .all([change])
    .map((row) => {
      const { before, after } = revisionOf(row);
      return { title: titleOf(c, JSON.parse(String(row['now'])) as Values), before, after };
    });
}
/** By this the yes of the owner is known: it is one to this version of the sheet, and to what they were shown of it. */
export const digestOf = (tag: string, would: readonly Would[]): string =>
  sha256Hex(JSON.stringify([tag, ...would.map((w) => [w.title, w.before, w.after])]));

const says = (v: Values[string] | undefined): string =>
  isEmpty(v) ? 'nothing' : `“${plain(shown(v), MOST_LETTERS)}”`;
const some = (names: readonly string[]): string => {
  const more = names.length - MOST_FIELDS;
  return `${names.slice(0, MOST_FIELDS).join(', ')}${more > 0 ? `, and ${more} more fields` : ''}`;
};
const fieldOf = (name: string): string => name.replaceAll('_', ' ');

function lineOf(c: Collection, { title, before, after }: Would): string {
  const name = plain(title, MOST_LETTERS);
  if (after === null) return `Gone: ${name}`;
  if (before !== null) {
    const fields = Object.keys(after);
    return `${name}: ${some(fields.map((f) => `${fieldOf(f)} from ${says(before[f])} to ${says(after[f])}`))}`;
  }
  const fields = Object.keys(after).filter((f) => !c.schema.key.includes(f) && !isEmpty(after[f]));
  const holds = fields.length === 0 ? '' : ` (${some(fields.map((f) => `${fieldOf(f)} ${says(after[f])}`))})`;
  return `New: ${name}${holds}`;
}

/** The rows that a yes would change, one line for each. What is changed or goes stands before what is new. */
export function reviewOf(c: Collection, would: readonly Would[]): string {
  const [old, fresh] = [would.filter((w) => w.before !== null), would.filter((w) => w.before === null)];
  const all = [...old, ...fresh];
  const more = all.length - MOST_ROWS;
  return [
    ...all.slice(0, MOST_ROWS).map((w) => `• ${lineOf(c, w)}`),
    ...(more > 0 ? [`• and ${more} more rows, which you find in the sheet`] : []),
  ].join('\n');
}
