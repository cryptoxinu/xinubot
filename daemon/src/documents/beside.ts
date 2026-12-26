/**
 * Rows of a list that are the sum of some rows beside them: `Food` over `Groceries` and `Restaurants`, while `Rent` and
 * `Phone` stand alone. `fits.ts` weighs groups and blocks that a column names; here nothing names the parts but their
 * place, so such a fit is often chance and only a name or the owner can settle it.
 */

/** The numbers of a column, by the row. */
export interface Amounts {
  values: Float64Array;
  /** Half of the last place that the numbers show. */
  half: number;
}
/** Whether these parts can add up to the number of this row. */
export type IsFit = (row: number, sum: number, parts: number, size: number) => boolean;

/** So many rows beside one are added up for it, and so many in one question. */
const MOST_PARTS = 2_000;
const MOST_STEPS = 2_000_000;

/** What is left to add up in one question. */
export class Steps {
  left = MOST_STEPS;
}

/**
 * The shortest run of rows right above or right below this one that it is the sum of, two at least. `k`: its place in
 * `rows`. A row without a number is passed over.
 */
export function runBeside(
  { values, half }: Amounts,
  rows: Int32Array,
  k: number,
  isFit: IsFit,
  steps: Steps,
): { parts: Int32Array; isAbove: boolean } | null {
  const row = rows[k] ?? -1;
  const v = values[row] ?? NaN;
  if (Number.isNaN(v) || v === 0) return null;
  let best: { parts: Int32Array; isAbove: boolean } | null = null;
  for (const way of [1, -1]) {
    let [sum, size, parts] = [0, 0, 0];
    for (let i = k + way; i >= 0 && i < rows.length && parts < MOST_PARTS && steps.left > 0; i += way) {
      steps.left--;
      const own = values[rows[i] ?? -1] ?? NaN;
      if (Number.isNaN(own) || own === 0) continue;
      [sum, size, parts] = [sum + own, size + Math.abs(own), parts + 1];
      if (parts > 1 && isFit(row, sum, parts, size)) {
        const run = way > 0 ? rows.subarray(k + 1, i + 1) : rows.subarray(i, k);
        if (best === null || run.length < best.parts.length) best = { parts: run, isAbove: way < 0 };
        break;
      }
      // Numbers of one sign only grow, so no further row brings the sum back.
      if (size === Math.abs(sum) && size > Math.abs(v) + half * (parts + 1) && isOneSign(values, v)) break;
    }
  }
  return best;
}

const signs = new WeakMap<Float64Array, boolean>();
/** Whether no number of the column has another sign than this one. */
function isOneSign(values: Float64Array, v: number): boolean {
  let is = signs.get(values);
  if (is === undefined) signs.set(values, (is = !(values.some((x) => x < 0) && values.some((x) => x > 0))));
  return is && v !== 0;
}
