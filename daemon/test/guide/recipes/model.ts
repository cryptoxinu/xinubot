import { OWN, type Recipe } from '../recipe.ts';
import type { Tree } from '../tree.ts';

const LIST = 'daemon/data/vendor-models.json';
const [NAME, READ_ON] = ['claude-example-9', '2030-01-01'];
const LINE = {
  ...{ id: NAME, capabilities: ['cache'], contextTokens: 1_000_000, maxOutputTokens: 128_000, efforts: [] },
  prices: [{ input: 5, cachedRead: 0.5, output: 25 }],
};
/** The first vendor of the list is the one of the example. */
const dated = (tree: Tree): void =>
  tree.put(
    LIST,
    ['limitsFrom', 'pricesFrom'].reduce(
      (text, name) => text.replace(new RegExp(`("${name}":\\s*\\{"on":)"[^"]+"`), `$1"${READ_ON}"`),
      tree.read(LIST),
    ),
  );

export const model: Recipe = {
  name: 'model',
  own: {
    path: 'daemon/test/models/example.test.ts',
    text: `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SHIPPED } from '../../src/models/vendor-list.ts';

test('the model has its price, and the day on which somebody read it', () => {
  const vendor = SHIPPED.vendors.find((v) => v.models.some((m) => m.id === '${NAME}'));
  assert.ok(vendor !== undefined, 'the list does not have the model');
  assert.equal(vendor.models.find((m) => m.id === '${NAME}')?.prices[0]?.output, 25);
  assert.deepEqual([vendor.limitsFrom.on, vendor.pricesFrom.on], ['${READ_ON}', '${READ_ON}'], 'an old day');
});
`,
  },
  steps: [
    {
      says: LIST,
      does: (tree) => tree.behind(LIST, /"models": \[\n/, `        ${JSON.stringify(LINE)},\n`),
      ...{ check: OWN, red: /the list does not have the model/ },
    },
    { says: LIST, does: dated, ...{ check: OWN, red: /an old day/ } },
  ],
};
