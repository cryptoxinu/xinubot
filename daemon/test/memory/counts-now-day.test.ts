import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type Settles, isOver, item, row } from '../support/capture-lab.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';

/** The same through the whole of memory as the daemon runs it: other bots, forgetting with its undo, and a purge. */

const grave = (predicate: string, value: string, more: JsonObject = {}): JsonObject =>
  item({ predicate, value, sensitive: true, ...more });
const lives = (city: string, before?: string): JsonObject =>
  item({ predicate: 'lives_in', value: city, ...(before === undefined ? {} : { updates: row(before) }) });
const settled: Settles = (_, words) => isOver(words);
let op = 0;
const forget = (x: MemoryTest, body: JsonObject) =>
  x.route('POST /memory/forget', {}, { clientOpId: `now-${++op}`, ...body });
async function purge(x: MemoryTest, refs: string[]): Promise<void> {
  const p = x.port('purger');
  const gathered = await p.gather(refs);
  await p.written(x.tx((tx) => p.begin(tx, gathered, false)));
  await p.idle();
}
/** The whole of memory, with what the reading finds in each of these sentences. */
async function lab(t: TestContext, finds: Record<string, JsonObject[]>): Promise<MemoryTest> {
  const x = await memoryStart(t);
  x.writer = (said) => Object.entries(finds).flatMap(([words, found]) => (said.includes(words) ? found : []));
  return x;
}
const idOf = (x: MemoryTest, value: string): string =>
  x.rows(`value = '${value}'`)[0]?.id ?? assert.fail(`no row "${value}"`);
const asked = async (x: MemoryTest, question: string, bot = 'primary'): Promise<string> => {
  await x.tell(x.chat({ bot }), question);
  return x.recalled();
};

test('now.other_bot: a talk is told that a dose in it is in doubt, without the word that another bot was given', async (t) => {
  const dose = (mg: string): JsonObject => grave('medication/ramipril', `${mg} ramipril every day`);
  const x = await lab(t, { '5 mg': [dose('5 mg')], '10 mg': [dose('10 mg')] });
  x.bot('ada');
  const own = x.chat();
  await x.tell(own, 'I take 5 mg ramipril every day.');
  await x.wait(60_000);
  x.silentJudge = true;
  await x.tell(x.chat({ bot: 'ada' }), 'I take 10 mg ramipril every day.');
  await x.wait(60_000);
  // The unanswered statement stays with the second bot. The first bot knows only of the doubt.
  assert.deepEqual(
    x.rows().map((r) => [r.value, r.known?.includes('primary'), r.over]),
    [
      ['5 mg every day', true, false],
      ['I take 10 mg ramipril every day.', false, false],
    ],
  );
  await x.tell(own, 'And what about the garden?');
  const block = x.recalled();
  assert.match(block, /5 mg every day/);
  assert.match(block, /not settled/);
  assert.doesNotMatch(block, /10 mg/);
  // It is told once, not with every message.
  await x.tell(own, 'And the fence?');
  assert.doesNotMatch(x.recalled(), /ramipril/);
});

test('now.undo: what a misread sentence had ended holds again once that sentence is forgotten', async (t) => {
  const x = await lab(t, {
    'I live in Porto': [lives('Porto')],
    'live in Bonn': [lives('Bonn', 'Porto')],
  });
  x.settles = settled;
  await x.tell(x.chat(), 'I live in Porto.');
  await x.tell(x.chat(), 'My sister thinks I live in Bonn.');
  const where = 'Where do I live?';
  assert.match(await asked(x, where), /"Bonn".*earlier: "Porto"/);
  const { tombstoneId } = await forget(x, { refs: [idOf(x, 'Bonn')], reason: 'not true' });
  const back = await asked(x, where);
  // It may have been true all the same, and then the first is over: only the owner can say so.
  assert.match(back, /not settled: it may have changed or be over\..*\| "Porto" \|/);
  assert.doesNotMatch(back, /Bonn|earlier/);
  // And the owner takes that back: nobody but the model had said that the one ends the other.
  await forget(x, { undo: tombstoneId ?? '' });
  const both = await asked(x, where);
  assert.match(both, /not settled: /);
  for (const city of ['"Porto"', '"Bonn"']) assert.ok(both.includes(city), both);
});

test('now.undo_after: what the owner has said since stays, whatever is forgotten before it', async (t) => {
  const x = await lab(t, {
    'I live in Porto': [lives('Porto')],
    'I live in Bonn': [lives('Bonn', 'Porto')],
    'I live in York': [lives('York', 'Bonn')],
  });
  x.settles = settled;
  for (const city of ['Porto', 'Bonn', 'York']) await x.tell(x.chat(), `I live in ${city}.`);
  await forget(x, { refs: [idOf(x, 'Bonn')], reason: '' });
  const block = await asked(x, 'Where do I live?');
  assert.match(block, /\| "York" \|/);
  assert.doesNotMatch(block, /Bonn|not settled/);
});

test('now.sentence: with a value go the sentences that say it is over, forgotten or purged', async (t) => {
  for (const how of ['forget', 'purge'] as const)
    for (const [first, then, value, question, found] of [
      [
        'I live in Portobello',
        'I no longer live in Portobello',
        'Portobello',
        'Where do I live?',
        lives('Portobello'),
      ],
      [
        ...(['My home address is 22 Linden Road', 'I moved out of 22 Linden Road'] as const),
        ...(['22 Linden Road', 'What is my home address?'] as const),
        grave('place/home', '22 Linden Road'),
      ],
    ] as const) {
      const x = await lab(t, {
        [first]: [found],
        [then]: [{ ...found, value: '', stance: 'denied', span: then, updates: row(value) }],
      });
      await x.tell(x.chat(), `${first}.`);
      await x.tell(x.chat(), `${then}.`);
      const about = `${how}: ${then}`;
      assert.ok((await asked(x, question)).includes(value), about);
      const id = idOf(x, value);
      if (how === 'forget') await forget(x, { refs: [id], reason: '' });
      else await purge(x, [id]);
      for (const words of [question, `What of ${value}?`])
        assert.ok(!(await asked(x, words)).includes(value), `${about} (${words}): ${x.recalled()}`);
      if (how === 'purge') assert.ok(!JSON.stringify(x.rows()).includes(value), about);
    }
});
