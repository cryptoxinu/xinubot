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

/** The SQL files beside this module; the bundler copies the folder beside the bundle. */
export function shippedMigrations(dir = join(import.meta.dirname, 'migrations')): Migration[] {
  const found = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((name) => ({ version: Number(name.slice(0, 4)), name, sql: readFileSync(join(dir, name), 'utf8') }));
  for (const [i, m] of found.entries()) {
    if (m.version !== i + 1) throw new XinuError('tool_failed', `migration ${m.name} is out of order`);
  }
  return found;
}

const digest = (m: Migration): string => createHash('sha256').update(m.sql).digest('hex');

/** Brings the database up to the newest migration. A changed migration or a newer database stops the start. */
export function migrate(
  db: SqlDriver,
  migrations: readonly Migration[],
  now: number,
): { from: number; to: number } {
  const hasMeta =
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'meta'").get() !== undefined;
  const meta = (key: string): string | undefined =>
    hasMeta
      ? (db.prepare('SELECT value FROM meta WHERE key = ?').get([key])?.['value'] as string)
      : undefined;
  if (!hasMeta && db.prepare('SELECT 1 FROM sqlite_schema').get() !== undefined) {
    throw new XinuError('conflict', 'the database was not made by Xinu Bot');
  }
  const from = Number(meta('schema_version') ?? 0);
  if (from > migrations.length) {
    throw new XinuError(
      'conflict',
      `the database is at version ${from}, this program knows ${migrations.length}`,
    );
  }
  for (const m of migrations.slice(0, from)) {
    if (meta(`migration:${m.version}`) !== digest(m)) {
      throw new XinuError('conflict', `migration ${m.name} was changed after it had run`);
    }
  }
  for (const m of migrations.slice(from)) {
    db.transaction(() => {
      db.exec(m.sql);
      const put = db.prepare(
        'INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      );
      put.run([`migration:${m.version}`, digest(m), now]);
      put.run(['schema_version', String(m.version), now]);
      FAULT: fault('migration_run');
    });
    FAULT: fault('migration_done');
  }
  return { from, to: migrations.length };
}
