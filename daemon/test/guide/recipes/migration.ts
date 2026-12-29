import { type Recipe, runs } from '../recipe.ts';

const [STORE, CONTRACTS] = ['proto/schema/store.json', 'docs/plan/07-contracts.md'];
const [SET, GOES] = ['daemon/src/backup/set.ts', 'daemon/test/ledger/content-tables.test.ts'];
const EXPORT = 'daemon/src/export/what.ts';
const [PURGE, EMPTY] = ['daemon/src/memory/purge/rows.ts', 'daemon/test/kept/empty.ts'];
const WHOSE = 'daemon/src/memory/purge/whose.ts';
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
    ...{ name: 'day_counts.label', table: 'day_counts', kind: 'log', ids: 'dct:', key: 'x.id' },
    ...{ at: 'x.created_at', remove: 'DELETE FROM day_counts WHERE id = :key' },
  },
`;

export const migration: Recipe = {
  name: 'migration',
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
      says: EXPORT,
      does: (tree) =>
        tree.behind(EXPORT, /export const TABLES: [^\n]*\{\n/, "  day_counts: out(null, 'an example'),\n"),
      ...{ check: 'export.tables', red: /day_counts/ },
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
      ...{ check: 'purge.inventory', red: /day_counts\.label/ },
    },
    {
      says: WHOSE,
      does: (tree) =>
        tree.behind(WHOSE, /const RULES = [^\n]*\n {2}Object\.entries\(\{\n/, "    'dct:': EVERYONE,\n"),
      ...{ check: 'purge.whose', red: /day_counts: dct:/ },
    },
    {
      says: EMPTY,
      does: (tree) =>
        tree.behind(EMPTY, /export const EMPTY: [^\n]*\{\n/, "  day_counts: 'an example fills nothing',\n"),
      ...{ check: 'kept.every_table', red: /day_counts/ },
    },
  ],
};
