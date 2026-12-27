import { DatabaseSync, type SQLInputValue, type StatementSync, backup, constants } from 'node:sqlite';
import { XinuError } from '../errors.ts';
import type { Access, Row, SqlDriver, SqlParams, Statement } from './driver.ts';
import { shownFileName } from './file-name.ts';

const FULL = 13;
const IO_FAILED = 10;
const BUSY = 5;
const REFUSED = 23;
const DAMAGED = [11, 26];

/** Gives the failures of the disk and of the lock a code of ours. Any other error goes on as it is. */
function translated(e: unknown): unknown {
  const code = ((e as { errcode?: number }).errcode ?? 0) & 0xff;
  if (code === FULL) return new XinuError('disk_low', 'the disk is full');
  if (code === IO_FAILED) return new XinuError('tool_failed', 'the disk could not be read or written');
  if (code === BUSY) return new XinuError('conflict', 'another process holds the database');
  if (DAMAGED.includes(code))
    return new XinuError('tool_failed', 'the database is damaged', { reason: 'database_damaged' });
  return e;
}

function guarded<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    throw translated(e);
  }
}

const isThenable = (v: unknown): boolean =>
  typeof v === 'object' && v !== null && typeof (v as { then?: unknown }).then === 'function';

const WRITES: ReadonlySet<number> = new Set([
  constants.SQLITE_INSERT,
  constants.SQLITE_UPDATE,
  constants.SQLITE_DELETE,
]);
/** What a statement of another module never does: change the schema, the settings or the transaction. */
const HARMLESS: ReadonlySet<number> = new Set([
  constants.SQLITE_SELECT,
  constants.SQLITE_READ,
  constants.SQLITE_FUNCTION,
  constants.SQLITE_RECURSIVE,
]);

export function openDatabase(path: string, o: { waitMs: number; readOnly?: boolean }): SqlDriver {
  const db = guarded(
    () =>
      new DatabaseSync(path, {
        timeout: o.waitMs,
        readOnly: o.readOnly ?? false,
        enableForeignKeyConstraints: true,
        enableDoubleQuotedStringLiterals: false,
        allowExtension: false,
        defensive: true,
      }),
  );
  // The Library ranks by the visible name in SQL. SQLite's own lower() handles ASCII alone.
  const scalar = { deterministic: true, directOnly: true };
  db.function('xinu_file_name', scalar, shownFileName);
  db.function('xinu_fold', scalar, (text) =>
    typeof text === 'string' ? text.normalize('NFC').toLowerCase().toUpperCase() : null,
  );
  const cache = new Map<string, Statement>();
  const caches = new WeakMap<Access, Map<string, Statement>>();
  let access: Access | null = null;
  db.setAuthorizer((action, table, column, _database, by) => {
    if (access === null) return constants.SQLITE_OK;
    const allowed = WRITES.has(action)
      ? access.mayWrite(table ?? '', action === constants.SQLITE_UPDATE ? column : null, by)
      : HARMLESS.has(action) && (action !== constants.SQLITE_READ || access.mayRead(table ?? ''));
    return allowed ? constants.SQLITE_OK : constants.SQLITE_DENY;
  });

  let open = false;
  const wrap = (s: StatementSync): Statement => {
    const call = <T>(fn: (...p: SQLInputValue[]) => T, p: SqlParams = []): T => {
      // A full disk ends a transaction. What the caller does after that must not be stored on its own.
      if (open && !db.isTransaction)
        throw new XinuError('tool_failed', 'the transaction was ended by an earlier error');
      try {
        return Array.isArray(p) ? fn(...(p as SQLInputValue[])) : fn(p as never);
      } catch (e) {
        const error = translated(e);
        // SQLite undoes only the one statement when a trigger writes too, so this ends it in every case.
        if (error instanceof XinuError && error.code === 'disk_low' && open && db.isTransaction)
          db.exec('ROLLBACK');
        throw error;
      }
    };
    return {
      run: (p) => ({ changes: Number(call((...a) => s.run(...a), p).changes) }),
      get: (p) => call((...a) => s.get(...a), p) as Row | undefined,
      all: (p) => call((...a) => s.all(...a), p) as Row[],
    };
  };
  const cached = (store: Map<string, Statement>, sql: string): Statement => {
    const known = store.get(sql);
    if (known !== undefined) return known;
    const made = wrap(guarded(() => db.prepare(sql)));
    store.set(sql, made);
    return made;
  };

  return {
    exec: (sql) => guarded(() => db.exec(sql)),
    close: () => db.close(),
    prepare: (sql) => cached(cache, sql),
    prepareFor(limit, sql) {
      const store = caches.get(limit) ?? new Map<string, Statement>();
      caches.set(limit, store);
      access = limit;
      try {
        return cached(store, sql);
      } catch (e) {
        const denied = (e as { errcode?: number }).errcode === REFUSED;
        throw denied ? new XinuError('invalid_argument', 'this table or column belongs to the store') : e;
      } finally {
        access = null;
      }
    },
    transaction(fn) {
      if (db.isTransaction) throw new XinuError('conflict', 'a transaction is already open');
      guarded(() => db.exec('BEGIN IMMEDIATE'));
      open = true;
      try {
        const result = fn();
        if (isThenable(result)) throw new TypeError('the work of a transaction must be synchronous');
        guarded(() => db.exec('COMMIT'));
        return result;
      } catch (e) {
        // A full disk ends the transaction by itself.
        if (db.isTransaction) db.exec('ROLLBACK');
        throw translated(e);
      } finally {
        open = false;
      }
    },
    savepoint(fn) {
      if (!db.isTransaction) throw new XinuError('conflict', 'no transaction is open');
      guarded(() => db.exec('SAVEPOINT part'));
      try {
        const result = fn();
        guarded(() => db.exec('RELEASE part'));
        return result;
      } catch (e) {
        // A full disk has undone everything by itself.
        if (db.isTransaction) db.exec('ROLLBACK TO part; RELEASE part');
        throw translated(e);
      }
    },
    copyTo: async (path, pages, goOn = () => true) => {
      const progress = (): void => {
        if (!goOn()) throw new XinuError('timeout', 'the copy was given up');
      };
      try {
        await backup(db, path, { rate: pages, progress });
      } catch (e) {
        throw translated(e);
      }
    },
  };
}
