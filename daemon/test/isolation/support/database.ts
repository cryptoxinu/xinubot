import type { DatabaseSync } from 'node:sqlite';
import { type Mark, count } from './marks.ts';

type Row = Record<string, unknown>;

/** The tables and mirrors of a database, without the ones that SQLite keeps for a mirror and a list of its words. */
export function tablesIn(db: DatabaseSync): string[] {
  const found = db
    .prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*'")
    .all() as { name: string; sql: string }[];
  const mirrors = found.filter((t) => t.sql.startsWith('CREATE VIRTUAL')).map((t) => t.name);
  return found
    .filter((t) => !t.sql.includes('USING fts5vocab'))
    .map((t) => t.name)
    .filter((n) => !mirrors.some((m) => n.startsWith(`${m}_`)));
}

export interface MarkedRow {
  table: string;
  rowid: number;
  row: Row;
  /** The columns that hold the mark, with how often. */
  in: Record<string, number>;
}

const textOf = (v: unknown): string | Uint8Array =>
  v instanceof Uint8Array ? v : typeof v === 'string' ? v : String(v);

/** Every row that holds a mark, table after table and in the order of the rows. */
export function markedRows(db: DatabaseSync, mark: Mark): MarkedRow[] {
  return tablesIn(db)
    .sort()
    .flatMap((table) =>
      (db.prepare(`SELECT rowid AS "@", * FROM "${table}" ORDER BY rowid`).all() as Row[]).flatMap((all) => {
        const { '@': rowid, ...row } = all;
        const cells = Object.entries(row).map(([c, v]) => [c, count(textOf(v), mark)] as const);
        const held = Object.fromEntries(cells.filter(([, n]) => n > 0));
        return Object.keys(held).length === 0 ? [] : [{ table, rowid: Number(rowid), row, in: held }];
      }),
    );
}

/** How many rows each table holds. */
export const sizes = (db: DatabaseSync): Record<string, number> =>
  Object.fromEntries(
    tablesIn(db).map((t) => [t, Number((db.prepare(`SELECT count(*) AS n FROM "${t}"`).get() as Row)['n'])]),
  );
