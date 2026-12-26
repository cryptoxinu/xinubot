import { OWN, type Recipe, runs } from '../recipe.ts';

const [STORE, CONTRACTS] = ['proto/schema/store.json', 'docs/plan/07-contracts.md'];
const [SET, GOES] = ['daemon/src/backup/set.ts', 'daemon/test/ledger/content-tables.test.ts'];
const [PURGE, EMPTY] = ['daemon/src/memory/purge/rows.ts', 'daemon/test/kept/empty.ts'];
const TABLE = `-- What the owner counts the days to.
CREATE TABLE day_counts (
  id TEXT NOT NULL PRIMARY KEY,
  label TEXT NOT NULL,
  days INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
`;
const COLUMNS = `    "day_counts": {
      "columns": {
        "id": { "type": "text", "mark": "metadata" },
        "label": { "type": "text", "mark": "content" },
        "days": { "type": "integer", "mark": "metadata" },
        "created_at": { "type": "integer", "mark": "metadata" }
      }
    },
`;
const PLACE = `  {
    ...{ name: 'day_counts.label', table: 'day_counts', kind: 'log', ids: 'dct_', key: 'x.id' },
    ...{ at: 'x.created_at', remove: 'DELETE FROM day_counts WHERE id = :key' },
  },
`;

export const migration: Recipe = {
  name: 'migration',
  own: {
    path: 'daemon/test/days/purge.test.ts',
    text: `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { removeRows, rowPlaces } from '../../src/memory/purge/rows.ts';
import { tempStore } from '../support/temp-store.ts';

test('day_counts.purge: what the owner counts to goes when they want it gone', (t) => {
  tempStore(t).store.tx((x) => {
    x.prepare('INSERT INTO day_counts (id, label, days, created_at) VALUES (?, ?, ?, ?)').run([
      ...['dct_1', 'A week at the lake', 61, 1],
    ]);
    const place = rowPlaces({} as never).find((p) => p.table === 'day_counts');
    assert.ok(place !== undefined, 'a purge does not know the table');
    removeRows(x, place, { refs: ['dct_1'], tombstoneId: 'tmb_1', now: 1, digest: (s) => s });
    assert.equal(x.prepare('SELECT count(*) AS n FROM day_counts').get()?.['n'], 0);
  });
});
`,
  },
  steps: [
    {
      says: 'daemon/src/store/migrations/<number>_<name>.sql',
      does: (tree) => tree.put('daemon/src/store/migrations/9000_day_counts.sql', TABLE),
      ...{ check: 'migrate.contract', red: /day_counts/ },
    },
    {
      says: STORE,
      does: (tree) => tree.behind(STORE, '"tables": {\n', COLUMNS),
      ...{ check: 'migrate.contract', red: /day_counts/ },
    },
    {
      says: CONTRACTS,
      does(tree) {
        tree.behind(
          CONTRACTS,
          '| Table | Columns |\n|---|---|\n',
          '| `day_counts` | `id`, `label`, `days` |\n',
        );
        tree.behind(
          CONTRACTS,
          '| Tables | `content` columns |\n|---|---|\n',
          '| Days | `day_counts.label` |\n',
        );
      },
      ...{ check: 'pnpm codegen:check', red: /table-not-in-contracts.*day_counts/ },
    },
    { says: 'pnpm codegen', does: runs('codegen'), ...{ check: 'pnpm codegen:check', red: /stale/ } },
    {
      says: SET,
      does: (tree) => tree.behind(SET, /export const TABLES_IN: [^\n]*\[\n/, "  'day_counts',\n"),
      ...{ check: 'set.allowlist', red: /day_counts/ },
    },
    {
      says: GOES,
      does: (tree) =>
        tree.behind(GOES, /const GOES: [^\n]*\{\n/, "  'the days (L95a)': { day_counts: 'label' },\n"),
      ...{ check: 'purge.content_tables', red: /day_counts\.label/ },
    },
    {
      says: PURGE,
      does: (tree) => tree.behind(PURGE, /export const rowPlaces = [^\n]*\[\n/, PLACE),
      ...{ check: OWN, red: /a purge does not know the table/ },
    },
    {
      says: EMPTY,
      does: (tree) =>
        tree.behind(EMPTY, /export const EMPTY: [^\n]*\{\n/, "  day_counts: 'an example fills nothing',\n"),
      ...{ check: 'kept.every_table', red: /day_counts/ },
    },
  ],
};
