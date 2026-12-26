import { OWN, type Recipe, runs } from '../recipe.ts';

const MODULE = `import type { DaemonModule } from '../host.ts';
import { registerFacts } from '../policy/registries.ts';
import type { Tool } from '../tools/types.ts';

const DAY = 24 * 60 * 60_000;
const date = { type: 'string', maxLength: 10 };

const dayCount: Tool = {
  name: 'day_count',
  description: 'Counts the days from one date to another.',
  load: 'deferred',
  operations: {
    between: {
      schema: {
        ...{ type: 'object', properties: { from: date, to: date } },
        ...{ required: ['from', 'to'], additionalProperties: false },
      },
      effect: 'read',
      labels: { readsPrivate: false, returnsUntrusted: false },
    },
  },
  run(_operation, args) {
    const { from, to } = args as { from: string; to: string };
    const text = \`There are \${(Date.parse(to) - Date.parse(from)) / DAY} days between them.\`;
    return Promise.resolve({ content: [{ type: 'text', text }], origin: 'system' });
  },
};

export function daysModule(): DaemonModule {
  return {
    ...{ name: 'days', core: false, requires: ['toolRegistry'] },
    wire(h) {
      h.extend('toolRegistry', (r) => r.register(dayCount));
      registerFacts('day_count', '*', []);
    },
  };
}
`;
const CONTRACTS = 'docs/plan/07-contracts.md';
const ROWS = 'daemon/src/access/rows.ts';

export const tool: Recipe = {
  name: 'tool',
  own: {
    path: 'daemon/test/days/tool.test.ts',
    text: `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { finds, says } from '../kept/talk.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

test('day_count.between: a bot asks for the days, and gets them', async (t) => {
  const dates = { from: '2027-03-01', to: '2027-05-01' };
  const d = await wholeDaemon(t, [finds('day_count', 'between', dates), says('Two months.')]);
  assert.equal(await d.ask(await d.thread(), 'How long is it from March to May?'), 'succeeded');
  assert.match(JSON.stringify(d.script.seen.at(-1)), /61 days between/);
});
`,
  },
  steps: [
    {
      says: 'daemon/src/<name>/module.ts',
      does: (tree) => tree.put('daemon/src/days/module.ts', MODULE),
      ...{ check: OWN, red: /days\/module\.ts/ },
    },
    {
      says: 'daemon/src/modules.ts',
      does(tree) {
        tree.behind('daemon/src/modules.ts', /^/, "import { daysModule } from './days/module.ts';\n");
        tree.behind(
          'daemon/src/modules.ts',
          '{ module: viewsModule(), whenPaused: true },\n',
          '    { module: daysModule() },\n',
        );
      },
      ...{ check: 'pnpm check:manifest', red: /day_count\.between, which does not exist/ },
    },
    {
      says: 'daemon/test/gateway/joined.test.ts',
      does: (tree) =>
        tree.behind('daemon/test/gateway/joined.test.ts', "      'views',\n", "      'days',\n"),
      ...{ check: 'joined.order', red: /days/ },
    },
    {
      says: 'proto/schema/tools.json',
      does: (tree) =>
        tree.behind(
          'proto/schema/tools.json',
          '"tools": {\n',
          '    "day_count": { "load": "deferred", "lane": "L95a", "labels": [], "operations": { "between": { "effect": "read" } } },\n',
        ),
      ...{ check: 'pnpm codegen:check', red: /tool-missing.*day_count/ },
    },
    {
      says: CONTRACTS,
      does: (tree) =>
        tree.behind(
          CONTRACTS,
          /\| Tool \| Load \|[^\n]*\n[^\n]*\n/,
          '| `day_count` | deferred | read: `between` | none | L95a |\n',
        ),
      ...{ check: 'pnpm codegen:check', red: /tool-not-in-contracts.*day_count/ },
    },
    { says: 'pnpm codegen', does: runs('codegen'), ...{ check: 'pnpm codegen:check', red: /stale/ } },
    {
      says: ROWS,
      does(tree) {
        tree.behind(
          ROWS,
          'const ON: OnRow[] = [\n',
          "  op('days.between', 'day_count.between', 'read', 'L95a'),\n",
        );
        const shipped = JSON.parse(tree.read('daemon/src/access/manifests/shipped.json')) as { id: number }[];
        const next = Math.max(0, ...shipped.map((s) => s.id)) + 1;
        tree.put(ROWS, tree.read(ROWS).replace(/(PRESENT: Manifest = \{ id: )\d+/, `$1${next}`));
      },
      ...{ check: 'pnpm check:manifest', red: /day_count\.between is neither turned on nor kept off/ },
    },
    {
      says: 'daemon/src/access/words.ts',
      does: (tree) =>
        tree.behind(
          'daemon/src/access/words.ts',
          'const ROWS: Readonly<Record<string, string>> = {\n',
          "  'days.between': 'Count the days between two dates',\n",
        ),
      ...{ check: 'pnpm check:manifest', red: /days\.between has no words/ },
    },
    {
      says: 'pnpm manifest:write',
      does: runs('manifest:write'),
      ...{ check: 'pnpm check:manifest', red: /the present manifest is old/ },
    },
  ],
};
