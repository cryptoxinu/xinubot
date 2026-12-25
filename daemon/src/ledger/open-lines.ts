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

const CODE = 'removal_open';
/** Once: a line that fails again and again says nothing new. */
export function tellOpen(t: Tx, spaces: ReadonlySet<string> | 'all'): void {
  const told = t
    .prepare("SELECT 1 AS n FROM cards WHERE state = 'open' AND json_extract(body, '$.code') = ? LIMIT 1")
    .get([CODE]);
  if (told !== undefined) return;
  const where = spaces === 'all' ? 'nothing runs' : 'nothing runs where it stood';
  putNotice(t, {
    code: CODE,
    text: `Something that you had removed could not be taken out of the data of this Mac yet. Until that is done ${where}. I try again by myself.`,
  });
}
