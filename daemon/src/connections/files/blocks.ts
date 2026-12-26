import type { Holds, Look, RowHolds, Step } from './steps.ts';

type Put = Extract<Step, { step: 'put' }>;
/** Cells of one sheet that go into one request. What is null in it stays as it is. */
export interface Block {
  sheetId: number;
  top: number;
  left: number;
  cells: (Holds | null)[][];
  looks: (Look | null)[][];
}
export interface Area {
  sheetId: number;
  top: number;
  bottom: number;
  left: number;
  right: number;
}

const letters = (n: number): string =>
  (n > 26 ? letters(Math.floor((n - 1) / 26)) : '') + String.fromCharCode(65 + ((n - 1) % 26));
export const refOf = (row: number, column: number): string => `${letters(column)}${row}`;
export const addressOf = ({ top, bottom, left, right }: Omit<Area, 'sheetId'>): string =>
  `${refOf(top, left)}:${refOf(bottom, right)}`;

/** Cells of one request, with those between them that are not touched. */
const MOST_CELLS = 5_000;
/** Microsoft takes 20 requests in one batch. */
const MOST_REQUESTS = 20;
/** Questions before a batch: 60 requests a minute are all that an account has (rule 34). */
const MOST_QUESTIONS = 10;

const sizeOf = (a: Area): number => (a.bottom - a.top + 1) * (a.right - a.left + 1);
/** Puts places together, from the top down, as long as one request can hold them. */
function together(all: readonly Area[], most = MOST_CELLS): Area[] {
  const out: Area[] = [];
  for (const a of all.toSorted((x, y) => x.sheetId - y.sheetId || x.top - y.top || x.left - y.left)) {
    const last = out.at(-1);
    if (last?.sheetId === a.sheetId) {
      const both = {
        ...{ sheetId: a.sheetId, top: last.top, bottom: Math.max(last.bottom, a.bottom) },
        ...{ left: Math.min(last.left, a.left), right: Math.max(last.right, a.right) },
      };
      if (sizeOf(both) <= most) {
        Object.assign(last, both);
        continue;
      }
    }
    out.push({ ...a });
  }
  return out;
}

function blocksOf(puts: readonly Put[]): Block[] {
  const areas = together(
    puts.map((p) => ({
      sheetId: p.sheetId,
      top: p.row,
      bottom: p.row,
      left: p.column,
      right: p.column,
    })),
  );
  return areas.map((a) => {
    const empty = <T>(): (T | null)[][] =>
      Array.from({ length: a.bottom - a.top + 1 }, () => Array<T | null>(a.right - a.left + 1).fill(null));
    const [cells, looks] = [empty<Holds>(), empty<Look>()];
    for (const p of puts) {
      const [r, c] = [p.row - a.top, p.column - a.left];
      const [row, look] = [cells[r], looks[r]];
      const isIn = p.sheetId === a.sheetId && p.column >= a.left && p.column <= a.right;
      if (row === undefined || look === undefined || !isIn) continue;
      row[c] = p.holds;
      look[c] = p.look ?? null;
    }
    return { sheetId: a.sheetId, top: a.top, left: a.left, cells, looks };
  });
}

/** The steps as requests of a workbook, in their order: cells between two other steps go together. */
export function partsOf(steps: readonly Step[]): (Block | Exclude<Step, Put>)[] {
  const out: (Block | Exclude<Step, Put>)[] = [];
  let puts: Put[] = [];
  for (const s of steps) {
    if (s.step === 'put') {
      puts.push(s);
      continue;
    }
    out.push(...blocksOf(puts), s);
    puts = [];
  }
  return [...out, ...blocksOf(puts)];
}
/** What has to be read of a workbook to know that these rows are what they were. */
export const areasOf = (rows: readonly RowHolds[], most = MOST_CELLS): Area[] =>
  together(
    rows
      .filter((r) => r.holds.length > 0)
      .map(({ sheetId, row, left, holds }) => ({
        ...{ sheetId, top: row, bottom: row, left, right: left + holds.length - 1 },
      })),
    most,
  );
/** The same in so few places that one address can name them, with more between them the further they lie apart. */
export function fewAreas(rows: readonly RowHolds[], count: number): Area[] {
  const sheets = new Set(rows.map((r) => r.sheetId)).size;
  for (let most = MOST_CELLS; ; most *= 4) {
    const areas = areasOf(rows, most);
    if (areas.length <= Math.max(count, sheets)) return areas;
  }
}

/** Whether all of it goes out in one batch, after few enough questions. */
export const fitsOneBatch = (steps: readonly Step[], rows: readonly RowHolds[]): boolean =>
  partsOf(steps).length <= MOST_REQUESTS &&
  areasOf(rows).length <= MOST_QUESTIONS &&
  areasOf(rows).every((a) => sizeOf(a) <= MOST_CELLS);
