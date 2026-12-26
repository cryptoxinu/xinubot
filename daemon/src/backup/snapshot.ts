import { closeSync, fsyncSync, openSync } from 'node:fs';
import { type SqlDriver } from '../store/driver.ts';
import { openDatabase } from '../store/driver-node-sqlite.ts';
import { trouble } from './destination.ts';
import { LET_GO } from './known.ts';
import { TABLES_OUT } from './set.ts';

/** What a copy of the database says of itself. The live one has gone on meanwhile. */
export interface CopyFacts {
  epoch: number;
  headSeq: number;
  /** The highest number of a migration that it had, and all of them: a number may be missing. */
  schemaVersion: number;
  migrations: number[];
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
    migrations: db
      .prepare("SELECT key FROM meta WHERE key LIKE 'migration:%'")
      .all()
      .map((r) => Number(String(r['key']).slice('migration:'.length))),
    headSeq: Number(db.prepare('SELECT ifnull(max(seq), 0) AS seq FROM events').get()?.['seq']),
    ...{ installId: meta('install_id'), homeCommit: meta('home_commit') },
    auditHead: noted === null ? NO_AUDIT : (JSON.parse(noted) as CopyFacts['auditHead']),
    ledgerN: Number(meta('ledger_n') ?? 0),
    letGo: JSON.parse(meta(LET_GO) ?? '[]') as string[],
    openPurges: db
      .prepare(
        // One of an item of the vault is over with the transaction that notes it.
        `SELECT id FROM tombstones t WHERE mode = 'purge' AND kind <> 'vault_item' AND NOT EXISTS (
           SELECT 1 FROM memory_audit a WHERE a.op = 'purge_done' AND a.target = t.id)`,
      )
      .all()
      .map((r) => String(r['id'])),
    blobs: db
      .prepare('SELECT sha256, size FROM blobs WHERE refs > 0 ORDER BY sha256')
      .all()
      .map((r) => ({ sha256: String(r['sha256']), size: Number(r['size']) })),
  };
}

/** The rows that are in no set go, but for `keeps`, with the references that they held, and then the files that nobody refers to. */
function dropRows(db: SqlDriver, keeps: readonly string[]): void {
  db.transaction(() => {
    for (const [table, { blob }] of Object.entries(TABLES_OUT)) {
      if (keeps.includes(table) || !hasTable(db, table)) continue;
      if (blob !== undefined)
        db.prepare(
          `UPDATE blobs SET refs = max(0, refs - (SELECT count(*) FROM ${table} WHERE ${blob} = blobs.sha256))
           WHERE sha256 IN (SELECT ${blob} FROM ${table})`,
        ).run();
      db.prepare(`DELETE FROM ${table}`).run();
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
