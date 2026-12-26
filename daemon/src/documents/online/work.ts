import type { CellChange, LocalChange } from '../edits.ts';
import { rowsOf, setsOf } from '../edits.ts';
import { wrong } from '../limits.ts';
import type { Book } from '../xlsx/workbook.ts';
import { planAppend } from './append.ts';
import { planCells } from './cells.ts';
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
export type OnlineAnswer = { plan: OnlinePlan } | { looked: Looked[] };

/** `base`: the sheet as the bot has read it, which is `now` when nobody has changed it since. */
export async function onlineWork(ask: OnlineAsk, now: Book, base: Book): Promise<OnlineAnswer> {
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
  const rows = rowsOf(local);
  if ((structure !== undefined || rows !== null) && changes.length > 1)
    throw wrong(
      'new rows, and a change of the structure, are an edit of their own. Give one alone in `changes`',
    );
  if (structure !== undefined) return planStructure(now, base, structure);
  return rows === null ? planCells(now, base, setsOf(local)) : planAppend(now, base, rows);
}
