import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { PATHS, TABLES } from '../../src/export/what.ts';
import { tempStore } from '../support/temp-store.ts';

const inventory = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../../proto/schema/store.json'), 'utf8'),
) as { tables: Record<string, unknown>; paths: Record<string, unknown> };

test('export.tables: every table and every path is in an export or left out on purpose', (t) => {
  const s = tempStore(t);
  const there = s.store.readTx((r) =>
    r
      .prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table'")
      .all()
      .map((x) => String(x['name']))
      .filter((n) => !n.startsWith('sqlite_')),
  );
  assert.ok(there.length > 50);
  const all = new Set([...there, ...Object.keys(inventory.tables)]);
  const missing = [...all].filter((n) => !(n in TABLES));
  assert.deepEqual(missing, [], 'say in export/what.ts whether an export holds these tables');
  assert.deepEqual(
    Object.keys(TABLES).filter((n) => !all.has(n)),
    [],
    'these tables are not there any more',
  );
  assert.deepEqual(
    Object.keys(inventory.paths).filter((p) => !(p in PATHS)),
    [],
    'say in export/what.ts whether an export holds these paths',
  );
});

test('export.tables: the export asks no table that is left out', () => {
  // What is read to know who, when and how many, and of which nothing is written.
  const asked = new Set([
    ...['meta', 'devices', 'tombstones', 'vault_items', 'accounts'],
    // Only the thread where an accepted fact came from.
    'proposals',
    // Its own rows.
    'exports',
  ]);
  const folder = join(import.meta.dirname, '../../src/export');
  const text = readdirSync(folder)
    .map((f) => readFileSync(join(folder, f), 'utf8'))
    .join('\n');
  const read = [...text.matchAll(/\b(?:FROM|JOIN) ([a-z_]+)\b/g)].map((m) => m[1] ?? '');
  assert.ok(read.length > 5);
  const wrong = read.filter((n) => n in TABLES && !asked.has(n) && !('in' in (TABLES[n] ?? {})));
  assert.deepEqual([...new Set(wrong)], []);
});
