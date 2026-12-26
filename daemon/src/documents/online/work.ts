import { type CellChange, type LocalChange, arrangedOf, rowsOf, setsOf } from '../edits.ts';
import { DocFault, wrong } from '../limits.ts';
import type { Book } from '../xlsx/workbook.ts';
import { planAppend } from './append.ts';
import { planArrange } from './arrange.ts';
import { planCells } from './cells.ts';
import { inBook, isExcel, onlineBook } from './excel.ts';
import { lookAt, planBack } from './look.ts';
import type { Looked, OnlinePlan, Watched } from './steps.ts';
import { planStructure } from './structure.ts';

/**
 * What a parser is asked about a sheet online. It plans and looks, and sends nothing: the daemon alone speaks with a
 * service.
 */
export type OnlineAsk =
  | { do: 'plan'; changes: CellChange[] }
  | { do: 'look'; watched: Watched[] }
  | { do: 'back'; watched: Watched[] };
/** `beside`: why a workbook is not changed where it is, though a changed copy of it can be made. */
export type OnlineAnswer = { plan: OnlinePlan } | { looked: Looked[] } | { beside: string };

/** `base`: the sheet as the bot has read it, which is `now` when nobody has changed it since. */
export async function onlineWork(ask: OnlineAsk, file: Book, read: Book): Promise<OnlineAnswer> {
  if (file.online !== undefined) return worked(ask, file, read);
  const isStructure = ask.do === 'plan' && ask.changes.some((c) => c.op === 'structure');
  try {
    const now = await onlineBook(file);
    const got = await worked(ask, now, read === file ? now : await onlineBook(read));
    return 'plan' in got ? { plan: await inBook(now, got.plan) } : got;
  } catch (e) {
    // The copy has been made by whoever asks, so the edit is one that can be made. Rows are moved by the service alone.
    if (e instanceof DocFault && e.code === 'needs_app' && ask.do === 'plan' && !isStructure)
      return { beside: e.message };
    throw e;
  }
}
async function worked(ask: OnlineAsk, now: Book, base: Book): Promise<OnlineAnswer> {
  if (isExcel(now) !== isExcel(base)) throw wrong('these are two kinds of files');
  switch (ask.do) {
    case 'plan':
      return { plan: await planOf(ask.changes, now, base) };
    case 'look':
      return { looked: await lookAt(now, ask.watched) };
    case 'back':
      return { plan: await planBack(now, ask.watched) };
  }
}

function planOf(changes: readonly CellChange[], now: Book, base: Book): Promise<OnlinePlan> {
  const structure = changes.find((c) => c.op === 'structure');
  const local = changes.filter((c): c is LocalChange => c.op !== 'structure');
  const [rows, arranged] = [rowsOf(local), arrangedOf(local)];
  if ((structure !== undefined || rows !== null || arranged !== null) && changes.length > 1)
    throw wrong(
      'new rows, rows that go and an order are each an edit of their own. Give one alone in `changes`',
    );
  if (structure !== undefined) return planStructure(now, base, structure);
  if (arranged !== null) return planArrange(now, base, arranged);
  return rows === null ? planCells(now, base, setsOf(local)) : planAppend(now, base, rows);
}
