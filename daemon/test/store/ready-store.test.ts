import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { type DataDir, openDataDir } from '../../src/store/datadir.ts';
import { openStore } from '../../src/store/index.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { readyStore } from '../support/ready-store.ts';
import { tempRoot } from '../support/temp-store.ts';

/** Everything in a database: its schema, its settings and each row of each table, but for the key made at random. */
function whole(dir: DataDir): Record<string, unknown> {
  const db = new DatabaseSync(dir.database);
  try {
    const rows = (sql: string): unknown[] => db.prepare(sql).all();
    const names = rows("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name") as {
      name: string;
    }[];
    return {
      schema: rows('SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name'),
      settings: [
        'user_version',
        'application_id',
        'page_size',
        'auto_vacuum',
        'journal_mode',
        'encoding',
      ].map((s) => rows(`PRAGMA ${s}`)),
      check: rows('PRAGMA integrity_check'),
      tables: Object.fromEntries(
        names.map(({ name }) => [
          name,
          name === 'meta'
            ? rows(
                "SELECT key, CASE key WHEN 'digest_key' THEN '' ELSE value END AS value FROM meta ORDER BY key",
              )
            : rows(`SELECT * FROM "${name}"`),
        ]),
      ),
    };
  } finally {
    db.close();
  }
}

test('store.ready: the database that the tests copy is the one that all migrations make', (t) => {
  const clock = new FakeClock();
  const redactor = new PatternRedactor();
  const log = createLogger({ write: () => undefined, clock, redactor });
  const [migrated, copied, another] = [tempRoot(t), tempRoot(t), tempRoot(t)].map((root) =>
    openDataDir(root),
  );
  assert.ok(migrated !== undefined && copied !== undefined && another !== undefined);
  openStore({ dir: migrated, clock, redactor, log }).close();
  readyStore({ dir: copied, clock, redactor, log }).close();
  readyStore({ dir: another, clock, redactor, log }).close();
  assert.deepEqual(whole(copied), whole(migrated));
  assert.equal(statSync(copied.database).mode & 0o777, statSync(migrated.database).mode & 0o777);

  const keyOf = (dir: DataDir): unknown => {
    const db = new DatabaseSync(dir.database);
    try {
      return db.prepare("SELECT value FROM meta WHERE key = 'digest_key'").get()?.['value'];
    } finally {
      db.close();
    }
  };
  assert.notEqual(keyOf(copied), keyOf(another), 'each has a key of its own, so what is copied has none');
});
