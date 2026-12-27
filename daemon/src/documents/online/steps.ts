import type { Json } from '@xinu/proto';
import type { DiffLine } from '../edits.ts';
import { type Format, formatBy, shown } from '../formats.ts';
import { needsApp } from '../limits.ts';
import { isIn, rangeText } from '../refs.ts';
import type { Table } from '../tables.ts';
import type { CellValue } from '../types.ts';
import type { Book } from '../xlsx/workbook.ts';
import type { Holds, InBook, Look, SortStep, Step } from '../../connections/files/steps.ts';
import { type Page, type Spot, nameOf } from './spots.ts';

export type { SortStep, Step } from '../../connections/files/steps.ts';

/** Rows side by side. */
export interface Run {
  row: number;
  count: number;
}
/** A cell of rows that are gone or were sorted, by how far its row stood below the first of them. */
export interface KeptCell {
  row: number;
  column: number;
  holds: Holds;
}
/** `spot`: where it stands without the rows. */
export interface Shorter {
  name: string;
  spot: Spot;
  before: Holds;
  after: Holds;
}
/**
 * What an edit leaves behind, so that a later look at the sheet says whether it is there, and undo knows what to put
 * back. A `block` is a stretch of rows by their prints.
 */
export type Watched =
  /**
   * `follows`: a formula that was made longer for new rows. It goes back by itself when they go. `back`: one that is put
   * back before they go, while the rows that it reads have other numbers. It stands in `row` once they are gone. `was`:
   * the row where it stands until the rows above it have come or gone, when that is another one than that of `spot`.
   */
  | {
      is: 'cell';
      name: string;
      spot: Spot;
      before: Holds;
      after: Holds;
      was?: number;
      follows?: true;
      back?: { holds: Holds; row: number };
    }
  /** New rows. `had`: so many such rows stood there before, `wanted`: so many more are to be there. */
  | {
      is: 'rows';
      name: string;
      sheetId: number;
      top: number;
      rows: { column: number; holds: Holds }[][];
      had: number[];
      wanted: number[];
      /** Formulas of ours in them, each as it reads from its row. Any other one is somebody else's. */
      formulas?: { column: number; reads: Holds }[];
      /** They stand in rows that were there, beside something else. Undo empties these columns and takes no row out. */
      within?: Columns;
    }
  /** Rows that went, wherever the sheet had them: `had` and `wanted` as above, of rows that go. */
  | { is: 'gone'; name: string; sheetId: number; rows: string[]; had: number[]; wanted: number[] }
  | {
      is: 'block';
      name: string;
      sheetId: number;
      top: number;
      before: string[];
      after: string[];
      /** It is about these columns alone, and nothing of it comes back once more. */
      within?: Columns;
      /** The rows that undo takes out or puts in, from the top down, by their numbers while all of them are there. */
      back: { put: 'out' | 'in'; runs: Run[] };
      /** What these rows held before they went, or hold now that they are back. */
      gone?: KeptCell[];
      /** `before` reaches down to the last row of the sheet, so below it there was nothing. */
      isLast?: true;
      /** Of rows that hold nothing else: in which columns they have formulas. Only these tell them from empty ones. */
      forms?: { before: string[]; after: string[] };
      /** Formulas that the service makes shorter as a range of theirs ends in one of these rows, and never longer again. */
      shorter?: Shorter[];
    }
  /**
   * Sorted rows. `cells`: what each held before, when that can be put back. `stay`: the rows that are there afterwards,
   * where others went in the same edit, in their old order. `order`: exactly what stands there, once an old order is back.
   */
  | {
      is: 'sorted';
      name: string;
      step: SortStep;
      before: string[];
      cells?: KeptCell[];
      stay?: string[];
      order?: string[];
    };
export interface Columns {
  left: number;
  right: number;
}

export interface OnlinePlan {
  steps: Step[];
  watched: Watched[];
  diff: DiffLine[];
  /** `cells`: lines of the diff in all. */
  counts: { cells: number };
  /** What has to be the same when it is carried out as when it was allowed, without the numbers of rows. */
  guard: Json;
  stale: string[];
  sends: string[];
  asText: string[];
  notes: string[];
  /** What the service has to hold still right before it goes out, and the names of its sheets. */
  book?: InBook;
  /** What stood there is kept, so that undo can put it back. */
  canUndo: boolean;
}

/** What a look at the sheet says of one thing that an edit has left. */
export type State = 'before' | 'after' | 'other' | 'gone';
export interface Looked {
  name: string;
  state: State;
}

/** Whether a value of ours may stand there. Only what the sheet itself says counts: the service says no to the rest. */
export function checkFree(page: Page, book: Book, row: number, column: number): void {
  const at = nameOf(page, row, column);
  const { online, grid } = page;
  if (row > online.rows || column > online.columns)
    throw needsApp(`${at} lies outside of the sheet, which has ${online.rows} rows. Add rows with append`);
  const is = page.at(row, column);
  if (is.startsWith('f:')) throw needsApp(`${at} holds a formula, and a value in its place would end it`);
  if (is.startsWith('w:')) throw needsApp(`the formula of another cell fills ${at}`);
  const merge = grid.mergeAt(row, column);
  if (merge !== null && (merge.top !== row || merge.left !== column))
    throw needsApp(
      `${at} is part of the merged cells ${rangeText(merge)}. Set ${nameOf(page, merge.top, merge.left)}`,
    );
  checkOpen(page, row, column);
  const names = book.tables.find((t) => t.sheet === page.name && isIn(t.range, row, column));
  if (names !== undefined && row < names.range.top + names.headerRows)
    throw needsApp(`${at} is the name of a column of the table "${names.name}"`);
}
export function checkOpen(page: Page, row: number, column: number): void {
  const isKept = page.online.kept.some(
    (k) => isIn(k.at, row, column) && !k.open.some((o) => isIn(o, row, column)),
  );
  if (isKept)
    throw needsApp(
      `${nameOf(page, row, column)} is protected in the sheet, so only its owner or whoever they allow writes there`,
    );
}

const GENERAL = formatBy('General');
/** The look of a column: that of its first cell with a number in it. */
export function formatIn(table: Table | undefined, column: number): Format {
  for (const i of table?.rows ?? []) {
    const cell = table?.grid.findIn(i, column) ?? -1;
    if (cell >= 0 && table?.grid.digits(cell) !== null) return table?.grid.format(cell) ?? GENERAL;
  }
  return GENERAL;
}
const isDayLook = ({ kind }: Format): boolean => kind === 'date' || kind === 'datetime';

/** A day is a number that is shown as one. Where nothing says so yet, the look goes along with the value. */
export function lookFor(value: CellValue, own: Format | null, column: Format): Look | undefined {
  if (typeof value !== 'object' || value === null || 'n' in value) return undefined;
  if (own !== null && isDayLook(own)) return undefined;
  if (isDayLook(column)) return { type: column.kind === 'date' ? 'DATE' : 'DATE_TIME', pattern: column.code };
  return 'date' in value
    ? { type: 'DATE', pattern: 'yyyy-mm-dd' }
    : { type: 'DATE_TIME', pattern: 'yyyy-mm-dd hh:mm' };
}

/** How a new value will be seen, for whoever is asked about it. */
export function seenAs(value: CellValue, format: Format): string {
  if (value === null) return '';
  if (typeof value !== 'object') return String(value);
  if ('n' in value) return isDayLook(format) ? value.n : shown(format, value.n);
  return 'date' in value ? value.date : value.datetime.replace('T', ' ');
}
