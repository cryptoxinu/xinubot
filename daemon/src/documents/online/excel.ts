import { fitsOneBatch } from '../../connections/files/blocks.ts';
import { DocFault, LIMITS } from '../limits.ts';
import type { Book, Sheet } from '../xlsx/workbook.ts';
import type { OnlineSheet } from './google.ts';
import { idOf } from './holds.ts';
import { sendsOf } from './outward.ts';
import { pagesOf } from './spots.ts';
import { rowsFor, sheetsOf } from './rows.ts';
import type { OnlinePlan } from './steps.ts';

/** The edit is sound, and Excel for the web is not the one to make it: it goes into a new file beside the old one. */
export class NotInPlace extends DocFault {
  constructor(why: string) {
    super('needs_app', why);
    this.name = 'NotInPlace';
  }
}
export const isExcel = ({ kind }: Pick<Book, 'kind'>): boolean => kind === 'xlsx';

/** What the reader of a workbook sees of a sheet beside its cells and what goes with rows. */
const besideOf = ({ keeps }: Book, sheet: Sheet | null): string[] => [
  // Of these it knows only that the workbook has some.
  ...(keeps.has('comments') ? ['comments'] : []),
  ...(sheet?.facts.keeps.has('validations') === true ? ['rules for what is typed'] : []),
  ...(sheet?.facts.hasLinks === true ? ['links'] : []),
];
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
    online.set(name, { id: idOf(name), ...whole, kept, filled: new Set(), beside: besideOf(book, sheet) });
  }
  return { ...book, online };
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
  // A formula of a workbook can hand on what it reads by a name or a link, too.
  const sends = new Set([...plan.sends, ...sendsOf(pages, now.waysOut)]);
  return { ...plan, sends: [...sends], book: { sheets: sheetsOf(pages, plan.steps), rows } };
}
