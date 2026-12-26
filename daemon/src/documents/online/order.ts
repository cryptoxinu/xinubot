import type { SortStep } from '../../connections/files/steps.ts';
import type { Page } from './spots.ts';

type Key = number | string | null | undefined;
/** What an order goes by. Null: nothing stands there. Undefined: an error, or anything else that nobody can say. */
function keyAt(page: Page, row: number, column: number): Key {
  const { grid, online } = page;
  const cell = grid.find(row, column);
  if (cell < 0) return null;
  const n = grid.exact(cell) ?? online.olds?.get(cell);
  if (n !== undefined) return n;
  const text = grid.textOf(cell);
  if (text !== null) return text === '' ? null : text.toLowerCase();
  const v = grid.value(cell);
  return v.kind === 'bool' ? Number(v.text === 'true') : undefined;
}
const isLetter = (c = ''): boolean => /^[a-z]$/.test(c);
const isDigit = (c = ''): boolean => /^\d$/.test(c);
/**
 * Below 0: the first one comes first when the smallest is on top. `isSure`: a number. Every language has an order of texts
 * of its own, so of those only a letter against a letter and a digit against a digit say something. Null: nobody can say.
 */
function compared(a: string | number, b: string | number): { by: number; isSure: boolean } | null {
  if (a === b) return { by: 0, isSure: true };
  if (typeof a === 'number' && typeof b === 'number') return { by: a - b, isSure: true };
  if (typeof a === 'number' || typeof b === 'number') return null;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [x, y] = [a[i], b[i]];
  if (!(isLetter(x) && isLetter(y)) && !(isDigit(x) && isDigit(y))) return null;
  return { by: (x ?? '') < (y ?? '') ? -1 : 1, isSure: false };
}

/** Whether these rows, from the top down, stand in the order that was asked for. `isOld`: they stand as before. */
export function isInOrder(page: Page, rows: readonly number[], by: SortStep['by'], isOld: boolean): boolean {
  let [fine, wrong] = [0, 0];
  for (const [i, next] of rows.slice(1).entries())
    for (const { column, isDown } of by) {
      const [a, b] = [keyAt(page, rows[i] ?? next, column), keyAt(page, next, column)];
      if (a === undefined || b === undefined) break;
      if (a === null && b === null) continue;
      // What is empty comes last, whichever way the order goes.
      if (a === null) return false;
      if (b === null) break;
      const is = compared(a, b);
      if (is === null) break;
      if (is.by === 0) continue;
      const isRight = is.by < 0 !== isDown;
      if (!isRight && is.isSure) return false;
      if (isRight) fine += 1;
      else wrong += 1;
      break;
    }
  // A language may put two texts the other way round, but not most of them.
  return wrong === 0 || (!isOld && wrong < fine);
}
