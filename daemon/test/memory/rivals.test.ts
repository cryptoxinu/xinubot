import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { isOver, item, row } from '../support/capture-lab.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';

/** Two things that may not both hold, through everything that can happen to one of them. */

const ASKS = 'What is the colour of the kitchen?';
const kitchen = (value: string, more: JsonObject = {}): JsonObject =>
  item({ subject: 'the kitchen', predicate: 'colour', value, ...more });
let op = 0;
const post = (x: MemoryTest, route: 'forget' | 'facts', body: JsonObject) =>
  x.route(`POST /memory/${route}`, {}, { clientOpId: `rival-${++op}`, ...body });

/** The kitchen was grey, and then the owner said that it is red. Nobody has found out whether that ends the first. */
async function lab(t: TestContext): Promise<{ x: MemoryTest; grey: string; red: string }> {
  const x = await memoryStart(t);
  x.writer = (said) => [
    ...(said.includes('is grey') ? [kitchen('grey')] : []),
    ...(said.includes('is red') ? [kitchen('red', { updates: row('grey') })] : []),
  ];
  await x.tell(x.chat(), 'The kitchen is grey.');
  await x.tell(x.chat(), 'The kitchen is red.');
  const idOf = (value: string): string => x.rows(`value = '${value}'`)[0]?.id ?? assert.fail(value);
  return { x, grey: idOf('grey'), red: idOf('red') };
}
const told = async (x: MemoryTest): Promise<string> => {
  await x.tell(x.chat(), ASKS);
  return x.recalled();
};
const BOTH = /not settled: "red" said on [^|]* or "grey" said on /;

test('rivals.told: both sides are told in one line, over a start and from a backup', async (t) => {
  const { x } = await lab(t);
  assert.match(await told(x), BOTH);
  assert.equal(
    x
      .recalled()
      .split('\n')
      .filter((l) => /"(?:grey|red)"/.test(l)).length,
    1,
  );
  const older = x.copy();
  await x.crash();
  assert.match(await told(x), BOTH);
  x.tx((tx) => tx.prepare('DELETE FROM fact_rivals').run());
  assert.doesNotMatch(await told(x), BOTH);
  await older();
  assert.match(await told(x), BOTH);
});

test('rivals.by_hand: what the owner corrects by hand ends that row, and the sheet says what stands beside another', async (t) => {
  const { x, grey, red } = await lab(t);
  const look = async (): Promise<JsonObject[]> => {
    const found = (await x.route('GET /memory/search', {}, {}, { query: { space: 'work' } })) as Record<
      string,
      JsonObject[]
    >;
    return found['items'] ?? [];
  };
  const beside = async (id: string): Promise<unknown> =>
    (await look()).find((i) => i['ref'] === id)?.['unsettledWith'];
  assert.deepEqual(await beside(grey), [{ ref: red, value: 'red' }]);
  assert.deepEqual(await beside(red), [{ ref: grey, value: 'grey' }]);
  // The older one is right after all, in better words.
  await post(x, 'facts', { space: 'work', bot: 'primary', text: 'light grey', instead: grey });
  assert.deepEqual(
    x.rows().map((r) => [r.value, r.over]),
    [
      ['grey', true],
      ['red', false],
      ['light grey', false],
    ],
  );
  assert.match(await told(x), /not settled: "light grey" said on [^|]* or "red" said on /);
  // And the other is corrected into the same: one is left, and nothing is open.
  await post(x, 'facts', { space: 'work', bot: 'primary', text: 'light grey', instead: red });
  const block = await told(x);
  assert.doesNotMatch(block, /not settled/);
  assert.match(block, /\| "light grey" \|/);
});

test('rivals.gone: a side that is forgotten or purged is named nowhere, and the other is told as it is', async (t) => {
  for (const [side, left] of [
    ['grey', 'red'],
    ['red', 'grey'],
  ] as const)
    for (const how of ['forget', 'purge'] as const) {
      const { x, ...ids } = await lab(t);
      const ref = ids[side];
      if (how === 'forget') await post(x, 'forget', { refs: [ref], reason: 'not needed' });
      else {
        const p = x.port('purger');
        const gathered = await p.gather([ref]);
        await p.written(x.tx((tx) => p.begin(tx, gathered, false)));
        await p.idle();
        assert.equal(x.count('SELECT count(*) FROM fact_rivals'), 0);
      }
      const block = await told(x);
      const about = `${how} ${side}: ${block}`;
      assert.match(block, new RegExp(`\\| "${left}" \\|`), about);
      assert.ok(!block.includes('not settled') && !block.includes(`"${side}"`), about);
    }
});

test('rivals.settled: a side that ended is told as earlier, and gone from there once it is forgotten', async (t) => {
  const { x, grey } = await lab(t);
  x.settles = (_, words) => isOver(words);
  x.writer = (said) => (said.includes('is blue') ? [kitchen('blue', { updates: row('red') })] : []);
  await x.tell(x.chat(), 'The kitchen is blue now.');
  const block = await told(x);
  assert.match(
    block,
    /not settled: "blue" said on [^|]* or "grey" said on [^|]*\|.* earlier: "red" said on /,
  );
  await post(x, 'forget', { refs: [grey], reason: '' });
  assert.match(await told(x), /\| "blue" \|.* earlier: "red" said on /);
});
