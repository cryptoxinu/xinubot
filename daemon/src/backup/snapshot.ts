import { closeSync, fsyncSync, openSync } from 'node:fs';
import { openPurges } from '../memory/tombstones.ts';
import { type SqlDriver } from '../store/driver.ts';
import { openDatabase } from '../store/driver-node-sqlite.ts';
import { migrationRecords } from '../store/migrate.ts';
import { trouble } from './destination.ts';
import { LET_GO } from './known.ts';
import { TABLES_OUT } from './set.ts';
import { withoutHealth } from './without-health.ts';

/** What a copy of the database says of itself. The live one has gone on meanwhile. */
export interface CopyFacts {
  epoch: number;
  headSeq: number;
  /** The highest migration number and the digest of each migration it had. A number may be missing. */
  schemaVersion: number;
  migrations: ReadonlyMap<number, string>;
  installId: string | null;
  homeCommit: string | null;
  auditHead: { n: number; hash: string };
  ledgerN: number;
  /** Purges that have not come to their end in this copy: it may still hold what they remove. */
  openPurges: string[];
  /** Lost files that the owner has let go. */
  letGo: string[];
  /** With a reference; `sha256` is the name in `blobs/`. */
  blobs: { sha256: string; size: number }[];
}

const NO_AUDIT = { n: 0, hash: '0'.repeat(64) };

export const hasTable = (db: Pick<SqlDriver, 'prepare'>, name: string): boolean =>
  db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get([name]) !== undefined;

export function readFacts(db: Pick<SqlDriver, 'prepare'>): CopyFacts {
  const meta = (key: string): string | null => {
    const row = db.prepare('SELECT value FROM meta WHERE key = ?').get([key]);
    return row === undefined ? null : String(row['value']);
  };
  const noted = meta('audit_head');
  return {
    ...{ epoch: Number(meta('epoch')), schemaVersion: Number(meta('schema_version')) },
    migrations: migrationRecords(db),
    headSeq: Number(db.prepare('SELECT ifnull(max(seq), 0) AS seq FROM events').get()?.['seq']),
    ...{ installId: meta('install_id'), homeCommit: meta('home_commit') },
    auditHead: noted === null ? NO_AUDIT : (JSON.parse(noted) as CopyFacts['auditHead']),
    ledgerN: Number(meta('ledger_n') ?? 0),
    letGo: JSON.parse(meta(LET_GO) ?? '[]') as string[],
    openPurges: openPurges(db),
    blobs: db
      .prepare('SELECT sha256, size FROM blobs WHERE refs > 0 ORDER BY sha256')
      .all()
      .map((r) => ({ sha256: String(r['sha256']), size: Number(r['size']) })),
  };
}

/** The kind of import whose input is the owner's own chats, a pasted text or an archive of them. */
const OLD_ASSISTANT = "kind = 'folder'";
/**
 * What was handed over from an earlier assistant, a text or an archive, may hold more than the owner knows of, and nobody
 * can clean it before it is read. So no copy of the data has it, also not the one from before an update. An import that
 * such a copy brings back says that the folder has to be picked once more. A file that a chat has too stays for that.
 * The input of every other kind only says where something came from, and stays: a plug-in is offered again by it.
 */
export function dropHandedOver(db: Pick<SqlDriver, 'prepare'>): void {
  if (!hasTable(db, 'imports')) return;
  const hasArchive = db.prepare("SELECT 1 FROM pragma_table_info('imports') WHERE name = 'archive'").get();
  const columns = ['source_blob', ...(hasArchive === undefined ? [] : ['archive'])];
  const files = columns.flatMap((column) =>
    db
      .prepare(
        `SELECT DISTINCT ${column} AS sha FROM imports WHERE ${OLD_ASSISTANT} AND ${column} IS NOT NULL`,
      )
      .all()
      .map((x) => String(x['sha'])),
  );
  db.prepare(
    `UPDATE blobs SET refs = max(0, refs - (
       SELECT count(*) FROM imports WHERE ${OLD_ASSISTANT} AND source_blob = blobs.sha256))
     WHERE sha256 IN (SELECT source_blob FROM imports WHERE ${OLD_ASSISTANT})`,
  ).run();
  for (const column of columns)
    db.prepare(`UPDATE imports SET ${column} = NULL WHERE ${OLD_ASSISTANT}`).run();
  const drop = db.prepare('DELETE FROM blobs WHERE refs = 0 AND sha256 = ?');
  for (const sha of files) drop.run([sha]);
}

/**
 * The rows that are in no set go, with the references that they held, and then the files that nobody refers to. The tables
 * `whole` stay as they are.
 */
function dropRows(db: SqlDriver, whole: readonly string[]): void {
  db.transaction(() => {
    dropHandedOver(db);
    for (const [table, { blob, keeps }] of Object.entries(TABLES_OUT)) {
      if (whole.includes(table) || !hasTable(db, table)) continue;
      if (blob !== undefined)
        db.prepare(
          `UPDATE blobs SET refs = max(0, refs - (SELECT count(*) FROM ${table} WHERE ${blob} = blobs.sha256))
           WHERE sha256 IN (SELECT ${blob} FROM ${table})`,
        ).run();
      const rest = keeps === undefined ? '' : ` WHERE (${keeps.where}) IS NOT TRUE`;
      db.prepare(`DELETE FROM ${table}${rest}`).run();
      if (keeps !== undefined) db.prepare(`UPDATE ${table} SET ${keeps.without}`).run();
    }
    db.prepare('DELETE FROM blobs WHERE refs = 0').run();
  });
}

/** Both checks of SQLite. Throws when the file is not whole. */
export function checkCopy(db: SqlDriver): void {
  const [first] = db.prepare('PRAGMA integrity_check(1)').all();
  if (first?.['integrity_check'] !== 'ok') throw trouble('copy_damaged');
  if (db.prepare('PRAGMA foreign_key_check').get() !== undefined) throw trouble('copy_damaged');
}

/**
 * Makes a fresh copy fit to leave: what is in no set is overwritten with zeros, the log is folded in, so that the copy is
 * one file, and it is checked and on the disk. Runs in the worker, with a connection of its own.
 */
export function cleanCopy(path: string, keeps: readonly string[] = []): CopyFacts {
  const db = openDatabase(path, { waitMs: 0 });
  let facts: CopyFacts;
  try {
    db.exec('PRAGMA journal_mode = DELETE');
    db.exec('PRAGMA secure_delete = ON');
    withoutHealth(db);
    dropRows(db, keeps);
    checkCopy(db);
    facts = readFacts(db);
  } finally {
    db.close();
  }
  const file = openSync(path, 'r');
  try {
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  return facts;
}
