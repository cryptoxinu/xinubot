import type { NoticeCard } from '@xinu/proto';
import { metaOf, putMeta } from '../backup/claim.ts';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import type { LedgerEntry } from './entries.ts';

/** Where the space of a row stands, by the first letters of its id. */
const SPACE_OF: Readonly<Record<string, string>> = {
  thr: 'SELECT space FROM threads WHERE id = ?',
  msg: 'SELECT t.space FROM messages m JOIN threads t ON t.id = m.thread_id WHERE m.id = ?',
  crd: 'SELECT t.space FROM cards c JOIN threads t ON t.id = c.thread_id WHERE c.id = ?',
  run: 'SELECT space FROM runs WHERE id = ?',
  stp: 'SELECT r.space FROM steps s JOIN runs r ON r.id = s.run_id WHERE s.id = ?',
  act: 'SELECT r.space FROM actions a JOIN runs r ON r.id = a.run_id WHERE a.id = ?',
  fct: 'SELECT space FROM facts WHERE id = ?',
  chk: 'SELECT space FROM chunks WHERE id = ?',
};

/** The spaces that a line may be about. One id that says none, or a line without any, can be about all of them. */
export function spacesOf(r: Reader, entry: LedgerEntry): ReadonlySet<string> | 'all' {
  const refs = 'refs' in entry ? entry.refs : [];
  if (refs.length === 0) return 'all';
  const spaces = new Set<string>();
  for (const ref of refs) {
    const sql = SPACE_OF[ref.slice(0, 3)];
    if (sql === undefined || ref[3] !== '_') return 'all';
    // Of a row that is gone there is nothing to keep closed.
    const row = r.prepare(sql).get([ref]);
    if (row === undefined) continue;
    // What is known of the owner themselves is read in every space.
    if (row['space'] === null) return 'all';
    spaces.add(String(row['space']));
  }
  return spaces;
}

/** The lines that the owner lets go on although they are not done, by name. */
const LET_ON = 'ledger_let_on';
export const letOnIn = (r: Reader): ReadonlySet<string> =>
  new Set(JSON.parse(metaOf(r, LET_ON) ?? '[]') as string[]);
export function letOn(t: Tx, names: readonly string[], now: number): void {
  const all = new Set([...letOnIn(t), ...names]);
  if (all.size > 0) putMeta(t, LET_ON, JSON.stringify([...all]), now);
}
/** Of these alone: once a line is done, there is nothing left to let go on. */
export function keepLetOn(t: Tx, names: readonly string[], now: number): void {
  const [was, open] = [letOnIn(t), new Set(names)];
  const still = [...was].filter((name) => open.has(name));
  if (still.length < was.size) putMeta(t, LET_ON, still.length === 0 ? null : JSON.stringify(still), now);
}

export const REMOVAL_OPEN = 'removal_open';
const told = (t: Tx): { id: string; canGoOn: boolean }[] =>
  t
    .prepare(
      `SELECT id, EXISTS (SELECT 1 FROM json_each(body, '$.actions') WHERE value = 'go_on') AS can_go_on
       FROM cards WHERE state = 'open' AND json_extract(body, '$.code') = ?`,
    )
    .all([REMOVAL_OPEN])
    .map((c) => ({ id: String(c['id']), canGoOn: c['can_go_on'] === 1 }));
/** All of it is done: the notice has nothing left to say. */
export function tellDone(t: Tx): void {
  for (const { id } of told(t)) t.updateCard(id, { state: 'resolved', resolvedBy: null });
}
/**
 * Once: a line that fails again and again says nothing new. A notice of a version that had no button gets it, for without
 * one the owner could not let anything go on (LC-35).
 */
export function tellOpen(t: Tx, spaces: ReadonlySet<string> | 'all'): void {
  const open = told(t);
  const where = spaces === 'all' ? 'nothing runs' : 'nothing runs where it stood';
  const body: NoticeCard = {
    code: REMOVAL_OPEN,
    text: `Something that you had removed could not be taken out of the data of this Mac yet. Until that is done ${where}. I try again by myself. You can let it go on before that. A bot may then still read what you had removed.`,
    actions: ['go_on'],
  };
  if (open.length === 0) return void putNotice(t, body);
  for (const { id, canGoOn } of open) if (!canGoOn) t.updateCard(id, { body });
}
