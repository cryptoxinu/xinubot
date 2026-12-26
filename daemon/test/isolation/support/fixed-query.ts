import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { markedRows } from './database.ts';
import type { Installation } from './installation.ts';
import { type Mark, count } from './marks.ts';
import { filesIn } from './seed.ts';

/** What holds the mark, each row and each file under its name. */
export type Held = Map<string, Record<string, unknown>>;

/** Every row that holds the mark, whole, however it got there. */
export const rowsHeld = (db: DatabaseSync, mark: Mark): Held =>
  new Map(markedRows(db, mark).map(({ table, rowid, row }) => [`row ${rowid} of ${table}`, row]));

/** The same with every file of the data folder that holds the mark. */
export function fixedQuery(of: Installation): Held {
  const { root } = of.dir;
  const held = of.read((db) => rowsHeld(db, of.mark));
  for (const path of filesIn(join(root)).sort()) {
    const name = relative(root, path);
    // `tmp/` and the folders of file jobs are emptied at every start.
    if (['xinu.db', 'run/', 'tmp/', 'work/file-jobs/'].some((own) => name.startsWith(own))) continue;
    const bytes = readFileSync(path);
    if (count(bytes, of.mark) + count(name, of.mark) > 0)
      held.set(`file ${name}`, { bytes: bytes.toString('hex') });
  }
  return held;
}

/** What is new, gone or other than it was: names of rows, columns and files, never what they hold. */
export function changes(before: Held, after: Held): string[] {
  return [...new Set([...before.keys(), ...after.keys()])].flatMap((name) => {
    const [was, is] = [before.get(name), after.get(name)];
    if (was === undefined || is === undefined) return [`${name} is ${was === undefined ? 'new' : 'gone'}`];
    const other = Object.keys(is).filter((c) => JSON.stringify(is[c]) !== JSON.stringify(was[c]));
    return other.length === 0 ? [] : [`${name} has another ${other.join(', ')}`];
  });
}
