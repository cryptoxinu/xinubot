import type { Step } from '../../connections/files/steps.ts';
import { short } from '../answer.ts';
import type { Book } from '../xlsx/workbook.ts';
import { inWords } from './cells.ts';
import { type Mover, rowBefore } from './rows.ts';
import { type Page, nameOf, pagesOf } from './spots.ts';

type Put = Extract<Step, { step: 'put' }>;
const isMover = (s: Step): s is Mover => s.step === 'insert' || s.step === 'delete';
/** The number that a row has once these steps have moved it. Null: it has gone. */
function rowAfter(moves: readonly Mover[], row: number): number | null {
  let at = row;
  for (const s of moves) {
    if (at < s.row) continue;
    if (s.step === 'insert') at += s.count;
    else if (at < s.row + s.count) return null;
    else at -= s.count;
  }
  return at;
}
/** By what a person knows the row. */
function called(page: Page, row: number): string {
  const { used } = page.grid;
  let own = '';
  if (used !== null)
    page.grid.each({ ...used, top: row, bottom: row }, (cell) => {
      if (own === '') own = page.grid.textOf(cell) ?? '';
    });
  return own === '' ? '' : ` ("${short(own, 60)}")`;
}
/** So far from its place a value is looked for. */
const NEAR = 1_000;
const MOST = 50;

/**
 * What an edit has hit that it was not about. A service finds places by their numbers alone, so a row that somebody puts
 * in or takes out in the very moment sends everything below into the row beside its own. `before`: the sheet on which the
 * edit was planned. Said is only what the two sheets show beyond doubt.
 */
export async function strayed(before: Book, now: Book, steps: readonly Step[]): Promise<string[]> {
  const [old, pages] = [await pagesOf(before), await pagesOf(now)];
  const out: string[] = [];
  for (const [id, was] of old) {
    const own = steps.filter((s) => s.sheetId === id);
    const is = pages.get(id);
    // Rows in another order say nothing by their numbers.
    if (is === undefined || own.some((s) => s.step === 'sort')) continue;
    out.push(...written(was, is, own), ...taken(was, is, own));
  }
  return out.slice(0, MOST);
}

function written(was: Page, is: Page, steps: readonly Step[]): string[] {
  const rows = new Map<number, { from: number; puts: Map<number, Put> }>();
  steps.forEach((s, i) => {
    if (s.step !== 'put') return;
    const from = rowBefore(steps.slice(0, i).filter(isMover), s.sheetId, s.row);
    const to = rowAfter(steps.slice(i + 1).filter(isMover), s.row);
    if (from === null || to === null) return;
    const row = rows.get(to) ?? { from, puts: new Map<number, Put>() };
    rows.set(to, { from, puts: row.puts.set(s.column, s) });
  });
  const out: string[] = [];
  for (const [row, { from, puts }] of rows) {
    const columns = new Set(puts.keys());
    const [rest, meant] = [is.print(row, columns), was.print(from, columns)];
    const there = [...puts.values()].filter((p) => p.holds !== '' && is.at(row, p.column) === p.holds);
    if (rest === meant || there.length === 0) continue;
    let hit: number | null = null;
    for (let by = 1; by <= NEAR && hit === null && rest !== ''; by++)
      hit = [from - by, from + by].find((r) => r >= 1 && was.print(r, columns) === rest) ?? null;
    // Somebody has typed into the row itself.
    if (rest !== '' && hit === null) continue;
    for (const { column } of there)
      out.push(
        `${nameOf(is, row, column)}${called(is, row)} held ${hit === null ? 'nothing' : inWords(was.at(hit, column))} and has the value now that was meant for the row${called(was, from) || ` ${from}`}`,
      );
  }
  return out;
}

/** Rows that went in the place of those that were to go. */
function taken(was: Page, is: Page, steps: readonly Step[]): string[] {
  const [meant, changed] = [new Set<number>(), new Set<number>()];
  steps.forEach((s, i) => {
    if (s.step !== 'delete' && s.step !== 'put') return;
    const moved = steps.slice(0, i).filter(isMover);
    for (let row = s.row; row < s.row + (s.step === 'delete' ? s.count : 1); row++) {
      const from = rowBefore(moved, s.sheetId, row);
      if (from !== null) (s.step === 'delete' ? meant : changed).add(from);
    }
  });
  if (meant.size === 0) return [];
  const goes = new Map<string, number>();
  for (const row of meant) goes.set(was.print(row), (goes.get(was.print(row)) ?? 0) + 1);
  /** So many rows with this print are there more than there should be. */
  const over = (print: string): number =>
    is.rowsLike(print).length - (was.rowsLike(print).length - (goes.get(print) ?? 0));
  if (![...goes.keys()].some((print) => print !== '' && over(print) > 0)) return [];
  const out: string[] = [];
  for (let row = 1; row <= was.bottom && out.length < MOST; row++) {
    const print = was.print(row);
    if (print === '' || meant.has(row) || changed.has(row) || over(print) >= 0) continue;
    out.push(
      `${nameOf(was, row, 1).replace(/A(\d+)$/, '$1:$1')}${called(was, row)} is gone, though it was to stay`,
    );
  }
  return out;
}
