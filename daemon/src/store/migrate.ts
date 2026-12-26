import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import { XinuError } from '../errors.ts';
import type { SqlDriver } from './driver.ts';

FAULT: defineFaultPoints('migrate', ['migration_run', 'migration_done']);

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/**
 * The SQL files beside this module; the bundler copies the folder beside the bundle. A number may be missing: lanes
 * that are built side by side each have theirs, and come together in any order.
 */
export function shippedMigrations(dir = join(import.meta.dirname, 'migrations')): Migration[] {
  const found = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((name) => ({ version: Number(name.slice(0, 4)), name, sql: readFileSync(join(dir, name), 'utf8') }));
  for (const [i, m] of found.entries()) {
    if (m.version <= (found[i - 1]?.version ?? 0))
      throw new XinuError('tool_failed', `migration ${m.name} is out of order`);
  }
  return found;
}

/** The highest number that this program ships. It is no count: a number may be missing. */
export const newestSchema = (): number => Math.max(0, ...shippedMigrations().map((m) => m.version));

const digest = (m: Migration): string => createHash('sha256').update(m.sql).digest('hex');

const RECORD = 'migration:';

const recordOf = (row: Record<string, unknown>): [number, string] => [
  Number(String(row['key']).slice(RECORD.length)),
  String(row['value']),
];
/** What the database has had: the number of each migration, and its digest. */
const recordsOf = (db: SqlDriver): Map<number, string> =>
  new Map(
    db
      .prepare('SELECT key, value FROM meta WHERE key LIKE ?')
      .all([`${RECORD}%`])
      .map(recordOf),
  );
/** A database that has had a migration of a newer program, of whatever number, is not for this one. */
export const knowsAll = (db: SqlDriver, migrations: readonly Migration[] = shippedMigrations()): boolean =>
  [...recordsOf(db).keys()].every((n) => migrations.some((m) => m.version === n));

/**
 * Runs every migration that the database has not had, in their order. A changed migration or a newer database stops the
 * start. The answer names the highest number before and after.
 */
export function migrate(
  db: SqlDriver,
  migrations: readonly Migration[],
  now: number,
): { from: number; to: number } {
  const hasMeta =
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'meta'").get() !== undefined;
  if (!hasMeta && db.prepare('SELECT 1 FROM sqlite_schema').get() !== undefined) {
    throw new XinuError('conflict', 'the database was not made by Xinu Bot');
  }
  const had = hasMeta ? recordsOf(db) : new Map<number, string>();
  for (const [version, was] of had) {
    const m = migrations.find((x) => x.version === version);
    if (m === undefined)
      throw new XinuError(
        'conflict',
        `the database had migration ${version}, which this program does not know`,
      );
    if (was !== digest(m))
      throw new XinuError('conflict', `migration ${m.name} was changed after it had run`);
  }
  const from = Math.max(0, ...had.keys());
  let to = from;
  for (const m of migrations.filter((x) => !had.has(x.version))) {
    to = Math.max(to, m.version);
    db.transaction(() => {
      db.exec(m.sql);
      const put = db.prepare(
        'INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      );
      put.run([`${RECORD}${m.version}`, digest(m), now]);
      put.run(['schema_version', String(to), now]);
      FAULT: fault('migration_run');
    });
    FAULT: fault('migration_done');
  }
  return { from, to };
}
