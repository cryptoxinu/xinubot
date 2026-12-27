import type { Json } from '@xinu/proto';
import { short } from '../answer.ts';
import { type DiffLine, type SetCells, cellsIn } from '../edits.ts';
import { checkFit, place } from '../fit.ts';
import { cellDigits } from '../decimal.ts';
import { shown } from '../formats.ts';
import { DocFault, needsApp, wrong } from '../limits.ts';
import { refOf } from '../refs.ts';
import { staleBeside } from '../stale.ts';
import { MOST_LINES, lineOf } from '../verify.ts';
import type { Book } from '../xlsx/workbook.ts';
import { lostBySet, inWords as lostInWords } from './lost.ts';
import { sendsOf } from './outward.ts';
import {
  type Holds,
  type Page,
  type Pages,
  type Spot,
  holdsOf,
  nameOf,
  pagesOf,
  rowOf,
  spotAt,
} from './spots.ts';
import {
  type OnlinePlan,
  type Step,
  type Watched,
  checkFree,
  checkOpen,
  formatIn,
  lookFor,
  seenAs,
} from './steps.ts';

/** What a cell holds, in words for whoever reads why nothing was done. */
export const inWords = (h: Holds): string => (h === '' ? 'nothing' : short(JSON.stringify(h.slice(2)), 60));
const MOST_SAID = 10;
const NONE: ReadonlySet<number> = new Set();
export function changedMeanwhile(lost: readonly string[]): DocFault {
  const more = lost.length > MOST_SAID ? `; and ${lost.length - MOST_SAID} more` : '';
  return new DocFault(
    'conflict',
    `somebody has changed what this edit is about: ${lost.slice(0, MOST_SAID).join('; ')}${more}. Read the sheet again; nothing was changed`,
  );
}

/** A sheet that somebody has given another name is not the one that was spoken of. */
export function checkName(old: Page, now: Page): void {
  if (now.name.toLowerCase() !== old.name.toLowerCase())
    throw changedMeanwhile([`the sheet "${old.name}" is called "${now.name}" now`]);
}
/** What has to stay the same of one cell: by its key, for its row may move. */
const guardOf = ({ sheetId, key, row, column }: Spot, before: Holds, after: Holds): Json => [
  ...[sheetId, key === undefined ? row : [key.column, key.holds], column, before, after],
];

/**
 * Sets cells of a sheet online. `base`: the sheet as the bot has read it, `now`: as it is. Each cell is looked up again
 * by what names its row, and one that holds something else by now stops all of it (rule 30).
 */
export async function planCells(now: Book, base: Book, changes: readonly SetCells[]): Promise<OnlinePlan> {
  const was = await pagesOf(base);
  const pages = now === base ? was : await pagesOf(now);
  const byName = new Map([...was.values()].map((p) => [p.name, p]));
  const placed = await place(base, cellsIn(changes));
  for (const p of placed) checkFit(p);
  const columnsIn = (sheet: string, row: number): ReadonlySet<number> =>
    new Set(placed.filter((p) => p.grid.name === sheet && p.row === row).map((p) => p.column));
  const known = new Map<string, ReadonlySet<number>>();
  const editedIn = (sheet: string, row: number): ReadonlySet<number> => {
    const key = `${row}/${sheet}`;
    const all = known.get(key) ?? columnsIn(sheet, row);
    known.set(key, all);
    return all;
  };

  const [steps, watched, diff, guard]: [Step[], Watched[], DiffLine[], Json[]] = [[], [], [], []];
  const [lost, same]: [string[], string[]] = [[], []];
  const ended: string[] = [];
  const asText: string[] = [];
  for (const { cell, grid, row: from, column, table, holds } of placed) {
    const [page, after] = [byName.get(grid.name), holdsOf(cell.value, `${cell.sheet}!${cell.ref}`)];
    if (page === undefined) throw needsApp(`"${grid.name}" is no sheet of cells`);
    const names = table === undefined ? 0 : table.range.top + table.headerRows - 1;
    const [own, above, under] = [0, -1, 1].map((by) => editedIn(grid.name, from + by));
    const spot = spotAt(page, { row: from, column }, table, {
      row: own ?? NONE,
      near: new Set([...(own ?? []), ...(above ?? []), ...(under ?? [])]),
      names: editedIn(grid.name, names),
    });
    const next = pages.get(spot.sheetId);
    if (next !== undefined) checkName(page, next);
    const row = rowOf(next, spot);
    const before = page.at(from, column);
    if (next === undefined || row === null) {
      lost.push(`the row of ${nameOf(page, from, column)} is not what it was`);
      continue;
    }
    const [name, is] = [nameOf(next, row, column), next.at(row, column)];
    if (is !== before && is !== after) {
      lost.push(`${name} held ${inWords(before)} and holds ${inWords(is)}`);
      continue;
    }
    checkFree(next, now, row, column);
    if (is === after) {
      same.push(name);
      continue;
    }
    const at = next.grid.find(row, column);
    const format = at < 0 ? null : next.grid.format(at);
    const { value } = cell;
    if (
      format !== null &&
      /^date/.test(format.kind) &&
      typeof value === 'object' &&
      value !== null &&
      'n' in value
    )
      throw wrong(`${name} shows a day. Give {date: "2026-03-31"} and no number`);
    const usual = formatIn(holds === undefined ? undefined : table, column);
    const look = lookFor(value, format, usual);
    const put = { step: 'put', sheetId: spot.sheetId, row, column, holds: after } as const;
    steps.push(look === undefined ? put : { ...put, look });
    watched.push({ is: 'cell', name, spot: { ...spot, row }, before, after });
    guard.push(guardOf(spot, before, after));
    if (typeof value === 'string' && value.startsWith('=')) asText.push(name);
    const line = lineOf(next.grid, row, column, holds === undefined ? undefined : table);
    diff.push({ ...line, after: short(seenAs(value, format ?? usual), 200) });
    ended.push(...lostBySet(next, row, column));
  }
  if (lost.length > 0) throw changedMeanwhile(lost);
  if (steps.length === 0) throw wrong('the sheet holds these values already, so there is nothing to change');
  return {
    ...{ steps, watched, diff: diff.slice(0, MOST_LINES), counts: { cells: diff.length }, asText, guard },
    ...{ stale: staleBeside(placed), sends: sendsOf(pages), canUndo: ended.length === 0 },
    notes: [
      ...(same.length === 0 ? [] : [`These hold the new value already: ${same.slice(0, 20).join(', ')}`]),
      ...lostInWords(ended),
    ],
  };
}

/** Puts back what cells held, where they still hold what the edit wrote (rule 32). Gives what it had to leave. */
export async function cellsBack(
  now: Book,
  pages: Pages,
  all: readonly Extract<Watched, { is: 'cell' }>[],
): Promise<Pick<OnlinePlan, 'steps' | 'watched' | 'diff'> & { guard: Json[]; left: string[] }> {
  const [steps, watched, guard, left]: [Step[], Watched[], Json[], string[]] = [[], [], [], []];
  const found: { page: Page; row: number; column: number; before: Holds }[] = [];
  for (const { spot, before: old, after, back, name: was } of all) {
    const before = back?.holds ?? old;
    const page = pages.get(spot.sheetId);
    const row = rowOf(page, spot);
    if (page === undefined || row === null) {
      left.push(`${was}: its row is not what it was`);
      continue;
    }
    const { column, sheetId } = spot;
    const [name, is] = [nameOf(page, row, column), page.at(row, column)];
    if (is === before) continue;
    if (is !== after) {
      left.push(`${name}: somebody has put ${inWords(is)} there since`);
      continue;
    }
    // A formula of ours that goes back is no formula of the owner that a value would end.
    if (back === undefined) checkFree(page, now, row, column);
    else checkOpen(page, row, column);
    steps.push({ step: 'put', sheetId, row, column, holds: before });
    // The rows that go after it take it along, and it reads what it did.
    const ends = back === undefined ? row : row - spot.row + back.row;
    watched.push({
      ...{ is: 'cell', name, spot: { ...spot, row: ends }, before: after, after: old },
      ...(ends === row ? {} : { was: row }),
    });
    guard.push(guardOf(spot, after, before));
    found.push({ page, row, column, before });
  }
  const placed = await place(
    now,
    found.map(({ page, row, column }) => ({ sheet: page.name, ref: refOf(row, column), value: null })),
  );
  const diff = found.map(({ page, row, column, before }, i): DiffLine => ({
    ...lineOf(page.grid, row, column, placed[i]?.holds === undefined ? undefined : placed[i].table),
    after: short(seenHolds(page, row, column, before), 200),
  }));
  return { steps, watched, diff, guard, left };
}
/** A value that stood in a cell, in the look that the cell has now. */
function seenHolds(page: Page, row: number, column: number, holds: Holds): string {
  if (!holds.startsWith('n:')) return holds.slice(2);
  const digits = holds.slice(2);
  const at = page.grid.find(row, column);
  return at < 0 ? digits : shown(page.grid.format(at), cellDigits(digits) ?? digits);
}
