import type { Mark } from './google.ts';
import { type Page, nameOf } from './spots.ts';
import type { Run } from './steps.ts';

const MOST = 20;
const NOTHING: Mark = { has: [] };
const markAt = (page: Page, row: number, column: number): Mark =>
  page.online.marks?.get(row)?.get(column) ?? NOTHING;
const said = (page: Page, row: number, column: number, what: readonly string[]): string[] =>
  what.length === 0 ? [] : [`${nameOf(page, row, column)} (${what.join(', ')})`];
const ofSheet = (page: Page): string[] =>
  (page.online.beside ?? []).map((what) => `${what} on "${page.name}"`);

/** What goes with rows and does not come back when their values are written again. */
export function lostWith(page: Page, runs: readonly Run[]): string[] {
  const out = ofSheet(page);
  for (const { row: top, count } of runs)
    for (let row = top; row < top + count; row++)
      for (const [column, { has, rule }] of page.online.marks?.get(row) ?? []) {
        // A rule that holds above and below is one of a range, which takes in the rows that come back.
        const isOfRange = [top - 1, top + count].every((r) => markAt(page, r, column).rule === rule);
        const what = [...has, ...(rule === undefined || isOfRange ? [] : ['a rule for what is typed'])];
        out.push(...said(page, row, column, what));
      }
  return out;
}
/** What moves with the cells of an order, and stays there when the old values are written back. */
export function lostBySort(
  page: Page,
  { top, bottom, left, right }: { top: number; bottom: number; left: number; right: number },
): string[] {
  const out = ofSheet(page);
  for (let row = top; row <= bottom; row++)
    for (let column = left; column <= right; column++) {
      const { has, rule } = markAt(page, row, column);
      const isOfAll = rule === markAt(page, top, column).rule;
      out.push(...said(page, row, column, [...has, ...(isOfAll ? [] : ['a rule for what is typed'])]));
    }
  return out;
}
/** Whether somebody has put more into a row than what stands in its cells. */
export const hasMarks = (page: Page, row: number): boolean =>
  [...(page.online.marks?.get(row)?.values() ?? [])].some((m) => m.has.length > 0);
/** What a new value ends that was in the cell. A note and a rule stay. */
export const lostBySet = (page: Page, row: number, column: number): string[] =>
  said(
    ...([page, row, column] as const),
    markAt(page, row, column).has.filter((h) => h !== 'a note'),
  );
export const inWords = (lost: readonly string[]): string[] =>
  lost.length === 0
    ? []
    : [
        `Undo is not offered, for it could not put these back: ${lost.slice(0, MOST).join('; ')}${lost.length > MOST ? `; and ${lost.length - MOST} more` : ''}`,
      ];
