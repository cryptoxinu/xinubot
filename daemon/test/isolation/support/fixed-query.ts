import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { markedRows } from './database.ts';
import type { Installation } from './installation.ts';
import { type Mark, count } from './marks.ts';
import { filesIn } from './seed.ts';

/** One digest over every row that holds the mark, whole and in the order of the rows, however it got there. */
export function digestOf(db: DatabaseSync, mark: Mark): string {
  const hash = createHash('sha256');
  for (const { table, rowid, row } of markedRows(db, mark)) hash.update(JSON.stringify([table, rowid, row]));
  return hash.digest('hex');
}

/** The same with every file of the data folder that holds the mark. */
export function fixedQuery(of: Installation): string {
  const { root } = of.dir;
  const hash = createHash('sha256').update(of.read((db) => digestOf(db, of.mark)));
  for (const path of filesIn(join(root)).sort()) {
    const name = relative(root, path);
    // `tmp/` is emptied at every start.
    if (['xinu.db', 'run/', 'tmp/'].some((own) => name.startsWith(own))) continue;
    const held = readFileSync(path);
    if (count(held, of.mark) + count(name, of.mark) > 0)
      hash.update(JSON.stringify([name, held.toString('hex')]));
  }
  return hash.digest('hex');
}
