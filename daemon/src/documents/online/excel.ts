import { createHash } from 'node:crypto';
import { fitsOneBatch } from '../../connections/files/blocks.ts';
import type { RowHolds, Step } from '../../connections/files/steps.ts';
import { DocFault, LIMITS } from '../limits.ts';
import type { Book } from '../xlsx/workbook.ts';
import type { OnlineSheet } from './google.ts';
import { type Page, type Pages, pagesOf } from './spots.ts';
import type { OnlinePlan } from './steps.ts';

/** The edit is sound, and Excel for the web is not the one to make it: it goes into a new file beside the old one. */
export class NotInPlace extends DocFault {
  constructor(why: string) {
    super('needs_app', why);
    this.name = 'NotInPlace';
  }
}
export const isExcel = ({ kind }: Pick<Book, 'kind'>): boolean => kind === 'xlsx';

/** A sheet of a workbook has a name and no number, so its name gives one. It is the same as long as the name is. */
const idOf = (name: string): number =>
  parseInt(createHash('sha256').update(name.toLowerCase()).digest('hex').slice(0, 12), 16);

/** A workbook as the planner of sheets online sees it: with what its service would say of each sheet. */
export async function onlineBook(book: Book): Promise<Book> {
  if (!isExcel(book))
    throw new DocFault('unsupported', 'only sheets of Google and .xlsx workbooks are changed in their place');
  // Its days count from another one, and whoever sends numbers must know from which.
  if (book.dates !== '1900') throw new NotInPlace('the workbook counts its days from 1904');
  const online = new Map<string, OnlineSheet>();
  const whole = { rows: LIMITS.rows, columns: LIMITS.columns };
  for (const { name, part } of book.entries) {
    const sheet = part === null ? null : await book.sheet(name);
    const all = { top: 1, bottom: whole.rows, left: 1, right: whole.columns };
    const kept = sheet?.facts.protected === true ? [{ at: all, open: [] }] : [];
    online.set(name, { id: idOf(name), ...whole, kept, filled: new Set() });
  }
  return { ...book, online };
}

/**
 * The rows that a step is about, and those around it, as they are before any of them moves. `gone`: so many went before,
 * out of those that are sorted now.
 */
function touched(s: Step, gone: number): number[] {
  const all = (from: number, to: number): number[] =>
    Array.from({ length: Math.max(0, to - Math.max(1, from) + 1) }, (_, i) => Math.max(1, from) + i);
  switch (s.step) {
    case 'put':
      return [s.row];
    case 'insert':
      return all(s.row - 1, s.row);
    case 'delete':
      return all(s.row - 1, s.row + s.count);
    case 'sort':
      return all(s.top - 1, s.bottom + 1 + gone);
    case 'add':
      return all(s.row - 1, s.row + s.rows.length - 1);
  }
}
/**
 * What the service has to hold still when the change goes out. The file that was read may be some seconds older than the
 * workbook that others are writing in.
 */
function rowsFor(pages: Pages, steps: readonly Step[]): RowHolds[] {
  const out = new Map<string, RowHolds>();
  let gone = 0;
  for (const s of steps) {
    const page = pages.get(s.sheetId);
    for (const row of page === undefined ? [] : touched(s, gone)) {
      const key = `${s.sheetId}/${row}`;
      if (page !== undefined && !out.has(key))
        out.set(key, { sheetId: s.sheetId, row, ...cellsIn(page, row) });
    }
    // Rows that go do so from the bottom up, so those above still have their numbers.
    if (s.step === 'delete') gone += s.count;
    // Rows have other numbers from here on, and what follows belongs to the same change.
    else if (s.step !== 'put') break;
  }
  return [...out.values()];
}
function cellsIn(page: Page, row: number): Pick<RowHolds, 'left' | 'holds'> {
  const { used } = page.grid;
  if (used === null) return { left: 1, holds: [] };
  const { left, right } = used;
  return { left, holds: Array.from({ length: right - left + 1 }, (_, i) => page.at(row, left + i)) };
}

/** The first day that Excel and the other programs count alike. */
const SAME_DAYS = 61;
/** The same plan with all that Excel for the web needs for it. */
export async function inBook(now: Book, plan: OnlinePlan): Promise<OnlinePlan> {
  const isOld = plan.steps.some(
    (s) => s.step === 'put' && s.look !== undefined && Number(s.holds.slice(2)) < SAME_DAYS,
  );
  if (isOld) throw new NotInPlace('Excel counts days before March 1900 in another way');
  const pages = await pagesOf(now);
  const rows = rowsFor(pages, plan.steps);
  if (!fitsOneBatch(plan.steps, rows)) throw new NotInPlace('it is about too many places for one batch');
  const names = [...pages.values()].map((p) => ({ id: p.online.id, name: p.name }));
  const used = new Set(plan.steps.map((s) => s.sheetId));
  return { ...plan, book: { sheets: names.filter((n) => used.has(n.id)), rows } };
}
