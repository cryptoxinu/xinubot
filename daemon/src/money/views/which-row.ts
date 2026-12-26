import { type Values, isEmpty, textOf } from '../../trackers/types.ts';
import { sameKey } from '../../trackers/values.ts';

/** `row`: the one that is there. Null: a new one. `more`: what this write adds to the name of the row. */
export interface Found {
  key: Values;
  row: Values | null;
  more: Values;
}
export type Meant =
  | Found
  /** More than one row fits what was said. */
  | { several: number }
  /** This part of the name was not said, and no row that was meant has it. */
  | { unsaid: string };

/** The values of these fields, without the empty ones. */
export const only = (values: Values, fields: readonly string[]): Values =>
  Object.fromEntries(Object.entries(values).filter(([f, v]) => fields.includes(f) && !isEmpty(v)));

/**
 * The row that the owner means (R-507, rule 28). What they left out is taken from the one row that fits the rest: a bank
 * need not be named again. A name that a bot adds counts only when it is that of this row.
 */
export function rowMeant(
  rows: readonly Values[],
  key: readonly string[],
  given: Values,
  isSaid: (name: string) => boolean,
): Meant {
  const names = only(given, key);
  const said = Object.keys(names).filter((k) => isSaid(textOf(names[k])));
  const added = Object.keys(names).filter((k) => !said.includes(k));
  if (said.length === 0) return { unsaid: added[0] ?? key.at(-1) ?? 'name' };
  const own = only(names, said);
  const fitting = rows.filter((x) => said.every((k) => sameKey(x[k], own[k])));
  const isWhole = said.length === key.length;
  if (isWhole && fitting.length === 0) {
    // A row that has only a part of this name yet: the owner says the rest of it now.
    const partly = rows.filter((x) => key.every((k) => isEmpty(x[k]) || sameKey(x[k], own[k])));
    const [row] = partly;
    return row === undefined || partly.length > 1
      ? { key: own, row: null, more: {} }
      : { key: only(row, key), row, more: own };
  }
  if (fitting.length > 1) return { several: fitting.length };
  const [row = null] = fitting;
  const odd = added.find((k) => row === null || !sameKey(row[k], names[k]));
  if (odd !== undefined) return { unsaid: odd };
  return { key: row === null ? own : only(row, key), row, more: {} };
}
