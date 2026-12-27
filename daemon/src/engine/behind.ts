import type { Tx } from '../store/index.ts';
import type { Reader } from './rows.ts';

/** A circle comes round within minutes. Nobody asks for what lies further back than this. */
const KEPT_MS = 90 * 24 * 60 * 60_000;

/**
 * The runs that brought about what code has done in no run of its own: a change of rows, an edit of a sheet, a firing. Of
 * the work of the owner's own hand there are none. `id`: the change, the run in whose name the edit is kept, or the key.
 */
export const behindOf = (r: Reader, id: string): string[] =>
  r
    .prepare('SELECT run_id FROM work_behind WHERE id = ? ORDER BY run_id')
    .all([id])
    .map((x) => String(x['run_id']));

/** Written in the transaction of what it is about, so that whoever hears of that finds this. */
export function noteBehind(t: Tx, id: string, runs: readonly string[], now: number): void {
  t.prepare('DELETE FROM work_behind WHERE id = ? OR created_at < ?').run([id, now - KEPT_MS]);
  const put = t.prepare('INSERT OR IGNORE INTO work_behind (id, run_id, created_at) VALUES (?, ?, ?)');
  for (const run of runs) {
    // One in which only code has worked stands for those that it worked for.
    const those = behindOf(t, run);
    for (const by of those.length > 0 ? those : [run]) if (by !== id) put.run([id, by, now]);
  }
}
/** A change goes by another name now, as that of the card with its Undo. */
export function renameBehind(t: Tx, from: string, to: string): void {
  t.prepare('UPDATE work_behind SET id = ? WHERE id = ?').run([to, from]);
}
